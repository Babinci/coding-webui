import type { StreamEvent, SessionSettings } from '../types.js';

export interface MediaAttachment {
  name: string;
  mime: string;
  path: string;
}

/**
 * One driver per session. Emits canonical StreamEvents to a sink; accepts user
 * text + settings changes + interrupt. Approval requests surface as a
 * `permission_request` StreamEvent; the UI calls resolveApproval().
 */
export interface DriverAdapter {
  readonly uid: string;
  /** Send a user message and stream the resulting turn. Returns when the turn ends. */
  send(text: string, onEvent: (e: StreamEvent) => void, attachments?: MediaAttachment[]): Promise<void>;
  /** Update model/mode/effort (applied to the next turn). */
  updateSettings(settings: SessionSettings): void;
  /** Interrupt the in-flight turn, if any. */
  interrupt(): Promise<void>;
  /** Resolve a pending approval (from a permission_request event). */
  resolveApproval(requestId: string | number, decision: string): Promise<void>;
  /** Clean up. */
  dispose(): Promise<void>;
}
