/** REST routes. WS lives in ws/ws-handler.ts. */
import type { FastifyInstance } from 'fastify';
import { createReadStream } from 'node:fs';
import { basename } from 'node:path';
import { store } from '../store/session-store.js';
import { sessions } from '../drivers/session-manager.js';
import { appServer } from '../drivers/appserver-client.js';
import { listSkills } from '../store/skills.js';
import type { AgentKind } from '../types.js';
import { resolveSessionResource } from '../resources.js';
import { configuredWorkspaceRoots, resolveAllowedCwd } from '../workspaces.js';

const DICTATION_DIAGNOSTIC_STAGES = new Set([
  'clicked', 'unsupported', 'media-requested', 'media-ready', 'peer-ready',
  'offer-ready', 'local-description-ready', 'ice-ready', 'start-requested',
  'answer-received', 'answer-applied', 'realtime-ready', 'transcript-received',
  'connection-failed', 'stopped', 'failed',
]);

export async function registerRoutes(app: FastifyInstance): Promise<void> {
  // ---- Sessions ----
  app.get('/api/sessions', async (_req, reply) => {
    const agent = (_req.query as any)?.agent as AgentKind | undefined;
    const liveOnly = ((_req.query as any)?.live ?? '0') === '1';
    let list = store.listSummaries();
    if (agent) list = list.filter(s => s.agent === agent);
    if (liveOnly) list = list.filter(s => s.liveness === 'live');
    return list;
  });

  app.get('/api/sessions/:uid/messages', async (req, reply) => {
    const { uid } = req.params as { uid: string };
    return { uid, messages: await store.getMessages(uid) };
  });

  app.get('/api/sessions/:uid/resource', async (req, reply) => {
    const { uid } = req.params as { uid: string };
    const requestedPath = String((req.query as { path?: unknown }).path ?? '');
    const summary = store.getSummary(uid);
    if (!summary) return reply.code(404).send({ error: 'session not found' });
    try {
      const resource = await resolveSessionResource(requestedPath, [summary.projectRoot ?? '', summary.cwd], configuredWorkspaceRoots());
      const filename = encodeURIComponent(basename(resource.path));
      return reply
        .header('content-type', resource.mime)
        .header('content-length', String(resource.size))
        .header('content-disposition', `inline; filename*=UTF-8''${filename}`)
        .header('x-content-type-options', 'nosniff')
        .header('content-security-policy', "sandbox; default-src 'none'; img-src 'self' data: blob:; media-src 'self' data: blob:; style-src 'unsafe-inline'; font-src data:")
        .send(createReadStream(resource.path));
    } catch (error) {
      return reply.code(404).send({ error: (error as Error).message });
    }
  });

  app.get('/api/sessions/:uid/settings', async (req) => {
    const { uid } = req.params as { uid: string };
    return { uid, settings: store.getSettings(uid) };
  });

  app.patch('/api/sessions/:uid/settings', async (req, reply) => {
    const { uid } = req.params as { uid: string };
    const body = req.body as Partial<import('../types.js').SessionSettings>;
    const agent = store.getSummary(uid)?.agent ?? agentFromUid(uid);
    const settings = store.setSettings(uid, await normalizeSettings(agent, body));
    sessions.updateSettings(uid, settings);
    return { uid, settings };
  });

  app.post('/api/sessions/:uid/interrupt', async (req, reply) => {
    const { uid } = req.params as { uid: string };
    await sessions.interrupt(uid);
    return { ok: true };
  });

  app.post('/api/sessions/:uid/resolve-approval', async (req, reply) => {
    const { uid } = req.params as { uid: string };
    const { requestId, decision } = req.body as { requestId: string | number; decision: string };
    await sessions.resolveApproval(uid, requestId, decision);
    return { ok: true };
  });

  // ---- New session ----
  app.post('/api/sessions', async (req, reply) => {
    const body = req.body as import('../types.js').NewSessionRequest;
    const requestedCwd = typeof body?.cwd === 'string' ? body.cwd.trim() : '';
    if ((body?.agent !== 'codex' && body?.agent !== 'claude') || !requestedCwd) {
      reply.code(400); return { error: 'agent + cwd required' };
    }
    let cwd: string;
    try { cwd = await resolveAllowedCwd(requestedCwd); }
    catch (error) { return reply.code(400).send({ error: (error as Error).message }); }
    const settings = { ...store.getGlobalDefaults(body.agent), ...await normalizeSettings(body.agent, body.settings ?? {}) };
    const uid = body.agent === 'codex'
      ? `codex:${await appServer.createThread(cwd)}`
      : `claude:new:${Date.now().toString(36)}`;
    store.setSettings(uid, settings);
    store.addRecentCwd(cwd);
    // Legacy callers may still provide the first prompt. The WebUI subscribes
    // first and sends it over WS so no initial stream events can be missed.
    if (typeof body.prompt === 'string' && body.prompt.trim()) sessions.send(uid, cwd, body.prompt, []).catch(() => {});
    return { uid, agent: body.agent, cwd, settings };
  });

  // ---- Defaults + cwds ----
  app.get('/api/defaults', async (req) => {
    const agent = ((req.query as any)?.agent ?? 'claude') as AgentKind;
    return { defaults: store.getGlobalDefaults(agent) };
  });
  app.patch('/api/defaults', async (req) => {
    const agent = (((req.query as any)?.agent ?? 'claude') as AgentKind);
    const body = req.body as Partial<import('../types.js').SessionSettings>;
    return { defaults: store.setGlobalDefaults(agent, await normalizeSettings(agent, body)) };
  });
  app.get('/api/cwds', async () => ({ cwds: store.getRecentCwds() }));

  // ---- Models ----
  app.get('/api/models', async (req) => {
    const agent = (req.query as any)?.agent as AgentKind | undefined;
    return { models: await listModels(agent) };
  });

  // ---- Skills (for the command palette) ----
  app.get('/api/skills', async (req) => {
    const agent = (req.query as any)?.agent as AgentKind | undefined;
    return { skills: await listSkills(agent) };
  });

  // Browser-side stages make device-specific WebRTC stalls visible in server logs.
  // Never send SDP, audio, or transcript content here.
  app.post('/api/diagnostics/dictation', async (req, reply) => {
    const body = req.body as { stage?: unknown; after?: unknown; errorName?: unknown } | undefined;
    const stage = typeof body?.stage === 'string' ? body.stage : '';
    if (!DICTATION_DIAGNOSTIC_STAGES.has(stage)) return reply.code(400).send({ error: 'invalid stage' });
    const after = typeof body?.after === 'string' && DICTATION_DIAGNOSTIC_STAGES.has(body.after) ? body.after : undefined;
    const errorName = typeof body?.errorName === 'string' ? body.errorName.slice(0, 80) : undefined;
    req.log.info({ dictation: { stage, after, errorName }, userAgent: req.headers['user-agent'] ?? 'unknown' }, 'dictation client stage');
    return reply.code(204).send();
  });

  // ---- Health ----
  app.get('/api/health', async () => ({
    ok: true,
    agents: {
      claude: true, // host CLI present (verified at boot in index)
      codex: true,
      appServer: appServerHealthy(),
    },
  }));
}

