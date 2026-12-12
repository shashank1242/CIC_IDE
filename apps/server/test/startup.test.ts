import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { sleep, until, world, type World } from './harness.js';

describe('preparing worktrees', () => {
  let w: World;
  const COUNT = `const fs=require('fs');fs.appendFileSync(require('path').join(process.env.SETUP_LOG),'x');fs.mkdirSync('deps',{recursive:true});fs.writeFileSync('deps/ready','1')`;
  const runs = () => (fs.existsSync(process.env.SETUP_LOG!) ? fs.readFileSync(process.env.SETUP_LOG!, 'utf8').length : 0);
  const notice = (paneId: string) => w.events.filter((e) => e.topic === 'pane.notice' && e.data.paneId === paneId).at(-1)?.data;

  beforeAll(async () => {
    w = await world({ 'a.py': 'x = 1\n', '.gitignore': 'deps/\n', 'setup.js': COUNT, 'package-lock.json': '{}', 'check.js': "process.exit(require('fs').existsSync('deps/ready')?0:1)" });
    process.env.SETUP_LOG = path.join(w.tmp, 'setup.log');
  }, 60_000);
  afterAll(async () => {
    delete process.env.SETUP_LOG;
    await w.close();
  });
  const configure = (setup: string | null) =>
    w.ok('checks.setConfig', { projectId: w.projectId, checks: [{ name: 'test', command: 'node check.js' }], setup, timeoutSec: 60, autoRun: false, autoVerifier: null });
  async function check(paneId: string) {
    const from = w.events.length;
    await w.ok('checks.run', { projectId: w.projectId, paneId });
    return until(() => w.events.slice(from).find((e) => e.topic === 'check.run' && e.data.status !== 'running')?.data);
  }

  it('suggests the install command from the lockfile', async () => {
    expect((await w.ok('checks.config', { projectId: w.projectId })).setup).toBe('npm ci');
  });

  it('installs once per worktree before checks, and again when the lockfile changes', async () => {
    await configure('node setup.js');
    const pane = await w.ok('panes.create', { projectId: w.projectId, agent: 'shell', title: 'Deps' });
    // Asking for checks right away waits for the install that is already running.
    expect((await check(pane.id)).status).toBe('passed');
    expect(runs()).toBe(1);
    expect(notice(pane.id).setup).toMatchObject({ state: 'ok' });
    await check(pane.id);
    expect(runs()).toBe(1);
    fs.writeFileSync(path.join(pane.cwd, 'package-lock.json'), '{"changed":true}');
    await check(pane.id);
    expect(runs()).toBe(2);
  }, 60_000);

  it('reports a failed install as the reason the checks failed', async () => {
    await configure('node -e "console.error(\'registry is down\');process.exit(3)"');
    const pane = await w.ok('panes.create', { projectId: w.projectId, agent: 'shell', title: 'Broken deps' });
    const run = await check(pane.id);
    expect(run).toMatchObject({ status: 'failed', results: [{ name: 'setup', exitCode: 3 }] });
    expect(run.results[0].output).toContain('registry is down');
    expect(notice(pane.id).setup).toMatchObject({ state: 'failed', output: expect.stringContaining('registry is down') });
  }, 60_000);

  it('stops an install in progress when its worktree is discarded', async () => {
    await configure('node -e "setTimeout(()=>{},60000)"');
    const pane = await w.ok('panes.create', { projectId: w.projectId, agent: 'shell', title: 'Slow deps' });
    await until(() => notice(pane.id)?.setup?.state === 'running');
    await w.ok('panes.close', { paneId: pane.id });
    await until(() => !w.server.panes.isLive(pane.id));
    await w.ok('panes.discard', { paneId: pane.id });
    expect(fs.existsSync(pane.cwd)).toBe(false);
  }, 30_000);
});

