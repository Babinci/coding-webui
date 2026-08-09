import { useEffect, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeHighlight from 'rehype-highlight';
import type { AgentKind, ChatMessage, FileChange, MessagePart } from '../types';
import { activitySummary, buildCodexTranscript, commandList, type CodexBlock, type ToolPart } from '../codex-transcript';
import { extractLocalResources, localResource, resourceUrl, type LocalResource } from '../resources';

export function CodexTranscript({ messages, onPreviewResource }: { messages: ChatMessage[]; onPreviewResource?: (resource: LocalResource) => void }) {
  const uid = messages[0]?.uid ?? '';
  return <>{buildCodexTranscript(messages).map(block => <CodexBlockView key={block.key} block={block} uid={uid} onPreviewResource={onPreviewResource} />)}</>;
}

function CodexBlockView({ block, uid, onPreviewResource }: { block: CodexBlock; uid: string; onPreviewResource?: (resource: LocalResource) => void }) {
  if (block.kind === 'message') return <Message message={block.message} agent="codex" sessionUid={uid} onPreviewResource={onPreviewResource} />;
  if (block.kind === 'activity') return <ActivityGroup parts={block.parts} />;
  if (block.kind === 'files') return <FileChangeCard changes={block.changes} status={block.status} />;
  if (block.status !== 'worked') {
    return <div className="work-divider"><span><WorkLabel block={block} /></span><span className="work-rule" /></div>;
  }
  return (
    <details className="codex-work">
      <summary>
        <span><WorkLabel block={block} /></span>
        <Chevron />
        <span className="work-rule" />
      </summary>
      <div className="codex-work-body">
        {block.children?.map(child => <CodexBlockView key={child.key} block={child} uid={uid} onPreviewResource={onPreviewResource} />)}
      </div>
    </details>
  );
}

function WorkLabel({ block }: { block: Extract<CodexBlock, { kind: 'work' }> }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (block.status !== 'working') return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [block.status]);
  const duration = block.status === 'working' && block.startedAt
    ? Math.max(0, now - block.startedAt)
    : block.durationMs;
  const prefix = block.status === 'working' ? 'Working' : block.status === 'stopped' ? 'You stopped' : 'Worked';
  const formatted = duration == null ? '' : formatDuration(duration);
  return <>{prefix}{formatted ? ` for ${formatted}` : ''}</>;
}

export function Message({ message, agent, sessionUid, onPreviewResource }: { message: ChatMessage; agent: AgentKind; sessionUid?: string; onPreviewResource?: (resource: LocalResource) => void }) {
  const parts = agent === 'codex' ? message.parts.filter(visibleCodexPart) : message.parts;
  if (parts.length === 0) return null;
  const auxiliary = parts.every(part => part.kind !== 'text');
  return (
    <div className={`msg ${message.role} ${auxiliary ? 'auxiliary' : ''}`} aria-label={`${message.role} message`}>
      <div className="body">
        <div className="content">
          {parts.map((part, index) => <PartView key={index} part={part} agent={agent} uid={sessionUid ?? message.uid} onPreviewResource={onPreviewResource} />)}
        </div>
      </div>
    </div>
  );
}

function visibleCodexPart(part: MessagePart): boolean {
  if (part.kind === 'tool_result') return false;
  if (part.kind !== 'tool_use') return true;
  return ['command', 'edit', 'image', 'web', 'work'].includes(part.toolName);
}

function PartView({ part, agent, uid, onPreviewResource }: { part: MessagePart; agent: AgentKind; uid: string; onPreviewResource?: (resource: LocalResource) => void }) {
  if (part.kind === 'text') {
    const resources = extractLocalResources(part.text);
    return (
      <>
        <ReactMarkdown
          remarkPlugins={[remarkGfm]}
          rehypePlugins={[rehypeHighlight]}
          components={{
            a: ({ href, children }) => {
              const resource = href ? localResource(href) : undefined;
              return <a
                href={resource && uid ? resourceUrl(uid, resource.path) : href}
                onClick={resource && onPreviewResource ? event => { event.preventDefault(); onPreviewResource(resource); } : undefined}
              >{children}</a>;
            },
          }}
        >
          {part.text}
        </ReactMarkdown>
        {uid && resources.map(resource => <ResourceCard key={resource.path} uid={uid} resource={resource} onPreview={onPreviewResource} />)}
      </>
    );
  }
  if (part.kind === 'reasoning') {
    return (
      <details className="reasoning">
        <summary>{agent === 'codex' ? 'Thinking' : 'Reasoning'}</summary>
        <div style={{ whiteSpace: 'pre-wrap' }}>{part.text}</div>
      </details>
    );
  }
  if (part.kind === 'tool_use') {
    return agent === 'codex'
      ? (part.toolName === 'work' ? null : <ActivityGroup parts={[part]} />)
      : <ToolCard name={part.toolName} input={part.input} />;
  }
  if (part.kind === 'tool_result') {
    return <ToolCard name="result" input={part.content} isError={part.isError} result />;
  }
  if (part.kind === 'file_change') return <FileChangeCard changes={part.changes} status={part.status} />;
  return null;
}

