import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { createServer, type CicServer } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { restrictToOwner } from '../src/db.js';
import { isRunning, readDaemonInfo, signInMessage } from '../src/remote.js';

const TOKEN = 'b'.repeat(64);
const FORWARDED = 9123;
let server: CicServer;
let port: number;
let home: string;

beforeAll(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'cic-remote-'));
  process.env.CIC_LOG_LEVEL = 'silent';
  server = await createServer({
    cicHome: home, workspaceRoot: path.join(home, 'ws'), host: '127.0.0.1', port: 0,
    extraAllowedPorts: [], forwardedPorts: [FORWARDED], remote: true, webDist: null, token: TOKEN,
  });
  port = await server.listen();
});

afterAll(async () => {
  await server.close();
  fs.rmSync(home, { recursive: true, force: true });
});

function request(method: string, url: string, headers: Record<string, string>, body?: string) {
  return new Promise<{ status: number; headers: http.IncomingHttpHeaders }>((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: url, headers }, (res) => {
      res.resume();
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

describe('config for remote use', () => {
  it('reads tunnel ports and detects SSH sessions', () => {
    const c = loadConfig({ CIC_HOME: home, CIC_ALLOW_PORTS: '9000, 9001', SSH_CONNECTION: '10.0.0.2 50000 10.0.0.1 22' });
    expect(c.forwardedPorts).toEqual([9000, 9001]);
    expect(c.remote).toBe(true);
    expect(loadConfig({ CIC_HOME: home, SSH_TTY: '/dev/pts/1', CIC_REMOTE: '0' }).remote).toBe(false);
    expect(loadConfig({ CIC_HOME: home, CIC_REMOTE: '1' }).remote).toBe(true);
    expect(loadConfig({ CIC_HOME: home }).remote).toBe(false);
    expect(() => loadConfig({ CIC_HOME: home, CIC_ALLOW_PORTS: '80;81' })).toThrow(/Invalid port/);
  });
});

describe('reaching the daemon through an SSH tunnel on another local port', () => {
  it('accepts loopback Host/Origin on a configured tunnel port, never other hosts', async () => {
    const via = { host: `localhost:${FORWARDED}`, origin: `http://localhost:${FORWARDED}`, 'content-type': 'application/json' };
    const signIn = await request('POST', '/api/session', via, JSON.stringify({ token: TOKEN }));
    expect(signIn.status).toBe(204);
    const cookie = String(signIn.headers['set-cookie']).split(';')[0]!;
    expect(cookie).toMatch(new RegExp(`^cic_session_${FORWARDED}=cs_`));
    expect((await request('GET', '/api/session', { host: `localhost:${FORWARDED}`, cookie })).status).toBe(204);
    // An unlisted port, or a non-loopback name on the listed port, is still refused (DNS rebinding).
    expect((await request('GET', '/api/health', { host: 'localhost:9124' })).status).toBe(403);
    expect((await request('GET', '/api/health', { host: `evil.example:${FORWARDED}` })).status).toBe(403);
    expect((await request('GET', '/api/health', { host: `localhost:${FORWARDED}`, origin: `http://evil.example:${FORWARDED}` })).status).toBe(403);

    const ws = await new Promise<WebSocket>((resolve, reject) => {
      const s = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { host: `localhost:${FORWARDED}`, origin: `http://localhost:${FORWARDED}`, cookie } });
      s.once('open', () => resolve(s));
      s.once('unexpected-response', (_q, r) => reject(new Error(`HTTP ${r.statusCode}`)));
    });
    ws.close();
  });

  it('sends security headers on every response, and no-store on the API', async () => {
    const res = await request('GET', '/api/health', { host: `127.0.0.1:${port}` });
    expect(res.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(res.headers['content-security-policy']).toContain(`ws://127.0.0.1:${port}`);
    expect(res.headers['x-frame-options']).toBe('DENY');
    expect(res.headers['referrer-policy']).toBe('no-referrer');
    expect(res.headers['cache-control']).toBe('no-store');
    // A rejected Host is never echoed back into the policy.
    const bad = await request('GET', '/api/health', { host: 'evil.example' });
    expect(bad.status).toBe(403);
    expect(bad.headers['content-security-policy']).not.toContain('evil');
  });

  it('signs a browser out by expiring its cookie', async () => {
    const res = await request('DELETE', '/api/session', { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}` });
    expect(res.status).toBe(204);
    expect(String(res.headers['set-cookie'])).toMatch(new RegExp(`^cic_session_${port}=;.*Max-Age=0`));
  });
});

describe('sign-in help', () => {
  it('prints a plain link locally and a tunnel recipe over SSH', () => {
    const local = signInMessage({ port: 7777, token: 't0k', remote: false });
    expect(local).toContain('http://127.0.0.1:7777/?token=t0k');
    expect(local).not.toContain('ssh');
    const remote = signInMessage({ port: 7777, token: 't0k', remote: true });
    expect(remote).toMatch(/ssh -N -L 7777:127\.0\.0\.1:7777 (\S+@\S+|-l "[^"]+" \S+)$/m);
    expect(remote).toContain('http://localhost:7777/?token=t0k');
    expect(remote).toContain('CIC_ALLOW_PORTS');
    const forwarded = signInMessage({ port: 7777, token: 't0k', remote: true, forwardedPorts: [9000] });
    expect(forwarded).toContain('ssh -N -L 9000:127.0.0.1:7777');
    expect(forwarded).toContain('http://localhost:9000/?token=t0k');
  });

  it('finds the running daemon from daemon.json', () => {
    fs.writeFileSync(path.join(home, 'daemon.json'), JSON.stringify({ pid: process.pid, port: 7777, token: 'x'.repeat(64) }));
    expect(readDaemonInfo(home)).toEqual({ pid: process.pid, port: 7777, token: 'x'.repeat(64) });
    expect(isRunning(process.pid)).toBe(true);
    fs.writeFileSync(path.join(home, 'daemon.json'), '{"pid":"nope"}');
    expect(readDaemonInfo(home)).toBeNull();
    expect(readDaemonInfo(path.join(home, 'missing'))).toBeNull();
  });

  it.skipIf(process.platform === 'win32')('makes the state folder private to you on shared hosts', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cic-perm-'));
    fs.chmodSync(dir, 0o755);
    restrictToOwner(dir);
    expect(fs.statSync(dir).mode & 0o777).toBe(0o700);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
