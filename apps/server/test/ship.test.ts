import { agentWords, commitMessage } from '../src/ship/service.js';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { createServer, type CicServer } from '../src/app.js';

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=CIC Test', '-c', 'user.email=test@example.invalid', ...args], { cwd, stdio: 'pipe' }).toString();

const TOKEN = 'f'.repeat(64);
let server: CicServer;
let home: string;
let tmp: string;
let repo: string;
let bare: string;
let ui: WebSocket;
let projectId: string;
let fakeGithub: http.Server;
const prRequests: { url: string; auth: string; body: any }[] = [];
let storedToken: string | null = null;
const events: { topic: string; data: any }[] = [];
let seq = 0;

function call(method: string, params: unknown = {}): Promise<any> {
  const id = String(++seq);
  return new Promise((resolve) => {
    const on = (raw: WebSocket.RawData) => {
      const m = JSON.parse(raw.toString());
      if (m.t === 'res' && m.id === id) {
        ui.off('message', on);
        resolve(m);
      }
    };
    ui.on('message', on);
    ui.send(JSON.stringify({ t: 'req', id, method, params }));
  });
}
/** A fresh computer, where nobody has told git their name. */
async function asNobody<T>(fn: () => Promise<T>): Promise<T> {
  const before = { ...process.env };
  const config = path.join(tmp, 'nobody.gitconfig');
  fs.writeFileSync(config, '[user]\n\tuseConfigOnly = true\n');
  for (const k of ['GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL', 'EMAIL']) delete process.env[k];
  Object.assign(process.env, { GIT_CONFIG_GLOBAL: config, GIT_CONFIG_NOSYSTEM: '1' });
  git(repo, 'config', '--remove-section', 'user');
  try {
    return await fn();
  } finally {
    git(repo, 'config', 'user.name', 'CIC Test');
    git(repo, 'config', 'user.email', 'test@example.invalid');
    for (const k of ['GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM']) delete process.env[k];
    Object.assign(process.env, before);
  }
}
async function until<T>(fn: () => T | undefined | null | false, ms = 20_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 50));
  }
}

beforeAll(async () => {
  tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'cic-ship-')));
  home = path.join(tmp, 'home');
  bare = path.join(tmp, 'origin.git');
  repo = path.join(tmp, 'repo');
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]);
  fs.mkdirSync(repo);
  fs.writeFileSync(path.join(repo, 'calc.py'), 'def add(a, b):\n    return a + b\n');
  fs.writeFileSync(path.join(repo, 'check.js'), "const t=require('fs').readFileSync('calc.py','utf8');if(t.includes('BUG')){console.log('1 failed');process.exit(1)}console.log('1 passed');\n");
  git(repo, 'init', '-q', '-b', 'main');
  // CIC commits as whoever git says you are; a fresh machine (CI) has nobody set.
  git(repo, 'config', 'user.name', 'CIC Test');
  git(repo, 'config', 'user.email', 'test@example.invalid');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'init');
  git(repo, 'remote', 'add', 'origin', bare);
  git(repo, 'push', '-q', '-u', 'origin', 'main');

  fakeGithub = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      prRequests.push({ url: req.url ?? '', auth: String(req.headers.authorization), body: JSON.parse(body || '{}') });
      res.writeHead(201, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ html_url: 'https://github.com/acme/demo/pull/7', number: 7 }));
    });
  });
  await new Promise<void>((r) => fakeGithub.listen(0, '127.0.0.1', r));
  const ghPort = (fakeGithub.address() as { port: number }).port;

  process.env.CIC_LOG_LEVEL = process.env.SHIP_DEBUG ? 'error' : 'silent';
  server = await createServer({
    cicHome: home, workspaceRoot: path.join(home, 'ws'), host: '127.0.0.1', port: 0, extraAllowedPorts: [], webDist: null, token: TOKEN,
    githubApi: `http://127.0.0.1:${ghPort}`,
    tokenStore: { get: () => storedToken, set: (t) => (storedToken = t), delete: () => (storedToken = null) },
  });
  const port = await server.listen();
  ui = await new Promise<WebSocket>((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { authorization: `Bearer ${TOKEN}` } });
    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
  });
  ui.on('message', (raw) => {
    const m = JSON.parse(raw.toString());
    if (m.t === 'evt') events.push({ topic: m.topic, data: m.data });
  });
  projectId = (await call('projects.add', { path: repo })).result.id;
  await call('projects.setTrusted', { id: projectId, trusted: true });
  await call('projects.open', { id: projectId });
  await until(() => events.find((e) => e.topic === 'index.status' && e.data.state === 'ready'));
  await call('checks.setConfig', { projectId, checks: [{ name: 'test', command: 'node check.js' }], timeoutSec: 60, autoRun: false, autoVerifier: null });
}, 60_000);

