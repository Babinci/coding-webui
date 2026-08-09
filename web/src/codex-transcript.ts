import type { ChatMessage, FileChange, MessagePart } from './types';

export type ToolPart = Extract<MessagePart, { kind: 'tool_use' }>;

export type CodexBlock =
  | { kind: 'message'; key: string; message: ChatMessage }
  | { kind: 'activity'; key: string; parts: ToolPart[] }
  | { kind: 'files'; key: string; changes: FileChange[]; status: string }
  | {
      kind: 'work';
      key: string;
      status: 'working' | 'worked' | 'stopped';
      startedAt?: number;
      durationMs?: number;
      children?: CodexBlock[];
    };

type Atom = { key: string; message: ChatMessage; part: MessagePart };

const ACTIVITY_TOOLS = new Set(['command', 'edit', 'image', 'web']);

function visiblePart(part: MessagePart): boolean {
  if (part.kind === 'tool_result') return false;
  if (part.kind !== 'tool_use') return true;
  return ACTIVITY_TOOLS.has(part.toolName) || part.toolName === 'work';
}

function atoms(messages: ChatMessage[]): Atom[] {
  return messages.flatMap(message => message.parts
    .filter(visiblePart)
    .map((part, index) => ({ key: `${message.id}:${index}`, message, part })));
}

function groupActivity(items: Atom[]): CodexBlock[] {
  const blocks: CodexBlock[] = [];
  let pending: Atom[] = [];
  const flush = () => {
    if (!pending.length) return;
    blocks.push({
      kind: 'activity',
      key: `activity:${pending[0].key}`,
      parts: pending.map(item => item.part as ToolPart),
    });
    pending = [];
  };
  for (const item of items) {
    if (item.part.kind === 'tool_use' && ACTIVITY_TOOLS.has(item.part.toolName)) {
      pending.push(item);
      continue;
    }
    flush();
    blocks.push({
      kind: 'message',
      key: item.key,
      message: { ...item.message, id: item.key, parts: [item.part] },
    });
  }
  flush();
  return blocks;
}

function turnRuns(messages: ChatMessage[]): ChatMessage[][] {
  const runs: ChatMessage[][] = [];
  let current: ChatMessage[] = [];
  let key: string | undefined;
  for (const message of messages) {
    const nextKey = message.turnId ?? (message.role === 'user' ? `legacy:${message.id}` : key);
    if (current.length && nextKey !== key) {
      runs.push(current);
      current = [];
    }
    current.push(message);
    key = nextKey;
  }
  if (current.length) runs.push(current);
  return runs;
}

function buildTurn(messages: ChatMessage[]): CodexBlock[] {
  const items = atoms(messages);
  if (!items.length) return [];
  const firstAssistant = items.findIndex(item => item.message.role === 'assistant');
  const leading = firstAssistant < 0 ? items : items.slice(0, firstAssistant);
  const body = firstAssistant < 0 ? [] : items.slice(firstAssistant);
  const meta = messages.find(message => message.turnId) ?? messages[0];
  const finalIndex = body.findIndex(item => item.message.turnPhase === 'final_answer' && item.part.kind === 'text');
  const legacyWorkIndex = body.findIndex(item => item.part.kind === 'tool_use' && item.part.toolName === 'work');
  const completed = meta.turnStatus === 'completed' && finalIndex >= 0;
  const legacyCompleted = legacyWorkIndex >= 0 && body.slice(legacyWorkIndex + 1).some(item => item.part.kind === 'text');

  if (completed || legacyCompleted) {
    const split = completed ? finalIndex : legacyWorkIndex;
    const fileParts = body.filter(item => item.part.kind === 'file_change');
    const trace = body.slice(0, split).filter(item => item.part.kind !== 'file_change' && !(item.part.kind === 'tool_use' && item.part.toolName === 'work'));
    const final = body.slice(completed ? finalIndex : legacyWorkIndex + 1).filter(item => item.part.kind !== 'file_change');
    const children = groupActivity(trace);
    const legacyInput = legacyWorkIndex >= 0 && body[legacyWorkIndex].part.kind === 'tool_use'
      ? body[legacyWorkIndex].part.input : undefined;
    const legacyDuration = legacyInput && typeof legacyInput === 'object' && 'durationMs' in legacyInput
      ? Number(legacyInput.durationMs) : undefined;
    return [
      ...groupActivity(leading),
      ...(children.length ? [{
        kind: 'work' as const,
        key: `work:${meta.turnId ?? messages[0].id}`,
        status: 'worked' as const,
        durationMs: meta.turnDurationMs ?? legacyDuration,
        children,
      }] : []),
      ...groupActivity(final),
      ...(fileParts.length ? [{
        kind: 'files' as const,
        key: `files:${meta.turnId ?? messages[0].id}`,
        changes: mergeFileChanges(fileParts.flatMap(item => item.part.kind === 'file_change' ? item.part.changes : [])),
        status: fileParts.some(item => item.part.kind === 'file_change' && item.part.status === 'failed') ? 'failed' : 'completed',
      }] : []),
    ];
  }

  const content = groupActivity(body.filter(item => !(item.part.kind === 'tool_use' && item.part.toolName === 'work')));
  if (meta.turnStatus === 'active' && meta.turnStartedAt) {
    return [...groupActivity(leading), {
      kind: 'work', key: `work:${meta.turnId}`, status: 'working', startedAt: meta.turnStartedAt,
    }, ...content];
  }
  if (meta.turnStatus === 'interrupted') {
    return [...groupActivity(leading), {
      kind: 'work', key: `work:${meta.turnId}`, status: 'stopped', durationMs: meta.turnDurationMs,
    }, ...content];
  }
  return groupActivity(items.filter(item => !(item.part.kind === 'tool_use' && item.part.toolName === 'work')));
}

