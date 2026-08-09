import { useEffect, useMemo, useRef, useState } from 'react';
import type { AgentKind, SkillDescriptor } from '../types';
import { api } from '../api';

interface Props {
  agent: AgentKind;
  query: string;
  onPick: (skillId: string) => void;
  onClose: () => void;
}

/** Searchable slash/`$`-command list. */
export function CommandPalette({ agent, query, onPick, onClose }: Props) {
  const [skills, setSkills] = useState<SkillDescriptor[]>([]);
  const [cursor, setCursor] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => { api.skills(agent).then(r => setSkills(r.skills)).catch(() => setSkills([])); }, [agent]);

  const filtered = useMemo(() => {
    const lc = query.toLowerCase();
    return skills.filter(s => !lc || s.id.toLowerCase().includes(lc) || s.description.toLowerCase().includes(lc));
  }, [skills, query]);

  useEffect(() => { setCursor(0); }, [query]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowDown') { e.preventDefault(); setCursor(c => Math.min(c + 1, Math.max(0, filtered.length - 1))); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); setCursor(c => Math.max(c - 1, 0)); }
      else if (e.key === 'Enter') { if (filtered[cursor]) { e.preventDefault(); onPick(filtered[cursor].id); } }
      else if (e.key === 'Escape') { e.preventDefault(); onClose(); }
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [filtered, cursor, onPick, onClose]);

  const trigger = agent === 'codex' ? '$' : '/';

  return (
    <div className="cmd-palette" ref={listRef}>
      <div className="cmd-palette-head">Slash Commands</div>
      {filtered.length === 0 && <div className="cmd-empty">No skills match "{trigger}{query}"</div>}
      {filtered.map((s, i) => (
        <div
          key={`${s.agent}:${s.id}`}
          className={`cmd-item ${i === cursor ? 'active' : ''}`}
          onMouseEnter={() => setCursor(i)}
          onMouseDown={e => { e.preventDefault(); onPick(s.id); }}
        >
          <span className="cmd-name">{trigger}{s.id}</span>
          <span className="cmd-desc">{s.description}</span>
          <span className="cmd-tag">Personal</span>
        </div>
      ))}
    </div>
  );
}
