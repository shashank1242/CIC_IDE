import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { createServer, type CicServer } from '../src/app.js';
import { RequestGuard } from '../src/auth.js';
import { LiveTeam } from '../src/team/live.js';
import { normalizeOrigin } from '../src/team/sharing.js';
import { Throttle } from '../src/team/throttle.js';
import { GitHubDeviceFlow } from '../src/team/github.js';
import type { Hub } from '../src/hub.js';

const TOKEN = 'c'.repeat(64);
let server: CicServer;
let port: number;
let home: string;
let repo: string;
let owner: WebSocket;
let projectId: string;

// ---------------------------------------------------------------- a fake GitHub (device flow + /user)
let gh: http.Server;
let ghBase: string;
const ghState = { polls: 0, login: 'Octo-Cat' };
function startFakeGitHub(): Promise<void> {
  gh = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      res.setHeader('content-type', 'application/json');
      if (req.url === '/login/device/code') return res.end(JSON.stringify({ device_code: 'dev123', user_code: 'ABCD-1234', verification_uri: 'https://github.com/login/device', expires_in: 900, interval: 0 }));
      if (req.url === '/login/oauth/access_token') {
        const b = JSON.parse(body);
        if (b.grant_type !== 'urn:ietf:params:oauth:grant-type:device_code' || b.device_code !== 'dev123') return res.end(JSON.stringify({ error: 'bad' }));
        ghState.polls++;
        if (ghState.polls === 1) return res.end(JSON.stringify({ error: 'authorization_pending' }));
        if (ghState.polls === 2) return res.end(JSON.stringify({ error: 'slow_down', interval: 0 }));
        return res.end(JSON.stringify({ access_token: 'gho_test', token_type: 'bearer' }));
      }
      if (req.url === '/user' && req.headers.authorization === 'Bearer gho_test') return res.end(JSON.stringify({ login: ghState.login, id: 583231, name: 'The Octocat' }));
      res.statusCode = 404;
      res.end('{}');
    });
  });
  return new Promise((r) => gh.listen(0, '127.0.0.1', () => {
    ghBase = `http://127.0.0.1:${(gh.address() as { port: number }).port}`;
    r();
  }));
}