describe('starting CIC', () => {
  const root = path.resolve(import.meta.dirname, '../../..');
  const entry = path.join(root, 'apps/server/dist/index.js');
  const homes: string[] = [];
  const children: ChildProcess[] = [];
  beforeAll(() => {
    // These run the real entry point, so it has to match the source.
    execFileSync(process.execPath, [path.join(root, 'node_modules/typescript/bin/tsc'), '-p', 'tsconfig.json'], { cwd: path.join(root, 'apps/server'), stdio: 'pipe' });
  }, 120_000);
  afterEach(async () => {
    for (const c of children.splice(0)) c.kill();
    await sleep(300);
    for (const h of homes.splice(0)) fs.rmSync(h, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });
  const newHome = () => {
    const h = fs.mkdtempSync(path.join(os.tmpdir(), 'cic-start-'));
    homes.push(h);
    return h;
  };
  function run(home: string, port: number, file = entry) {
    const env = { ...process.env, CIC_HOME: home, CIC_PORT: String(port), CIC_REMOTE: '0', CIC_LOG_LEVEL: 'silent' };
    const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', file], { env, stdio: 'pipe' });
    children.push(child);
    const p = { child, out: '', code: undefined as number | null | undefined };
    child.stdout.on('data', (d) => (p.out += d));
    child.stderr.on('data', (d) => (p.out += d));
    child.on('exit', (c) => (p.code = c));
    return p;
  }
  const freePort = () =>
    new Promise<number>((resolve) => {
      const s = http.createServer().listen(0, '127.0.0.1', () => {
        const { port } = s.address() as { port: number };
        s.close(() => resolve(port));
      });
    });

  it('says so when CIC is already running, and keeps the sign-in token off the disk', async () => {
    const home = newHome();
    const port = await freePort();
    const first = run(home, port);
    await until(() => first.out.includes('?token='));
    const token = /token=([0-9a-f]+)/.exec(first.out)![1]!;
    for (const f of fs.readdirSync(home)) if (fs.statSync(path.join(home, f)).isFile()) expect(fs.readFileSync(path.join(home, f)).includes(token), f).toBe(false);

    const second = run(home, port);
    await until(() => second.code !== undefined);
    expect(second.code).toBe(1);
    expect(second.out).toContain(`CIC is already running at http://127.0.0.1:${port}/`);
    expect(second.out).not.toMatch(/EADDRINUSE|\n\s+at /);
    expect(first.code).toBeUndefined();

    // The link is printed by CIC itself, never handed to whoever asks.
    const url = run(home, port, path.join(root, 'apps/server/dist/url.js'));
    await until(() => url.code !== undefined);
    expect(url.code).toBe(0);
    expect(url.out).not.toContain(token);
    await until(() => first.out.split('?token=').length === 3);
  }, 60_000);

  it('explains a port taken by another program', async () => {
    const other = http.createServer((_q, r) => r.end('hi'));
    await new Promise<void>((r) => other.listen(0, '127.0.0.1', r));
    const { port } = other.address() as { port: number };
    const p = run(newHome(), port);
    await until(() => p.code !== undefined);
    other.close();
    expect(p.code).toBe(1);
    expect(p.out).toContain(`Port ${port} is already used by another program`);
    expect(p.out).toContain('CIC_PORT');
    expect(p.out).not.toMatch(/\n\s+at /);
  }, 60_000);
});

describe.skipIf(process.platform !== 'win32')('a terminal pipe that breaks', () => {
  it("doesn't take CIC down with it", async () => {
    const w = await world({ 'a.py': 'x = 1\n' });
    const pane = await w.ok('panes.create', { projectId: w.projectId, agent: 'shell', title: 'Pipe' });
    const { proc } = (w.server.panes as any).live.get(pane.id);
    await until(() => proc._isReady);
    for (const pipe of [proc._agent.inSocket, proc._agent.outSocket]) {
      for (const code of ['EPIPE', 'ECONNRESET', 'EAGAIN']) expect(() => pipe.emit('error', Object.assign(new Error(code), { code })), code).not.toThrow();
    }
    expect((await w.ok('panes.list', { projectId: w.projectId })).length).toBe(1);
    await w.close();
  }, 60_000);
});

describe('a start that fails', () => {
  it("doesn't mark the running daemon's agents as stopped", async () => {
    const w = await world({ 'a.py': 'x = 1\n' });
    const pane = await w.ok('panes.create', { projectId: w.projectId, agent: 'shell', title: 'Busy' });
    const { createServer } = await import('../src/app.js');
    const port = (w.server.app.server.address() as { port: number }).port;
    const second = await createServer({ cicHome: w.home, workspaceRoot: path.join(w.home, 'ws'), host: '127.0.0.1', port, extraAllowedPorts: [], webDist: null, token: null });
    await expect(second.listen()).rejects.toThrow(/EADDRINUSE/);
    expect((await w.ok('panes.list', { projectId: w.projectId })).find((p: any) => p.id === pane.id).status).toBe('running');
    await w.close();
  }, 60_000);
});
