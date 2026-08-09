/**
 * Claude driver adapter — implements DriverAdapter over the verified
 * `claude -p --resume stream-json` path. One subprocess per turn (reusing the
 * same session id across turns for continuity). Settings applied as flags.
 */
import { spawn } from 'node:child_process';
import type { StreamEvent, SessionSettings } from '../types.js';
import type { DriverAdapter, MediaAttachment } from './types.js';
import { mapClaudeEvent } from './claude-driver.js';

export class ClaudeAdapter implements DriverAdapter {
  readonly uid: string;
  private cwd: string;
  private settings: SessionSettings;
  private current: { proc: any; killed: boolean } | null = null;
  /** The real Claude session id, once we learn it from the init event or uid. */
  private sessionId: string | null;

  constructor(uid: string, cwd: string, settings: SessionSettings) {
    this.uid = uid;
    this.cwd = cwd;
    this.settings = settings;
    // A uid like "claude:<uuid>" is an existing session to resume.
    // "claude:new:..." or unknown -> fresh session (no --resume on first turn).
    const parts = uid.split(':');
    const candidate = parts[1] ?? '';
    this.sessionId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(candidate) ? candidate : null;
  }

  updateSettings(settings: SessionSettings): void {
    this.settings = settings;
  }

  async send(text: string, onEvent: (e: StreamEvent) => void, attachments: MediaAttachment[] = []): Promise<void> {
    if (this.current) await this.interrupt();

    const args = [
      '-p',
      '--output-format', 'stream-json',
      '--input-format', 'stream-json',
      '--verbose',
      '--model', this.settings.model,
      '--effort', this.settings.effort,
      '--permission-mode', this.settings.mode,
    ];
    if (this.sessionId) args.push('--resume', this.sessionId);
    if (this.cwd) args.push('--add-dir', this.cwd);

    const proc = spawn('claude', args, {
      cwd: this.cwd || undefined,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' },
    });
    const state = { proc, killed: false };
    this.current = state;

    // send the user message envelope
    const content = attachments.length
      ? `${text}\n\nAttached files:\n${attachments.map(file => `- ${file.path}`).join('\n')}`
      : text;
    const envelope = JSON.stringify({ type: 'user', message: { role: 'user', content } }) + '\n';
    try { proc.stdin.write(envelope); proc.stdin.end(); } catch { /* */ }

    let buffer = '';
    let gotAny = false;
    return new Promise<void>((resolve) => {
      const flushLine = (line: string) => {
        if (!line.trim()) return;
        let obj: any;
        try { obj = JSON.parse(line); } catch { return; }
        gotAny = true;
        // capture the real session id from the init event for fresh sessions
        if (!this.sessionId && obj?.type === 'system' && obj?.session_id) {
          this.sessionId = obj.session_id;
        }
        for (const ev of mapClaudeEvent(obj)) onEvent(ev);
      };
      proc.stdout.setEncoding('utf8');
      proc.stdout.on('data', (chunk: string) => {
        buffer += chunk;
        let idx: number;
        while ((idx = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, idx); buffer = buffer.slice(idx + 1); flushLine(line);
        }
      });
      proc.stderr.on('data', (b: Buffer) => {
        const s = b.toString();
        // surface fatal stderr as an error event (e.g. bad model, auth)
        if (/error|not found|invalid|unauthorized/i.test(s) && s.trim()) {
          onEvent({ type: 'error', message: s.trim().split('\n').slice(-1)[0].slice(0, 200) });
        }
      });
      proc.on('close', () => {
        if (buffer.trim()) flushLine(buffer);
        if (!gotAny) onEvent({ type: 'error', message: 'claude produced no output (check auth/model in server logs)' });
        // ensure terminal events if the stream ended without them
        onEvent({ type: 'message_end' });
        onEvent({ type: 'turn_end' });
        if (this.current === state) this.current = null;
        resolve();
      });
    });
  }

  async interrupt(): Promise<void> {
    if (this.current && !this.current.killed) {
      this.current.killed = true;
      try { this.current.proc.kill('SIGTERM'); } catch { /* */ }
    }
    this.current = null;
  }

  async resolveApproval(): Promise<void> {
    // Claude headless stream-json does not surface interactive approval ids; modes handle it.
    // (No-op; permissions governed by --permission-mode.)
  }

  async dispose(): Promise<void> {
    await this.interrupt();
  }
}
