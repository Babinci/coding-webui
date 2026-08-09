import { realpath, stat } from 'node:fs/promises';
import { delimiter, relative, resolve } from 'node:path';

export function configuredWorkspaceRoots(): string[] {
  return (process.env.WEBUI_ALLOWED_ROOTS ?? '').split(delimiter).map(root => root.trim()).filter(Boolean);
}

export async function resolveAllowedCwd(requested: string, configuredRoots = configuredWorkspaceRoots()): Promise<string> {
  if (!requested || !requested.startsWith('/')) throw new Error('an absolute project directory is required');
  const target = await realpath(resolve(requested));
  if (!(await stat(target)).isDirectory()) throw new Error('project path is not a directory');
  if (!configuredRoots.length) return target;
  const roots = await Promise.all(configuredRoots.map(root => realpath(resolve(root)).catch(() => '')));
  if (!roots.some(root => root && isInside(root, target))) throw new Error('project is outside configured workspaces');
  return target;
}

function isInside(root: string, target: string): boolean {
  const path = relative(root, target);
  return path === '' || (!path.startsWith('..') && !path.startsWith('/'));
}
