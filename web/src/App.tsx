import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ChatMessage, DictationEvent, MediaAttachment, SessionSettings, SessionSummary, StreamEvent } from './types';
import { api } from './api';
import { useSocket } from './useSocket';
import { Sidebar } from './components/Sidebar';
import { ChatPane } from './components/ChatPane';
import { SettingsSheet } from './components/SettingsSheet';
import { TopBar } from './components/TopBar';
import { MobileNav } from './components/MobileNav';

const NEW_SESSION_DICTATION_UID = 'codex:draft';

/** Merge an incoming stream event into a per-uid message log (live assistant assembly). */
function applyStream(messages: ChatMessage[], e: StreamEvent): ChatMessage[] {
  const next = [...messages];
  const last = next[next.length - 1];
  switch (e.type) {
    case 'message_start':
      if (e.role === 'assistant') {
        next.push({ id: `live-${Math.random()}`, uid: '', role: 'assistant', parts: [], model: e.model, ts: new Date().toISOString() });
      }
      break;
    case 'reasoning_delta': {
      if (!last || last.role !== 'assistant') break;
      const p = last.parts[0];
      if (p && p.kind === 'reasoning') p.text += e.text;
      else last.parts.unshift({ kind: 'reasoning', text: e.text });
      break;
    }
    case 'text_delta': {
      if (!last || last.role !== 'assistant') break;
      const p = last.parts[last.parts.length - 1];
      if (p && p.kind === 'text') p.text += e.text;
      else last.parts.push({ kind: 'text', text: e.text });
      break;
    }
    case 'file_change':
      if (last && last.role === 'assistant') last.parts.push({ kind: 'file_change', changes: e.changes, status: e.status });
      break;
    case 'tool_use_start':
      if (last && last.role === 'assistant') last.parts.push({ kind: 'tool_use', toolName: e.toolName, input: e.input ?? { _pending: true } });
      break;
    case 'tool_result':
      if (last && last.role === 'assistant') last.parts.push({ kind: 'tool_result', toolUseId: e.toolUseId, content: e.content, isError: e.isError });
      break;
    case 'error':
      next.push({ id: `err-${Math.random()}`, uid: '', role: 'system', parts: [{ kind: 'text', text: `⚠️ ${e.message}` }], ts: new Date().toISOString() });
      break;
    default: break;
  }
  return next;
}

