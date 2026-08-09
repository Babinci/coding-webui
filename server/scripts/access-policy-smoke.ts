import assert from 'node:assert/strict';
import { evaluateAccess, sessionCookieHeader, sessionCookieValue, type AccessConfig, type AccessRequest } from '../src/access-policy.js';

const config: AccessConfig = {
  port: 4173,
  publicHost: 'code.example.test',
  username: 'owner',
  password: 'correct horse battery staple',
};
const authorization = `Basic ${Buffer.from('owner:correct horse battery staple').toString('base64')}`;
const request = (patch: Partial<AccessRequest> = {}): AccessRequest => ({
  host: 'code.example.test',
  remoteAddress: '203.0.113.10',
  forwardedProto: 'https',
  origin: undefined,
  authorization,
  url: '/api/sessions',
  ...patch,
});

assert.equal(evaluateAccess(request(), config), null);
assert.equal(evaluateAccess(request({ authorization: undefined }), config)?.status, 401);
assert.equal(evaluateAccess(request({ authorization: 'Basic invalid' }), config)?.status, 401);
assert.equal(evaluateAccess(request({ host: 'elsewhere.example.test' }), config)?.status, 421);
assert.deepEqual(evaluateAccess(request({ forwardedProto: 'http', url: '/chat?q=1' }), config), {
  status: 308,
  location: 'https://code.example.test/chat?q=1',
});
assert.equal(evaluateAccess(request({ origin: 'https://evil.example.test' }), config)?.status, 403);
assert.equal(evaluateAccess(request({ origin: 'http://code.example.test' }), config)?.status, 403);
assert.equal(evaluateAccess(request({ origin: 'https://code.example.test' }), config), null);
const sessionCookie = sessionCookieValue(config);
assert.equal(evaluateAccess(request({ authorization: undefined, cookie: `other=1; coding_webui_session=${sessionCookie}` }), config), null);
assert.equal(evaluateAccess(request({ authorization: undefined, cookie: 'coding_webui_session=wrong' }), config)?.status, 401);
assert.equal(sessionCookieHeader(config), `coding_webui_session=${sessionCookie}; Path=/; Max-Age=2592000; HttpOnly; Secure; SameSite=Strict`);

// Local access is password-free only when both the socket address and Host are local.
assert.equal(evaluateAccess(request({ host: '127.0.0.1:4173', remoteAddress: '127.0.0.1', forwardedProto: undefined, authorization: undefined }), config), null);
assert.equal(evaluateAccess(request({ host: 'localhost:4173', remoteAddress: '::1', forwardedProto: undefined, authorization: undefined }), config), null);
assert.equal(evaluateAccess(request({ host: 'localhost:4173', remoteAddress: '::1', forwardedProto: undefined, authorization: undefined, origin: 'http://localhost:5173' }), config), null);
assert.equal(evaluateAccess(request({ host: '127.0.0.1:4173', remoteAddress: '127.0.0.1', forwardedProto: undefined, authorization: undefined, origin: 'https://evil.example.test' }), config)?.status, 403);
assert.equal(evaluateAccess(request({ host: '127.0.0.1:4173', remoteAddress: '203.0.113.10', authorization: undefined }), config)?.status, 421);

assert.equal(evaluateAccess(request(), { ...config, password: '' })?.status, 503);
assert.equal(evaluateAccess(request(), { ...config, publicHost: '' })?.status, 503);

console.log('access policy smoke: ok');
