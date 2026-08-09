/**
 * Detect LIVE/running sessions on the host.
 *  - Claude: `claude agents --json` returns [{pid,id,cwd,kind,sessionId,name,status,state}] (verified)
 *  - Codex:  `codex app-server daemon status --json` (best-effort) — the app-server tracks active
 *            conversations; we fall back to mtime-recency on the rollout file if unavailable.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { AgentKind } from '../types.js';

const pexec = promisify(execFile);

export interface LiveSession {
  agent: AgentKind;
  sessionId: string;
  pid?: number;
  cwd?: string;
  name?: string;
  status?: string;
  state?: string;
}

/** List live Claude background/interactive sessions. */
export async function listLiveClaude(): Promise<LiveSession[]> {
  try {
    const { stdout } = await pexec('claude', ['agents', '--json'], { timeout: 15000, maxBuffer: 4 * 1024 * 1024 });
    const arr = JSON.parse(stdout || '[]');
    return (arr as any[])
      .filter(s => s && s.sessionId)
      .map(s => ({
        agent: 'claude' as const,
        sessionId: s.sessionId,
        pid: s.pid,
        cwd: s.cwd,
        name: s.name,
        status: s.status,
        state: s.state,
      }));
  } catch {
    return [];
  }
}

/** List live Codex conversations via the app-server daemon (best-effort). */
export async function listLiveCodex(): Promise<LiveSession[]> {
  try {
    const { stdout } = await pexec('codex', ['app-server', 'daemon', 'status', '--json'], { timeout: 15000, maxBuffer: 4 * 1024 * 1024 });
    const data = JSON.parse(stdout || '{}');
    // Shape varies by version; extract any conversation list we can find.
    const convos: any[] = data.conversations ?? data.sessions ?? data.conversation_summaries ?? [];
    return convos
      .filter(c => c && (c.id || c.conversation_id || c.thread_id))
      .map(c => ({
        agent: 'codex' as const,
        sessionId: c.id ?? c.conversation_id ?? c.thread_id,
        cwd: c.cwd ?? c.git_info?.cwd,
        name: c.title ?? c.thread_name,
        status: c.status ?? 'active',
      }));
  } catch {
    return [];
  }
}

export async function listAllLive(): Promise<LiveSession[]> {
  const [claude, codex] = await Promise.all([listLiveClaude(), listLiveCodex()]);
  return [...claude, ...codex];
}
