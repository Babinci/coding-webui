// Mirror of server/src/types.ts (kept in sync manually).
export type AgentKind = 'claude' | 'codex';
export type Liveness = 'live' | 'idle' | 'history';

export interface SessionSummary {
  uid: string;
  agent: AgentKind;
  sessionId: string;
  title: string;
  cwd: string;
  projectRoot?: string;
  updatedAt: string;
  liveness: Liveness;
  live?: { pid?: number; name?: string; status?: string; state?: string };
  messageCount: number;
  priority: boolean;
  pinColor?: string;
}

export interface SkillDescriptor {
  id: string;
  description: string;
  agent: AgentKind;
}

export interface FileChange {
  path: string;
  kind: 'add' | 'update' | 'delete' | 'move' | string;
  diff?: string;
  additions: number;
  deletions: number;
}

export type MessagePart =
  | { kind: 'text'; text: string }
  | { kind: 'reasoning'; text: string }
  | { kind: 'file_change'; changes: FileChange[]; status: 'completed' | 'failed' | 'inProgress' | string }
  | { kind: 'tool_use'; toolName: string; input: unknown }
  | { kind: 'tool_result'; toolUseId?: string; content: string; isError?: boolean };

export type MessageRole = 'user' | 'assistant' | 'system' | 'developer';

export interface ChatMessage {
  id: string;
  uid: string;
  role: MessageRole;
  parts: MessagePart[];
  model?: string;
  ts: string;
  turnId?: string;
  turnPhase?: 'commentary' | 'final_answer';
  turnStatus?: 'active' | 'completed' | 'interrupted';
  turnStartedAt?: number;
  turnDurationMs?: number;
}

export type StreamEvent =
  | { type: 'message_start'; role: MessageRole; model?: string }
  | { type: 'text_delta'; text: string }
  | { type: 'reasoning_delta'; text: string }
  | { type: 'file_change'; changes: FileChange[]; status: 'completed' | 'failed' | 'inProgress' | string }
  | { type: 'tool_use_start'; toolName: string; toolUseId: string; input?: unknown }
  | { type: 'tool_result'; toolUseId: string; content: string; isError?: boolean }
  | { type: 'message_end' }
  | { type: 'turn_end'; usage?: TurnUsage }
  | { type: 'error'; message: string }
  | { type: 'permission_request'; prompt: string; options: PermissionOption[] };

export type DictationEvent =
  | { type: 'sdp'; sdp: string }
  | { type: 'ready' }
  | { type: 'delta'; text: string }
  | { type: 'done'; text: string }
  | { type: 'closed'; reason?: string }
  | { type: 'error'; message: string };

export interface TurnUsage {
  inputTokens?: number;
  outputTokens?: number;
  reasoningTokens?: number;
  cachedInputTokens?: number;
}

export interface PermissionOption { label: string; value: string; }

export type PermissionMode = 'auto' | 'plan' | 'acceptEdits' | 'bypassPermissions' | 'manual' | 'dontAsk';
export type EffortLevel = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export interface SessionSettings {
  model: string;
  mode: PermissionMode;
  effort: EffortLevel;
}

export type AgentDefaults = Record<AgentKind, SessionSettings>;

export interface ModelDescriptor {
  id: string;
  label: string;
  agent: AgentKind;
  isDefault?: boolean;
}

export interface MediaAttachment {
  name: string;
  mime: string;
  data: string;
}

export interface NewSessionRequest {
  agent: AgentKind;
  cwd: string;
  prompt?: string;
  settings: SessionSettings;
  resumeSessionId?: string;
}
