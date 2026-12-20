import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createServer } from '../src/app.js';
import { openDb, type Db } from '../src/db.js';
import { AgentStore } from '../src/agents/store.js';
import { ProjectRegistry } from '../src/projects/registry.js';
import { showsLimit } from '../src/agents/panes.js';
import { sleep, until, world, type World } from './harness.js';

const MIN = 60_000;

describe('how long a task was worked on', () => {
  let home: string;
  let db: Db;
  let clock: number;
  let store: AgentStore;
  let projectId: string;
  const open = () => {
    db = openDb(home);
    store = new AgentStore(db, () => clock);
  };
  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'cic-worktime-'));
    open();
    clock = 1_000_000;
    projectId = new ProjectRegistry(db).add(fs.mkdirSync(path.join(home, 'p'), { recursive: true })!).project.id;
  });
  afterEach(() => {
    db.close();
    fs.rmSync(home, { recursive: true, force: true });
  });
  const pane = () => store.createPane({ projectId, agent: 'claude', title: 'A', cwd: home, isolated: false, branch: null, baseRef: null });
  const task = () => store.createTask({ projectId, title: 'Do it', body: '', snippetIds: [], createdBy: 'user' });
  const later = (ms: number) => (clock += ms);
  const worked = (id: string) => {
    const t = store.requireTask(id);
    return t.workedMs + (t.workingSince === null ? 0 : clock - t.workingSince);
  };

  it('counts only while the task is working, and goes on where it stopped when a review sends it back', () => {
    const p = pane();
    const t = task();
    later(5 * MIN);
    expect(store.requireTask(t.id)).toMatchObject({ workedMs: 0, workingSince: null });
    store.updateTask(t.id, { paneId: p.id, status: 'working' });
    expect(store.requireTask(t.id).workingSince).toBe(clock);
    later(12 * MIN);
    expect(worked(t.id)).toBe(12 * MIN);
    store.updateTask(t.id, { intent: 'still at it', status: 'working' });
    later(MIN);
    store.updateTask(t.id, { status: 'verifying' });
    expect(store.requireTask(t.id)).toMatchObject({ workedMs: 13 * MIN, workingSince: null });
    later(60 * MIN); // waiting for a review is not work
    store.updateTask(t.id, { status: 'working' });
    later(2 * MIN);
    store.updateTask(t.id, { status: 'verifying' });
    expect(store.requireTask(t.id)).toMatchObject({ workedMs: 15 * MIN, workingSince: null });
    store.updateTask(t.id, { status: 'approved' });
    later(MIN);
    expect(worked(t.id)).toBe(15 * MIN);
  });

  it('stops while its agent sleeps, and goes on when it wakes', () => {
    const p = pane();
    const t = task();
    store.updateTask(t.id, { paneId: p.id, status: 'working' });
    later(3 * MIN);
    store.setPaneStatus(p.id, 'exited', 0);
    expect(store.requireTask(t.id)).toMatchObject({ status: 'working', workedMs: 3 * MIN, workingSince: null });
    later(8 * 60 * MIN);
    store.updateTask(t.id, { body: 'a note' }); // a note doesn't wake anyone
    expect(store.requireTask(t.id).workingSince).toBeNull();
    store.setPaneRelaunched(p.id, null, true);
    later(4 * MIN);
    expect(worked(t.id)).toBe(7 * MIN);
    // Taken off an agent that is gone: no clock without one.
    const other = task();
    store.updateTask(other.id, { paneId: p.id, status: 'working' });
    store.deletePane(p.id);
    store.updateTask(other.id, { body: 'orphan' });
    expect(store.requireTask(other.id).workingSince).toBeNull();
  });

  it('survives a restart without counting the time CIC was off', () => {
    const p = pane();
    const t = task();
    store.updateTask(t.id, { paneId: p.id, status: 'working' });
    later(10 * MIN);
    store.saveClocks(); // the last save before CIC was killed
    later(30_000);
    db.close();
    later(5 * 60 * MIN);
    open();
    store.markAllExited();
    expect(store.requireTask(t.id)).toMatchObject({ status: 'working', workedMs: 10 * MIN, workingSince: null });
    store.setPaneRelaunched(p.id, null, true);
    later(5 * MIN);
    expect(worked(t.id)).toBe(15 * MIN);
  });

  it('stops from when the agent last moved while it is stalled, and goes on from when it moves again', () => {
    const p = pane();
    const t = task();
    store.updateTask(t.id, { paneId: p.id, status: 'working' });
    later(4 * MIN);
    const lastMoved = clock;
    later(3 * MIN); // nothing happened: CIC notices only now
    store.setStalled(p.id, lastMoved);
    expect(store.requireTask(t.id)).toMatchObject({ workedMs: 4 * MIN, workingSince: null });
    later(4 * 60 * MIN); // waiting out a usage limit
    store.updateTask(t.id, { intent: 'still waiting' }); // nothing restarts it but moving
    expect(worked(t.id)).toBe(4 * MIN);
    store.setStalled(p.id, null);
    later(MIN);
    expect(worked(t.id)).toBe(5 * MIN);
    // Asleep, it isn't stalled any more: waking it starts the clock.
    store.setStalled(p.id, clock);
    store.setPaneStatus(p.id, 'exited', 0);
    store.setPaneRelaunched(p.id, null, true);
    later(MIN);
    expect(worked(t.id)).toBe(6 * MIN);
  });

  it('never runs backwards when the computer clock does', () => {
    const p = pane();
    const t = task();
    store.updateTask(t.id, { paneId: p.id, status: 'working' });
    later(-MIN);
    store.saveClocks();
    store.updateTask(t.id, { status: 'verifying' });
    expect(store.requireTask(t.id).workedMs).toBe(0);
  });
});

