import type { FileChange } from './types.js';

const MAX_DIFF_CHARS = 120_000;

export function normalizeFileChanges(raw: unknown): FileChange[] {
  const entries: Array<[string | undefined, unknown]> = Array.isArray(raw)
    ? raw.map(value => [undefined, value])
    : raw && typeof raw === 'object'
      ? Object.entries(raw as Record<string, unknown>)
      : [];

  return entries.flatMap(([fallbackPath, value]) => {
    if (!value || typeof value !== 'object') return [];
    const record = value as Record<string, unknown>;
    const path = stringValue(record.path) ?? fallbackPath;
    if (!path) return [];
    const kind = stringValue(record.kind) ?? stringValue(record.type) ?? 'update';
    const rawDiff = stringValue(record.diff) ?? stringValue(record.unified_diff);
    const content = stringValue(record.content);
    const { additions, deletions } = rawDiff
      ? diffStats(rawDiff)
      : kind === 'add' && content != null
        ? { additions: lineCount(content), deletions: 0 }
        : kind === 'delete' && content != null
          ? { additions: 0, deletions: lineCount(content) }
          : { additions: 0, deletions: 0 };
    return [{
      path,
      kind,
      ...(rawDiff ? { diff: rawDiff.slice(0, MAX_DIFF_CHARS) } : {}),
      additions,
      deletions,
    }];
  });
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function lineCount(value: string): number {
  if (!value) return 0;
  return value.split(/\r?\n/).length - (value.endsWith('\n') ? 1 : 0);
}

function diffStats(diff: string): { additions: number; deletions: number } {
  let additions = 0;
  let deletions = 0;
  for (const line of diff.split(/\r?\n/)) {
    if (line.startsWith('+') && !line.startsWith('+++')) additions++;
    if (line.startsWith('-') && !line.startsWith('---')) deletions++;
  }
  return { additions, deletions };
}