function FileChangeCard({ changes, status }: { changes: FileChange[]; status: string }) {
  const additions = changes.reduce((total, change) => total + change.additions, 0);
  const deletions = changes.reduce((total, change) => total + change.deletions, 0);
  const title = changes.length === 1 && changes[0].kind === 'add' ? `Created ${shortPath(changes[0].path)}` : `Edited ${changes.length} ${changes.length === 1 ? 'file' : 'files'}`;
  return (
    <details className={`file-change-card ${status === 'failed' ? 'failed' : ''}`}>
      <summary>
        <span className="artifact-icon">＋</span>
        <span className="file-change-title">{title}</span>
        <ChangeStats additions={additions} deletions={deletions} />
        <Chevron />
      </summary>
      <div className="file-change-list">
        {changes.map(change => (
          <div className="file-change-row" key={change.path}>
            {change.diff ? (
              <details>
                <summary><code title={change.path}>{shortPath(change.path)}</code><ChangeStats additions={change.additions} deletions={change.deletions} /></summary>
                <pre>{change.diff}</pre>
              </details>
            ) : <><code title={change.path}>{shortPath(change.path)}</code><ChangeStats additions={change.additions} deletions={change.deletions} /></>}
          </div>
        ))}
      </div>
    </details>
  );
}

function ChangeStats({ additions, deletions }: { additions: number; deletions: number }) {
  return <span className="change-stats"><span>+{additions}</span><span>-{deletions}</span></span>;
}

function ResourceCard({ uid, resource, onPreview }: { uid: string; resource: LocalResource; onPreview?: (resource: LocalResource) => void }) {
  const href = resourceUrl(uid, resource.path);
  const label = resource.kind === 'website' ? 'Website' : resource.kind === 'markdown' ? 'Markdown' : resource.kind === 'text' ? 'Text file' : resource.kind.toUpperCase();
  return (
    <div className="resource-card">
      <span className="artifact-icon">{resource.kind === 'image' ? '▧' : resource.kind === 'pdf' ? 'PDF' : resource.kind === 'markdown' || resource.kind === 'text' ? 'TXT' : '◎'}</span>
      <span className="resource-card-copy"><strong>{resource.title}</strong><small>{label}</small></span>
      {onPreview
        ? <button type="button" onClick={() => onPreview(resource)}>Open</button>
        : <a href={href}>Open</a>}
    </div>
  );
}

function shortPath(path: string): string {
  const parts = path.split('/').filter(Boolean);
  return parts.slice(-2).join('/') || path;
}

function ActivityGroup({ parts }: { parts: ToolPart[] }) {
  const details = parts.flatMap(part => {
    if (part.toolName === 'command') return commandList(part.input);
    if (part.toolName === 'edit') return ['Edited files'];
    if (part.toolName === 'image') return ['Viewed an image'];
    if (part.toolName === 'web') return ['Searched the web'];
    return [];
  });
  return (
    <details className="activity activity-group">
      <summary><TerminalIcon /><span>{activitySummary(parts)}</span><Chevron /></summary>
      {details.length > 0 && <div className="activity-items">
        {details.map((detail, index) => <div className="activity-item" key={index}><TerminalIcon /><code>{detail}</code></div>)}
      </div>}
    </details>
  );
}

function formatDuration(milliseconds: number): string {
  if (!Number.isFinite(milliseconds) || milliseconds < 0) return '';
  const seconds = Math.round(milliseconds / 1000);
  const minutes = Math.floor(seconds / 60);
  return minutes ? `${minutes}m ${seconds % 60}s` : `${seconds}s`;
}

function TerminalIcon() {
  return <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><rect x="3" y="4" width="18" height="16" rx="2" /><path d="m7 9 3 3-3 3M12 15h5" /></svg>;
}

function Chevron() {
  return <svg className="disclosure-chevron" width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.4"><path d="m4.5 2.5 3.5 3.5-3.5 3.5" /></svg>;
}

function ToolCard({ name, input, isError, result }: { name: string; input: unknown; isError?: boolean; result?: boolean }) {
  const [open, setOpen] = useState(false);
  const preview = typeof input === 'string' ? input : (() => { try { return JSON.stringify(input); } catch { return String(input); } })();
  return (
    <div className={`tool-card ${open ? 'open' : ''} ${isError ? 'error' : ''}`}>
      <button type="button" className="tc-head" onClick={() => setOpen(value => !value)} aria-expanded={open}>
        <span className="tc-chev">▸</span>
        <span className="tc-name">{result ? '↳ result' : `▶ ${name}`}</span>
        <span className="tc-preview">{preview.replace(/\s+/g, ' ').slice(0, 80)}</span>
      </button>
      {open && <div className="tc-body">{preview}</div>}
    </div>
  );
}