describe('the work clock in a running CIC', () => {
  let w: World;
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cic-worktime-home-'));
  afterAll(async () => {
    // Windows holds a stopped terminal's folder for a moment. It's a temporary folder: never fail over it.
    for (let i = 0; i < 20; i++) {
      try {
        fs.rmSync(home, { recursive: true, force: true });
        return;
      } catch {
        await new Promise((r) => setTimeout(r, 300));
      }
    }
  });

  it('tells browsers when an agent stops or wakes, and keeps the time over a restart', async () => {
    w = await world({ 'a.txt': 'a\n' }, { cicHome: home });
    const pane = await w.ok('panes.create', { projectId: w.projectId, agent: 'shell', title: 'Worker' });
    const task = await w.ok('tasks.create', { projectId: w.projectId, title: 'Timed' });
    const as = { kind: 'agent' as const, paneId: pane.id, projectId: w.projectId };
    expect((await w.server.invoke('agent.task_update', { id: task.id, status: 'working' }, as)).result).toMatchObject({ workedMs: 0, workingSince: expect.any(Number) });

    const from = w.events.length;
    await w.ok('panes.close', { paneId: pane.id });
    const stopped = await until(() => w.events.slice(from).find((e) => e.topic === 'task.changed' && e.data.id === task.id && e.data.workingSince === null)?.data);
    expect(stopped.workedMs).toBeGreaterThan(0);

    const again = w.events.length;
    await w.ok('panes.resume', { paneId: pane.id });
    await until(() => w.events.slice(again).find((e) => e.topic === 'task.changed' && e.data.id === task.id && e.data.workingSince !== null));
    await new Promise((r) => setTimeout(r, 50));
    await w.close(); // keeps CIC's own folder: it lives outside the world's

    const server = await createServer({ cicHome: home, workspaceRoot: path.join(home, 'ws'), host: '127.0.0.1', port: 0, extraAllowedPorts: [], webDist: null, token: 'b2'.repeat(32) });
    try {
      await server.listen();
      const after = server.agents.requireTask(task.id);
      expect(after).toMatchObject({ status: 'working', workingSince: null });
      expect(after.workedMs).toBeGreaterThan(stopped.workedMs);
    } finally {
      await server.close();
    }
  }, 60_000);
});

describe('what an agent waiting out a limit looks like', () => {
  it('knows the words, only at the bottom of the screen', () => {
    expect(showsLimit('...\n  ⎿  Claude usage limit reached. Your limit will reset at 5pm (Europe/Berlin).\n')).toBe('limit');
    expect(showsLimit("5-hour limit reached ∙ resets 3pm\n/upgrade to increase your usage limit.")).toBe('limit');
    expect(showsLimit('  ⎿  API Error (429 {"type":"error","error":{"type":"rate_limit_error"}}) · Retrying in 7 seconds… (attempt 2/10)')).toBe('retrying');
    expect(showsLimit('■ stream error: Too many requests; try again later')).toBe('limit');
    expect(showsLimit(`usage limit reached\n${'working on it\n'.repeat(10)}`)).toBe(false);
    expect(showsLimit('Edited src/limits.ts: const MAX = 5;\n> all good')).toBe(false);
  });
});

