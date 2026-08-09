/**
 * Parse a Claude Code transcript JSONL into normalized messages + summary.
 * Source: ~/.claude/projects/<encoded-cwd>/<sessionId>.jsonl
 *
 * Record types observed (probed): mode, permission-mode, user, assistant,
 * ai-title, attachment, file-history-snapshot, last-prompt.
 * message.content[] union: {type:'text'} | {type:'tool_use',name,input}
 *                        | {type:'tool_result',tool_use_id,content,is_error}.
 */
import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { homedir } from 'node:os';
import type { ChatMessage, MessagePart, MessageRole, SessionSummary } from '../types.js';
import { hasPriorityMarker } from './priority.js';

const CLAUDE_PROJECTS = join(homedir(), '.claude', 'projects');

/** Encode a cwd the way Claude does: slashes -> dashes (leading dash preserved). */
export function encodeCwd(cwd: string): string {
  return cwd.replace(/\//g, '-');
}

/** Best-effort decode of the encoded project dir name back to a cwd. */
export function decodeCwd(dir: string): string {
  // Claude encodes absolute paths as -home-user-... (leading slash becomes leading dash).
  return dir.replace(/-/g, '/');
}

interface ClaudeRecord {
  type: string;
  sessionId?: string;
  aiTitle?: string;
  parentUuid?: string | null;
  uuid?: string;
  message?: {
    role?: MessageRole;
    model?: string;
    content?: any;
  };
  timestamp?: string;
  cwd?: string;
}

function contentToParts(content: any): MessagePart[] {
  if (typeof content === 'string') {
    return content.trim() ? [{ kind: 'text', text: content }] : [];
  }
  if (!Array.isArray(content)) return [];
  const parts: MessagePart[] = [];
  for (const block of content) {
    if (!block || typeof block !== 'object') continue;
    switch (block.type) {
      case 'text':
        if (block.text) parts.push({ kind: 'text', text: block.text });
        break;
      case 'tool_use':
        parts.push({ kind: 'tool_use', toolName: block.name ?? 'tool', input: block.input });
        break;
      case 'tool_result':
        parts.push({
          kind: 'tool_result',
          toolUseId: block.tool_use_id,
          content: typeof block.content === 'string'
            ? block.content
            : Array.isArray(block.content)
              ? block.content.map((c: any) => c?.text ?? '').join('\n')
              : JSON.stringify(block.content ?? ''),
          isError: !!block.is_error,
        });
        break;
      case 'thinking':
        if (block.thinking) parts.push({ kind: 'reasoning', text: block.thinking });
        break;
      default:
        break;
    }
  }
  return parts;
}

/** Parse raw JSONL text into normalized messages. */
export function parseClaudeJsonl(jsonl: string, uid: string): { messages: ChatMessage[]; title?: string; model?: string } {
  const lines = jsonl.split('\n').filter(Boolean);
  let title: string | undefined;
  let lastModel: string | undefined;
  const messages: ChatMessage[] = [];
  let seq = 0;
  for (const line of lines) {
    let rec: ClaudeRecord;
    try {
      rec = JSON.parse(line);
    } catch {
      continue;
    }
    if (rec.type === 'ai-title' && rec.aiTitle) {
      title = rec.aiTitle;
      continue;
    }
    if (rec.type !== 'user' && rec.type !== 'assistant') continue;
    const role = rec.message?.role ?? (rec.type === 'assistant' ? 'assistant' : 'user');
    const parts = contentToParts(rec.message?.content);
    if (parts.length === 0) continue;
    // Drop pure-meta user turns (e.g. command messages, tool results already shown via assistant tool_use)
    if (rec.message?.model) lastModel = rec.message.model;
    messages.push({
      id: `${uid}:msg:${seq++}`,
      uid,
      role,
      parts,
      model: role === 'assistant' ? rec.message?.model : undefined,
      ts: rec.timestamp ?? new Date(0).toISOString(),
    });
  }
  return { messages, title, model: lastModel };
}

export interface ClaudeFileSummary {
  sessionId: string;
  path: string;
  mtimeMs: number;
  size: number;
}

/** Enumerate all Claude session files across all project dirs, newest first. */
export async function listClaudeFiles(): Promise<ClaudeFileSummary[]> {
  let projectDirs: string[];
  try {
    projectDirs = await readdir(CLAUDE_PROJECTS, { withFileTypes: true })
      .then(es => es.filter(e => e.isDirectory()).map(e => join(CLAUDE_PROJECTS, e.name)));
  } catch {
    return [];
  }
  const out: ClaudeFileSummary[] = [];
  await Promise.all(projectDirs.map(async (dir) => {
    let files: string[];
    try {
      files = await readdir(dir);
    } catch {
      return;
    }
    await Promise.all(files.filter(f => f.endsWith('.jsonl')).map(async (f) => {
      const path = join(dir, f);
      try {
        const st = await stat(path);
        out.push({ sessionId: f.replace(/\.jsonl$/, ''), path, mtimeMs: st.mtimeMs, size: st.size });
      } catch { /* skip */ }
    }));
  }));
  out.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return out;
}

/** Build a SessionSummary for a Claude file (lightweight: stat + first-pass title without full parse). */
export async function claudeFileToSummary(file: ClaudeFileSummary, live?: SessionSummary['live']): Promise<SessionSummary> {
  const cwd = decodeCwd(file.path.split('/').slice(-2, -1)[0]);
  // Cheap title + count: read file once, scan for ai-title and count user/assistant.
  let raw = '';
  try {
    raw = await readFile(file.path, 'utf8');
  } catch {
    raw = '';
  }
  const { title, messages } = parseClaudeJsonl(raw, '');
  const sessionId = file.sessionId;
  return {
    uid: `claude:${sessionId}`,
    agent: 'claude',
    sessionId,
    title: title ?? (messages[0]?.parts.find(p => p.kind === 'text') as any)?.text?.slice(0, 60) ?? 'Untitled',
    cwd,
    updatedAt: new Date(file.mtimeMs).toISOString(),
    liveness: live ? 'live' : 'history',
    live,
    messageCount: messages.length,
    priority: hasPriorityMarker(raw),
  };
}
