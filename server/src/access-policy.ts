import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

const SESSION_COOKIE = 'coding_webui_session';

export interface AccessConfig {
  port: number;
  publicHost: string;
  username: string;
  password: string;
}

export interface AccessRequest {
  host?: string;
  remoteAddress?: string;
  forwardedProto?: string;
  origin?: string;
  authorization?: string;
  cookie?: string;
  url: string;
}

export interface AccessRejection {
  status: 308 | 401 | 403 | 421 | 503;
  location?: string;
}

export function evaluateAccess(request: AccessRequest, config: AccessConfig): AccessRejection | null {
  if (isLoopback(request.remoteAddress) && isLocalAuthority(request.host, config.port)) {
    return request.origin && !isLocalOrigin(request.origin) ? { status: 403 } : null;
  }

  const publicHost = normalizeAuthority(config.publicHost);
  if (!publicHost || !config.password) return { status: 503 };
  if (normalizeAuthority(request.host) !== publicHost) return { status: 421 };
  if (request.forwardedProto !== 'https') return { status: 308, location: `https://${publicHost}${request.url}` };
  if (request.origin && normalizeOriginAuthority(request.origin) !== publicHost) return { status: 403 };
  if (!hasValidSessionCookie(request.cookie, config)
      && !hasValidBasicAuthorization(request.authorization, config)) return { status: 401 };
  return null;
}

export function hasValidBasicAuthorization(authorization: string | undefined, config: AccessConfig): boolean {
  if (!authorization?.startsWith('Basic ')) return false;
  const credentials = Buffer.from(authorization.slice(6), 'base64').toString('utf8');
  const separator = credentials.indexOf(':');
  return separator >= 0
    && secureEqual(credentials.slice(0, separator), config.username)
    && secureEqual(credentials.slice(separator + 1), config.password);
}

export function sessionCookieValue(config: AccessConfig): string {
  return createHmac('sha256', config.password)
    .update(`v1\0${config.username}\0${normalizeAuthority(config.publicHost)}`)
    .digest('base64url');
}

export function sessionCookieHeader(config: AccessConfig): string {
  return `${SESSION_COOKIE}=${sessionCookieValue(config)}; Path=/; Max-Age=2592000; HttpOnly; Secure; SameSite=Strict`;
}

function hasValidSessionCookie(header: string | undefined, config: AccessConfig): boolean {
  const value = header?.split(';').map(part => part.trim()).find(part => part.startsWith(`${SESSION_COOKIE}=`))?.slice(SESSION_COOKIE.length + 1);
  return !!value && secureEqual(value, sessionCookieValue(config));
}

function secureEqual(actual: string, expected: string): boolean {
  const digest = (value: string) => createHash('sha256').update(value).digest();
  return timingSafeEqual(digest(actual), digest(expected));
}

function isLoopback(value: string | undefined): boolean {
  return value === '127.0.0.1' || value === '::1' || value === '::ffff:127.0.0.1';
}

function isLocalAuthority(value: string | undefined, port: number): boolean {
  const authority = normalizeAuthority(value);
  return authority === '127.0.0.1'
    || authority === `127.0.0.1:${port}`
    || authority === 'localhost'
    || authority === `localhost:${port}`
    || authority === '[::1]'
    || authority === `[::1]:${port}`;
}

function normalizeOriginAuthority(value: string): string {
  try {
    const origin = new URL(value);
    return origin.protocol === 'https:' && !origin.username && !origin.password ? origin.host.toLowerCase() : '';
  } catch { return ''; }
}

function isLocalOrigin(value: string): boolean {
  try {
    const origin = new URL(value);
    const port = Number(origin.port || (origin.protocol === 'https:' ? 443 : 80));
    return (origin.protocol === 'http:' || origin.protocol === 'https:')
      && !origin.username && !origin.password && isLocalAuthority(origin.host, port);
  } catch { return false; }
}

function normalizeAuthority(value: string | undefined): string {
  if (!value || /[\s/@]/.test(value)) return '';
  try { return new URL(`http://${value}`).host.toLowerCase(); } catch { return ''; }
}