describe('the work clock while an agent is stalled', () => {
  let w: World;
  const oldPath = process.env.PATH;
  beforeAll(async () => {
    w = await world({ 'a.txt': 'a\n' }, { stallMs: 700 });
    const bin = path.join(w.tmp, 'bin');
    const script = path.join(import.meta.dirname, 'fake-agent.cjs');
    fs.mkdirSync(bin);
    if (process.platform === 'win32') fs.writeFileSync(path.join(bin, 'claude.cmd'), `@"${process.execPath}" "${script}" %*\r\n`);
    else fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`, { mode: 0o755 });
    process.env.PATH = bin + path.delimiter + oldPath;
    process.env.FAKE_AGENT_LOG = path.join(w.tmp, 'agent.log');
  }, 60_000);
  afterAll(async () => {
    process.env.PATH = oldPath;
    delete process.env.FAKE_AGENT_LOG;
    await w.close();
  });

  it('stops while the agent is silent or waits out a usage limit, says so on its card, and goes on when it moves', async () => {
    const pane = await w.ok('panes.create', { projectId: w.projectId, agent: 'claude', title: 'Worker' });
    const task = await w.ok('tasks.create', { projectId: w.projectId, title: 'Timed' });
    await w.server.invoke('agent.task_update', { id: task.id, status: 'working' }, { kind: 'agent', paneId: pane.id, projectId: w.projectId });
    const screen = async () => (await w.ok('panes.screens', { projectId: w.projectId })).find((s: any) => s.paneId === pane.id);
    const now = async () => (await w.ok('tasks.list', { projectId: w.projectId })).find((t: any) => t.id === task.id);

    // Silent, nobody typing: stalled since it last printed, and the browsers hear the clock stopped.
    const from = w.events.length;
    const quiet = await until(async () => ((await screen())?.stalled?.why === 'quiet' ? (await screen()).stalled : null), 10_000);
    expect(quiet.since).toBeLessThan(Date.now() - 600);
    await until(() => w.events.slice(from).some((e) => e.topic === 'task.changed' && e.data.id === task.id && e.data.workingSince === null));
    expect((await now()).workingSince).toBeNull();
    // Someone types: it moves again.
    await w.ok('panes.input', { paneId: pane.id, data: 'x' });
    await until(async () => (await screen())?.stalled === null && (await now()).workingSince !== null);

    // A usage limit: stalled for as long as it shows, even past the quiet time, and the clock doesn't move.
    await w.ok('panes.input', { paneId: pane.id, data: '\x1b[200~Limit: Claude usage limit reached. Your limit will reset at 5pm.\x1b[201~\r' });
    const limit = await until(async () => ((await screen())?.stalled?.why === 'limit' ? (await screen()).stalled : null)).catch(async () => {
      const sc = await screen();
      throw new Error(`no limit seen: ${JSON.stringify({ stalled: sc?.stalled, state: sc?.state, lines: sc?.lines.map((l: any) => l.map((r: any) => r[0]).join('')) })}`);
    });
    const stopped = await until(async () => { const t = await now(); return t.workingSince === null ? t : null; });
    await sleep(1500);
    expect((await screen()).stalled).toEqual(limit);
    expect((await now()).workedMs).toBe(stopped.workedMs);
    // Enter: the agent goes on, and so does its clock.
    await w.ok('panes.input', { paneId: pane.id, data: '\r' });
    await until(async () => (await screen())?.stalled === null && (await now()).workingSince !== null);
    await w.ok('panes.close', { paneId: pane.id });
  }, 60_000);
  afterEach(async () => {
    for (const p of await w.ok('panes.list', { projectId: w.projectId })) if (p.status === 'running') await w.ok('panes.close', { paneId: p.id });
    await until(async () => (await w.ok('panes.list', { projectId: w.projectId })).every((p: any) => p.status === 'exited'));
  });

  it('says, before a project is removed, which agents it stops and who else is in it', async () => {
    const shell = await w.ok('panes.create', { projectId: w.projectId, agent: 'shell', title: 'Builder' });
    await w.ok('presence.update', { projectId: w.projectId, page: 'universe', part: null, snippetId: null, editingSnippetId: null, paneId: null });
    const asMember = { kind: 'user' as const, userId: 'someone-else', role: 'member' as const, name: 'Bo' };
    const r: any = await w.server.invoke('projects.removal', { id: w.projectId }, asMember);
    expect(r.result).toEqual({ awake: ['Builder'], openTasks: 1, people: [w.server.team.owner().name] });
    // Not yourself.
    expect((await w.ok('projects.removal', { id: w.projectId })).people).toEqual([]);
    await w.ok('panes.close', { paneId: shell.id });
  }, 30_000);
});
