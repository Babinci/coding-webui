import { useEffect, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { AgentKind, ChatMessage, DictationEvent, MediaAttachment, SessionSettings } from '../types';
import { CodexTranscript, Message } from './Message';
import { Composer } from './Composer';
import { resourceUrl, type LocalResource } from '../resources';

interface Props {
  uid: string | null;
  agent: AgentKind;
  messages: ChatMessage[];
  loading: boolean;
  onSend: (text: string, attachments: MediaAttachment[]) => void | Promise<void>;
  onInterrupt: () => void;
  settings: SessionSettings;
  onSettingsChange: (patch: Partial<SessionSettings>) => void;
  dictationEvent?: DictationEvent;
  onDictationStart: (sdp: string) => void;
  onDictationStop: () => void;
  controlsCollapsed: boolean;
  onToggleControls: () => void;
  draft?: { cwd: string; cwds: string[]; onCwdChange: (cwd: string) => void };
}

export function ChatPane({ uid, agent, messages, onSend, onInterrupt, settings, onSettingsChange, dictationEvent, onDictationStart, onDictationStop, controlsCollapsed, onToggleControls, draft }: Props) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const [stick, setStick] = useState(true);
  const [preview, setPreview] = useState<LocalResource | null>(null);
  const [previewCollapsed, setPreviewCollapsed] = useState(false);
  const [previewText, setPreviewText] = useState('');

  useEffect(() => { setPreview(null); setPreviewCollapsed(false); }, [uid]);

  useEffect(() => {
    if (!preview || !uid || (preview.kind !== 'markdown' && preview.kind !== 'text')) return;
    const controller = new AbortController();
    setPreviewText('Loading…');
    fetch(resourceUrl(uid, preview.path), { signal: controller.signal })
      .then(response => response.ok ? response.text() : Promise.reject(new Error(`Could not load file (${response.status})`)))
      .then(setPreviewText)
      .catch(error => { if (error.name !== 'AbortError') setPreviewText(error.message); });
    return () => controller.abort();
  }, [preview, uid]);

  const openPreview = (resource: LocalResource) => {
    setPreview(resource);
    setPreviewCollapsed(false);
  };

  // RAF-cascaded auto-scroll (open-webui pattern) when sticky to bottom.
  useEffect(() => {
    if (!stick) return;
    const el = scrollRef.current;
    if (!el) return;
    const raf = requestAnimationFrame(() => {
      el.scrollTop = el.scrollHeight;
      requestAnimationFrame(() => { el.scrollTop = el.scrollHeight; });
    });
    return () => cancelAnimationFrame(raf);
  }, [messages, stick]);

  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
    setStick(nearBottom);
  };

  const busy = messages.some(m => m.id.startsWith('live-'));

  if (!uid && !draft) {
    return (
      <div className="chat" style={{ display: 'flex' }}>
        <div className="empty">
          <div className="logo">⌘</div>
          <h2>Unified Codex + Claude Code</h2>
          <div style={{ maxWidth: 420 }}>
            Pick a session on the left, or start a new one. Drive your running coding
            agents from one place — change model, mode, and effort on the fly.
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className={`conversation-shell ${preview ? 'with-preview' : ''}`}>
      <div className="conversation-column">
        <div className={`chat ${draft ? 'draft-chat' : ''}`} ref={scrollRef} onScroll={onScroll}>
          <div className="chat-inner">
            {messages.length === 0 && (
              <div className="empty">
                <div className="logo">{draft ? '⌘' : agent === 'codex' ? '⚙️' : '✦'}</div>
                {draft ? (
                  <>
                    <h2>Let’s build</h2>
                    <label className="draft-workspace">
                      <span>Project</span>
                      <input
                        list="draft-cwds"
                        value={draft.cwd}
                        onChange={event => draft.onCwdChange(event.target.value)}
                        placeholder="/path/to/project"
                        aria-label="Project working directory"
                      />
                      <datalist id="draft-cwds">{draft.cwds.map(cwd => <option key={cwd} value={cwd} />)}</datalist>
                    </label>
                  </>
                ) : <div>This session is ready. Send a message to drive it.</div>}
              </div>
            )}
            {agent === 'codex'
              ? <CodexTranscript messages={messages} onPreviewResource={openPreview} />
              : messages.map(m => <Message key={m.id} message={m} agent={agent} sessionUid={uid ?? ''} onPreviewResource={openPreview} />)}
          </div>
        </div>
        {!stick && (
          <div style={{ display: 'flex', justifyContent: 'center', position: 'relative' }}>
            <button className="jump-latest" onClick={() => setStick(true)}>↓ Jump to latest</button>
          </div>
        )}
        <Composer
          key={uid ?? NEW_CHAT_KEY}
          agent={agent}
          onSend={onSend}
          onInterrupt={onInterrupt}
          busy={busy}
          settings={settings}
          onSettingsChange={onSettingsChange}
          dictationEvent={dictationEvent}
          onDictationStart={onDictationStart}
          onDictationStop={onDictationStop}
          collapsed={controlsCollapsed}
          onToggleCollapsed={onToggleControls}
          autoFocus={!!draft}
          disabled={!!draft && !draft.cwd.trim()}
        />
      </div>
      {preview && uid && (
        <aside className={`resource-preview ${previewCollapsed ? 'collapsed' : ''}`} aria-label={`${preview.title} preview`}>
          <header>
            <button type="button" className="icon-btn" onClick={() => setPreviewCollapsed(value => !value)} aria-label={previewCollapsed ? 'Expand preview' : 'Collapse preview'}>{previewCollapsed ? '‹' : '›'}</button>
            {!previewCollapsed && <><strong>{preview.title}</strong><a href={resourceUrl(uid, preview.path)} target="_blank" rel="noreferrer" title="Open externally" aria-label="Open externally">↗</a><button type="button" className="icon-btn" onClick={() => setPreview(null)} aria-label="Close preview">×</button></>}
          </header>
          {!previewCollapsed && (preview.kind === 'image'
            ? <img src={resourceUrl(uid, preview.path)} alt={preview.title} />
            : preview.kind === 'markdown'
              ? <article className="resource-document"><ReactMarkdown remarkPlugins={[remarkGfm]}>{previewText}</ReactMarkdown></article>
              : preview.kind === 'text'
                ? <pre className="resource-text">{previewText}</pre>
                : <iframe title={preview.title} src={resourceUrl(uid, preview.path)} sandbox="" />)}
        </aside>
      )}
    </div>
  );
}

const NEW_CHAT_KEY = 'codex:new-chat';