function appServerHealthy(): boolean {
  return appServer.ready;
}

function agentFromUid(uid: string): AgentKind {
  return uid.startsWith('codex:') ? 'codex' : 'claude';
}

async function normalizeSettings(agent: AgentKind, settings: Partial<import('../types.js').SessionSettings>) {
  if (settings.model === undefined || settings.model === 'auto') return settings;
  const models = await listModels(agent);
  if (models.some(model => model.id === settings.model)) return settings;
  return { ...settings, model: models.find(model => model.isDefault)?.id ?? 'auto' };
}

async function listModels(agent?: AgentKind): Promise<import('../types.js').ModelDescriptor[]> {
  const claude: import('../types.js').ModelDescriptor[] = [
    { id: 'glm-5.2', label: 'GLM-5.2 (fleet default)', agent: 'claude', isDefault: true },
    { id: 'claude-opus-4-8', label: 'Claude Opus 4.8', agent: 'claude' },
    { id: 'claude-sonnet-5', label: 'Claude Sonnet 5', agent: 'claude' },
    { id: 'claude-haiku-4-5-20251001', label: 'Claude Haiku 4.5', agent: 'claude' },
    { id: 'auto', label: 'Auto (CLI-resolved)', agent: 'claude' },
  ];
  if (agent === 'claude') return claude;
  const result = await appServer.request('model/list', { limit: 100, includeHidden: false });
  if (!Array.isArray(result?.data) || result.data.length === 0) throw new Error('Codex returned no picker models');
  const codex: import('../types.js').ModelDescriptor[] = result.data
    .filter((model: any) => typeof model?.id === 'string' && model.id && !model.hidden)
    .map((model: any) => ({
      id: model.id,
      label: typeof model.displayName === 'string' && model.displayName ? model.displayName : model.id,
      agent: 'codex',
      isDefault: model.isDefault === true,
    }));
  if (agent === 'codex') return codex;
  return [...claude, ...codex];
}
