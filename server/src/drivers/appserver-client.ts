/**
 * Shared Codex app-server client — ONE persistent JSON-RPC connection (multiplexed)
 * per process, demuxed by conversation id. This is the golden path for Codex chat.
 *
 * Transport: stdio (we spawn `codex app-server --listen stdio://`). stdio is the
 * simplest, most robust transport on a host that already has codex installed — no
 * port management, no separate daemon lifecycle, no auth. (WS is an alternative
 * via `--listen ws://127.0.0.1:PORT`; we keep stdio to minimize moving parts.)
 *
 * Protocol (authoritative method set from friuns2 vendored JSON schema + codex
 * generate-ts bindings). Approvals arrive as ServerRequests with an id and MUST be
 * replied to or the turn hangs forever (codex-critic risk #1).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { normalizeFileChanges } from '../file-changes.js';

/** Canonical inbound notification from the app-server, already demuxed to a conversation. */
export interface AppServerEvent {
  conversationId: string;
  method: string;
  params: any;
}

type NotifHandler = (ev: AppServerEvent) => void;
type ApprovalHandler = (req: { id: string | number; method: string; params: any }) => void;
type PendingRequest = {
  resolve: (value: any) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

class AppServerClient {
  private proc: ChildProcess | null = null;
  private buffer = '';
  private nextId = 1;
  private pending = new Map<string | number, PendingRequest>();
  private notifHandlers = new Set<NotifHandler>();
  private approvalHandlers = new Set<ApprovalHandler>();
  private loadedThreads = new Set<string>();
  private initialized = false;
  private starting: Promise<void> | null = null;
  private lastStderr = '';

  get ready(): boolean {
    return this.initialized;
  }

  async ensure(): Promise<void> {
    if (this.initialized) return;
    if (this.starting) return this.starting;
    this.starting = this.start().finally(() => { this.starting = null; });
    return this.starting;
  }

  private async start(): Promise<void> {
    const proc = spawn('codex', ['app-server', '--stdio', '--enable', 'realtime_conversation'], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env },
    });
    this.proc = proc;
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (chunk: string) => this.onData(chunk));
    proc.stderr.setEncoding('utf8');
    proc.stderr.on('data', (chunk: string) => {
      this.lastStderr = (this.lastStderr + chunk).slice(-2000);
    });
    proc.on('error', (error) => this.onClosed(error));
    proc.on('close', (code) => this.onClosed(new Error(
      `app-server closed${code === null ? '' : ` with code ${code}`}${this.lastStderr ? `: ${this.lastStderr.trim()}` : ''}`,
    )));

    try {
      await this.requestNow('initialize', {
        clientInfo: { name: 'coding-webui', title: 'Coding WebUI', version: '1.0.0' },
        capabilities: { experimentalApi: true },
      });
      this.notifyNow('initialized');
      this.initialized = true;
    } catch (error) {
      try { proc.kill(); } catch { /* best effort */ }
      throw error;
    }
  }

  private onClosed(error: Error): void {
    if (!this.proc && !this.initialized && this.pending.size === 0) return;
    this.proc = null;
    this.initialized = false;
    this.loadedThreads.clear();
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
    const event: AppServerEvent = { conversationId: '', method: 'app-server/closed', params: { message: error.message } };
    for (const handler of this.notifHandlers) handler(event);
  }

  private onData(chunk: string): void {
    this.buffer += chunk;
    let idx: number;
    while ((idx = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, idx);
      this.buffer = this.buffer.slice(idx + 1);
      if (!line.trim()) continue;
      let msg: any;
      try { msg = JSON.parse(line); } catch { continue; }
      this.dispatch(msg);
    }
  }

  private dispatch(msg: any): void {
    // JSON-RPC response to one of our requests
    if ((msg.id !== undefined) && (msg.result !== undefined || msg.error !== undefined)) {
      const p = this.pending.get(msg.id);
      if (p) {
        this.pending.delete(msg.id);
        clearTimeout(p.timer);
        if (msg.error) p.reject(new Error(msg.error.message ?? JSON.stringify(msg.error)));
        else p.resolve(msg.result);
      }
      return;
    }
    // Notification or ServerRequest (both have a method, no id-for-OUR-response —
    // but ServerRequests DO have their own id we must echo back)
    const method: string = msg.method ?? '';
    const params = msg.params ?? {};

    if (method.endsWith('Request') || method.includes('Approval') || method.includes('requestApproval')) {
      // ServerRequest — needs a reply. Surface to approval handlers.
      for (const h of this.approvalHandlers) {
        h({ id: msg.id, method, params });
      }
      return;
    }

    // Notification — demux by conversation id and fan out.
    const conversationId: string =
      params.conversationId ?? params.conversation_id ?? params.threadId ?? params.thread_id ?? '';
    const ev: AppServerEvent = { conversationId, method, params };
    for (const h of this.notifHandlers) h(ev);
  }

  /** Send a ClientRequest and await the JSON-RPC result. */
  async request(method: string, params: any = {}): Promise<any> {
    await this.ensure();
    return this.requestNow(method, params);
  }

  private requestNow(method: string, params: any = {}): Promise<any> {
    return new Promise((resolve, reject) => {
      const proc = this.proc;
      const stdin = proc?.stdin;
      if (!proc || !stdin || !stdin.writable) {
        reject(new Error('app-server not writable'));
        return;
      }
      const id = this.nextId++;
      const timer = setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`app-server request timed out: ${method}`));
        }
      }, 60000);
      this.pending.set(id, { resolve, reject, timer });
      const payload = JSON.stringify({ id, method, params }) + '\n';
      stdin.write(payload);
    });
  }

  private notifyNow(method: string, params?: any): void {
    const stdin = this.proc?.stdin;
    if (!stdin?.writable) throw new Error('app-server not writable');
    stdin.write(JSON.stringify(params === undefined ? { method } : { method, params }) + '\n');
  }

  async resumeThread(threadId: string, cwd?: string): Promise<void> {
    if (this.loadedThreads.has(threadId)) return;
    await this.request('thread/resume', {
      threadId,
      excludeTurns: true,
      ...(cwd && cwd !== '—' ? { cwd } : {}),
    });
    this.loadedThreads.add(threadId);
  }

  async createThread(cwd?: string): Promise<string> {
    return this.startThread(cwd, false);
  }

  async createDictationThread(cwd?: string): Promise<string> {
    return this.startThread(cwd, true);
  }

  private async startThread(cwd: string | undefined, ephemeral: boolean): Promise<string> {
    const result = await this.request('thread/start', {
      ephemeral,
      ...(cwd ? { cwd } : {}),
    });
    const threadId = String(result?.thread?.id ?? '');
    if (!threadId) throw new Error('Codex did not create a thread');
    this.loadedThreads.add(threadId);
    return threadId;
  }

  async startDictation(threadId: string, sdp: string, cwd?: string): Promise<void> {
    await this.resumeThread(threadId, cwd);
    await this.request('thread/realtime/start', {
      threadId,
      outputModality: 'audio',
      version: 'v3',
      includeStartupContext: false,
      clientManagedHandoffs: true,
      flushTranscriptTailOnSessionEnd: false,
      prompt: 'This session is dictation only. Transcribe the user accurately. Do not answer, delegate, act, call tools, or speak.',
      transport: { type: 'webrtc', sdp },
    });
  }

  async stopDictation(threadId: string): Promise<void> {
    await this.request('thread/realtime/stop', { threadId });
  }

  async releaseThread(threadId: string): Promise<void> {
    try {
      await this.request('thread/unsubscribe', { threadId });
    } finally {
      this.loadedThreads.delete(threadId);
    }
  }

  /** Reply to a ServerRequest (approval) with the given result. */
  respondToServerRequest(id: string | number, result: any): void {
    const proc = this.proc;
    const stdin = proc?.stdin;
    if (!proc || !stdin || !stdin.writable) return;
    const payload = JSON.stringify({ id, result }) + '\n';
    stdin.write(payload);
  }

  onNotification(h: NotifHandler): () => void {
    this.notifHandlers.add(h);
    return () => this.notifHandlers.delete(h);
  }
  onApproval(h: ApprovalHandler): () => void {
    this.approvalHandlers.add(h);
    return () => this.approvalHandlers.delete(h);
  }

  async dispose(): Promise<void> {
    if (this.proc) {
      try { this.proc.kill(); } catch { /* */ }
      this.proc = null;
    }
    this.initialized = false;
    this.loadedThreads.clear();
  }
}

