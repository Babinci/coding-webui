import { realpath, stat } from 'node:fs/promises';
import { dirname, extname, relative, resolve } from 'node:path';
import { resolveAllowedCwd } from './workspaces.js';

const MAX_RESOURCE_BYTES = 32 * 1024 * 1024;
const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.md': 'text/markdown; charset=utf-8',
  '.markdown': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.log': 'text/plain; charset=utf-8',
};

export interface ResolvedResource {
  path: string;
  mime: string;
  size: number;
}

export async function resolveSessionResource(requestedPath: string, roots: string[], allowedWorkspaceRoots: string[] = []): Promise<ResolvedResource> {
  if (!requestedPath || !requestedPath.startsWith('/')) throw new Error('absolute resource path required');
  const mime = MIME_TYPES[extname(requestedPath).toLowerCase()];
  if (!mime) throw new Error('unsupported resource type');
  const target = await realpath(resolve(requestedPath));
  if (allowedWorkspaceRoots.length) {
    try { await resolveAllowedCwd(dirname(target), allowedWorkspaceRoots); }
    catch { throw new Error('resource is outside configured workspaces'); }
  }
  const allowedRoots = await Promise.all(roots.filter(Boolean).map(root => realpath(resolve(root)).catch(() => '')));
  if (!allowedRoots.some(root => root && isInside(root, target))) throw new Error('resource is outside this project');
  const info = await stat(target);
  if (!info.isFile()) throw new Error('resource is not a file');
  if (info.size > MAX_RESOURCE_BYTES) throw new Error('resource is too large');
  return { path: target, mime, size: info.size };
}

function isInside(root: string, target: string): boolean {
  const path = relative(root, target);
  return path === '' || (!path.startsWith('..') && !path.startsWith('/'));
}
