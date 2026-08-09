/**
 * Unified data model — normalizes Codex + Claude Code into one shape.
 * All fields verified against real on-disk/streamed records (probed this session):
 *  - Claude: ~/.claude/projects/<cwd>/<sid>.jsonl  (user/assistant/ai-title; content[] text|tool_use|tool_result)
 *  - Codex:  ~/.codex/sessions/.../*.jsonl         (session_meta/response_item[event_msg]; message/function_call/reasoning)
 */

export type AgentKind = 'claude' | 'codex';

/** Whether a session is currently running on the host, or only a historical transcript. */
export type Liveness = 'live' | 'idle' | 'history';

export interface SessionSummary {
  /** Stable unique id across both agents: `${agent}:${sessionId}` */
  uid: string;
  agent: AgentKind;
  /** Raw tool session id */
  sessionId: string;
  title: string;
  /** Working directory the agent runs in */
  cwd: string;
  /** Stable repository root used only for sidebar grouping. */
  projectRoot?: string;
  /** ISO timestamp of last activity */
  updatedAt: string;
  liveness: Liveness;
  /** Present only when the session is live (from `claude agents --json` / codex app-server). */
  live?: { pid?: number; name?: string; status?: string; state?: string };
  /** Agent-visible message count (for the sidebar badge). */
  messageCount: number;
  /** True for native Codex pins or sessions marked by `/my_remote` / `$my_remote`. */
  priority: boolean;
  /** Validated native Codex sidebar label color. Web mirrors this read-only. */
  pinColor?: string;
}

/** A locally-installed skill (`~/.claude/skills/<name>` or `~/.codex/skills/<name>`), for the command palette. */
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

/** Normalized message parts — mirrors Claude's content[] union plus Codex reasoning. */
export type MessagePart =
  | { kind: 'text'; text: string }
  | { kind: 'reasoning'; text: string }
  | { kind: 'file_change'; changes: FileChange[]; status: 'completed' | 'failed' | 'inProgress' | string }
  | { kind: 'tool_use'; toolName: string; input: unknown }
  | { kind: 'tool_result'; toolUseId?: string; content: string; isError?: boolean };

export type MessageRole = 'user' | 'assistant' | 'system' | 'developer';

export interface ChatMessage {
  /** `${uid}:msg:<seq>` */
  id: string;
  uid: string;
  role: MessageRole;
  parts: MessagePart[];
  /** Model that produced an assistant message, if known. */
  model?: string;
  /** ISO timestamp. */
  ts: string;
  /** Codex protocol metadata; absent for Claude and legacy records. */
  turnId?: string;
  turnPhase?: 'commentary' | 'final_answer';
  turnStatus?: 'active' | 'completed' | 'interrupted';
  turnStartedAt?: number;
  turnDurationMs?: number;
}

/** A turn's worth of streamed deltas from a driver. */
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

export interface TurnUsage {
  inputTokens?: number;
  outputTokens?: number;
  reasoningTokens?: number;
  cachedInputTokens?: number;
}

export interface PermissionOption {
  label: string;
  value: string;
}

/** Runtime settings a user can change per-session from the UI. */
export interface SessionSettings {
  model: string;
  /** Claude: permission mode. Codex: maps to approval policy. */
  mode: PermissionMode;
  effort: EffortLevel;
}

export type AgentDefaults = Record<AgentKind, SessionSettings>;

// Full set verified via `claude --help` (choices) on v2.1.200. Default = 'auto'.
export type PermissionMode = 'auto' | 'plan' | 'acceptEdits' | 'bypassPermissions' | 'manual' | 'dontAsk';
export type EffortLevel = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

/** Available models for an agent, for the model picker. */
export interface ModelDescriptor {
  id: string;
  label: string;
  agent: AgentKind;
  /** If true this is the account-resolved default (e.g. Claude 'auto'). */
  isDefault?: boolean;
}

/** Request to start a brand-new session from the UI. */
export interface NewSessionRequest {
  agent: AgentKind;
  cwd: string;
  prompt?: string;
  settings: SessionSettings;
  /** Optional existing session to resume; if absent a fresh session starts. */
  resumeSessionId?: string;
}
