import { useEffect, useRef, useState, useCallback } from 'react';
import type { AgentDefaults, ChatMessage, DictationEvent, MediaAttachment, StreamEvent, SessionSummary } from './types';

export interface SocketState {
  connected: boolean;
  sessions: SessionSummary[];
  defaults: AgentDefaults | null;
  cwds: string[];
}

type ServerMsg =
  | { t: 'hello'; defaults: AgentDefaults; cwds: string[] }
  | { t: 'sessions'; summaries: SessionSummary[] }
  | { t: 'message'; uid: string; message: ChatMessage }
  | { t: 'stream'; uid: string; event: StreamEvent }
  | { t: 'permission'; uid: string; event: StreamEvent }
  | { t: 'error'; uid?: string; event?: StreamEvent }
  | { t: 'dictation'; uid: string; event: DictationEvent }
  | { t: 'subscribed'; uid: string }
  | { t: 'pong' };

/** Singleton-ish socket hook. One connection per app instance. */
export function useSocket(
  onMessage: (uid: string, message: ChatMessage) => void,
  onStream: (uid: string, event: StreamEvent) => void,
  onDictation: (uid: string, event: DictationEvent) => void,
) {
  const wsRef = useRef<WebSocket | null>(null);
  const [state, setState] = useState<SocketState>({ connected: false, sessions: [], defaults: null, cwds: [] });
  const subscribed = useRef<Set<string>>(new Set());
  const cbRef = useRef({ onMessage, onStream, onDictation });
  cbRef.current = { onMessage, onStream, onDictation };

  useEffect(() => {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${location.host}/ws`);
    wsRef.current = ws;
    const reconnect = () => { setTimeout(() => location.reload(), 2000); };

    ws.onopen = () => setState(s => ({ ...s, connected: true }));
    ws.onclose = () => { setState(s => ({ ...s, connected: false })); reconnect(); };
    ws.onerror = () => {};
    ws.onmessage = (ev) => {
      let m: ServerMsg;
      try { m = JSON.parse(ev.data); } catch { return; }
      switch (m.t) {
        case 'hello':
          setState(s => ({ ...s, defaults: m.defaults, cwds: m.cwds }));
          // re-subscribe to anything we were watching
          for (const uid of subscribed.current) send(ws, { t: 'subscribe', uid });
          break;
        case 'sessions':
          setState(s => ({ ...s, sessions: m.summaries }));
          break;
        case 'message': cbRef.current.onMessage(m.uid, m.message); break;
        case 'stream': cbRef.current.onStream(m.uid, m.event); break;
        case 'permission': cbRef.current.onStream(m.uid, m.event); break;
        case 'error': if (m.event && m.uid) cbRef.current.onStream(m.uid, m.event); break;
        case 'dictation': cbRef.current.onDictation(m.uid, m.event); break;
        default: break;
      }
    };
    return () => ws.close();
  }, []);

  const subscribe = useCallback((uid: string) => {
    if (!uid) return;
    subscribed.current.add(uid);
    if (wsRef.current?.readyState === WebSocket.OPEN) send(wsRef.current, { t: 'subscribe', uid });
  }, []);
  const unsubscribe = useCallback((uid: string) => {
    subscribed.current.delete(uid);
    if (wsRef.current?.readyState === WebSocket.OPEN) send(wsRef.current, { t: 'unsubscribe', uid });
  }, []);
  const sendMsg = useCallback((uid: string, text: string, attachments: MediaAttachment[] = [], cwd?: string) => {
    send(wsRef.current, { t: 'message', uid, text, attachments, cwd });
  }, []);
  const interrupt = useCallback((uid: string) => { send(wsRef.current, { t: 'interrupt', uid }); }, []);
  const resolveApproval = useCallback((uid: string, requestId: string | number, decision: string) => {
    send(wsRef.current, { t: 'resolveApproval', uid, requestId, decision });
  }, []);
  const startDictation = useCallback((uid: string, sdp: string, cwd?: string) => {
    send(wsRef.current, { t: 'dictationStart', uid, sdp, cwd });
  }, []);
  const stopDictation = useCallback((uid: string) => {
    send(wsRef.current, { t: 'dictationStop', uid });
  }, []);

  return { state, subscribe, unsubscribe, sendMsg, interrupt, resolveApproval, startDictation, stopDictation };
}

function send(ws: WebSocket | null, msg: unknown) {
  if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
}
