/**
 * Codex driver — two paths:
 *   (1) GOLDEN: shared app-server client (see appserver-client.ts). The SessionManager
 *       calls newConversation/resumeConversation + sendUserMessage (or turn/start) and
 *       subscribes to notifications, mapping them via mapAppServerNotification.
 *   (2) FALLBACK: `codex exec --skip-git-repo-check --json` — one-shot per turn.
 *
 * This module owns the FALLBACK path + the exec event mapping. The golden path is
 * orchestrated by SessionManager using the appServer singleton directly.
 */
import { spawn } from 'node:child_process';
import type { EffortLevel, StreamEvent } from '../types.js';

export interface CodexDriveOptions {
  sessionId?: string; // unused for exec (exec is stateless per turn); kept for symmetry
  cwd: string;
  model?: string;
  effort: EffortLevel;
  prompt: string;
}

/** Map our effort levels to Codex's valid model_reasoning_effort values.
 *  Codex accepts low/medium/high (minimal is invalid with image_gen/web_search tools). */
export function effortToCodex(e: EffortLevel): string {
  switch (e) {
    case 'low': return 'low';
    case 'medium': return 'medium';
    case 'high': return 'high';
    case 'xhigh': return 'high';
    case 'max': return 'high';
    default: return 'medium';
  }
}

/** Spawn `codex exec` for a single turn and yield normalized events. Unidirectional fallback. */
export async function* driveCodexExec(opts: CodexDriveOptions): AsyncGenerator<StreamEvent> {
  const args = ['exec', '--skip-git-repo-check', '--json'];
  if (opts.model && opts.model !== 'auto') args.push('-m', opts.model);
  args.push('-c', `model_reasoning_effort="${effortToCodex(opts.effort)}"`);
  args.push(opts.prompt);

  const child = spawn('codex', args, {
    cwd: opts.cwd || undefined,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env },
  });

  let buffer = '';
  let pendingResolve: (() => void) | null = null;
  const queue: StreamEvent[] = [];
  let done = false;

  const flushLine = (line: string) => {
    if (!line.trim()) return;
    let obj: any;
    try { obj = JSON.parse(line); } catch { return; }
    for (const ev of mapExecEvent(obj)) {
      queue.push(ev);
      if (pendingResolve) { const r = pendingResolve; pendingResolve = null; r(); }
    }
  };

  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    buffer += chunk;
    let idx: number;
    while ((idx = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, idx); buffer = buffer.slice(idx + 1); flushLine(line);
    }
  });
  child.stderr.on('data', () => {});
  child.on('close', () => {
    if (buffer.trim()) flushLine(buffer);
    done = true;
    if (pendingResolve) { const r = pendingResolve; pendingResolve = null; r(); }
  });

  while (true) {
    if (queue.length > 0) { yield queue.shift()!; continue; }
    if (done) break;
    await new Promise<void>(resolve => { pendingResolve = resolve; });
  }
}

/** Map a `codex exec --json` line to zero or more normalized events. */
export function mapExecEvent(obj: any): StreamEvent[] {
  const out: StreamEvent[] = [];
  switch (obj?.type) {
    case 'turn.started':
      out.push({ type: 'message_start', role: 'assistant' });
      break;
    case 'item.started':
    case 'item.completed': {
      const item = obj.item;
      if (!item) break;
      switch (item.type) {
        case 'agent_message':
          if (item.text) out.push({ type: 'text_delta', text: item.text });
          break;
        case 'reasoning':
          if (item.text) out.push({ type: 'reasoning_delta', text: item.text });
          break;
        case 'function_call':
        case 'tool_call':
          out.push({ type: 'tool_use_start', toolName: item.name ?? 'tool', toolUseId: item.call_id ?? item.id ?? '' });
          break;
        case 'function_call_output':
        case 'tool_call_output': {
          const content = typeof item.output === 'string' ? item.output : JSON.stringify(item.output ?? '');
          out.push({ type: 'tool_result', toolUseId: item.call_id ?? '', content });
          break;
        }
        default:
          break;
      }
      break;
    }
    case 'turn.completed':
      out.push({ type: 'message_end' });
      out.push({
        type: 'turn_end',
        usage: {
          inputTokens: obj.usage?.input_tokens,
          outputTokens: obj.usage?.output_tokens,
          reasoningTokens: obj.usage?.reasoning_output_tokens,
          cachedInputTokens: obj.usage?.cached_input_tokens,
        },
      });
      break;
    case 'turn.failed':
      out.push({ type: 'message_end' });
      out.push({ type: 'error', message: obj?.error?.message ?? obj?.error ?? 'Codex turn failed' });
      break;
    case 'error':
      out.push({ type: 'error', message: obj?.message ?? 'Codex error' });
      break;
    default:
      break;
  }
  return out;
}
