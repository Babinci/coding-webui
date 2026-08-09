/**
 * Parse a Codex session rollout JSONL into normalized messages + summary.
 * Source: ~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl
 *
 * Record types observed (probed): session_meta, response_item, event_msg, turn_context, compacted.
 * response_item.payload kinds: message(role user|assistant|developer|system, content[{type,text}]),
 *   function_call(name,arguments), function_call_output(call_id,output),
 *   reasoning(summary[]), custom_tool_call, tool_search_call.
 */
import { access, readdir, readFile, stat } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import type { ChatMessage, MessagePart, MessageRole, SessionSummary } from '../types.js';
import { normalizeFileChanges } from '../file-changes.js';
import { hasPriorityMarker } from './priority.js';

const CODEX_SESSIONS = join(homedir(), '.codex', 'sessions');
const CODEX_INDEX = join(homedir(), '.codex', 'session_index.jsonl');
const CODEX_GLOBAL_STATE = join(homedir(), '.codex', '.codex-global-state.json');
const THREAD_LABEL_COLOR_PATTERN = /^#[0-9a-f]{6}$/i;
const ACTIVE_TURN_STALE_MS = 15 * 60_000;
const projectRootCache = new Map<string, Promise<string>>();

interface CodexRecord {
  timestamp?: string;
  type: string; // session_meta | response_item | event_msg | turn_context | compacted
  payload?: any;
}

interface IndexEntry {
  id: string;
  thread_name?: string;
  updated_at?: string;
}

function textFromContent(content: any): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((c: any) => (c?.type === 'input_text' || c?.type === 'output_text' || c?.type === 'text' ? c.text : ''))
    .join('\n');
}

function parseToolInput(payload: any): unknown {
  const raw = payload?.input ?? payload?.arguments;
  if (typeof raw !== 'string') return raw;
  try { return JSON.parse(raw); } catch { return raw; }
}

