import type { AgentKind, ChatMessage, ModelDescriptor, NewSessionRequest, SessionSettings, SessionSummary, SkillDescriptor } from './types';

const base = '';
async function jfetch<T>(url: string, init?: RequestInit): Promise<T> {
  const r = await fetch(base + url, { headers: { 'content-type': 'application/json' }, ...init });
  if (!r.ok) throw new Error(`${url} → ${r.status}`);
  return r.json() as Promise<T>;
}

export const api = {
  sessions: (opts?: { agent?: string; live?: boolean }) =>
    jfetch<SessionSummary[]>(`/api/sessions${qs(opts)}`),
  messages: (uid: string) =>
    jfetch<{ uid: string; messages: ChatMessage[] }>(`/api/sessions/${encodeURIComponent(uid)}/messages`),
  settings: (uid: string) =>
    jfetch<{ uid: string; settings: SessionSettings }>(`/api/sessions/${encodeURIComponent(uid)}/settings`),
  setSettings: (uid: string, settings: Partial<SessionSettings>) =>
    jfetch<{ uid: string; settings: SessionSettings }>(`/api/sessions/${encodeURIComponent(uid)}/settings`, { method: 'PATCH', body: JSON.stringify(settings) }),
  interrupt: (uid: string) =>
    jfetch(`/api/sessions/${encodeURIComponent(uid)}/interrupt`, { method: 'POST' }),
  resolveApproval: (uid: string, requestId: string | number, decision: string) =>
    jfetch(`/api/sessions/${encodeURIComponent(uid)}/resolve-approval`, { method: 'POST', body: JSON.stringify({ requestId, decision }) }),
  newSession: (req: NewSessionRequest) =>
    jfetch<{ uid: string }>(`/api/sessions`, { method: 'POST', body: JSON.stringify(req) }),
  defaults: (agent: AgentKind) => jfetch<{ defaults: SessionSettings }>(`/api/defaults${qs({ agent })}`),
  setDefaults: (agent: AgentKind, s: Partial<SessionSettings>) =>
    jfetch<{ defaults: SessionSettings }>(`/api/defaults${qs({ agent })}`, { method: 'PATCH', body: JSON.stringify(s) }),
  cwds: () => jfetch<{ cwds: string[] }>(`/api/cwds`),
  models: (agent?: string) => jfetch<{ models: ModelDescriptor[] }>(`/api/models${qs({ agent })}`),
  skills: (agent?: string) => jfetch<{ skills: SkillDescriptor[] }>(`/api/skills${qs({ agent })}`),
  dictationDiagnostic: (stage: string, after?: string, errorName?: string) => {
    void fetch('/api/diagnostics/dictation', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ stage, after, errorName }),
      keepalive: true,
    }).catch(() => {});
  },
};

function qs(o?: Record<string, unknown>): string {
  if (!o) return '';
  const p = Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => `${k}=${encodeURIComponent(String(v === true ? 1 : v === false ? 0 : v))}`);
  return p.length ? `?${p.join('&')}` : '';
}
