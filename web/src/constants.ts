import type { EffortLevel, PermissionMode } from './types';

/** Order + copy follows the CLI command palette. */
export const MODES: { value: PermissionMode; label: string; desc: string }[] = [
  { value: 'manual', label: 'Ask before edits', desc: 'Ask for approval before making each edit' },
  { value: 'acceptEdits', label: 'Edit automatically', desc: 'Edit your selected text or the whole file' },
  { value: 'plan', label: 'Plan mode', desc: 'Explore the code and present a plan before editing' },
  { value: 'auto', label: 'Auto mode', desc: 'Automatically choose the best permission mode for each task' },
  { value: 'bypassPermissions', label: 'Bypass', desc: 'Skip all permission checks (risky)' },
  { value: 'dontAsk', label: "Don't ask", desc: 'No prompts, deny automatically if unsure' },
];

export const EFFORTS: { value: EffortLevel; label: string }[] = [
  { value: 'low', label: 'Light' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
  { value: 'xhigh', label: 'Extra High' },
  { value: 'max', label: 'Max' },
];
