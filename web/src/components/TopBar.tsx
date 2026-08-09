interface Props {
  summary: { title: string } | null;
  title?: string;
  onToggleSidebar: () => void;
  onOpenSettings: () => void;
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
}

export function TopBar({ summary, title, onToggleSidebar, onOpenSettings, theme, onToggleTheme }: Props) {
  return (
    <div className="topbar">
      <button className="icon-btn sidebar-toggle" onClick={onToggleSidebar} title="Toggle sidebar (Ctrl+B)" aria-label="Toggle sidebar">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><rect x="3" y="3" width="18" height="18" rx="3" /><path d="M9 3v18" /></svg>
      </button>
      {summary && <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M3 5h6l2 2h10v12H3z" /></svg>}
      <span className="title">{title ?? summary?.title ?? 'Select or start a session'}</span>
      {summary && <button className="icon-btn" onClick={onOpenSettings} title="More settings" aria-label="More settings">
        <svg width="17" height="17" viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="1.6" /><circle cx="12" cy="12" r="1.6" /><circle cx="19" cy="12" r="1.6" /></svg>
      </button>}
      <button className="icon-btn" onClick={onToggleTheme} title="Toggle theme" aria-label="Toggle theme">
        {theme === 'dark'
          ? <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></svg>
          : <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" /></svg>}
      </button>
    </div>
  );
}
