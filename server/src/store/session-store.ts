/**
 * In-memory session store: aggregates historical (on-disk) + live sessions,
 * caches parsed transcripts, and tracks active drives (running turns) + their
 * accumulated normalized messages so the UI can rehydrate live chat state.
 */
import { listClaudeFiles, claudeFileToSummary, parseClaudeJsonl } from './claude-parse.js';
import { listCodexFiles, codexFileToSummary, readCodexIndex, readCodexSidebarState, parseCodexJsonl } from './codex-parse.js';
import { listAllLive } from '../drivers/live-detector.js';
import { readFile } from 'node:fs/promises';
import type { AgentDefaults, AgentKind, ChatMessage, SessionSettings, SessionSummary } from '../types.js';

const RECENT_CWD_MAX = 20;

type TranscriptRevision = Pick<SessionSummary, 'agent' | 'updatedAt' | 'messageCount' | 'liveness'>;

export function transcriptRevisionChanged(previous: TranscriptRevision | undefined, next: TranscriptRevision): boolean {
  return next.agent === 'codex' && !!previous && (
    previous.updatedAt !== next.updatedAt
    || previous.messageCount !== next.messageCount
    || previous.liveness !== next.liveness
  );
}

class SessionStore {
  private summaries: Map<string, SessionSummary> = new Map();
  private messages: Map<string, ChatMessage[]> = new Map();
  private settings: Map<string, SessionSettings> = new Map();
  private defaults: AgentDefaults = {
    claude: { model: 'glm-5.2', mode: 'auto', effort: 'high' },
    codex: { model: 'auto', mode: 'auto', effort: 'high' },
  };
  private recentCwds: string[] = [];
  private lastRefresh = 0;

  /** Refresh the summary index from disk + live detection. Safe to call on a timer. */
  async refresh(): Promise<void> {
    const [claudeFiles, codexFiles, live, codexSidebarState] = await Promise.all([
      listClaudeFiles(),
      listCodexFiles(),
      listAllLive(),
      readCodexSidebarState(),
    ]);
    const { pinnedThreadIds: codexPinnedThreadIds, threadLabelColors } = codexSidebarState;
    const liveByUid = new Map(live.map(l => [`${l.agent}:${l.sessionId}`, l]));

    const next = new Map<string, SessionSummary>();

    // Cap to most recent N of each to keep the sidebar snappy.
    const CLAUDE_CAP = 200, CODEX_CAP = 200;
    const codexIndex = await readCodexIndex(); // read once, not per-file
    await Promise.all([
      ...claudeFiles.slice(0, CLAUDE_CAP).map(async (f) => {
        const live = liveByUid.get(`claude:${f.sessionId}`);
        const s = await claudeFileToSummary(f, live ? {
          pid: live.pid, name: live.name, status: live.status, state: live.state,
        } : undefined);
        next.set(s.uid, s);
      }),
      ...codexFiles.filter((f, index) => index < CODEX_CAP || codexPinnedThreadIds.has(f.sessionId)).map(async (f) => {
        const live = liveByUid.get(`codex:${f.sessionId}`);
        const s = await codexFileToSummary(f, codexIndex, live ? {
          pid: live.pid, name: live.name, status: live.status, state: live.state,
        } : undefined);
        // The rollout is the live cross-client source of truth; the session index
        // timestamp may lag behind Desktop writes during an active turn.
        s.updatedAt = new Date(f.mtimeMs).toISOString();
        s.priority ||= codexPinnedThreadIds.has(s.sessionId);
        s.pinColor = threadLabelColors.get(s.sessionId);
        next.set(s.uid, s);
      }),
    ]);

    // Preserve any settings we already know.
    for (const [uid, s] of next) {
      if (this.summaries.has(uid) && this.settings.has(uid)) {
        // keep existing settings
      }
    }
    for (const [uid, summary] of next) {
      if (transcriptRevisionChanged(this.summaries.get(uid), summary)) this.messages.delete(uid);
    }
    this.summaries = next;
    this.lastRefresh = Date.now();

    // track recent cwds
    for (const s of next.values()) {
      if (s.cwd && s.cwd !== '—' && !this.recentCwds.includes(s.cwd)) {
        this.recentCwds.unshift(s.cwd);
        this.recentCwds = this.recentCwds.slice(0, RECENT_CWD_MAX);
      }
    }
  }

  listSummaries(): SessionSummary[] {
    return [...this.summaries.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  getSummary(uid: string): SessionSummary | undefined {
    return this.summaries.get(uid);
  }

  getSettings(uid: string): SessionSettings {
    return this.settings.get(uid) ?? this.getGlobalDefaults(uid.startsWith('codex:') ? 'codex' : 'claude');
  }

  setSettings(uid: string, settings: Partial<SessionSettings>): SessionSettings {
    const merged = { ...this.getSettings(uid), ...settings };
    this.settings.set(uid, merged);
    return merged;
  }

  getGlobalDefaults(agent: AgentKind): SessionSettings {
    return this.defaults[agent];
  }

  getAllDefaults(): AgentDefaults {
    return this.defaults;
  }

  setGlobalDefaults(agent: AgentKind, settings: Partial<SessionSettings>): SessionSettings {
    this.defaults[agent] = { ...this.defaults[agent], ...settings };
    return this.defaults[agent];
  }

  getRecentCwds(): string[] {
    return this.recentCwds;
  }

  addRecentCwd(cwd: string): void {
    this.recentCwds = [cwd, ...this.recentCwds.filter(c => c !== cwd)].slice(0, RECENT_CWD_MAX);
  }

  /** Lazily parse + cache the full transcript for a session uid. */
  async getMessages(uid: string): Promise<ChatMessage[]> {
    const cached = this.messages.get(uid);
    if (cached) return cached;
    const summary = this.summaries.get(uid);
    if (!summary) return [];
    const path = await this.transcriptPath(uid);
    if (!path) return [];
    let raw: string;
    try {
      raw = await readFile(path, 'utf8');
    } catch {
      return [];
    }
    const parsed = summary.agent === 'claude'
      ? parseClaudeJsonl(raw, uid).messages
      : parseCodexJsonl(raw, uid).messages;
    this.messages.set(uid, parsed);
    return parsed;
  }

  /** Append a live message (from an active drive) so rehydration is consistent. */
  appendLiveMessage(uid: string, msg: ChatMessage): void {
    const arr = this.messages.get(uid) ?? [];
    arr.push(msg);
    this.messages.set(uid, arr);
  }

  /** Invalidate the cache for a uid (e.g. before re-reading after a turn completes). */
  invalidate(uid: string): void {
    this.messages.delete(uid);
  }

  private async transcriptPath(uid: string): Promise<string | undefined> {
    const [agent, sessionId] = uid.split(':');
    if (agent === 'claude') {
      const files = await listClaudeFiles();
      return files.find(f => f.sessionId === sessionId)?.path;
    } else if (agent === 'codex') {
      const files = await listCodexFiles();
      return files.find(f => f.sessionId === sessionId)?.path;
    }
    return undefined;
  }
}

export const store = new SessionStore();
