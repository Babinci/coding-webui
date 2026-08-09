/**
 * WebSocket transport — single /ws endpoint, per-session rooms.
 *
 * Client → Server:
 *   {t:'subscribe', uid} | {t:'unsubscribe', uid}
 *   {t:'message', uid, text, attachments?} | {t:'interrupt', uid}
 *   {t:'resolveApproval', uid, requestId, decision}
 *   {t:'dictationStart', uid, sdp, cwd?} | {t:'dictationStop', uid}
 *   {t:'ping'}
 * Server → Client:
 *   {t:'subscribed', uid} | {t:'hello', defaults, cwds}
 *   {t:'message', uid, message}  (full ChatMessage)
 *   {t:'stream', uid, event}     (live StreamEvent)
 *   {t:'permission', uid, event} | {t:'error', uid, event}
 *   {t:'dictation', uid, event}
 *   {t:'sessions', summaries}    (periodic snapshot)
 *   {t:'pong'}
 */
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import type { WebSocket } from 'ws';
import type { MediaAttachment } from '../drivers/types.js';
import { store } from '../store/session-store.js';
import { sessions } from '../drivers/session-manager.js';
import { appServer } from '../drivers/appserver-client.js';
import { resolveAllowedCwd } from '../workspaces.js';

type Logger = {
  info: (data: object, message?: string) => void;
  warn: (data: object, message?: string) => void;
};

export function handleConnection(ws: WebSocket, log: Logger, client: { host: string; userAgent: string }): void {
  const subscribed = new Set<string>();
  const activeDictations = new Map<string, { threadId: string; ephemeral: boolean }>();
  const dictationLog = (level: 'info' | 'warn', stage: string, data: object = {}) =>
    log[level]({ dictation: { stage, ...data }, client }, 'dictation server stage');

  // Heartbeat: index.ts's snapshotTimer pings and flips isAlive false; only a
  // pong flips it back. Without this listener every connection looks dead on
  // the second tick and gets terminate()d, forcing an endless client reload.
  (ws as any).isAlive = true;
  ws.on('pong', () => { (ws as any).isAlive = true; });

  ws.send(JSON.stringify({
    t: 'hello',
    defaults: store.getAllDefaults(),
    cwds: store.getRecentCwds(),
  }));
  sendSnapshot(ws);

  const onEvent = (e: import('../drivers/session-manager.js').SessionEvent) => {
    if (!subscribed.has(e.uid)) return;
    if (ws.readyState !== ws.OPEN) return;
    ws.send(JSON.stringify({ t: e.kind === 'message' ? 'message' : e.kind, uid: e.uid, message: e.message, event: e.stream }));
  };
  const unsubEvents = sessions.onSessionEvent(onEvent);
  const unsubAppServer = appServer.onNotification((event) => {
    if (event.method === 'app-server/closed') {
      if (activeDictations.size) dictationLog('warn', 'app-server-closed', { error: event.params?.message ?? 'unknown' });
      for (const uid of activeDictations.keys()) sendDictation(ws, uid, { type: 'error', message: event.params?.message ?? 'Codex app-server closed' });
      activeDictations.clear();
      return;
    }

    const active = [...activeDictations.entries()].find(([, dictation]) => dictation.threadId === event.conversationId);
    const uid = active?.[0] ?? `codex:${event.conversationId}`;
    if (!active && !subscribed.has(uid)) return;
    const owned = !!active;
    switch (event.method) {
      case 'thread/realtime/sdp':
        if (owned) dictationLog('info', 'answer-received', { uid, answerBytes: String(event.params?.sdp ?? '').length });
        sendDictation(ws, uid, { type: 'sdp', sdp: event.params?.sdp ?? '' });
        break;
      case 'thread/realtime/started':
        if (owned) dictationLog('info', 'realtime-ready', { uid });
        sendDictation(ws, uid, { type: 'ready' });
        break;
      case 'thread/realtime/transcript/delta':
        if (event.params?.role === 'user') sendDictation(ws, uid, { type: 'delta', text: event.params?.delta ?? '' });
        break;
      case 'thread/realtime/transcript/done':
        if (event.params?.role === 'user') {
          if (owned) dictationLog('info', 'transcript-received', { uid, transcriptChars: String(event.params?.text ?? '').length });
          sendDictation(ws, uid, { type: 'done', text: event.params?.text ?? '' });
        }
        break;
      case 'thread/realtime/error':
        if (owned) dictationLog('warn', 'realtime-error', { uid, error: event.params?.message ?? 'unknown' });
        sendDictation(ws, uid, { type: 'error', message: event.params?.message ?? 'Codex dictation failed' });
        break;
      case 'thread/realtime/closed':
        if (owned) dictationLog('info', 'realtime-closed', { uid, reason: event.params?.reason ?? '' });
        activeDictations.delete(uid);
        sendDictation(ws, uid, { type: 'closed', reason: event.params?.reason ?? '' });
        if (active?.[1].ephemeral) appServer.releaseThread(active[1].threadId).catch(() => {});
        break;
      default:
        break;
    }
  });

  ws.on('message', async (raw) => {
    let msg: any;
    try { msg = JSON.parse(raw.toString()); } catch { return; }
    try {
      switch (msg.t) {
        case 'subscribe':
          subscribed.add(msg.uid);
          ws.send(JSON.stringify({ t: 'subscribed', uid: msg.uid }));
          break;
        case 'unsubscribe':
          subscribed.delete(msg.uid);
          break;
        case 'message': {
          const summary = store.getSummary(msg.uid);
          const cwd = await resolveAllowedCwd(summary?.cwd ?? String(msg.cwd ?? ''));
          // send optimistically; session-manager appends user msg + streams reply
          const attachments = await storeAttachments(msg.attachments);
          sessions.send(msg.uid, cwd, String(msg.text ?? ''), attachments);
          break;
        }
        case 'interrupt':
          await sessions.interrupt(msg.uid);
          break;
        case 'resolveApproval':
          await sessions.resolveApproval(msg.uid, msg.requestId, msg.decision);
          break;
        case 'dictationStart': {
          const uid = String(msg.uid ?? '');
          const sdp = String(msg.sdp ?? '');
          if (!sdp.startsWith('v=0') || sdp.length > 100_000) throw new Error('Invalid WebRTC offer');
          if (activeDictations.has(uid)) throw new Error('Dictation is already active');
          const summary = store.getSummary(uid);
          const ephemeral = uid === 'codex:draft';
          if (!ephemeral && (!summary || summary.agent !== 'codex')) throw new Error('Dictation is available only for Codex');
          const cwd = await resolveAllowedCwd(ephemeral ? String(msg.cwd ?? '') : summary!.cwd);
          const threadId = ephemeral ? await appServer.createDictationThread(cwd) : summary!.sessionId;
          const startedAt = Date.now();
          dictationLog('info', 'start-received', { uid, offerBytes: sdp.length });
          activeDictations.set(uid, { threadId, ephemeral });
          try {
            await appServer.startDictation(threadId, sdp, cwd);
            dictationLog('info', 'start-accepted', { uid, elapsedMs: Date.now() - startedAt });
          } catch (error) {
            activeDictations.delete(uid);
            if (ephemeral) await appServer.releaseThread(threadId).catch(() => {});
            throw error;
          }
          break;
        }
        case 'dictationStop': {
          const uid = String(msg.uid ?? '');
          const active = activeDictations.get(uid);
          if (!active) break;
          activeDictations.delete(uid);
          dictationLog('info', 'stop-received', { uid });
          try {
            await appServer.stopDictation(active.threadId);
          } finally {
            if (active.ephemeral) await appServer.releaseThread(active.threadId);
          }
          break;
        }
        case 'ping':
          ws.send(JSON.stringify({ t: 'pong' }));
          break;
        default:
          break;
      }
    } catch (e) {
      if (String(msg.t ?? '').startsWith('dictation')) {
        dictationLog('warn', 'request-error', { uid: msg.uid, error: (e as Error).message });
        sendDictation(ws, msg.uid, { type: 'error', message: (e as Error).message });
      } else {
        ws.send(JSON.stringify({ t: 'error', uid: msg.uid, event: { type: 'error', message: (e as Error).message } }));
      }
    }
  });

  ws.on('close', () => {
    unsubEvents();
    unsubAppServer();
    for (const [uid, active] of activeDictations) {
      dictationLog('warn', 'socket-closed', { uid });
      appServer.stopDictation(active.threadId)
        .finally(() => active.ephemeral && appServer.releaseThread(active.threadId))
        .catch(() => {});
    }
  });
}