export function App() {
  const [messagesByUid, setMessagesByUid] = useState<Record<string, ChatMessage[]>>({});
  const locallyDriven = useRef(new Set<string>());
  const [activeUid, setActiveUid] = useState<string | null>(null);
  const [sidebarOpen, setSidebarOpen] = useState(false); // mobile drawer
  const [sidebarVisible, setSidebarVisible] = useState(() => localStorage.getItem('cwui-sidebar-visible') !== 'false');
  const [mobileControlsCollapsed, setMobileControlsCollapsed] = useState(() => localStorage.getItem('cwui-mobile-controls-collapsed') === 'true');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [draftCwd, setDraftCwd] = useState<string | null>(null);
  const [draftSettings, setDraftSettings] = useState<SessionSettings | null>(null);
  const [settingsByUid, setSettingsByUid] = useState<Record<string, SessionSettings>>({});
  const [dictationByUid, setDictationByUid] = useState<Record<string, DictationEvent>>({});
  const [theme, setTheme] = useState<'dark' | 'light'>(
    () => (localStorage.getItem('cwui-theme') as 'dark' | 'light') || 'light',
  );

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('cwui-theme', theme);
  }, [theme]);

  useEffect(() => {
    localStorage.setItem('cwui-sidebar-visible', String(sidebarVisible));
  }, [sidebarVisible]);

  useEffect(() => {
    localStorage.setItem('cwui-mobile-controls-collapsed', String(mobileControlsCollapsed));
  }, [mobileControlsCollapsed]);

  const toggleSidebar = useCallback(() => {
    if (window.matchMedia('(max-width: 1023px)').matches) setSidebarOpen(open => !open);
    else setSidebarVisible(visible => !visible);
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'b') {
        event.preventDefault();
        toggleSidebar();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [toggleSidebar]);

  // Deep-link: #/s/<uid> selects a session for sharing and browser acceptance checks.
  useEffect(() => {
    const apply = () => {
      const m = location.hash.match(/^#\/s\/(.+)$/);
      if (m && m[1] !== activeUid) {
        setDraftCwd(null);
        setActiveUid(decodeURIComponent(m[1]));
      }
    };
    apply();
    window.addEventListener('hashchange', apply);
    return () => window.removeEventListener('hashchange', apply);
  }, [activeUid]);

  // When the server sends a COMPLETE message (user or finalized assistant), replace/append.
  const onMessage = useCallback((uid: string, m: ChatMessage) => {
    setMessagesByUid(prev => {
      const cur = prev[uid] ?? [];
      // drop a trailing live assistant bubble if a finalized assistant message arrives
      const trimmed = cur.filter(x => !x.id.startsWith('live-'));
      // de-dupe by id
      const exists = trimmed.some(x => x.id === m.id);
      return { ...prev, [uid]: exists ? trimmed.map(x => x.id === m.id ? m : x) : [...trimmed, m] };
    });
  }, []);

  const onStream = useCallback((uid: string, e: StreamEvent) => {
    if (e.type === 'turn_end' && uid.startsWith('codex:')) {
      locallyDriven.current.delete(uid);
      api.messages(uid).then(result => {
        setMessagesByUid(prev => ({ ...prev, [uid]: result.messages }));
      }).catch(() => {});
      return;
    }
    setMessagesByUid(prev => ({ ...prev, [uid]: applyStream(prev[uid] ?? [], e) }));
  }, []);

  const onDictation = useCallback((uid: string, event: DictationEvent) => {
    setDictationByUid(prev => ({ ...prev, [uid]: event }));
  }, []);

  const sock = useSocket(onMessage, onStream, onDictation);
  const { state } = sock;

  const activeSummary = useMemo(
    () => state.sessions.find(s => s.uid === activeUid) ?? null,
    [state.sessions, activeUid],
  );
  const isDraft = draftCwd !== null;
  const activeAgent = isDraft || activeUid?.startsWith('codex:') ? 'codex' : activeSummary?.agent ?? 'claude';
  const activeRevision = activeSummary
    ? `${activeSummary.updatedAt}:${activeSummary.messageCount}:${activeSummary.liveness}`
    : '';

  // On selecting a session, load history + subscribe + fetch its settings.
  useEffect(() => {
    if (!activeUid) return;
    sock.subscribe(activeUid);
    if (!activeUid.startsWith('codex:')) {
      api.messages(activeUid).then(r => setMessagesByUid(prev => ({ ...prev, [activeUid]: r.messages }))).catch(() => {});
    }
    api.settings(activeUid).then(r => setSettingsByUid(prev => ({ ...prev, [activeUid]: r.settings }))).catch(() => {});
    return () => { sock.unsubscribe(activeUid); };
  }, [activeUid]); // eslint-disable-line react-hooks/exhaustive-deps

  // Desktop and WebUI share the same Codex rollout files. Refresh the selected
  // transcript whenever the server reports a new rollout revision, unless this
  // browser already owns the direct live stream for that turn.
  useEffect(() => {
    if (!activeUid?.startsWith('codex:') || !activeRevision || locallyDriven.current.has(activeUid)) return;
    api.messages(activeUid).then(result => {
      setMessagesByUid(prev => ({ ...prev, [activeUid]: result.messages }));
    }).catch(() => {});
  }, [activeUid, activeRevision]);

  // When sessions list updates, ensure the active session's data-agent attribute is set.
  useEffect(() => {
    document.documentElement.setAttribute('data-agent', activeAgent);
  }, [activeAgent]);

  const startDraft = useCallback((cwd?: string) => {
    setActiveUid(null);
    setDraftCwd(cwd ?? activeSummary?.projectRoot ?? activeSummary?.cwd ?? state.cwds[0] ?? '');
    setDraftSettings(state.defaults?.codex ?? { model: 'auto', mode: 'auto', effort: 'high' });
    setSidebarOpen(false);
    history.replaceState(null, '', `${location.pathname}${location.search}`);
  }, [activeSummary, state.cwds, state.defaults]);

  const handleSend = useCallback(async (text: string, attachments: MediaAttachment[]) => {
    let uid = activeUid;
    if (!isDraft && uid?.startsWith('codex:') && activeSummary?.liveness === 'live' && !locallyDriven.current.has(uid)) {
      throw new Error('This task is running in Codex Desktop. Wait for it to finish before sending from WebUI.');
    }
    if (isDraft) {
      const cwd = draftCwd.trim();
      if (!cwd) throw new Error('Choose a project before sending.');
      const res = await api.newSession({ agent: 'codex', cwd, settings: draftSettings ?? state.defaults?.codex ?? { model: 'auto', mode: 'auto', effort: 'high' } });
      uid = res.uid;
      locallyDriven.current.add(uid);
      sock.subscribe(uid);
      sock.sendMsg(uid, text, attachments, cwd);
      setDraftCwd(null);
      setActiveUid(uid);
      setSettingsByUid(prev => ({ ...prev, [uid!]: draftSettings ?? state.defaults?.codex ?? { model: 'auto', mode: 'auto', effort: 'high' } }));
    } else {
      if (!uid) return;
      if (uid.startsWith('codex:')) locallyDriven.current.add(uid);
      sock.sendMsg(uid, text, attachments);
    }
    // optimistic user bubble
    setMessagesByUid(prev => ({
      ...prev,
      [uid!]: [...(prev[uid!] ?? []), {
        id: `me-${Date.now()}`, uid: uid!, role: 'user',
        parts: [{ kind: 'text', text: attachments.length ? `${text}\n\n${attachments.map(file => `📎 ${file.name}`).join('\n')}` : text }], ts: new Date().toISOString(),
      }],
    }));
  }, [activeSummary?.liveness, activeUid, draftCwd, draftSettings, isDraft, sock, state.defaults]);

  const activeSettings = isDraft
    ? draftSettings ?? state.defaults?.codex ?? { model: 'auto', mode: 'auto', effort: 'high' }
    : settingsByUid[activeUid ?? ''] ?? state.defaults?.[activeAgent] ?? { model: 'auto', mode: 'auto', effort: 'high' };

  const persistSettings = useCallback((uid: string, s: SessionSettings) => {
    setSettingsByUid(prev => ({ ...prev, [uid]: s }));
    api.setSettings(uid, s).catch(() => {});
  }, []);

  return (
    <div className={`app ${sidebarOpen ? 'sidebar-open' : ''} ${sidebarVisible ? '' : 'sidebar-hidden'} ${mobileControlsCollapsed ? 'mobile-controls-collapsed' : ''}`} data-agent={activeAgent}>
      <Sidebar
        sessions={state.sessions}
        activeUid={activeUid}
        connected={state.connected}
        onSelect={(uid) => { setDraftCwd(null); setActiveUid(uid); setSidebarOpen(false); }}
        onNew={startDraft}
        onClose={() => setSidebarOpen(false)}
      />
      {sidebarOpen && <div className="scrim" onClick={() => setSidebarOpen(false)} />}

      <main className="main">
        <TopBar
          summary={activeSummary}
          title={isDraft || (activeUid?.startsWith('codex:') && !activeSummary) ? 'New chat' : undefined}
          onToggleSidebar={toggleSidebar}
          onOpenSettings={() => setSettingsOpen(true)}
          theme={theme}
          onToggleTheme={() => setTheme(t => t === 'dark' ? 'light' : 'dark')}
        />
        <ChatPane
          uid={activeUid}
          agent={activeAgent}
          messages={activeUid ? (messagesByUid[activeUid] ?? []) : []}
          loading={false}
          onSend={handleSend}
          onInterrupt={() => activeUid && sock.interrupt(activeUid)}
          settings={activeSettings}
          onSettingsChange={(patch) => isDraft
            ? setDraftSettings({ ...activeSettings, ...patch })
            : activeUid && persistSettings(activeUid, { ...activeSettings, ...patch })}
          draft={isDraft ? { cwd: draftCwd, cwds: state.cwds, onCwdChange: setDraftCwd } : undefined}
          dictationEvent={isDraft ? dictationByUid[NEW_SESSION_DICTATION_UID] : activeUid ? dictationByUid[activeUid] : undefined}
          onDictationStart={(sdp) => isDraft
            ? sock.startDictation(NEW_SESSION_DICTATION_UID, sdp, draftCwd)
            : activeUid && sock.startDictation(activeUid, sdp)}
          onDictationStop={() => isDraft
            ? sock.stopDictation(NEW_SESSION_DICTATION_UID)
            : activeUid && sock.stopDictation(activeUid)}
          controlsCollapsed={mobileControlsCollapsed}
          onToggleControls={() => setMobileControlsCollapsed(collapsed => !collapsed)}
        />
      </main>

      {activeUid && (
        <SettingsSheet
          open={settingsOpen}
          onClose={() => setSettingsOpen(false)}
          uid={activeUid}
          agent={activeAgent}
          settings={activeSettings}
          onChange={(s) => persistSettings(activeUid, s)}
          onSetDefaults={(s) => api.setDefaults(activeAgent, s).catch(() => {})}
        />
      )}

      <MobileNav
        onSessions={() => setSidebarOpen(true)}
        onNew={() => startDraft()}
        onSettings={() => setSettingsOpen(true)}
      />
    </div>
  );
}
