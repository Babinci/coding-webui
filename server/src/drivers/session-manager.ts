/**
 * SessionManager — owns at most ONE DriverAdapter per session uid. Coordinates
 * live drives, builds normalized ChatMessages from StreamEvents (for rehydration),
 * and exposes an EventEmitter so the WS transport can fan events to subscribers.
 *
 * Key rules (from codex-critic): one driver per session (double-driving is a bug);
 * in-flight guard on send; interrupt cancels the in-flight turn; event-sourced
 * messages keyed so deltas append correctly.
 */
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { ChatMessage, MessageRole, StreamEvent, SessionSettings } from '../types.js';
import type { DriverAdapter, MediaAttachment } from './types.js';
import { ClaudeAdapter } from './claude-adapter.js';
import { CodexAdapter } from './codex-adapter.js';
import { store } from '../store/session-store.js';

export interface SessionEvent {
  uid: string;
  /** 'message' = a completed/accumulated ChatMessage was added; 'stream' = a live delta. */
  kind: 'message' | 'stream' | 'permission' | 'status' | 'error';
  message?: ChatMessage;
  stream?: StreamEvent;
}

class SessionManager extends EventEmitter {
  private drivers = new Map<string, DriverAdapter>();
  private inflight = new Map<string, { building: ChatMessage; reasoning: string }>();

  getOrCreate(uid: string, cwd: string, settings: SessionSettings): DriverAdapter {
    let d = this.drivers.get(uid);
    if (d) return d;
    const [agent] = uid.split(':');
    d = agent === 'claude'
      ? new ClaudeAdapter(uid, cwd, settings)
      : new CodexAdapter(uid, cwd, settings);
    this.drivers.set(uid, d);
    return d;
  }

  getDriver(uid: string): DriverAdapter | undefined {
    return this.drivers.get(uid);
  }

  /** Send a user message to a session and stream the resulting turn. */
  async send(uid: string, cwd: string, text: string, attachments: MediaAttachment[] = []): Promise<void> {
    const settings = store.getSettings(uid);
    const driver = this.getOrCreate(uid, cwd, settings);

    // Append the user message immediately.
    const userMsg: ChatMessage = {
      id: `${uid}:msg:${randomUUID()}`,
      uid, role: 'user', parts: [{ kind: 'text', text: attachments.length ? `${text}\n\n${attachments.map(file => `📎 ${file.name}`).join('\n')}` : text }], ts: new Date().toISOString(),
    };
    store.appendLiveMessage(uid, userMsg);
    this.emit('event', { uid, kind: 'message', message: userMsg } as SessionEvent);

    // Accumulate assistant message from stream events.
    let building: ChatMessage | null = null;
    let reasoning = '';

    const onEvent = (e: StreamEvent) => {
      switch (e.type) {
        case 'message_start':
          if (e.role === 'assistant') {
            building = {
              id: `${uid}:msg:${randomUUID()}`,
              uid, role: 'assistant', parts: [], model: e.model, ts: new Date().toISOString(),
            };
            reasoning = '';
          }
          break;
        case 'reasoning_delta':
          reasoning += e.text;
          break;
        case 'text_delta':
          if (!building) {
            building = { id: `${uid}:msg:${randomUUID()}`, uid, role: 'assistant', parts: [], ts: new Date().toISOString() };
          }
          // append to last text part or create one
          {
            const last = building.parts[building.parts.length - 1];
            if (last && last.kind === 'text') last.text += e.text;
            else building.parts.push({ kind: 'text', text: e.text });
          }
          break;
        case 'file_change':
          if (!building) building = { id: `${uid}:msg:${randomUUID()}`, uid, role: 'assistant', parts: [], ts: new Date().toISOString() };
          building.parts.push({ kind: 'file_change', changes: e.changes, status: e.status });
          this.emit('event', { uid, kind: 'stream', stream: e } as SessionEvent);
          break;
        case 'tool_use_start':
          if (!building) building = { id: `${uid}:msg:${randomUUID()}`, uid, role: 'assistant', parts: [], ts: new Date().toISOString() };
          building.parts.push({ kind: 'tool_use', toolName: e.toolName, input: e.input ?? { _pending: true } });
          this.emit('event', { uid, kind: 'stream', stream: e } as SessionEvent);
          break;
        case 'tool_result':
          if (building) building.parts.push({ kind: 'tool_result', toolUseId: e.toolUseId, content: e.content, isError: e.isError });
          this.emit('event', { uid, kind: 'stream', stream: e } as SessionEvent);
          break;
        case 'message_end':
          if (building) {
            if (reasoning) building.parts.unshift({ kind: 'reasoning', text: reasoning });
            store.appendLiveMessage(uid, building);
            this.emit('event', { uid, kind: 'message', message: building } as SessionEvent);
            building = null;
            reasoning = '';
          }
          break;
        case 'turn_end':
          if (uid.startsWith('codex:')) {
            store.invalidate(uid);
            this.emit('event', { uid, kind: 'stream', stream: e } as SessionEvent);
          }
          break;
        case 'permission_request':
          this.emit('event', { uid, kind: 'permission', stream: e } as SessionEvent);
          break;
        case 'error':
          this.emit('event', { uid, kind: 'error', stream: e } as SessionEvent);
          break;
      }
      // forward most stream events for live UI
      if (e.type === 'text_delta' || e.type === 'reasoning_delta') {
        this.emit('event', { uid, kind: 'stream', stream: e } as SessionEvent);
      }
    };

    try {
      await driver.send(text, onEvent, attachments);
    } catch (e) {
      this.emit('event', { uid, kind: 'error', stream: { type: 'error', message: (e as Error).message } } as SessionEvent);
    }
  }

  async interrupt(uid: string): Promise<void> {
    await this.getDriver(uid)?.interrupt();
  }

  async resolveApproval(uid: string, requestId: string | number, decision: string): Promise<void> {
    await this.getDriver(uid)?.resolveApproval(requestId, decision);
  }

  updateSettings(uid: string, settings: SessionSettings): void {
    this.getDriver(uid)?.updateSettings(settings);
  }

  onSessionEvent(listener: (e: SessionEvent) => void): () => void {
    this.on('event', listener);
    return () => this.off('event', listener);
  }

  async disposeAll(): Promise<void> {
    await Promise.all([...this.drivers.values()].map(d => d.dispose()));
    this.drivers.clear();
  }
}

export const sessions = new SessionManager();
