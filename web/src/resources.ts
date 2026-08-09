export type ResourceKind = 'website' | 'pdf' | 'image' | 'markdown' | 'text';

export interface LocalResource {
  path: string;
  title: string;
  kind: ResourceKind;
}

const RESOURCE_EXTENSIONS: Record<string, ResourceKind> = {
  html: 'website', htm: 'website', pdf: 'pdf',
  png: 'image', jpg: 'image', jpeg: 'image', webp: 'image', gif: 'image', svg: 'image',
  md: 'markdown', markdown: 'markdown', txt: 'text', log: 'text',
};

export function localResource(path: string, title?: string): LocalResource | undefined {
  if (!path.startsWith('/')) return undefined;
  let cleanPath = path.split(/[?#]/, 1)[0];
  try { cleanPath = decodeURIComponent(cleanPath); } catch { /* keep malformed input inert */ }
  const extension = cleanPath.match(/\.([^.\/]+)$/)?.[1]?.toLowerCase();
  const kind = extension && RESOURCE_EXTENSIONS[extension];
  if (!kind) return undefined;
  return {
    path: cleanPath,
    title: title?.trim() || cleanPath.split('/').pop() || cleanPath,
    kind,
  };
}

export function extractLocalResources(markdown: string): LocalResource[] {
  const resources = new Map<string, LocalResource>();
  for (const match of markdown.matchAll(/\[([^\]]+)]\((?:<([^>]+)>|([^\s)]+))(?:\s+["'][^"']*["'])?\)/g)) {
    const resource = localResource(match[2] ?? match[3] ?? '', match[1]);
    if (resource) resources.set(resource.path, resource);
  }
  return [...resources.values()];
}

export function resourceUrl(uid: string, path: string): string {
  return `/api/sessions/${encodeURIComponent(uid)}/resource?path=${encodeURIComponent(path)}`;
}
