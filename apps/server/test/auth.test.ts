import { describe, expect, it } from 'vitest';
import { RequestGuard, clearedSessionCookie, generateToken, parseCookies, sessionCookie, securityHeaders, sessionCookieName, tokenMatches } from '../src/auth.js';

describe('tokens', () => {
  it('generates 256-bit hex tokens that differ', () => {
    const a = generateToken();
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(generateToken()).not.toBe(a);
  });

  it('matches only the exact token', () => {
    const t = generateToken();
    expect(tokenMatches(t, t)).toBe(true);
    expect(tokenMatches(t, t.slice(0, -1))).toBe(false);
    expect(tokenMatches(t, t + 'a')).toBe(false);
    expect(tokenMatches(t, '')).toBe(false);
    expect(tokenMatches(t, null)).toBe(false);
    expect(tokenMatches(t, undefined)).toBe(false);
  });
});

describe('cookies', () => {
  it('parses cookie headers', () => {
    expect(parseCookies('a=1; cic_session=abc%20d; b=')).toEqual({ a: '1', cic_session: 'abc d', b: '' });
    expect(parseCookies(undefined)).toEqual({});
    expect(parseCookies('junk; =x')).toEqual({});
  });

  it('builds a hardened session cookie, named for the port the browser used', () => {
    const c = sessionCookie('tok', '127.0.0.1:7777');
    expect(c).toContain('cic_session_7777=tok');
    expect(sessionCookieName('localhost:9000')).toBe('cic_session_9000');
    expect(sessionCookieName(undefined)).toBe('cic_session_80');
    expect(clearedSessionCookie('localhost:9000')).toMatch(/^cic_session_9000=;.*Max-Age=0/);
    expect(c).toContain('HttpOnly');
    expect(c).toContain('SameSite=Strict');
  });
});

describe('RequestGuard', () => {
  const guard = new RequestGuard([7777, 5173]);

  it('accepts loopback hosts on our ports only', () => {
    expect(guard.hostAllowed('127.0.0.1:7777')).toBe(true);
    expect(guard.hostAllowed('localhost:5173')).toBe(true);
    expect(guard.hostAllowed('[::1]:7777')).toBe(true);
    expect(guard.hostAllowed('LOCALHOST:7777')).toBe(true);
    expect(guard.hostAllowed('evil.com:7777')).toBe(false); // DNS rebinding
    expect(guard.hostAllowed('127.0.0.1:8080')).toBe(false);
    expect(guard.hostAllowed('127.0.0.1')).toBe(false);
    expect(guard.hostAllowed(undefined)).toBe(false);
  });

  it('accepts missing or loopback origins only', () => {
    expect(guard.originAllowed(undefined)).toBe(true);
    expect(guard.originAllowed('http://127.0.0.1:7777')).toBe(true);
    expect(guard.originAllowed('http://evil.com')).toBe(false);
    expect(guard.originAllowed('null')).toBe(false);
    expect(guard.originAllowed('https://127.0.0.1:7777')).toBe(false);
  });

  it('reads tokens from bearer header or cookie', () => {
    expect(RequestGuard.presentedToken({ authorization: 'Bearer abc' })).toBe('abc');
    expect(RequestGuard.presentedToken({ host: '127.0.0.1:7777', cookie: 'cic_session_7777=xyz' })).toBe('xyz');
    // A session cookie for another port of the same host (another daemon) is not ours.
    expect(RequestGuard.presentedToken({ host: '127.0.0.1:7777', cookie: 'cic_session_9000=xyz' })).toBeNull();
    expect(RequestGuard.presentedToken({})).toBeNull();
  });

  it('returns the validated Host for echoing into headers', () => {
    expect(guard.allowedHost('LOCALHOST:7777')).toBe('localhost:7777');
    expect(guard.allowedHost('evil.example:7777')).toBeNull();
    expect(guard.allowedHost(undefined)).toBeNull();
  });
});

describe('security headers', () => {
  it('lock the page to its own scripts, forbid framing and never send a Referer', () => {
    const h = securityHeaders('127.0.0.1:7777');
    const csp = h['content-security-policy']!;
    expect(csp).toContain("script-src 'self'");
    expect(csp).not.toMatch(/script-src[^;]*unsafe/);
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain('connect-src \'self\' ws://127.0.0.1:7777');
    expect(h['x-frame-options']).toBe('DENY');
    expect(h['referrer-policy']).toBe('no-referrer');
    expect(h['x-content-type-options']).toBe('nosniff');
    expect(securityHeaders(null)['content-security-policy']).toContain("connect-src 'self';");
  });
});
