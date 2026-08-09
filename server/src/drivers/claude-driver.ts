/**
 * Claude Code driver — drives a Claude session headlessly and streams normalized events.
 *
 * Verified command (probed this session):
 *   claude -p --resume <id> --output-format stream-json --verbose \
 *          --model <m> --effort <e> --permission-mode <m> --input-format stream-json
 *
 * `--verbose` is REQUIRED with --output-format=stream-json under --print.
 * stream-json emits one JSON object per line. We map each to a normalized StreamEvent
 * and push it to the provided sink (an async iterator consumer).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import type { EffortLevel, PermissionMode, StreamEvent } from '../types.js';

export interface ClaudeDriveOptions {
  sessionId?: string;      // resume if set; otherwise fresh
  cwd: string;
  model: string;
  effort: EffortLevel;
  permissionMode: PermissionMode;
  prompt: string;
}

export interface DriverHandle {
  process: ChildProcess;
  /** Send the user's text. For Claude stream-json input, we send a JSON user-message envelope. */
  send: (text: string) => void;
  /** Stop the underlying process. */
  stop: () => void;
}

/** Spawn a claude -p stream-json session and yield normalized events. */
export async function* driveClaude(opts: ClaudeDriveOptions): AsyncGenerator<StreamEvent> {
  const args = [
    '-p',
    '--output-format', 'stream-json',
    '--input-format', 'stream-json',
    '--verbose',
    '--model', opts.model,
    '--effort', opts.effort,
    '--permission-mode', opts.permissionMode,
  ];
  if (opts.sessionId) args.push('--resume', opts.sessionId);
  if (opts.cwd) args.push('--add-dir', opts.cwd);

  const child = spawn('claude', args, {
    cwd: opts.cwd || undefined,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' },
  });

  // Kick off with the user prompt as a stream-json user message.
  const envelope = JSON.stringify({ type: 'user', message: { role: 'user', content: opts.prompt } }) + '\n';
  child.stdin.write(envelope);
  child.stdin.end();

  let buffer = '';
  let pendingResolve: (() => void) | null = null;
  const queue: StreamEvent[] = [];
  let done = false;

  const flushLine = (line: string) => {
    if (!line.trim()) return;
    let obj: any;
    try {
      obj = JSON.parse(line);
    } catch {
      return;
    }
    for (const ev of mapClaudeEvent(obj)) {
      queue.push(ev);
      if (pendingResolve) {
        const r = pendingResolve; pendingResolve = null; r();
      }
    }
  };

  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    buffer += chunk;
    let idx: number;
    while ((idx = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 1);
      flushLine(line);
    }
  });
  child.stderr.on('data', () => { /* keep stderr quiet; errors surface via stream events */ });
  child.on('close', () => {
    if (buffer.trim()) flushLine(buffer);
    done = true;
    if (pendingResolve) { const r = pendingResolve; pendingResolve = null; r(); }
  });

  while (true) {
    if (queue.length > 0) {
      yield queue.shift()!;
      continue;
    }
    if (done) break;
    await new Promise<void>(resolve => { pendingResolve = resolve; });
  }
}

/** Map a Claude stream-json event to zero or more normalized StreamEvents. */
export function mapClaudeEvent(obj: any): StreamEvent[] {
  const out: StreamEvent[] = [];
  const type = obj?.type;
  switch (type) {
    case 'system': {
      // {type:'system', subtype:'init', ...} — session initialized; model present.
      if (obj.model) out.push({ type: 'message_start', role: 'system', model: obj.model });
      break;
    }
    case 'assistant': {
      const model = obj.message?.model;
      out.push({ type: 'message_start', role: 'assistant', model });
      const content = obj.message?.content ?? [];
      for (const block of content) {
        if (block.type === 'text' && block.text) out.push({ type: 'text_delta', text: block.text });
        else if (block.type === 'thinking' && block.thinking) out.push({ type: 'reasoning_delta', text: block.thinking });
        else if (block.type === 'tool_use') out.push({ type: 'tool_use_start', toolName: block.name ?? 'tool', toolUseId: block.id ?? '' });
      }
      out.push({ type: 'message_end' });
      break;
    }
    case 'user': {
      // tool_result piggybacks on a user message in Claude's stream-json.
      const content = obj.message?.content ?? [];
      for (const block of content) {
        if (block.type === 'tool_result') {
          const text = typeof block.content === 'string'
            ? block.content
            : Array.isArray(block.content) ? block.content.map((c: any) => c?.text ?? '').join('\n') : '';
          out.push({ type: 'tool_result', toolUseId: block.tool_use_id ?? '', content: text, isError: !!block.is_error });
        }
      }
      break;
    }
    case 'result': {
      // Final result event: carries usage + the assistant's final text.
      out.push({
        type: 'turn_end',
        usage: {
          inputTokens: obj.usage?.input_tokens,
          outputTokens: obj.usage?.output_tokens,
          cachedInputTokens: obj.usage?.cache_read_input_tokens,
        },
      });
      break;
    }
    default:
      break;
  }
  return out;
}
