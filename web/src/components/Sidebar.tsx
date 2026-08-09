import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import type { SessionSummary } from '../types';

interface Props {
  sessions: SessionSummary[];
  activeUid: string | null;
  connected: boolean;
  onSelect: (uid: string) => void;
  onNew: (cwd?: string) => void;
  onClose: () => void;
}

const DISMISSED_KEY = 'cwui-dismissed-priority';
const COLLAPSED_KEY = 'cwui-collapsed-groups';

function loadDismissed(): Set<string> {
  try { return new Set(JSON.parse(localStorage.getItem(DISMISSED_KEY) ?? '[]')); }
  catch { return new Set(); }
}

function loadCollapsed(): Record<string, boolean> {
  try {
    const value = JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? '{}');
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}

export function Sidebar({ sessions, activeUid, connected, onSelect, onNew }: Props) {
  const [q, setQ] = useState('');
  const [dismissed, setDismissed] = useState<Set<string>>(loadDismissed);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>(loadCollapsed);

  useEffect(() => { localStorage.setItem(DISMISSED_KEY, JSON.stringify([...dismissed])); }, [dismissed]);
  useEffect(() => { localStorage.setItem(COLLAPSED_KEY, JSON.stringify(collapsed)); }, [collapsed]);

  const dismiss = (uid: string) => setDismissed(prev => new Set(prev).add(uid));
  const isCollapsed = (key: string, initial: boolean) => q ? false : (collapsed[key] ?? initial);
  const toggle = (key: string, initial: boolean) => {
    setCollapsed(prev => ({ ...prev, [key]: !(prev[key] ?? initial) }));
  };

  const { prioritySessions, claudeSessions, projects, matchCount } = useMemo(() => {
    const lc = q.trim().toLowerCase();
    const filtered = sessions.filter(s =>
      !lc || s.title.toLowerCase().includes(lc) || s.cwd.toLowerCase().includes(lc) || s.projectRoot?.toLowerCase().includes(lc),
    );
    const priority = filtered.filter(s => s.priority && !dismissed.has(s.uid));
    const displayedPriority = new Set(priority.map(s => s.uid));
    const claude = filtered.filter(s => s.agent === 'claude' && !displayedPriority.has(s.uid));
    const codex = filtered.filter(s => s.agent === 'codex' && !displayedPriority.has(s.uid));
    const byProject = new Map<string, SessionSummary[]>();
    for (const session of codex) {
      const root = session.projectRoot ?? session.cwd;
      const group = byProject.get(root) ?? [];
      group.push(session);
      byProject.set(root, group);
    }
    return {
      prioritySessions: priority,
      claudeSessions: claude,
      projects: [...byProject].map(([root, projectSessions]) => ({ root, sessions: projectSessions })),
      matchCount: filtered.length,
    };
  }, [sessions, q, dismissed]);

  const projectsCollapsed = isCollapsed('projects', false);
  const claudeCollapsed = isCollapsed('claude', !claudeSessions.some(s => s.uid === activeUid));

  return (
    <aside className="sidebar">
      <div className="sidebar-head">
        <span className="brand">Codex Web</span>
        <span className="conn-dot" title={connected ? 'connected' : 'disconnected'} style={{ background: connected ? 'var(--success)' : 'var(--danger)' }} />
      </div>

      <div className="sidebar-search">
        <SearchIcon />
        <input placeholder="Search sessions…" value={q} onChange={e => setQ(e.target.value)} />
      </div>

      <button className="new-btn" onClick={() => onNew()}><PlusIcon /> New chat</button>

      <div className="session-list">
        {prioritySessions.length > 0 && (
          <div className="priority-group">
            <div className="group-head priority-head">
              Pinned
            </div>
            {prioritySessions.map(s => (
              <div className="priority-row" key={s.uid}>
                <SessionButton session={s} activeUid={activeUid} onSelect={onSelect} priority />
                <button className="unpin-btn" title="Hide from Pinned" aria-label={`Hide pinned session ${s.title}`} onClick={() => dismiss(s.uid)}>
                  <CloseIcon />
                </button>
              </div>
            ))}
          </div>
        )}

        {projects.length > 0 && (
          <div>
            <GroupButton label="Projects" collapsed={projectsCollapsed} onToggle={() => toggle('projects', false)}>
              <FolderIcon />
            </GroupButton>
            {!projectsCollapsed && projects.map(project => {
              const key = `project:${project.root}`;
              const projectCollapsed = isCollapsed(key, !project.sessions.some(s => s.uid === activeUid));
              return (
                <div className="project-group" key={project.root}>
                  <div className="project-head-row">
                    <GroupButton
                      label={projectName(project.root)}
                      collapsed={projectCollapsed}
                      onToggle={() => toggle(key, !project.sessions.some(s => s.uid === activeUid))}
                      title={project.root}
                      nested
                    />
                    <button className="project-new-btn" onClick={() => onNew(project.root)} title={`New chat in ${projectName(project.root)}`} aria-label={`New chat in ${projectName(project.root)}`}>
                      <PlusIcon />
                    </button>
                  </div>
                  {!projectCollapsed && <SessionRows sessions={project.sessions} activeUid={activeUid} onSelect={onSelect} />}
                </div>
              );
            })}
          </div>
        )}

        {claudeSessions.length > 0 && (
          <div>
            <GroupButton label="Claude Code" collapsed={claudeCollapsed} onToggle={() => toggle('claude', !claudeSessions.some(s => s.uid === activeUid))} />
            {!claudeCollapsed && <SessionRows sessions={claudeSessions} activeUid={activeUid} onSelect={onSelect} />}
          </div>
        )}

        {matchCount === 0 && (
          <div className="session-empty">
            {sessions.length === 0 ? <>No sessions found yet.<br />They appear as your agents run.</> : 'No matching sessions.'}
          </div>
        )}
      </div>
    </aside>
  );
}