function decodeJsString(literal: string): string {
  if (literal.startsWith('"')) {
    try { return JSON.parse(literal); } catch { return literal.slice(1, -1); }
  }
  return literal.slice(1, -1)
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\r')
    .replace(/\\t/g, '\t')
    .replace(/\\([\\'`])/g, '$1');
}

/** Extract literal exec_command cmd fields without evaluating stored JavaScript. */
export function extractExecCommands(source: string): string[] {
  const commands: string[] = [];
  const pattern = /\bcmd\s*:\s*("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)/g;
  for (const match of source.matchAll(pattern)) {
    commands.push(decodeJsString(match[1]).trim());
    if (commands.length === 8) break;
  }
  return commands.filter(Boolean);
}

function codexActivity(payload: any): MessagePart | null {
  if (payload?.type !== 'function_call' && payload?.type !== 'custom_tool_call') return null;
  const name = String(payload.name ?? '');
  const input = parseToolInput(payload);
  if (name === 'wait') return null;
  if (name === 'exec_command' && input && typeof input === 'object' && 'cmd' in input) {
    return { kind: 'tool_use', toolName: 'command', input: { commands: [String((input as any).cmd)] } };
  }
  if (name !== 'exec' || typeof input !== 'string') return null;
  if (input.includes('tools.web__run')) return { kind: 'tool_use', toolName: 'web', input: {} };
  if (input.includes('tools.exec_command')) {
    const commands = extractExecCommands(input);
    return { kind: 'tool_use', toolName: 'command', input: { commands } };
  }
  if (input.includes('tools.apply_patch')) return { kind: 'tool_use', toolName: 'edit', input: {} };
  if (input.includes('tools.view_image')) return { kind: 'tool_use', toolName: 'image', input: {} };
  return null;
}

function visibleUserText(text: unknown): string {
  if (typeof text !== 'string') return '';
  const trimmed = text.trim();
  if (/^<(?:codex_internal_context|environment_context|permissions|app-context)\b/.test(trimmed)) return '';
  return trimmed;
}

function visibleAssistantText(text: unknown): string {
  return String(text ?? '')
    .replace(/^\s*::(?:git-(?:stage|commit|create-branch|push|create-pr)|created-thread)\{[^\n]*\}\s*$/gm, '')
    .trim();
}

/** Group nested worker repositories under the outermost repository ancestor. */
export function resolveCodexProjectRoot(cwd: string): Promise<string> {
  const cached = projectRootCache.get(cwd);
  if (cached) return cached;
  const pending = (async () => {
    if (!cwd || cwd === '—') return cwd;
    let current = resolve(cwd);
    let outermost: string | undefined;
    for (;;) {
      try { await access(join(current, '.git')); outermost = current; } catch { /* not a repo root */ }
      const parent = dirname(current);
      if (parent === current) break;
      current = parent;
    }
    return outermost ?? cwd;
  })();
  projectRootCache.set(cwd, pending);
  return pending;
}

export function parseCodexJsonl(jsonl: string, uid: string): { messages: ChatMessage[]; cwd?: string; model?: string; sessionId?: string; activeTurn: boolean } {
  const records: CodexRecord[] = [];
  for (const line of jsonl.split('\n').filter(Boolean)) {
    try { records.push(JSON.parse(line)); } catch { /* skip malformed records */ }
  }
  const hasUserEvents = records.some(rec => rec.type === 'event_msg' && rec.payload?.type === 'user_message');
  const hasAssistantEvents = records.some(rec => rec.type === 'event_msg' && rec.payload?.type === 'agent_message');
  const structuredChangeTurns = new Set(records
    .filter(rec => rec.type === 'event_msg' && rec.payload?.type === 'patch_apply_end' && normalizeFileChanges(rec.payload?.changes).length)
    .map(rec => String(rec.payload?.turn_id ?? ''))
    .filter(Boolean));
  const messages: ChatMessage[] = [];
  let seq = 0;
  let cwd: string | undefined;
  let model: string | undefined;
  let sessionId: string | undefined;
  let currentTurnId: string | undefined;
  const turns = new Map<string, {
    status: 'active' | 'completed' | 'interrupted';
    startedAt?: number;
    durationMs?: number;
    hasFinal: boolean;
  }>();
  const turnIdOf = (payload: any) => payload?.internal_chat_message_metadata_passthrough?.turn_id ?? currentTurnId;
  const push = (role: MessageRole, parts: MessagePart[], timestamp?: string, turnId?: string, turnPhase?: ChatMessage['turnPhase']) => messages.push({
    id: `${uid}:msg:${seq++}`, uid, role, parts, ts: timestamp ?? new Date(0).toISOString(),
    ...(turnId ? { turnId } : {}),
    ...(turnPhase ? { turnPhase } : {}),
  });
  for (const rec of records) {
    if (rec.type === 'session_meta') {
      if (rec.payload?.cwd) cwd = rec.payload.cwd;
      if (rec.payload?.id) sessionId = rec.payload.id;
    }
    if (rec.type === 'turn_context' && rec.payload?.model) model = rec.payload.model;
    if (rec.type === 'event_msg' && rec.payload?.type === 'task_started' && rec.payload?.model) {
      model = rec.payload.model;
    }
    if (rec.type === 'event_msg' && rec.payload?.type === 'task_started') {
      currentTurnId = String(rec.payload.turn_id ?? `legacy-turn-${seq}`);
      const startedAt = Number(rec.payload.started_at) * 1000;
      turns.set(currentTurnId, {
        status: 'active',
        startedAt: Number.isFinite(startedAt) ? startedAt : undefined,
        hasFinal: false,
      });
      continue;
    }
    if (rec.type === 'event_msg' && (rec.payload?.type === 'task_complete' || rec.payload?.type === 'turn_aborted')) {
      const turnId = String(rec.payload.turn_id ?? currentTurnId ?? '');
      const turn = turns.get(turnId);
      if (turn) {
        const durationMs = Number(rec.payload.duration_ms);
        turn.durationMs = Number.isFinite(durationMs) && durationMs >= 0 ? durationMs : undefined;
        turn.status = rec.payload.type === 'turn_aborted' || !turn.hasFinal ? 'interrupted' : 'completed';
      }
      if (currentTurnId === turnId) currentTurnId = undefined;
      continue;
    }
    if (rec.type === 'event_msg' && rec.payload?.type === 'user_message') {
      const text = visibleUserText(rec.payload.message);
      if (text) push('user', [{ kind: 'text', text }], rec.timestamp, currentTurnId);
      continue;
    }
    if (rec.type === 'event_msg' && rec.payload?.type === 'agent_message') {
      const text = visibleAssistantText(rec.payload.message);
      if (!text) continue;
      const turnId = turnIdOf(rec.payload);
      const phase = rec.payload.phase === 'final_answer' ? 'final_answer' : rec.payload.phase === 'commentary' ? 'commentary' : undefined;
      if (turnId && phase === 'final_answer') {
        const turn = turns.get(turnId);
        if (turn) turn.hasFinal = true;
      }
      push('assistant', [{ kind: 'text', text }], rec.timestamp, turnId, phase);
      continue;
    }
    if (rec.type === 'event_msg' && rec.payload?.type === 'patch_apply_end') {
      const changes = normalizeFileChanges(rec.payload.changes);
      if (changes.length) {
        const status = rec.payload.success === false || rec.payload.status === 'failed' ? 'failed' : 'completed';
        push('assistant', [{ kind: 'file_change', changes, status }], rec.timestamp, turnIdOf(rec.payload));
      }
      continue;
    }
    if (rec.type !== 'response_item') continue;
    const activity = codexActivity(rec.payload);
    if (activity) {
      const turnId = turnIdOf(rec.payload);
      const supersededEdit = activity.kind === 'tool_use' && activity.toolName === 'edit'
        && !!turnId && structuredChangeTurns.has(turnId);
      if (!supersededEdit) push('assistant', [activity], rec.timestamp, turnId);
      continue;
    }
    if (rec.payload?.type === 'reasoning') {
      const text = Array.isArray(rec.payload.summary)
        ? rec.payload.summary.map((summary: any) => summary?.text ?? '').join('\n').trim()
        : String(rec.payload.summary ?? '').trim();
      if (text) push('assistant', [{ kind: 'reasoning', text }], rec.timestamp, turnIdOf(rec.payload));
      continue;
    }
    if (rec.payload?.type !== 'message') continue;
    const role = rec.payload.role;
    if (role !== 'user' && role !== 'assistant') continue;
    if ((role === 'user' && hasUserEvents) || (role === 'assistant' && hasAssistantEvents)) continue;
    const text = role === 'user' ? visibleUserText(textFromContent(rec.payload.content)) : visibleAssistantText(textFromContent(rec.payload.content));
    const phase = rec.payload.phase === 'final_answer' ? 'final_answer' : rec.payload.phase === 'commentary' ? 'commentary' : undefined;
    if (text) push(role, [{ kind: 'text', text }], rec.timestamp, turnIdOf(rec.payload), phase);
  }
  for (const message of messages) {
    if (!message.turnId) continue;
    const turn = turns.get(message.turnId);
    if (!turn) continue;
    message.turnStatus = turn.status;
    message.turnStartedAt = turn.startedAt;
    message.turnDurationMs = turn.durationMs;
  }
  return { messages, cwd, model, sessionId, activeTurn: !!currentTurnId && turns.get(currentTurnId)?.status === 'active' };
}

/** First real user text, skipping codex's leading <environment_context>/AGENTS.md noise. */
export function codexFirstUserText(messages: ChatMessage[]): string {
  for (const m of messages) {
    if (m.role !== 'user') continue;
    const text = m.parts.find(p => p.kind === 'text');
    if (!text || text.kind !== 'text') continue;
    const t = text.text.trim();
    if (!t) continue;
    if (t.startsWith('<environment_context>')) continue;
    if (t.startsWith('#') || t.startsWith('<INSTRUCTIONS>') || t.startsWith('<permissions')) continue;
    return t;
  }
  return '';
}

export interface CodexFileSummary {
  sessionId: string;
  path: string;
  mtimeMs: number;
  size: number;
}

/** Read session_index.jsonl for id -> title mapping. */
export async function readCodexIndex(): Promise<Map<string, IndexEntry>> {
  const map = new Map<string, IndexEntry>();
  let raw: string;
  try {
    raw = await readFile(CODEX_INDEX, 'utf8');
  } catch {
    return map;
  }
  for (const line of raw.split('\n').filter(Boolean)) {
    try {
      const e = JSON.parse(line) as IndexEntry;
      if (e.id) map.set(e.id, e);
    } catch { /* skip */ }
  }
  return map;
}

export interface CodexSidebarState {
  pinnedThreadIds: Set<string>;
  threadLabelColors: Map<string, string>;
}

export function parseCodexSidebarState(raw: string): CodexSidebarState {
  const empty = (): CodexSidebarState => ({
    pinnedThreadIds: new Set(),
    threadLabelColors: new Map(),
  });
  try {
    const state = JSON.parse(raw) as Record<string, unknown>;
    const ids = state['pinned-thread-ids'];
    const pinnedThreadIds = new Set(
      Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : [],
    );
    const threadLabelColors = new Map<string, string>();
    const metadata = state['sidebar-thread-metadata'];
    if (metadata && typeof metadata === 'object' && !Array.isArray(metadata)) {
      for (const [threadId, value] of Object.entries(metadata)) {
        if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
        const color = (value as Record<string, unknown>).labelColor;
        if (typeof color === 'string' && THREAD_LABEL_COLOR_PATTERN.test(color)) {
          threadLabelColors.set(threadId, color.toLowerCase());
        }
      }
    }
    return { pinnedThreadIds, threadLabelColors };
  } catch {
    return empty();
  }
}

export function parseCodexPinnedThreadIds(raw: string): Set<string> {
  return parseCodexSidebarState(raw).pinnedThreadIds;
}

export async function readCodexSidebarState(): Promise<CodexSidebarState> {
  try {
    return parseCodexSidebarState(await readFile(CODEX_GLOBAL_STATE, 'utf8'));
  } catch {
    return { pinnedThreadIds: new Set(), threadLabelColors: new Map() };
  }
}

export async function readCodexPinnedThreadIds(): Promise<Set<string>> {
  return (await readCodexSidebarState()).pinnedThreadIds;
}

async function walkSessions(dir: string, acc: CodexFileSummary[]): Promise<void> {
  let entries: import('node:fs').Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const full = join(dir, e.name);
    if (e.isDirectory()) {
      await walkSessions(full, acc);
    } else if (e.name.endsWith('.jsonl') && e.name.startsWith('rollout-')) {
      // Filename: rollout-<ISO-time>-<uuid36>.jsonl — extract the trailing 36-char UUID.
      const m = e.name.match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i);
      const sessionId = m ? m[1] : e.name.replace(/^rollout-/, '').replace(/\.jsonl$/, '');
      try {
        const st = await stat(full);
        acc.push({ sessionId, path: full, mtimeMs: st.mtimeMs, size: st.size });
      } catch { /* skip */ }
    }
  }
}

export async function listCodexFiles(): Promise<CodexFileSummary[]> {
  const acc: CodexFileSummary[] = [];
  await walkSessions(CODEX_SESSIONS, acc);
  acc.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return acc;
}

export async function codexFileToSummary(
  file: CodexFileSummary,
  index: Map<string, IndexEntry>,
  live?: SessionSummary['live'],
): Promise<SessionSummary> {
  let raw = '';
  try {
    raw = await readFile(file.path, 'utf8');
  } catch {
    raw = '';
  }
  // session_meta.id is authoritative; fall back to the filename-derived id.
  const parsed = parseCodexJsonl(raw, `codex:${file.sessionId}`);
  const realId = parsed.sessionId ?? file.sessionId;
  const uid = `codex:${realId}`;
  const entry = index.get(realId);
  const firstUser = codexFirstUserText(parsed.messages);
  const projectRoot = await resolveCodexProjectRoot(parsed.cwd ?? '—');
  const inferredLive = parsed.activeTurn && Date.now() - file.mtimeMs < ACTIVE_TURN_STALE_MS;
  return {
    uid,
    agent: 'codex',
    sessionId: realId,
    title: entry?.thread_name
      ?? (firstUser ? firstUser.slice(0, 70) : 'Codex session'),
    cwd: parsed.cwd ?? '—',
    projectRoot,
    updatedAt: entry?.updated_at ?? new Date(file.mtimeMs).toISOString(),
    liveness: live || inferredLive ? 'live' : 'history',
    live: live ?? (inferredLive ? { status: 'active' } : undefined),
    messageCount: parsed.messages.length,
    priority: hasPriorityMarker(raw),
  };
}