// ---------------------------------------------------------------- helpers
function request(method: string, url: string, headers: Record<string, string> = {}, body?: unknown) {
  return new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: any }>((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, method, path: url, headers: { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}`, ...(body ? { 'content-type': 'application/json' } : {}), ...headers } },
      (res) => {
        let d = '';
        res.on('data', (c) => (d += c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: d ? JSON.parse(d) : null }));
      },
    );
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}
const cookieOf = (res: { headers: http.IncomingHttpHeaders }) => String(res.headers['set-cookie']).split(';')[0]!;

function connect(headers: Record<string, string>): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { origin: `http://127.0.0.1:${port}`, ...headers } });
    ws.once('open', () => resolve(ws));
    ws.once('unexpected-response', (_q, r) => reject(new Error(`HTTP ${r.statusCode}`)));
    ws.once('error', reject);
  });
}
let seq = 0;
function call(ws: WebSocket, method: string, params: unknown = {}): Promise<any> {
  const id = String(++seq);
  return new Promise((resolve) => {
    const on = (raw: WebSocket.RawData) => {
      const m = JSON.parse(raw.toString());
      if (m.t === 'res' && m.id === id) {
        ws.off('message', on);
        resolve(m);
      }
    };
    ws.on('message', on);
    ws.send(JSON.stringify({ t: 'req', id, method, params }));
  });
}
function nextEvent(ws: WebSocket, topic: string, pred: (d: any) => boolean = () => true, ms = 5000): Promise<any> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no ${topic} event`)), ms);
    const on = (raw: WebSocket.RawData) => {
      const m = JSON.parse(raw.toString());
      if (m.t === 'evt' && m.topic === topic && pred(m.data)) {
        clearTimeout(timer);
        ws.off('message', on);
        resolve(m.data);
      }
    };
    ws.on('message', on);
  });
}
async function invite(name: string): Promise<string> {
  const r = await call(owner, 'team.createInvite', { name });
  expect(r.ok).toBe(true);
  return r.result.code;
}
async function join(name: string): Promise<{ cookie: string; ws: WebSocket }> {
  const res = await request('POST', '/api/join/invite', {}, { code: await invite(name), name });
  expect(res.status).toBe(204);
  const cookie = cookieOf(res);
  return { cookie, ws: await connect({ cookie }) };
}

beforeAll(async () => {
  await startFakeGitHub();
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'cic-team-'));
  repo = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'cic-team-repo-')));
  fs.writeFileSync(path.join(repo, 'a.py'), 'def a():\n    return 1\n');
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo });
  process.env.CIC_LOG_LEVEL = 'silent';
  server = await createServer({
    cicHome: home, workspaceRoot: path.join(home, 'ws'), host: '127.0.0.1', port: 0, extraAllowedPorts: [], webDist: null, token: TOKEN,
    githubWeb: ghBase, githubApi: ghBase, allowLoopbackLan: true, tailscaleBin: path.join(home, 'no-such-tailscale'),
  });
  port = await server.listen();
  owner = await connect({ cookie: cookieOf(await request('POST', '/api/session', {}, { token: TOKEN })) });
  projectId = (await call(owner, 'projects.add', { path: repo })).result.id;
  await call(owner, 'projects.setTrusted', { id: projectId, trusted: true });
}, 60_000);

afterAll(async () => {
  owner?.close();
  await server?.close();
  gh?.close();
  for (let i = 0; i < 5; i++) {
    try {
      fs.rmSync(home, { recursive: true, force: true });
      break;
    } catch {
      await new Promise((r) => setTimeout(r, 300));
    }
  }
  fs.rmSync(repo, { recursive: true, force: true });
});

describe('people and sessions', () => {
  it('the daemon token makes you the owner', async () => {
    const me = await call(owner, 'team.me');
    expect(me.result).toMatchObject({ role: 'owner', kind: 'owner', online: true });
  });

  it('an invite link makes a member, works once, and only its hash is stored', async () => {
    const code = await invite('Bob');
    expect(code).toMatch(/^ci_/);
    const stored = JSON.stringify(server.db.prepare('SELECT * FROM invites').all());
    expect(stored).not.toContain(code);
    const first = await request('POST', '/api/join/invite', {}, { code, name: 'Bob' });
    expect(first.status).toBe(204);
    expect(cookieOf(first)).toMatch(/^cic_session_\d+=cs_/);
    expect(JSON.stringify(server.db.prepare('SELECT * FROM sessions').all())).not.toContain(cookieOf(first).split('=')[1]!);
    const again = await request('POST', '/api/join/invite', {}, { code, name: 'Mallory' });
    expect(again.status).toBe(401);
    const bob = await connect({ cookie: cookieOf(first) });
    expect((await call(bob, 'team.me')).result).toMatchObject({ name: 'Bob', role: 'member', kind: 'invite' });
    bob.close();
  });

  it('expired and revoked invites are refused', async () => {
    const code = await invite('Late');
    server.db.prepare('UPDATE invites SET expires_at = 1 WHERE name = ?').run('Late');
    expect((await request('POST', '/api/join/invite', {}, { code })).status).toBe(401);
    const r = await call(owner, 'team.createInvite', { name: 'Gone' });
    await call(owner, 'team.revokeInvite', { id: r.result.invite.id });
    expect((await request('POST', '/api/join/invite', {}, { code: r.result.code })).status).toBe(401);
    expect((await call(owner, 'team.invites')).result.map((i: any) => i.name)).not.toContain('Gone');
  });

  it('members cannot do owner things, but can use the IDE', async () => {
    const { ws } = await join('Carol');
    expect(await call(ws, 'team.createInvite', { name: 'X' })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(await call(ws, 'projects.setTrusted', { id: projectId, trusted: false })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(await call(ws, 'git.setToken', { token: 'ghp_x' })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(await call(ws, 'sharing.lanOn', { address: '127.0.0.1' })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(await call(ws, 'projects.list')).toMatchObject({ ok: true });
    const users = (await call(ws, 'team.users')).result;
    expect(users.map((u: any) => u.name)).toContain('Carol');
    // you may rename yourself, not others
    const me = (await call(ws, 'team.me')).result;
    expect(await call(ws, 'team.updateUser', { userId: me.id, name: 'Caroline' })).toMatchObject({ ok: true, result: { name: 'Caroline' } });
    const ownerId = (await call(owner, 'team.me')).result.id;
    expect(await call(ws, 'team.updateUser', { userId: ownerId, name: 'pwned' })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    ws.close();
  });

  it('revoking a member closes their connection and their session stops working', async () => {
    const { ws, cookie } = await join('Dave');
    const me = (await call(ws, 'team.me')).result;
    const closed = new Promise<number>((r) => ws.once('close', (code) => r(code)));
    expect(await call(owner, 'team.revokeUser', { userId: me.id })).toMatchObject({ ok: true });
    expect(await closed).toBe(4401);
    expect((await request('GET', '/api/session', { cookie })).status).toBe(401);
    await expect(connect({ cookie })).rejects.toThrow(/401/);
    const audit = (await call(owner, 'team.audit')).result.map((a: any) => a.action);
    expect(audit).toEqual(expect.arrayContaining(['user.revoke', 'invite.create', 'join']));
    expect(await call(owner, 'team.revokeUser', { userId: (await call(owner, 'team.me')).result.id })).toMatchObject({ ok: false });
  });

  it('signing out ends only that session, in every tab of that browser', async () => {
    const { cookie, ws } = await join('Erin');
    const secondTab = await connect({ cookie });
    const closed = [ws, secondTab].map((s) => new Promise<number>((r) => s.once('close', (code) => r(code))));
    expect((await request('DELETE', '/api/session', { cookie })).status).toBe(204);
    expect(await Promise.all(closed)).toEqual([4401, 4401]);
    expect((await request('GET', '/api/session', { cookie })).status).toBe(401);
    expect((await call(owner, 'team.me')).ok).toBe(true);
  });
});

describe('GitHub sign-in (device flow, against a fake GitHub)', () => {
  it('is off until the owner sets a client ID, then only allowlisted logins get in', async () => {
    expect((await request('GET', '/api/join/options')).body).toEqual({ github: false });
    expect((await request('POST', '/api/join/github/start', {}, {})).status).toBe(404);
    await call(owner, 'team.setGithub', { clientId: 'Iv1.test', allowed: [] });
    expect((await request('GET', '/api/join/options')).body).toEqual({ github: true });

    // not on the allowlist
    ghState.polls = 0;
    const s1 = (await request('POST', '/api/join/github/start', {}, {})).body;
    expect(s1).toMatchObject({ userCode: 'ABCD-1234', verificationUri: 'https://github.com/login/device' });
    let r: any;
    for (let i = 0; i < 5 && r?.body?.status !== 'not_allowed'; i++) r = await request('POST', '/api/join/github/poll', {}, { flowId: s1.flowId });
    expect(r.body.status).toBe('not_allowed');
    expect(r.headers['set-cookie']).toBeUndefined();

    // allowlisted (case-insensitive): pending -> slow_down -> signed in
    await call(owner, 'team.setGithub', { clientId: 'Iv1.test', allowed: ['octo-cat'] });
    ghState.polls = 0;
    const s2 = (await request('POST', '/api/join/github/start', {}, {})).body;
    const statuses: string[] = [];
    for (let i = 0; i < 6; i++) {
      r = await request('POST', '/api/join/github/poll', {}, { flowId: s2.flowId });
      statuses.push(r.body.status);
      if (r.body.status === 'done') break;
    }
    expect(statuses).toEqual(['pending', 'pending', 'done']);
    const ws = await connect({ cookie: cookieOf(r) });
    expect((await call(ws, 'team.me')).result).toMatchObject({ kind: 'github', githubLogin: 'Octo-Cat', name: 'The Octocat', role: 'member' });
    ws.close();
    // a finished flow can't be replayed
    expect((await request('POST', '/api/join/github/poll', {}, { flowId: s2.flowId })).body.status).toBe('expired');
  });

  it('polls GitHub no faster than it allows', async () => {
    let t = 1000;
    const flow = new GitHubDeviceFlow(ghBase.replace('127.0.0.1', '127.0.0.1'), ghBase, () => t);
    // the fake returns interval 0; use a real-looking one by starting then forcing the clock
    const s = await flow.start('Iv1.test');
    ghState.polls = 0;
    (flow as any).flows.get(s.flowId).intervalMs = 5000;
    (flow as any).flows.get(s.flowId).nextPollAt = t + 5000;
    expect(await flow.poll(s.flowId)).toMatchObject({ status: 'pending' });
    expect(ghState.polls).toBe(0); // asked too early: GitHub not contacted
    t += 5000;
    await flow.poll(s.flowId);
    expect(ghState.polls).toBe(1);
  });
});

describe('presence and pane keyboard locks', () => {
  it('fans out presence and holds a pane for one person at a time', async () => {
    const { ws: bob } = await join('Bobby');
    const bobId = (await call(bob, 'team.me')).result.id;
    const ownerId = (await call(owner, 'team.me')).result.id;

    const seen = nextEvent(owner, 'presence', (list) => list.some((p: any) => p.userId === bobId && p.snippetId === 'abc'));
    await call(bob, 'presence.update', { projectId, page: 'universe', part: null, snippetId: 'abc', editingSnippetId: null, paneId: null });
    expect((await seen).find((p: any) => p.userId === bobId)).toMatchObject({ name: 'Bobby', page: 'universe' });

    const pane = (await call(owner, 'panes.create', { projectId, agent: 'shell', isolate: false })).result;
    expect(pane.startedBy).toBe(ownerId);
    await call(bob, 'presence.update', { projectId, page: 'universe', part: null, snippetId: null, editingSnippetId: null, paneId: pane.id });

    // Bob types first: the pane is his
    const locked = nextEvent(owner, 'pane.lock', (l) => l.paneId === pane.id && l.userId === bobId);
    expect(await call(bob, 'panes.input', { paneId: pane.id, data: 'echo hi\r' })).toMatchObject({ ok: true });
    expect(await locked).toMatchObject({ userName: 'Bobby' });
    // the owner can watch but not type, and can't hand it a task
    const denied = await call(owner, 'panes.input', { paneId: pane.id, data: 'x' });
    expect(denied).toMatchObject({ ok: false, error: { code: 'pane_in_use', message: expect.stringContaining('Bobby') } });
    // the terminal keeps the size of Bob's window, who types there; the owner's only looks
    expect(await call(bob, 'panes.resize', { paneId: pane.id, cols: 90, rows: 25 })).toMatchObject({ ok: true, result: { ok: true } });
    expect(await call(owner, 'panes.resize', { paneId: pane.id, cols: 80, rows: 20 })).toMatchObject({ ok: true, result: { ok: false } });
    expect(await call(owner, 'tasks.create', { projectId, title: 't', paneId: pane.id })).toMatchObject({ ok: false, error: { code: 'pane_in_use' } });
    expect((await call(owner, 'tasks.list', { projectId })).result).toHaveLength(0);
    // members can't take over
    expect(await call(bob, 'panes.takeover', { paneId: pane.id })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    // the owner can
    expect(await call(owner, 'panes.takeover', { paneId: pane.id })).toMatchObject({ ok: true, result: { userId: ownerId } });
    expect(await call(bob, 'panes.input', { paneId: pane.id, data: 'y' })).toMatchObject({ ok: false, error: { code: 'pane_in_use' } });
    // the owner looks away from the pane: it frees up
    await call(owner, 'presence.update', { projectId, page: 'tasks', part: null, snippetId: null, editingSnippetId: null, paneId: null });
    expect((await call(owner, 'panes.locks')).result.filter((l: any) => l.paneId === pane.id && l.userId)).toHaveLength(0);
    expect(await call(bob, 'panes.input', { paneId: pane.id, data: 'z' })).toMatchObject({ ok: true });
    // Bob disconnecting releases it too
    const freed = nextEvent(owner, 'pane.lock', (l) => l.paneId === pane.id && l.userId === null);
    bob.close();
    await freed;
    await call(owner, 'panes.close', { paneId: pane.id });
  }, 30_000);

  it('expires idle locks and delivers waiting text when the pane frees up', () => {
    let t = 0;
    const sent: unknown[] = [];
    const hub = { broadcast: (topic: string, data: unknown) => sent.push([topic, data]) } as unknown as Hub;
    const live = new LiveTeam(hub, () => t);
    live.input('p1', { id: 'u1', name: 'Ann' });
    const delivered: string[] = [];
    expect(live.whenFree('p1', () => delivered.push('feedback'))).toBe('queued');
    expect(() => live.input('p1', { id: 'u2', name: 'Ben' })).toThrow(/Ann is using/);
    t += 2 * 60_000 + 1;
    live.input('p1', { id: 'u2', name: 'Ben' }); // idle lock expired: Ben takes it
    expect(delivered).toEqual(['feedback']); // released before Ben took it
    expect(live.lockOf('p1')).toMatchObject({ userId: 'u2' });
    expect(live.whenFree('p2', () => delivered.push('now'))).toBe('now');
    live.close();
  });
});

describe('sharing on a network', () => {
  it('accepts only exact https origins, and the guard then trusts exactly those', () => {
    expect(normalizeOrigin('https://Laptop.tail1234.ts.net/')).toBe('https://laptop.tail1234.ts.net');
    expect(() => normalizeOrigin('http://laptop.local')).toThrow(/https/);
    expect(() => normalizeOrigin('https://a.ts.net/path')).toThrow();
    expect(() => normalizeOrigin('https://u:p@a.ts.net')).toThrow();
    const g = new RequestGuard([7777], ['https://laptop.tail1234.ts.net']);
    expect(g.hostAllowed('laptop.tail1234.ts.net')).toBe(true);
    expect(g.originAllowed('https://laptop.tail1234.ts.net')).toBe(true);
    expect(g.isSecureHost('laptop.tail1234.ts.net')).toBe(true);
    expect(g.hostAllowed('laptop.tail1234.ts.net.evil.com')).toBe(false);
    expect(g.originAllowed('http://laptop.tail1234.ts.net')).toBe(false);
    expect(g.originAllowed('https://evil.ts.net')).toBe(false);
  });

  it('reports Tailscale as not installed when it is missing', async () => {
    const s = (await call(owner, 'sharing.status')).result;
    expect(s.tailscale).toMatchObject({ installed: false, serving: false });
    expect(await call(owner, 'sharing.tailscaleOn')).toMatchObject({ ok: false, error: { code: 'unavailable' } });
  });

  it('serves HTTPS on a chosen address with a self-signed certificate, with Secure cookies', async () => {
    const lanPort = 20000 + Math.floor(Math.random() * 20000);
    const s = (await call(owner, 'sharing.lanOn', { address: '127.0.0.1', port: lanPort })).result;
    expect(s.lan).toMatchObject({ enabled: true, url: `https://127.0.0.1:${lanPort}` });
    expect(s.lan.fingerprint).toMatch(/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
    const res = await new Promise<{ status: number; fp: string; cookie: string }>((resolve, reject) => {
      const req = https.request(
        { host: '127.0.0.1', port: lanPort, method: 'POST', path: '/api/session', rejectUnauthorized: false,
          headers: { host: `127.0.0.1:${lanPort}`, origin: `https://127.0.0.1:${lanPort}`, 'content-type': 'application/json' } },
        (r) => {
          const fp = (r.socket as import('node:tls').TLSSocket).getPeerCertificate().fingerprint256;
          r.resume();
          r.on('end', () => resolve({ status: r.statusCode ?? 0, fp, cookie: String(r.headers['set-cookie']) }));
        },
      );
      req.on('error', reject);
      req.end(JSON.stringify({ token: TOKEN }));
    });
    expect(res.status).toBe(204);
    expect(res.fp).toBe(s.lan.fingerprint); // what teammates are told to check
    expect(res.cookie).toContain('Secure');
    // the plain-http origin of that address is not accepted
    expect((await request('GET', '/api/health', { host: `127.0.0.1:${lanPort}`, origin: `http://127.0.0.1:${lanPort}` })).status).toBe(403);
    const off = (await call(owner, 'sharing.lanOff')).result;
    expect(off.lan.enabled).toBe(false);
    await expect(new Promise((resolve, reject) => https.get({ host: '127.0.0.1', port: lanPort, rejectUnauthorized: false }, resolve).on('error', reject))).rejects.toThrow();
  }, 30_000);
});

describe('throttle', () => {
  // Last: it blocks invite redemption from 127.0.0.1 for a while.
  it('throttles guessing at invites', async () => {
    let last = 0;
    for (let i = 0; i < 7; i++) last = (await request('POST', '/api/join/invite', {}, { code: `ci_wrong${i}` })).status;
    expect(last).toBe(429);
    // the owner's token sign-in is throttled separately, so it still works
    expect((await request('POST', '/api/session', {}, { token: TOKEN })).status).toBe(204);
  });

  it('lets a few mistakes through, then backs off exponentially', () => {
    let t = 0;
    const th = new Throttle(() => t);
    for (let i = 0; i < 5; i++) th.fail('k');
    expect(th.retryAfter('k')).toBe(0);
    th.fail('k');
    expect(th.retryAfter('k')).toBe(2000);
    th.fail('k');
    expect(th.retryAfter('k')).toBe(4000);
    th.succeed('k');
    expect(th.retryAfter('k')).toBe(0);
    expect(th.retryAfter('other')).toBe(0);
  });
});
