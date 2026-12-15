import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createServer } from '../src/app.js';
import { openDb, type Db } from '../src/db.js';
import { AgentStore } from '../src/agents/store.js';
import { ProjectRegistry } from '../src/projects/registry.js';
import { until, world, type World } from './harness.js';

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
