import { useEffect, useRef, useState } from 'react';
import type { AgentKind, DictationEvent, MediaAttachment, ModelDescriptor, SessionSettings } from '../types';
import { api } from '../api';
import { EFFORTS } from '../constants';
import { useCodexDictation } from '../useCodexDictation';
import { useNativeDictation } from '../useNativeDictation';
import { CommandPalette } from './CommandPalette';

interface Props {
  agent: AgentKind;
  onSend: (text: string, attachments: MediaAttachment[]) => void | Promise<void>;
  onInterrupt: () => void;
  busy: boolean;
  disabled?: boolean;
  settings: SessionSettings;
  onSettingsChange: (patch: Partial<SessionSettings>) => void;
  dictationEvent?: DictationEvent;
  onDictationStart: (sdp: string) => void;
  onDictationStop: () => void;
  collapsed: boolean;
  onToggleCollapsed: () => void;
  autoFocus?: boolean;
}

export function Composer({
  agent,
  onSend,
  onInterrupt,
  busy,
  disabled,
  settings,
  onSettingsChange,
  dictationEvent,
  onDictationStart,
  onDictationStop,
  collapsed,
  onToggleCollapsed,
  autoFocus,
}: Props) {
  const [text, setText] = useState('');
  const [attachments, setAttachments] = useState<MediaAttachment[]>([]);
  const [attachmentError, setAttachmentError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [models, setModels] = useState<ModelDescriptor[]>([]);
  const ref = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const trigger = agent === 'codex' ? '$' : '/';
  const browserDictation = useCodexDictation({
    text,
    setText,
    event: dictationEvent,
    onStart: onDictationStart,
    onStop: onDictationStop,
    enabled: agent === 'codex' && !disabled,
  });
  const nativeDictation = useNativeDictation(text, setText, agent === 'codex' && !disabled);
  const { dictating, error: dictationError, status: dictationStatus, toggle: toggleDictation } = nativeDictation.available
    ? nativeDictation
    : browserDictation;
  const selectedModel = settings.model === 'auto'
    ? models.find(model => model.isDefault)?.id ?? 'auto'
    : settings.model;

  useEffect(() => {
    api.models(agent).then(result => setModels(result.models)).catch(() => {});
  }, [agent]);

  // autosize
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = Math.min(el.scrollHeight, 200) + 'px';
  }, [text]);

  // Palette is shown only while the whole message so far is `<trigger><partial-name>` — i.e.
  // the user is still typing the command token at the start of the message (no space yet).
  const cmdMatch = text.match(new RegExp(`^\\${trigger}([a-zA-Z0-9_-]*)$`));
  const paletteOpen = !disabled && !!cmdMatch;

  const submit = async () => {
    const t = text.trim();
    if ((!t && !attachments.length) || busy || disabled || dictating || submitting) return;
    setSubmitting(true);
    try {
      await onSend(t || 'Please inspect the attached file(s).', attachments);
      setText('');
      setAttachments([]);
      setAttachmentError('');
    } catch (error) {
      setAttachmentError((error as Error).message);
    } finally {
      setSubmitting(false);
    }
  };

  const addAttachments = async (files: FileList | null) => {
    if (!files?.length) return;
    setAttachmentError('');
    try {
      const selected = [...files];
      if (attachments.length + selected.length > 4) throw new Error('You can attach up to 4 files.');
      if (selected.some(file => file.size > 12 * 1024 * 1024)) throw new Error('Each attachment must be 12 MB or smaller.');
      if (selected.reduce((sum, file) => sum + file.size, 0) + attachmentBytes(attachments) > 24 * 1024 * 1024) {
        throw new Error('Attachments must total 24 MB or less.');
      }
      const added = await Promise.all(selected.map(async file => ({
        name: file.name,
        mime: file.type,
        data: await readFile(file),
      })));
      setAttachments(current => [...current, ...added]);
    } catch (error) {
      setAttachmentError((error as Error).message);
    } finally {
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const pickSkill = (skillId: string) => {
    setText(`${trigger}${skillId} `);
    ref.current?.focus();
  };

  return (
    <div className={`composer ${collapsed ? 'collapsed' : ''}`}>
      <button className="mobile-composer-restore" onClick={onToggleCollapsed} aria-label="Show message controls">
        <span aria-hidden="true">⌃</span> Message
      </button>
      <button className="mobile-composer-collapse" onClick={onToggleCollapsed} aria-label="Hide message controls" title="Hide message controls">
        <span aria-hidden="true">⌄</span> Hide
      </button>
      <div className="composer-inner-wrap">
        {paletteOpen && <CommandPalette agent={agent} query={cmdMatch![1]} onPick={pickSkill} onClose={() => setText('')} />}
        <div className="composer-inner">
          <div className="composer-input-row">
            <button
              className="icon-btn cmd-trigger-btn"
              title={`Slash commands (${trigger})`}
              aria-label="Slash commands"
              disabled={disabled}
              onClick={() => { setText(trigger); ref.current?.focus(); }}
            >
              <span className="mono">{trigger}</span>
            </button>
            <textarea
              ref={ref}
              rows={1}
              placeholder={disabled ? 'Select or start a session to chat…' : `Message your coding agent…  (Enter to send · Shift+Enter for newline · ${trigger} for commands)`}
              value={text}
              autoFocus={autoFocus}
              disabled={disabled}
              onChange={e => setText(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter' && !e.shiftKey && !paletteOpen) { e.preventDefault(); void submit(); }
              }}
            />
            {agent === 'codex' && (
              <button
                className={`icon-btn mic-btn ${dictating ? 'active' : ''}`}
                title={dictating ? 'Stop dictation' : 'Dictate with Codex'}
                aria-label={dictating ? 'Stop dictation' : 'Start dictation'}
                aria-pressed={dictating}
                disabled={disabled || busy}
                onClick={toggleDictation}
              >
                {dictating
                  ? <span className="mic-stop" />
                  : <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="9" y="2" width="6" height="12" rx="3" /><path d="M5 10a7 7 0 0 0 14 0M12 17v5M8 22h8" /></svg>}
              </button>
            )}
            {busy
              ? <button className="send-btn stop-btn" onClick={onInterrupt} title="Stop" aria-label="Stop">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="6" width="12" height="12" rx="2" /></svg>
                </button>
              : <button className="send-btn" onClick={() => void submit()} disabled={disabled || dictating || submitting || (!text.trim() && !attachments.length)} title="Send" aria-label="Send">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2"><path d="m22 2-7 20-4-9-9-4Z" /><path d="M22 2 11 13" /></svg>
                </button>}
          </div>
          {attachments.length > 0 && (
            <div className="attachment-list">
              {attachments.map((file, index) => (
                <span className="attachment-chip" key={`${file.name}-${index}`}>
                  {file.mime.startsWith('image/') ? <img src={file.data} alt="" /> : <span aria-hidden="true">♪</span>}
                  <span>{file.name}</span>
                  <button onClick={() => setAttachments(current => current.filter((_, item) => item !== index))} aria-label={`Remove ${file.name}`}>×</button>
                </span>
              ))}
            </div>
          )}
          <div className="composer-controls">
            <input
              ref={fileRef}
              className="attachment-input"
              type="file"
              accept="image/*,audio/*"
              multiple
              onChange={event => void addAttachments(event.target.files)}
            />
            <button
              className="icon-btn attachment-btn"
              title="Attach image or audio"
              aria-label="Attach image or audio"
              disabled={disabled || busy}
              onClick={() => fileRef.current?.click()}
            >
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M21.4 11.6 12 21a6 6 0 0 1-8.5-8.5l10-10a4 4 0 0 1 5.7 5.7l-10 10a2 2 0 1 1-2.8-2.8l9.3-9.3" /></svg>
            </button>
            <select
              className="composer-select model-select"
              aria-label="Model"
              title="Model used for the next turn"
              value={selectedModel}
              disabled={disabled}
              onChange={event => onSettingsChange({ model: event.target.value })}
            >
              {models.map(model => <option key={model.id} value={model.id}>{model.label}</option>)}
              {!models.some(model => model.id === selectedModel) && <option value={selectedModel}>{settings.model === 'auto' ? 'Auto' : settings.model}</option>}
            </select>
            <select
              className="composer-select"
              aria-label="Reasoning effort"
              title="Reasoning effort used for the next turn"
              value={settings.effort}
              disabled={disabled}
              onChange={event => onSettingsChange({ effort: event.target.value as SessionSettings['effort'] })}
            >
              {EFFORTS.map(effort => <option key={effort.value} value={effort.value}>{effort.label}</option>)}
            </select>
          </div>
        </div>
        {(dictating || dictationError || attachmentError) && (
          <div className={`composer-hint ${dictationError || attachmentError ? 'error' : ''}`} role="status">
            {attachmentError || dictationStatus}
          </div>
        )}
      </div>
    </div>
  );
}

function readFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error(`Could not read ${file.name}.`));
    reader.readAsDataURL(file);
  });
}

function attachmentBytes(files: MediaAttachment[]): number {
  return files.reduce((sum, file) => sum + Math.ceil((file.data.split(',')[1]?.length ?? 0) * 3 / 4), 0);
}