export function mergeFileChanges(changes: FileChange[]): FileChange[] {
  const merged = new Map<string, FileChange>();
  for (const change of changes) merged.set(change.path, change);
  return [...merged.values()];
}

export function buildCodexTranscript(messages: ChatMessage[]): CodexBlock[] {
  return turnRuns(messages).flatMap(buildTurn);
}

export function commandList(input: unknown): string[] {
  if (typeof input === 'string') return [input];
  if (Array.isArray(input)) return input.map(String);
  if (input && typeof input === 'object') {
    const value = 'commands' in input ? input.commands : 'command' in input ? input.command : undefined;
    if (Array.isArray(value)) return value.map(String);
    if (typeof value === 'string') return [value];
  }
  return [];
}

export function activitySummary(parts: ToolPart[]): string {
  const categories = new Map<string, number>();
  const add = (name: string) => categories.set(name, (categories.get(name) ?? 0) + 1);
  for (const part of parts) {
    if (part.toolName === 'edit') { add('edit'); continue; }
    if (part.toolName === 'image') { add('image'); continue; }
    if (part.toolName === 'web') { add('web'); continue; }
    const commands = commandList(part.input);
    if (!commands.length) { add('command'); continue; }
    for (const command of commands) classifyCommand(command).forEach(add);
  }
  const labels: string[] = [];
  const count = (name: string) => categories.get(name) ?? 0;
  if (count('tool')) labels.push(count('tool') === 1 ? 'Loaded a tool' : 'Loaded tools');
  if (count('edit')) labels.push(count('edit') === 1 ? 'Edited a file' : 'Edited files');
  if (count('read')) labels.push('Read files');
  if (count('command')) labels.push(count('command') === 1 ? 'Ran a command' : 'Ran commands');
  if (count('web')) labels.push('Searched the web');
  if (count('image')) labels.push(count('image') === 1 ? 'Viewed an image' : 'Viewed images');
  return labels.map((label, index) => index ? label[0].toLowerCase() + label.slice(1) : label).join(', ') || 'Used tools';
}

function classifyCommand(command: string): string[] {
  const kinds = new Set<string>();
  if (/(?:^|[\s/])(?:\.codex|\.agents|\.claude)?\/?skills\/[^\s;]+\/SKILL\.md\b/i.test(command)) kinds.add('tool');
  if (/\b(?:cat|sed|head|tail|rg|grep|find|fd|ls|tree|wc|jq)\b|\bgit\s+(?:status|diff|log|show)\b/.test(command)) kinds.add('read');
  const externalGet = /\bcurl\b[^\n]*(?:https?:\/\/)(?!localhost\b|127\.0\.0\.1\b)/i.test(command)
    && !/(?:--data(?:-binary|-raw|-urlencode)?|--json|--form|--upload-file|-X\s*(?:POST|PUT|PATCH|DELETE)|--request\s*(?:POST|PUT|PATCH|DELETE))\b/i.test(command);
  if (externalGet) kinds.add('web');
  // ponytail: ambiguous compound shell stays a command; add a shell parser only if labels prove materially wrong.
  const onlyReadOrWeb = /^\s*(?:(?:[A-Za-z_][A-Za-z0-9_]*=[^;]+;\s*)?(?:(?:cat|sed|head|tail|rg|grep|find|fd|ls|tree|wc|jq|sort|uniq|cut|tr)\b|git\s+(?:status|diff|log|show)\b|curl\b))/i.test(command)
    && !/\b(?:for|while|git\s+(?:fetch|clone|pull|push|commit)|npm|pnpm|yarn|docker|uv\s+run|python|node|make|cargo)\b/.test(command);
  if (!onlyReadOrWeb) kinds.add('command');
  return [...kinds];
}
