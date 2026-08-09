/**
 * Lists locally-installed skills (`~/.claude/skills/<name>/SKILL.md`,
 * `~/.codex/skills/<name>/SKILL.md`) for the command palette. Same file
 * format on both sides: YAML-ish frontmatter with `name` + `description`.
 */
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { homedir } from 'node:os';
import type { AgentKind, SkillDescriptor } from '../types.js';

const CLAUDE_SKILLS = join(homedir(), '.claude', 'skills');
const CODEX_SKILLS = join(homedir(), '.codex', 'skills');

function parseFrontmatter(md: string): { name?: string; description?: string } {
  const m = md.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!m) return {};
  const lines = m[1].split(/\r?\n/);
  const result: Record<string, string> = {};
  let i = 0;
  while (i < lines.length) {
    const kv = lines[i].match(/^([a-zA-Z_-]+):\s*(.*)$/);
    if (!kv) { i++; continue; }
    const key = kv[1];
    let val = kv[2].trim();
    if (val === '>' || val === '|') {
      i++;
      const collected: string[] = [];
      while (i < lines.length && (lines[i].startsWith(' ') || lines[i].trim() === '')) {
        collected.push(lines[i].trim());
        i++;
      }
      result[key] = collected.join(' ').trim();
      continue;
    }
    result[key] = val.replace(/^"(.*)"$/, '$1').replace(/^'(.*)'$/, '$1');
    i++;
  }
  return { name: result.name, description: result.description };
}

async function listSkillsIn(dir: string, agent: AgentKind): Promise<SkillDescriptor[]> {
  let entries: import('node:fs').Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: SkillDescriptor[] = [];
  await Promise.all(entries.filter(e => e.isDirectory() && !e.name.startsWith('.')).map(async (e) => {
    try {
      const raw = await readFile(join(dir, e.name, 'SKILL.md'), 'utf8');
      const fm = parseFrontmatter(raw);
      out.push({ id: fm.name ?? e.name, description: fm.description ?? '', agent });
    } catch { /* not a skill dir */ }
  }));
  out.sort((a, b) => a.id.localeCompare(b.id));
  return out;
}

export async function listSkills(agent?: AgentKind): Promise<SkillDescriptor[]> {
  if (agent === 'claude') return listSkillsIn(CLAUDE_SKILLS, 'claude');
  if (agent === 'codex') return listSkillsIn(CODEX_SKILLS, 'codex');
  const [claude, codex] = await Promise.all([
    listSkillsIn(CLAUDE_SKILLS, 'claude'),
    listSkillsIn(CODEX_SKILLS, 'codex'),
  ]);
  return [...claude, ...codex];
}
