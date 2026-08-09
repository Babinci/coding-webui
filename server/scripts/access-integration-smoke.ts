import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { request as httpRequest } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

const serverRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const port = await freePort();
const publicHost = 'code.example.test';
const username = 'owner';
const password = 'correct horse battery staple';
const authorization = `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`;
const child = spawn(process.execPath, ['dist/index.js'], {
  cwd: serverRoot,
  env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), PUBLIC_HOST: publicHost, WEBUI_USERNAME: username, WEBUI_PASSWORD: password, REFRESH_MS: '60000', LOG_LEVEL: 'error' },
  stdio: ['ignore', 'ignore', 'pipe'],
});
let stderr = '';
child.stderr.setEncoding('utf8');
child.stderr.on('data', chunk => { stderr += chunk; });

try {
  await waitForServer(port);
  const headers = { host: publicHost, 'x-forwarded-proto': 'https' };
  const hostileLocalOrigin = { host: `127.0.0.1:${port}`, origin: 'https://evil.example.test' };
  assert.equal((await get(port, '/api/health', hostileLocalOrigin)).status, 403);
  await expectWsRejected(port, hostileLocalOrigin, 403);
  assert.equal((await get(port, '/api/health', headers)).status, 401);
  assert.equal((await get(port, '/api/health', { ...headers, authorization, origin: 'https://evil.example.test' })).status, 403);
  const authenticated = await get(port, '/api/health', { ...headers, authorization });
  assert.equal(authenticated.status, 200);
  const cookie = authenticated.headers['set-cookie']?.[0];
  assert.match(cookie ?? '', /^coding_webui_session=.*HttpOnly; Secure; SameSite=Strict$/);
  assert.equal((await get(port, '/api/health', { ...headers, cookie: cookie!.split(';')[0] })).status, 200);
  assert.equal((await get(port, '/chat', { host: publicHost, 'x-forwarded-proto': 'http' })).status, 308);

  await expectWsRejected(port, headers, 401);
  const hello = await openWs(port, { ...headers, cookie: cookie!.split(';')[0], origin: `https://${publicHost}` });
  assert.equal(hello.t, 'hello');
  await expectAttachmentSizedFrameAccepted(port, { ...headers, cookie: cookie!.split(';')[0], origin: `https://${publicHost}` });
  console.log('access integration smoke: ok');
} finally {
  child.kill('SIGTERM');
  await new Promise(resolve => child.once('exit', resolve));
  if (stderr) process.stderr.write(stderr);
}

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => server.listen(0, '127.0.0.1', resolve).once('error', reject));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  await new Promise<void>(resolve => server.close(() => resolve()));
  return port;
}

async function waitForServer(port: number): Promise<void> {
  for (let attempt = 0; attempt < 80; attempt++) {
    try {
      if ((await fetch(`http://127.0.0.1:${port}/api/health`)).ok) return;
    } catch { /* starting */ }
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error(`server did not start on ${port}`);
}

function get(port: number, path: string, headers: Record<string, string>): Promise<{ status: number; headers: import('node:http').IncomingHttpHeaders }> {
  return new Promise((resolve, reject) => {
    const request = httpRequest({ host: '127.0.0.1', port, path, headers }, response => {
      response.resume();
      response.once('end', () => resolve({ status: response.statusCode ?? 0, headers: response.headers }));
    });
    request.once('error', reject);
    request.end();
  });
}

function expectWsRejected(port: number, headers: Record<string, string>, status: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers });
    socket.once('unexpected-response', (_request, response) => {
      try { assert.equal(response.statusCode, status); resolve(); } catch (error) { reject(error); }
    });
    socket.once('open', () => reject(new Error('unauthenticated WebSocket opened')));
    socket.once('error', () => {});
  });
}

function openWs(port: number, headers: Record<string, string>): Promise<any> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers });
    const timer = setTimeout(() => { socket.terminate(); reject(new Error('WebSocket hello timeout')); }, 5000);
    socket.once('message', raw => {
      clearTimeout(timer);
      socket.close();
      resolve(JSON.parse(raw.toString()));
    });
    socket.once('error', reject);
  });
}

function expectAttachmentSizedFrameAccepted(port: number, headers: Record<string, string>): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers });
    const timer = setTimeout(() => { socket.terminate(); reject(new Error('large WebSocket frame timeout')); }, 10_000);
    socket.once('open', () => socket.send(JSON.stringify({ t: 'ping', padding: Buffer.alloc(24 * 1024 * 1024).toString('base64') })));
    socket.on('message', raw => {
      if (JSON.parse(raw.toString()).t !== 'pong') return;
      clearTimeout(timer);
      socket.close();
      resolve();
    });
    socket.once('close', code => {
      if (code !== 1000) reject(new Error(`large WebSocket frame closed with ${code}`));
    });
    socket.once('error', reject);
  });
}
