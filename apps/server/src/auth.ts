import crypto from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';
import { SESSION_COOKIE } from '@cic/protocol';

export function generateToken(): string {
  return crypto.randomBytes(32).toString('hex');
}

/** Constant-time comparison so the token can't be guessed byte by byte. */
export function tokenMatches(expected: string, given: string | undefined | null): boolean {
  if (typeof given !== 'string' || given.length === 0) return false;
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(given, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const piece of header.split(';')) {
    const part = piece.trim();
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    if (!key) continue;
    const raw = part.slice(eq + 1).trim();
    try {
      out[key] = decodeURIComponent(raw);
    } catch {
      out[key] = raw;
    }
  }
  return out;
}

/**
 * Session cookie name for the port the browser reached us on. Browsers share
 * cookies across all ports of a host, so a per-port name stops a local daemon
 * and an SSH-forwarded one (say localhost:7777 and localhost:9000) from
 * overwriting each other's sessions.
 */
export function sessionCookieName(host: string | undefined): string {
  const port = /:(\d{1,5})$/.exec(host ?? '')?.[1] ?? '80';
  return `${SESSION_COOKIE}_${port}`;
}

export function sessionCookie(secret: string, host: string | undefined, secure = false): string {
  // HttpOnly: page scripts can't read it. SameSite=Strict: other sites can't ride it.
  // Secure over https. The value is a per-person session secret (only its hash is
  // stored); sessions end when unused for 30 days, on sign-out, or when revoked.
  return `${sessionCookieName(host)}=${encodeURIComponent(secret)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${30 * 24 * 3600}${secure ? '; Secure' : ''}`;
}

/** Expires the session cookie (sign out). */
export function clearedSessionCookie(host: string | undefined): string {
  return `${sessionCookieName(host)}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`;
}

/**
 * Headers for every response. The UI shows code from repositories you may not
 * have written, and a script injected into it would have shell access through
 * the agent panes, so the page may only run our own scripts (CSP), can't be
 * framed by other sites, and never leaks its URL in a Referer.
 */
export function securityHeaders(allowedHost: string | null, secure = false): Record<string, string> {
  const csp = [
    "default-src 'self'",
    "script-src 'self'",
    // Monaco and xterm insert <style> elements at runtime.
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "worker-src 'self' blob:",
    `connect-src 'self'${allowedHost ? ` ${secure ? 'wss' : 'ws'}://${allowedHost}` : ''}`,
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
  return {
    'content-security-policy': csp,
    'x-frame-options': 'DENY',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'cross-origin-opener-policy': 'same-origin',
    'cross-origin-resource-policy': 'same-origin',
    'permissions-policy': 'camera=(), microphone=(), geolocation=(), usb=(), serial=()',
  };
}

/**
 * Guards a loopback server against DNS rebinding and cross-site requests.
 * Only Host headers naming loopback on our own ports are accepted, and a
 * browser Origin (when present) must be one of those same loopback origins.
 */
export class RequestGuard {
  private readonly hosts: Set<string>;
  private readonly origins: Set<string>;
  /** Hosts reached over https (Tailscale Serve, LAN mode). */
  private readonly secureHosts: Set<string>;

  /**
   * @param ports loopback ports we answer on (ours, the dev server, SSH tunnel ports)
   * @param publicOrigins exact https origins the owner shared CIC on (e.g. https://laptop.tail1234.ts.net)
   */
  constructor(ports: number[], publicOrigins: string[] = []) {
    this.hosts = new Set();
    this.origins = new Set();
    this.secureHosts = new Set();
    for (const port of ports) {
      for (const name of ['127.0.0.1', 'localhost', '[::1]']) {
        const host = `${name}:${port}`;
        this.hosts.add(host);
        this.origins.add(`http://${host}`);
      }
    }
    for (const raw of publicOrigins) {
      let u: URL;
      try {
        u = new URL(raw);
      } catch {
        continue;
      }
      if (u.protocol !== 'https:') continue;
      const host = u.host.toLowerCase();
      this.hosts.add(host);
      // Browsers omit :443 from Host, but some clients send it.
      if (!u.port) this.hosts.add(`${host}:443`);
      this.secureHosts.add(host);
      this.secureHosts.add(`${host}:443`);
      this.origins.add(u.origin.toLowerCase());
    }
  }

  /** The browser reached us over https (so cookies get Secure and sockets are wss). */
  isSecureHost(host: string | undefined): boolean {
    return typeof host === 'string' && this.secureHosts.has(host.toLowerCase());
  }

  /** The validated Host header, or null. */
  allowedHost(host: string | undefined): string | null {
    return this.hostAllowed(host) ? host!.toLowerCase() : null;
  }

  hostAllowed(host: string | undefined): boolean {
    return typeof host === 'string' && this.hosts.has(host.toLowerCase());
  }

  /** Missing Origin is allowed (non-browser clients); a present one must match. */
  originAllowed(origin: string | undefined): boolean {
    if (origin === undefined) return true;
    return this.origins.has(origin.toLowerCase());
  }

  /** Token from the session cookie or an `Authorization: Bearer` header. */
  static presentedToken(headers: IncomingHttpHeaders): string | null {
    return RequestGuard.bearer(headers) ?? RequestGuard.sessionSecret(headers);
  }

  static bearer(headers: IncomingHttpHeaders): string | null {
    const auth = headers.authorization;
    return typeof auth === 'string' && auth.startsWith('Bearer ') ? auth.slice(7).trim() : null;
  }

  static sessionSecret(headers: IncomingHttpHeaders): string | null {
    return parseCookies(headers.cookie)[sessionCookieName(headers.host)] ?? null;
  }
}
