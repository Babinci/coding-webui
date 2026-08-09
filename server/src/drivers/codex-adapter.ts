/**
 * Codex driver adapter — implements DriverAdapter.
 *
 * Stored sessions use the shared app-server client so `thread/resume` and `turn/start`
 * append to the exact Codex thread. Synthetic new-session placeholders retain the
 * one-shot exec fallback until the route can replace their uid with the created thread id.
 */
import { driveCodexExec } from './codex-driver.js';
import { appServer, mapAppServerNotification } from './appserver-client.js';
import type { StreamEvent, SessionSettings } from '../types.js';
import type { DriverAdapter, MediaAttachment } from './types.js';

export class CodexAdapter implements DriverAdapter {
  readonly uid: string;
  private cwd: string;
  private settings: SessionSettings;
  private threadId: string;
  private activeTurnId: string | null = null;
  private inFlight = false;
  private killFlag = false;

  constructor(uid: string, cwd: string, settings: SessionSettings) {
    this.uid = uid;
    this.cwd = cwd;
    this.settings = settings;
    this.threadId = uid.startsWith('codex:') ? uid.slice('codex:'.length) : '';
  }

  updateSettings(settings: SessionSettings): void {
    this.settings = settings;
  }

  async send(text: string, onEvent: (e: StreamEvent) => void, attachments: MediaAttachment[] = []): Promise<void> {
    if (this.inFlight) return;
    this.inFlight = true;
    this.killFlag = false;
    let terminal = false;
    try {
      if (!isStoredThreadId(this.threadId)) {
        await this.sendFallback(text, attachments, onEvent);
        terminal = true;
        return;
      }

      await appServer.resumeThread(this.threadId, this.cwd);
      let finishTurn!: () => void;
      const completed = new Promise<void>((resolve) => { finishTurn = resolve; });
      const timeout = setTimeout(() => {
        onEvent({ type: 'error', message: 'Codex turn timed out while waiting for app-server completion' });
        finishTurn();
      }, 30 * 60 * 1000);

      const offNotifications = appServer.onNotification((event) => {
        if (event.method === 'app-server/closed') {
          for (const mapped of mapAppServerNotification(event.method, event.params)) onEvent(mapped);
          finishTurn();
          return;
        }
        if (event.conversationId !== this.threadId) return;

        const eventTurnId = event.params?.turnId ?? event.params?.turn?.id;
        if (event.method === 'turn/started' && !this.activeTurnId) this.activeTurnId = eventTurnId ?? null;
        if (this.activeTurnId && eventTurnId && eventTurnId !== this.activeTurnId) return;

        for (const mapped of mapAppServerNotification(event.method, event.params)) onEvent(mapped);
        if (event.method === 'turn/completed') {
          terminal = true;
          finishTurn();
        }
      });
      const offApprovals = appServer.onApproval((request) => {
        if ((request.params?.threadId ?? request.params?.thread_id) !== this.threadId) return;
        const prompt = request.params?.reason ?? request.params?.command ?? 'Codex needs approval to continue.';
        onEvent({
          type: 'permission_request',
          prompt,
          options: [
            { label: 'Allow', value: 'accept' },
            { label: 'Allow for session', value: 'acceptForSession' },
            { label: 'Decline', value: 'decline' },
          ],
        });
      });

      try {
        const result = await appServer.request('turn/start', {
          threadId: this.threadId,
          input: [
            { type: 'text', text },
            ...attachments.map(file => ({ type: file.mime.startsWith('image/') ? 'localImage' : 'localAudio', path: file.path })),
          ],
          ...(this.settings.model && this.settings.model !== 'auto' ? { model: this.settings.model } : {}),
          ...(this.settings.effort ? { effort: this.settings.effort } : {}),
          ...(this.cwd && this.cwd !== '—' ? { cwd: this.cwd } : {}),
        });
        this.activeTurnId = result?.turn?.id ?? this.activeTurnId;
        await completed;
      } finally {
        clearTimeout(timeout);
        offNotifications();
        offApprovals();
      }
    } catch (e) {
      onEvent({ type: 'error', message: (e as Error).message });
    } finally {
      if (!terminal) {
        onEvent({ type: 'message_end' });
        onEvent({ type: 'turn_end' });
      }
      this.activeTurnId = null;
      this.inFlight = false;
    }
  }

  private async sendFallback(text: string, attachments: MediaAttachment[], onEvent: (e: StreamEvent) => void): Promise<void> {
    for await (const event of driveCodexExec({
      cwd: this.cwd,
      model: this.settings.model,
      effort: this.settings.effort,
      prompt: withAttachmentPaths(text, attachments),
    })) {
      if (this.killFlag) break;
      onEvent(event);
    }
  }

  async interrupt(): Promise<void> {
    this.killFlag = true;
    if (this.activeTurnId && isStoredThreadId(this.threadId)) {
      await appServer.request('turn/interrupt', { threadId: this.threadId, turnId: this.activeTurnId });
    }
  }

  async resolveApproval(requestId: string | number, decision: string): Promise<void> {
    appServer.respondToServerRequest(requestId, { decision });
  }

  async dispose(): Promise<void> {
    this.killFlag = true;
  }
}

function withAttachmentPaths(text: string, attachments: MediaAttachment[]): string {
  if (!attachments.length) return text;
  return `${text}\n\nAttached files:\n${attachments.map(file => `- ${file.path}`).join('\n')}`;
}

function isStoredThreadId(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}
