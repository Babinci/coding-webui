/**
 * Priority-session detection: the `my_remote` skill (installed globally in
 * ~/.claude/skills and ~/.codex/skills — see coding_webui setup) injects this
 * marker into a session's transcript the moment it's invoked, regardless of
 * what the model does afterward. We just grep the raw transcript for it.
 */
export const PRIORITY_MARKER = 'CODING_WEBUI_PRIORITY_SESSION_V1';

export function hasPriorityMarker(raw: string): boolean {
  return raw.includes(PRIORITY_MARKER);
}