afterAll(async () => {
  ui?.close();
  await server?.close();
  await new Promise((r) => fakeGithub.close(r));
  for (let i = 0; i < 5; i++) {
    try {
      fs.rmSync(tmp, { recursive: true, force: true });
      break;
    } catch {
      await new Promise((r) => setTimeout(r, 300));
    }
  }
});

async function runChecks(paneId: string) {
  const before = events.length;
  await call('checks.run', { projectId, paneId });
  return until(() => events.slice(before).find((e) => e.topic === 'check.run' && e.data.status !== 'running')?.data);
}

describe('git provider settings', () => {
  it('defaults to gh and explains when it is missing; stores API tokens without ever returning them', async () => {
    const p = (await call('git.provider')).result;
    expect(p.kind).toBe('gh');
    expect(typeof p.detail).toBe('string');
    expect((await call('git.setProvider', { kind: 'api' })).result).toMatchObject({ kind: 'api', ready: false });
    expect(await call('git.setToken', { token: 'not a token with spaces!!!' })).toMatchObject({ ok: false });
    const r = await call('git.setToken', { token: 'ghp_' + 'a'.repeat(36) });
    expect(r.result).toMatchObject({ kind: 'api', ready: true });
    expect(JSON.stringify(r.result)).not.toContain('aaaa');
  });
});

