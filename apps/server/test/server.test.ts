import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { createServer, type CicServer } from '../src/app.js';

const TOKEN = 'a'.repeat(64);
let server: CicServer;
let port: number;
let home: string;
let work: string;

beforeAll(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'cic-home-'));
  work = fs.mkdtempSync(path.join(os.tmpdir(), 'cic-work-'));
  process.env.CIC_LOG_LEVEL = 'silent';
  const web = path.join(work, 'web');
  fs.mkdirSync(path.join(web, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(web, 'index.html'), '<!doctype html><title>CIC</title>');
  fs.writeFileSync(path.join(web, 'assets', 'a-1.js'), 'plain');
  fs.writeFileSync(path.join(web, 'assets', 'a-1.js.br'), 'compressed');
  server = await createServer({
    cicHome: home,
    workspaceRoot: path.join(home, 'workspaces'),
    host: '127.0.0.1',
    port: 0,
    extraAllowedPorts: [],
    webDist: web,
    token: TOKEN,
  });
  port = await server.listen();
});

afterAll(async () => {
  await server.close();
  fs.rmSync(home, { recursive: true, force: true });
  fs.rmSync(work, { recursive: true, force: true });
});

/** Raw HTTP so we control the Host header exactly (fetch forbids setting it). */
function request(
  method: string,
  url: string,
  headers: Record<string, string> = {},
  body?: string,
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, method, path: url, headers: { host: `127.0.0.1:${port}`, ...headers } },
      (res) => {
        let data = '';
        res.on('data', (c) => (data += c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: data }));
      },
    );
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

/** Sign in with the daemon token; returns the Cookie header for the new session. */
async function signIn(): Promise<string> {
  const res = await request('POST', '/api/session', { 'content-type': 'application/json', origin: `http://127.0.0.1:${port}` }, JSON.stringify({ token: TOKEN }));
  expect(res.status).toBe(204);
  return String(res.headers['set-cookie']).split(';')[0]!;
}

function connect(headers: Record<string, string>): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers });
    ws.once('open', () => resolve(ws));
    ws.once('unexpected-response', (_req, res) => reject(new Error(`HTTP ${res.statusCode}`)));
    ws.once('error', reject);
  });
}

function rpc(ws: WebSocket, id: string, method: string, params: unknown = {}): Promise<any> {
  return new Promise((resolve) => {
    const onMsg = (raw: WebSocket.RawData) => {
      const msg = JSON.parse(raw.toString());
      if (msg.t === 'res' && msg.id === id) {
        ws.off('message', onMsg);
        resolve(msg);
      }
    };
    ws.on('message', onMsg);
    ws.send(JSON.stringify({ t: 'req', id, method, params }));
  });
}

describe('HTTP', () => {
  it('serves health without auth', async () => {
    const res = await request('GET', '/api/health');
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ ok: true, app: 'cic' });
  });

  it('rejects foreign Host headers (DNS rebinding)', async () => {
    const res = await request('GET', '/api/health', { host: `evil.example:${port}` });
    expect(res.status).toBe(403);
  });

  it('rejects cross-site origins', async () => {
    const res = await request('POST', '/api/session', {
      origin: 'http://evil.example',
      'content-type': 'application/json',
    }, JSON.stringify({ token: TOKEN }));
    expect(res.status).toBe(403);
  });

  it('exchanges a valid token for an HttpOnly cookie, and refuses a bad one', async () => {
    const bad = await request('POST', '/api/session', { 'content-type': 'application/json' }, JSON.stringify({ token: 'nope' }));
    expect(bad.status).toBe(401);
    const good = await request(
      'POST', '/api/session',
      { 'content-type': 'application/json', origin: `http://127.0.0.1:${port}` },
      JSON.stringify({ token: TOKEN }),
    );
    expect(good.status).toBe(204);
    const cookie = String(good.headers['set-cookie']);
    expect(cookie).toMatch(new RegExp(`^cic_session_${port}=cs_`));
    // The cookie carries a session secret, never the daemon token itself.
    expect(cookie).not.toContain(TOKEN);
    expect(cookie).toContain('HttpOnly');
    const check = await request('GET', '/api/session', { cookie: cookie.split(';')[0]! });
    expect(check.status).toBe(204);
    // The raw token as a cookie is not a session.
    expect((await request('GET', '/api/session', { cookie: `cic_session_${port}=${TOKEN}` })).status).toBe(401);
    expect((await request('GET', '/api/session')).status).toBe(401);
  });

  it('requires auth for other API routes', async () => {
    expect((await request('GET', '/api/anything')).status).toBe(401);
  });
});

describe('WebSocket', () => {
  it('refuses connections without a token or from a foreign origin', async () => {
    await expect(connect({})).rejects.toThrow(/401/);
    await expect(connect({ cookie: await signIn(), origin: 'http://evil.example' })).rejects.toThrow(/403/);
  });

  it('serves RPC and pushes project events', async () => {
    const ws = await connect({ cookie: await signIn(), origin: `http://127.0.0.1:${port}` });
    const info = await rpc(ws, '1', 'system.info');
    expect(info).toMatchObject({ ok: true, result: { pid: process.pid, cicHome: home } });

    const changed = new Promise<any>((resolve) => {
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString());
        if (msg.t === 'evt' && msg.topic === 'projects.changed') resolve(msg.data);
      });
    });
    const added = await rpc(ws, '2', 'projects.add', { path: work });
    expect(added).toMatchObject({ ok: true, result: { name: path.basename(work), trusted: false } });
    expect(await changed).toHaveLength(1);

    const missing = await rpc(ws, '3', 'projects.add', { path: path.join(work, 'missing') });
    expect(missing).toMatchObject({ ok: false, error: { code: 'not_found' } });

    const list = await rpc(ws, '4', 'projects.list');
    expect(list.result).toHaveLength(1);
    ws.close();
  });

  it('accepts bearer tokens for non-browser clients', async () => {
    const ws = await connect({ authorization: `Bearer ${TOKEN}` });
    expect((await rpc(ws, '1', 'projects.list')).ok).toBe(true);
    ws.close();
  });
});

describe('serving the web app', () => {
  it('sends compressed files that browsers may keep, and a page they may not', async () => {
    const js = await request('GET', '/assets/a-1.js', { 'accept-encoding': 'gzip, br' });
    expect(js).toMatchObject({ status: 200, body: 'compressed' });
    expect(js.headers).toMatchObject({ 'content-encoding': 'br', 'cache-control': 'public, max-age=31536000, immutable', 'x-content-type-options': 'nosniff' });
    expect(js.headers['content-type']).toContain('javascript');
    expect((await request('GET', '/assets/a-1.js')).body).toBe('plain');
    const page = await request('GET', '/');
    expect(page.headers['cache-control']).toBe('no-cache');
    expect(page.headers['content-security-policy']).toContain("script-src 'self'");
  });
  it('says so when a file of an older version is gone, but serves the page for app addresses', async () => {
    expect((await request('GET', '/assets/old.js')).status).toBe(404);
    expect((await request('GET', '/some/page')).body).toContain('<title>CIC</title>');
    expect((await request('GET', '/../home/cic.db')).body).not.toContain('SQLite');
  });
});