function GroupButton({ label, collapsed, onToggle, children, title, nested }: {
  label: string;
  collapsed: boolean;
  onToggle: () => void;
  children?: ReactNode;
  title?: string;
  nested?: boolean;
}) {
  return (
    <button className={`group-head group-toggle ${nested ? 'project-head' : ''}`} onClick={onToggle} aria-expanded={!collapsed} title={title}>
      <ChevronIcon collapsed={collapsed} />
      {children}
      <span className="group-label">{label}</span>
    </button>
  );
}

function SessionRows({ sessions, activeUid, onSelect }: {
  sessions: SessionSummary[];
  activeUid: string | null;
  onSelect: (uid: string) => void;
}) {
  return <>{sessions.map(s => <SessionButton key={s.uid} session={s} activeUid={activeUid} onSelect={onSelect} />)}</>;
}

function SessionButton({ session: s, activeUid, onSelect, priority }: {
  session: SessionSummary;
  activeUid: string | null;
  onSelect: (uid: string) => void;
  priority?: boolean;
}) {
  const pinColorStyle = s.pinColor
    ? ({
        '--pin-color-soft': `${s.pinColor}24`,
        '--pin-color-strong': `${s.pinColor}38`,
      } as CSSProperties)
    : undefined;
  return (
    <button
      className={`session-row ${priority ? 'priority' : ''} ${s.uid === activeUid ? 'active' : ''}`}
      data-pin-color={priority && s.pinColor ? '' : undefined}
      style={pinColorStyle}
      onClick={() => onSelect(s.uid)}
      title={s.cwd}
    >
      <span className="title">{!priority && s.priority && <PinIcon />} {s.title}</span>
      {isWorking(s) && <span className="session-spinner" title="Agent working" aria-label="Agent working" />}
    </button>
  );
}

function isWorking(session: SessionSummary): boolean {
  if (session.liveness !== 'live') return false;
  return !/\b(?:idle|waiting|completed?|stopped|finished|exited)\b/i.test(`${session.live?.status ?? ''} ${session.live?.state ?? ''}`);
}

function projectName(cwd: string): string {
  if (!cwd || cwd === '—') return 'Unknown project';
  const clean = cwd.replace(/\/+$/, '');
  return clean.split('/').pop() || cwd;
}

function SearchIcon() {
  return <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" style={{ color: 'var(--text-faint)' }}><circle cx="11" cy="11" r="8" /><path d="m21 21-4.3-4.3" /></svg>;
}
function PlusIcon() {
  return <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><path d="M12 5v14M5 12h14" /></svg>;
}
function PinIcon() {
  return <svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor" style={{ color: 'var(--text-faint)', verticalAlign: '-1px' }}><path d="M12 2a1 1 0 0 1 1 1v6.382l3.447 1.724A2 2 0 0 1 17.5 13v1a1 1 0 0 1-1 1h-3.5v5l-1 2-1-2v-5H7.5a1 1 0 0 1-1-1v-1a2 2 0 0 1 1.053-1.894L11 9.382V3a1 1 0 0 1 1-1z" /></svg>;
}
function CloseIcon() {
  return <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><path d="M18 6 6 18M6 6l12 12" /></svg>;
}
function FolderIcon() {
  return <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M3 5h6l2 2h10v12H3z" /></svg>;
}
function ChevronIcon({ collapsed }: { collapsed: boolean }) {
  return <svg className="group-chevron" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" style={{ transform: collapsed ? 'rotate(-90deg)' : undefined }}><path d="m6 9 6 6 6-6" /></svg>;
}
