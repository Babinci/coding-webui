import { useEffect, useState } from 'react';
import type { AgentKind, ModelDescriptor, SessionSettings } from '../types';
import { api } from '../api';
import { MODES, EFFORTS } from '../constants';

interface Props {
  open: boolean;
  onClose: () => void;
  uid: string;
  agent: AgentKind;
  settings: SessionSettings;
  onChange: (s: SessionSettings) => void;
  onSetDefaults: (s: SessionSettings) => void;
}

export function SettingsSheet({ open, onClose, uid, agent, settings, onChange, onSetDefaults }: Props) {
  const [scope, setScope] = useState<'session' | 'global'>('session');
  const [models, setModels] = useState<ModelDescriptor[]>([]);

  useEffect(() => { api.models(agent).then(r => setModels(r.models)).catch(() => {}); }, [agent]);

  const update = (patch: Partial<SessionSettings>) => {
    const next = { ...settings, ...patch };
    if (scope === 'session') onChange(next);
    else { onSetDefaults(next); }
  };

  return (
    <>
      {open && <div className="sheet-backdrop" onClick={onClose} />}
      <div className={`sheet ${open ? 'open' : ''}`} role="dialog" aria-label="Session settings">
        <div className="sheet-head">
          <strong>Settings</strong>
          <button className="icon-btn" onClick={onClose} aria-label="Close">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M18 6 6 18M6 6l12 12" /></svg>
          </button>
        </div>
        <div className="sheet-body">
          <div className="scope-toggle">
            <button className={scope === 'session' ? 'active' : ''} onClick={() => setScope('session')}>This session</button>
            <button className={scope === 'global' ? 'active' : ''} onClick={() => setScope('global')}>All sessions (default)</button>
          </div>

          <div className="field">
            <label>Model</label>
            <select className="select" value={settings.model} onChange={e => update({ model: e.target.value })}>
              {models.map(m => <option key={m.id} value={m.id}>{m.label}{m.isDefault ? ' (default)' : ''}</option>)}
              {!models.some(m => m.id === settings.model) && <option value={settings.model}>{settings.model}</option>}
            </select>
          </div>

          <div className="field">
            <label>Permission mode <span style={{ textTransform: 'none', color: 'var(--text-muted)' }}>— Claude</span></label>
            <div className="seg">
              {MODES.map(m => (
                <button key={m.value} className={settings.mode === m.value ? 'active' : ''} onClick={() => update({ mode: m.value })} title={m.desc}>
                  {m.label}
                </button>
              ))}
            </div>
            <div style={{ fontSize: 11, color: 'var(--text-faint)', marginTop: 6 }}>
              {MODES.find(m => m.value === settings.mode)?.desc}
            </div>
          </div>

          <div className="field">
            <label>Effort / thinking</label>
            <div className="seg">
              {EFFORTS.map(e => (
                <button key={e.value} className={settings.effort === e.value ? 'active' : ''} onClick={() => update({ effort: e.value })}>{e.label}</button>
              ))}
            </div>
            <div style={{ fontSize: 11, color: 'var(--text-faint)', marginTop: 6 }}>
              Higher effort = deeper reasoning, slower. Maps to Codex reasoning_effort.
            </div>
          </div>

          <div style={{ fontSize: 11, color: 'var(--text-faint)', borderTop: '1px solid var(--border)', paddingTop: 14 }}>
            Session <code style={{ fontFamily: 'var(--font-mono)' }}>{uid}</code><br />
            Changes apply to the next agent turn.
          </div>
          {window.CodingWebUIAndroid && (
            <button className="select" onClick={() => window.CodingWebUIAndroid?.openSettings()}>
              Change mobile server or login
            </button>
          )}
        </div>
      </div>
    </>
  );
}