export const appServer = new AppServerClient();

/** Map an app-server notification to a normalized StreamEvent (correct, authoritative method names). */
export function mapAppServerNotification(method: string, params: any): import('../types.js').StreamEvent[] {
  const out: import('../types.js').StreamEvent[] = [];
  const item = params?.item;
  switch (method) {
    case 'turn/startedNotification':
    case 'Turn/startedNotification':
    case 'turn/started':
      out.push({ type: 'message_start', role: 'assistant' });
      break;
    case 'item/startedNotification':
    case 'Item/startedNotification':
      // an item began; role unclear until completed
      break;
    case 'item/agentMessage/deltaNotification':
    case 'Item/agentMessage/deltaNotification':
      if (params?.delta) out.push({ type: 'text_delta', text: params.delta });
      break;
    case 'item/reasoning/summaryTextDeltaNotification':
    case 'item/reasoning/textDeltaNotification':
      if (params?.delta) out.push({ type: 'reasoning_delta', text: params.delta });
      break;
    case 'item/completedNotification':
    case 'Item/completedNotification':
    case 'item/completed': {
      if (!item) break;
      switch (item.type) {
        case 'commandExecution':
          out.push({ type: 'tool_use_start', toolName: 'command', toolUseId: item.id ?? '', input: item.command ?? item.commands });
          if (item.aggregatedOutput) out.push({ type: 'tool_result', toolUseId: item.id ?? '', content: item.aggregatedOutput, isError: item.status === 'failed' });
          break;
        case 'fileChange': {
          const changes = normalizeFileChanges(item.changes);
          if (changes.length) out.push({ type: 'file_change', changes, status: item.status ?? 'completed' });
          break;
        }
        case 'webSearch':
          out.push({ type: 'tool_use_start', toolName: 'web', toolUseId: item.id ?? '', input: item.action ?? { query: item.query } });
          break;
        case 'imageView':
          out.push({ type: 'tool_use_start', toolName: 'image', toolUseId: item.id ?? '', input: { path: item.path } });
          break;
        case 'mcpToolCall':
        case 'dynamicToolCall': {
          const toolName = item.tool ?? 'tool';
          out.push({ type: 'tool_use_start', toolName, toolUseId: item.id ?? '', input: item.arguments ?? item.input });
          const content = item.result ?? item.contentItems ?? item.error;
          if (content) out.push({ type: 'tool_result', toolUseId: item.id ?? '', content: typeof content === 'string' ? content : JSON.stringify(content), isError: !!item.error });
          break;
        }
        default:
          break;
      }
      break;
    }
    case 'turn/completedNotification':
    case 'Turn/completedNotification':
    case 'turn/completed':
      out.push({ type: 'message_end' });
      out.push({ type: 'turn_end' });
      break;
    case 'error':
      out.push({ type: 'error', message: params?.message ?? params?.error?.message ?? 'Codex app-server error' });
      break;
    case 'app-server/closed':
      out.push({ type: 'error', message: params?.message ?? 'Codex app-server closed' });
      break;
    default:
      break;
  }
  return out;
}