function sendDictation(ws: WebSocket, uid: string, event: Record<string, unknown>): void {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ t: 'dictation', uid, event }));
}

/** Broadcast the current session summaries to a client (for periodic live updates). */
export function sendSnapshot(ws: WebSocket): void {
  if (ws.readyState !== ws.OPEN) return;
  ws.send(JSON.stringify({ t: 'sessions', summaries: store.listSummaries() }));
}

const ALLOWED_MEDIA = new Set([
  'image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/heic', 'image/heif',
  'audio/mpeg', 'audio/mp4', 'audio/aac', 'audio/ogg', 'audio/webm', 'audio/wav', 'audio/x-wav', 'audio/flac',
]);

export async function storeAttachments(value: unknown): Promise<MediaAttachment[]> {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 4) throw new Error('Invalid attachments');

  let total = 0;
  const decoded = value.map((raw, index) => {
    if (!raw || typeof raw !== 'object') throw new Error('Invalid attachment');
    const item = raw as Record<string, unknown>;
    const match = String(item.data ?? '').match(/^data:([^;,]+);base64,([A-Za-z0-9+/]*={0,2})$/);
    if (!match || match[2].length % 4 || !ALLOWED_MEDIA.has(match[1]) || (item.mime && item.mime !== match[1])) throw new Error('Unsupported attachment type');
    const bytes = Buffer.from(match[2], 'base64');
    if (!bytes.length || bytes.length > 12 * 1024 * 1024) throw new Error('Each attachment must be 12 MB or smaller');
    total += bytes.length;
    if (total > 24 * 1024 * 1024) throw new Error('Attachments must total 24 MB or less');
    const cleanName = basename(String(item.name ?? `attachment-${index + 1}`)).replace(/[^\p{L}\p{N}._ -]/gu, '_').slice(0, 120) || `attachment-${index + 1}`;
    return { name: cleanName, mime: match[1], bytes };
  });
  if (!decoded.length) return [];

  const root = process.env.WEBUI_ATTACHMENT_DIR ?? join(homedir(), '.codex', 'attachments', 'coding-webui');
  const directory = join(root, randomUUID());
  await mkdir(directory, { recursive: true, mode: 0o700 });
  return Promise.all(decoded.map(async (file, index) => {
    const path = join(directory, `${index + 1}-${file.name}`);
    await writeFile(path, file.bytes, { flag: 'wx', mode: 0o600 });
    return { name: file.name, mime: file.mime, path };
  }));
}
