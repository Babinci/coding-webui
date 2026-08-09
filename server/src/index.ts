/**
 * Coding WebUI server — Fastify + WebSocket. Serves the built frontend from
 * ../web/dist (production) and proxies/bridges Codex + Claude Code on the host.
 */
import { existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import fastifyWebsocket from '@fastify/websocket';
import { spawnSync } from 'node:child_process';
import { store } from './store/session-store.js';
import { registerRoutes } from './routes/index.js';
import { handleConnection, sendSnapshot } from './ws/ws-handler.js';
import { sessions } from './drivers/session-manager.js';
import { appServer } from './drivers/appserver-client.js';
import { evaluateAccess, hasValidBasicAuthorization, sessionCookieHeader } from './access-policy.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const WEB_DIST = join(__dirname, '..', '..', 'web', 'dist');

const HOST = process.env.HOST ?? '127.0.0.1';
const PORT = Number(process.env.PORT ?? 4173);
const PUBLIC_HOST = process.env.PUBLIC_HOST ?? '';
const WEBUI_USERNAME = process.env.WEBUI_USERNAME ?? 'admin';
const WEBUI_PASSWORD = process.env.WEBUI_PASSWORD ?? '';

function which(bin: string): boolean {
  try {
    return spawnSync('command', ['-v', bin], { shell: true }).status === 0;
  } catch {
    return false;
  }
}

async function main(): Promise<void> {
  console.log('[boot] codex present:', which('codex'), '| claude present:', which('claude'));

  const app = Fastify({ logger: { level: process.env.LOG_LEVEL ?? 'info' } });
  await app.register(fastifyWebsocket, { options: { maxPayload: 36 * 1024 * 1024 } });

  // Microphone APIs require a secure context. Keep localhost available over HTTP,
  // but never serve the configured public hostname over plain HTTP.
  app.addHook('onRequest', (req, reply, done) => {
    const forwardedProto = String(req.headers['x-forwarded-proto'] ?? '').split(',')[0]?.trim();
    const config = { port: PORT, publicHost: PUBLIC_HOST, username: WEBUI_USERNAME, password: WEBUI_PASSWORD };
    const rejection = evaluateAccess({
      host: req.headers.host,
      remoteAddress: req.ip,
      forwardedProto: forwardedProto || undefined,
      origin: req.headers.origin,
      authorization: req.headers.authorization,
      cookie: req.headers.cookie,
      url: req.url,
    }, config);
    if (!rejection) {
      if (forwardedProto === 'https' && hasValidBasicAuthorization(req.headers.authorization, config)) {
        reply.header('set-cookie', sessionCookieHeader(config));
      }
      return done();
    }
    if (rejection.location) reply.header('location', rejection.location);
    if (rejection.status === 401) reply.header('www-authenticate', 'Basic realm="Coding WebUI", charset="UTF-8"');
    reply.header('cache-control', 'no-store');
    const message = rejection.status === 401 ? 'Authentication required'
      : rejection.status === 403 ? 'Origin not allowed'
        : rejection.status === 421 ? 'Host not allowed'
          : rejection.status === 503 ? 'PUBLIC_HOST and WEBUI_PASSWORD must be configured for remote access'
            : undefined;
    void reply.code(rejection.status).send(message);
  });

  app.addHook('onSend', (_req, reply, payload, done) => {
    reply
      .header('x-content-type-options', 'nosniff')
      .header('x-frame-options', 'DENY')
      .header('referrer-policy', 'no-referrer')
      .header('permissions-policy', 'microphone=(self), camera=()');
    done(null, payload);
  });

  // API + WS first.
  await registerRoutes(app);
  app.get('/ws', { websocket: true }, (socket, req) => handleConnection(socket as any, req.log, {
    host: req.headers.host ?? 'unknown',
    userAgent: req.headers['user-agent'] ?? 'unknown',
  }));

  // Serve the SPA (production build) if present.
  if (existsSync(WEB_DIST)) {
    await app.register(fastifyStatic, { root: WEB_DIST, decorateReply: true });
    // SPA fallback: non-/api, non-/ws, non-file -> index.html
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api') || req.url.startsWith('/ws')) {
        reply.code(404).send({ error: 'not found' });
      } else {
        reply.sendFile('index.html');
      }
    });
  } else {
    app.get('/', async () => ({ msg: 'web/dist not built. Run `npm run build` in web/, or use the Vite dev server.' }));
  }

  // Initial session refresh, then a periodic poll to keep the sidebar + liveness fresh.
  await store.refresh().catch(e => app.log.error({ err: String(e) }, 'initial session refresh failed'));
  const REFRESH_MS = Number(process.env.REFRESH_MS ?? 5000);
  const refreshTimer = setInterval(() => { store.refresh().catch(() => {}); }, REFRESH_MS);

  // Push live snapshots to all WS clients on a slower cadence.
  const snapshotTimer = setInterval(() => {
    for (const c of app.websocketServer.clients) {
      if ((c as any).isAlive === false) { (c as any).terminate(); continue; }
      (c as any).isAlive = false;
      try { (c as any).ping(); } catch { /* */ }
      sendSnapshot(c as any);
    }
  }, REFRESH_MS * 2);

  try {
    await app.listen({ host: HOST, port: PORT });
    console.log(`\n  Coding WebUI → http://${HOST}:${PORT}\n`);
  } catch (e) {
    app.log.error(e);
    process.exit(1);
  }

  const shutdown = async () => {
    clearInterval(refreshTimer);
    clearInterval(snapshotTimer);
    await sessions.disposeAll();
    await appServer.dispose();
    await app.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch(e => { console.error(e); process.exit(1); });