describe('shipping a pane', () => {
  let paneId: string;
  let cwd: string;
  let branch: string;

  it('gates push on verified checks and approval, with an explicit override escape hatch', async () => {
    const pane = (await call('panes.create', { projectId, agent: 'shell', title: 'Shipper' })).result;
    paneId = pane.id;
    cwd = pane.cwd;
    branch = pane.branch;
    const task = (await call('tasks.create', { projectId, title: 'Document add' })).result;
    // What it says of its checks and commits is stale by the time anyone commits.
    await server.invoke('agent.task_complete', { id: task.id, summary: 'Added a docstring\nChecks RED: 1 failed, will fix\nNot committed.' }, { kind: 'agent', paneId, projectId });

    fs.writeFileSync(path.join(cwd, 'calc.py'), 'def add(a, b):\n    """Add two numbers."""\n    return a + b\n');
    const first = await call('ship.status', { paneId });
    if (!first.ok) console.log('SHIP STATUS ERROR', JSON.stringify(first.error));
    let status = first.result;
    expect(status).toMatchObject({ branch, base: 'main', uncommitted: 1, ahead: 0, pushed: false, gate: { ok: false, checks: 'never_checked', approved: false } });
    expect(status.message).toContain('Document add (T-1)');
    expect(status.message).toContain('Added a docstring\n\n- Changed calc.py\n\nChecks: never checked');
    expect(status.message).not.toMatch(/RED|Not committed/);

    const nobody = await asNobody(() => call('ship.commit', { paneId, message: status.message }));
    expect(nobody).toMatchObject({ ok: false, error: { code: 'invalid_params' } });
    expect(nobody.error.message).toContain('git config --global user.name');
    expect(git(cwd, 'diff', '--cached', '--name-only')).toBe('');

    const commit = await call('ship.commit', { paneId, message: status.message });
    expect(commit.result.files).toBe(1);
    expect(git(cwd, 'log', '-1', '--format=%s')).toContain('Document add (T-1)');

    expect(await call('ship.push', { paneId })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(await call('ship.push', { paneId, override: 'short' })).toMatchObject({ ok: false, error: { code: 'invalid_params' } });

    expect((await runChecks(paneId)).status).toBe('passed');
    status = (await call('ship.status', { paneId })).result;
    expect(status.gate).toMatchObject({ checks: 'verified', approved: false, ok: false });
    await call('tasks.update', { id: task.id, status: 'approved' });
    status = (await call('ship.status', { paneId })).result;
    expect(status.gate).toMatchObject({ checks: 'verified', approved: true, approvedBy: server.team.owner().name, ok: true });
    expect(status.message).toMatch(/^Checks: passed/m);
  }, 60_000);

  it('pushes the branch and opens a pull request through the GitHub API', async () => {
    const pushed = await call('ship.push', { paneId });
    expect(pushed.ok).toBe(true);
    expect(git(bare, 'branch', '--list', branch).trim()).toContain(branch);

    // PRs need a github.com origin; keep the pushed upstream ref.
    git(repo, 'remote', 'set-url', 'origin', 'https://github.com/acme/demo.git');
    const status = (await call('ship.status', { paneId })).result;
    expect(status).toMatchObject({ pushed: true, ahead: 1, remote: { github: { owner: 'acme', repo: 'demo' } } });
    const pr = await call('ship.pr', { paneId, base: 'main', title: 'Document add', body: 'Adds a docstring.' });
    expect(pr.result.url).toBe('https://github.com/acme/demo/pull/7');
    expect(prRequests.at(-1)).toMatchObject({
      url: '/repos/acme/demo/pulls',
      auth: `Bearer ghp_${'a'.repeat(36)}`,
      body: { title: 'Document add', head: branch, base: 'main', body: 'Adds a docstring.', draft: false },
    });
    const task = (await call('tasks.list', { projectId })).result[0];
    expect(task).toMatchObject({ status: 'shipped', prUrl: 'https://github.com/acme/demo/pull/7' });
    git(repo, 'remote', 'set-url', 'origin', bare);
  }, 60_000);

  it('merges locally, and aborts cleanly on conflicts', async () => {
    // A second pane whose change conflicts with the main checkout.
    const pane = (await call('panes.create', { projectId, agent: 'shell', title: 'Merger' })).result;
    const task = (await call('tasks.create', { projectId, title: 'Rename add' })).result;
    await server.invoke('agent.task_complete', { id: task.id, summary: 'renamed' }, { kind: 'agent', paneId: pane.id, projectId });
    fs.writeFileSync(path.join(pane.cwd, 'calc.py'), 'def plus(a, b):\n    return a + b\n');
    await call('ship.commit', { paneId: pane.id, message: 'Rename add' });
    await runChecks(pane.id);
    await call('tasks.update', { id: task.id, status: 'approved' });

    fs.writeFileSync(path.join(repo, 'calc.py'), 'def add(x, y):\n    return x + y\n');
    git(repo, 'commit', '-qam', 'conflicting change on main');
    const head = git(repo, 'rev-parse', 'HEAD').trim();
    const conflict = await call('ship.merge', { paneId: pane.id, base: 'main' });
    expect(conflict).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(conflict.error.message).toMatch(/CONFLICT|Automatic merge failed/);
    expect(git(repo, 'rev-parse', 'HEAD').trim()).toBe(head);
    expect(git(repo, 'status', '--porcelain').trim()).toBe('');

    git(repo, 'reset', '-q', '--hard', 'HEAD~1');
    const nobody = await asNobody(() => call('ship.merge', { paneId: pane.id, base: 'main' }));
    expect(nobody).toMatchObject({ ok: false, error: { code: 'invalid_params' } });
    expect(nobody.error.message).toContain('git config --global user.name');

    const merged = await call('ship.merge', { paneId: pane.id, base: 'main' });
    if (!merged.ok) console.log('MERGE ERROR', JSON.stringify(merged.error));
    expect(merged.ok).toBe(true);
    expect(fs.readFileSync(path.join(repo, 'calc.py'), 'utf8')).toContain('def plus');
    expect(git(repo, 'log', '-1', '--format=%s').trim()).toBe(`Merge ${pane.branch}`);
    expect((await call('tasks.list', { projectId })).result.find((t: any) => t.id === task.id).status).toBe('shipped');
    await call('panes.close', { paneId: pane.id });
    await call('panes.close', { paneId });
  }, 60_000);
});

describe('the proposed commit message', () => {
  const gate = { checks: 'verified' as const, approved: true, approvedBy: 'Ann', needsApproval: false, ok: true, reasons: [] };
  const task = (summary: string) => ({ title: 'Fix the parser', number: 3, summary }) as never;
  it('keeps what the agent did, and leaves out what it said of checks, commits and reviews', () => {
    const said = ['Fixed the off-by-one in parse()', 'Tests: 2 failing (RED)', 'checks green now', 'Not committed yet', 'Status: ready for review', 'Pushed to origin', 'Renamed the helper to tokenize()', 'Needs approval'].join('\n');
    expect(agentWords(said)).toBe('Fixed the off-by-one in parse()\nRenamed the helper to tokenize()');
    expect(agentWords('Made the commit message builder skip empty lines')).toBe('Made the commit message builder skip empty lines');
  });
  it('is built from the task title and what changed', () => {
    const changes = Array.from({ length: 14 }, (_, i) => ({ file: `src/f${i}.ts`, status: i ? 'modified' : 'added', additions: 1, deletions: 0, snippetIds: [], attention: 'read' }) as const);
    expect(commitMessage(task('All tests pass.'), gate, '3 passed', [...changes])).toBe(
      ['Fix the parser (T-3)', '', '- Added src/f0.ts', ...changes.slice(1, 12).map((c) => `- Changed ${c.file}`), '- and 2 more files', '', 'Checks: passed (3 passed)', 'Approved by: Ann'].join('\n'),
    );
  });
});
