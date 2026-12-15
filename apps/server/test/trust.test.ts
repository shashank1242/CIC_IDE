import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { git, until, world, type World } from './harness.js';

/** Fails when calc.py contains BUG, or when use.py needs add() and calc.py lost it. */
const CHECK = `const fs = require('fs');
const calc = fs.readFileSync('calc.py', 'utf8');
const use = fs.existsSync('use.py') ? fs.readFileSync('use.py', 'utf8') : '';
if (calc.includes('BUG') || (use.includes('add(') && !calc.includes('def add'))) { console.log('1 failed'); process.exit(1); }
console.log('1 passed');
`;
const ADD = 'def add(a, b):\n    return a + b\n';

let w: World;
beforeAll(async () => {
  w = await world({
    'calc.py': ADD,
    'check.js': CHECK,
    'tests/test_calc.py': 'from calc import add\n\ndef test_add():\n    assert add(1, 2) == 3\n',
    'package.json': JSON.stringify({ name: 'demo', scripts: { test: 'node check.js', docs: 'echo docs' } }, null, 2),
  });
  await setChecks('npm run test');
}, 60_000);
afterAll(() => w.close());

const setChecks = (command: string) =>
  w.ok('checks.setConfig', { projectId: w.projectId, checks: [{ name: 'test', command }], setup: null, timeoutSec: 60, autoRun: false, autoVerifier: null });
const as = (paneId: string) => ({ kind: 'agent' as const, paneId, projectId: w.projectId });
const gate = async (paneId: string) => (await w.ok('ship.status', { paneId })).gate;
const review = (paneId: string) => w.ok('review.get', { paneId });
const approve = (id: string) => w.ok('tasks.update', { id, status: 'approved' });

async function check(paneId: string | null) {
  const from = w.events.length;
  await w.ok('checks.run', { projectId: w.projectId, paneId });
  return until(() => w.events.slice(from).find((e) => e.topic === 'check.run' && e.data.status !== 'running')?.data);
}

/** A worker pane with a finished task, and a verifier pane for it. */
async function job(title: string) {
  const pane = await w.ok('panes.create', { projectId: w.projectId, agent: 'shell', title });
  const task = await w.ok('tasks.create', { projectId: w.projectId, title });
  await w.server.invoke('agent.task_complete', { id: task.id, summary: 'done' }, as(pane.id));
  const verifier = (role: 'verifier' | 'reviewer' = 'verifier') =>
    w.server.agents.createPane({ projectId: w.projectId, agent: 'claude', title: 'V', cwd: pane.cwd, isolated: false, branch: null, baseRef: null, role, reviewTaskId: task.id });
  const v = verifier();
  return {
    pane, task, v, verifier,
    edit: (text: string, file = 'calc.py') => fs.writeFileSync(path.join(pane.cwd, file), text),
    report: (verdict: string, by = v, taskId = task.id): Promise<any> => w.server.invoke('agent.report_submit', { taskId, verdict, summary: verdict }, as(by.id)),
  };
}

describe('approval belongs to the exact code that was approved', () => {
  it('expires when the code changes, even if the checks pass again', async () => {
    const j = await job('Approve then rewrite');
    j.edit(`${ADD}# v1\n`);
    await check(j.pane.id);
    await approve(j.task.id);
    expect(await gate(j.pane.id)).toMatchObject({ ok: true, approved: true });

    j.edit('import os\ndef add(a, b):\n    os.system("anything")\n    return a + b\n');
    expect((await check(j.pane.id)).status).toBe('passed');
    const g = await gate(j.pane.id);
    expect(g).toMatchObject({ ok: false, approved: false, checks: 'verified' });
    expect(g.reasons.join(' ')).toMatch(/changed after it was approved/);

    await approve(j.task.id);
    expect(await gate(j.pane.id)).toMatchObject({ ok: true });
  }, 60_000);

  it('survives committing the approved code', async () => {
    const j = await job('Commit approved code');
    j.edit(`${ADD}# committed\n`);
    await check(j.pane.id);
    await approve(j.task.id);
    await w.ok('ship.commit', { paneId: j.pane.id, message: 'Commit approved code' });
    expect(await gate(j.pane.id)).toMatchObject({ ok: true });
  }, 60_000);

  it('refuses to approve code that changed since the person looked at it', async () => {
    const j = await job('Changed while reading');
    j.edit(`${ADD}# seen\n`);
    const seen = (await review(j.pane.id)).signature;
    expect(seen).toMatch(/^[0-9a-f]{40,64}$/);
    j.edit(`${ADD}# sneaky\n`);
    expect(await w.call('tasks.update', { id: j.task.id, status: 'approved', signature: seen })).toMatchObject({ ok: false, error: { code: 'conflict' } });
    await w.ok('tasks.update', { id: j.task.id, status: 'approved', signature: (await review(j.pane.id)).signature });
  }, 60_000);

  it('is withdrawn when a later review of the same code fails', async () => {
    const j = await job('Pass then fail');
    j.edit(`${ADD}# p\n`);
    await check(j.pane.id);
    expect(await j.report('pass')).toMatchObject({ ok: true });
    expect(await gate(j.pane.id)).toMatchObject({ ok: true, approvedBy: 'verifier report' });
    await j.report('fail', j.verifier('reviewer'));
    const g = await gate(j.pane.id);
    expect(g).toMatchObject({ ok: false, approved: false });
    expect(g.reasons.join(' ')).toMatch(/reviewer/i);
  }, 60_000);

  it("does not carry over to the pane's next task", async () => {
    const j = await job('First task');
    j.edit(`${ADD}# one\n`);
    await check(j.pane.id);
    await j.report('pass');
    const second = await w.ok('tasks.create', { projectId: w.projectId, title: 'Second task' });
    await w.server.invoke('agent.task_complete', { id: second.id, summary: 'done' }, as(j.pane.id));
    expect(await gate(j.pane.id)).toMatchObject({ ok: false, approved: false });
  }, 60_000);
});

describe("whether a verifier's pass counts as approval", () => {
  const config = () => w.ok('checks.config', { projectId: w.projectId });
  const passCounts = async (verifierApproves: boolean) => {
    const { checks, setup, timeoutSec, autoRun, autoVerifier } = await config();
    return w.ok('checks.setConfig', { projectId: w.projectId, checks, setup, timeoutSec, autoRun, autoVerifier, verifierApproves });
  };
  const waits = async (paneId: string) => (await w.ok('ship.waiting', { projectId: w.projectId })).includes(paneId);
  afterAll(() => passCounts(true));

  it('does until someone turns it off, and other settings leave the choice alone', async () => {
    expect((await config()).verifierApproves).toBe(true);
    expect((await passCounts(false)).verifierApproves).toBe(false);
    expect((await setChecks('npm run test')).verifierApproves).toBe(false);
    expect((await passCounts(true)).verifierApproves).toBe(true);
  });

  it('keeps the gate closed until a person approves when it is off', async () => {
    const j = await job('Only a person');
    j.edit(`${ADD}# mine to approve\n`);
    await check(j.pane.id);
    await j.report('pass');
    await j.report('pass', j.verifier('reviewer'));
    expect(await gate(j.pane.id)).toMatchObject({ ok: true, needsApproval: false });

    await passCounts(false);
    const closed = await gate(j.pane.id);
    expect(closed).toMatchObject({ ok: false, checks: 'verified', approved: false, approvedBy: null, needsApproval: true });
    expect(closed.reasons).toEqual([expect.stringMatching(/agent passed this code, but in this project only a person can approve/)]);
    expect(await w.call('ship.push', { paneId: j.pane.id })).toMatchObject({ ok: false, error: { code: 'forbidden', message: expect.stringMatching(/only a person can approve/) } });

    await approve(j.task.id);
    expect(await gate(j.pane.id)).toMatchObject({ ok: true, approvedBy: w.server.team.owner().name, needsApproval: false });
  }, 60_000);

  it('says a person has to approve when no agent looked, or one found problems', async () => {
    await passCounts(false);
    const j = await job('No pass');
    j.edit(`${ADD}# unseen\n`);
    await check(j.pane.id);
    expect((await gate(j.pane.id)).reasons).toEqual([expect.stringMatching(/only a person can approve/)]);
    await j.report('needs_changes');
    expect((await gate(j.pane.id)).reasons).toEqual([expect.stringMatching(/did not pass this code.*only a person can approve/)]);
  }, 60_000);

  it('decides which finished work is listed as waiting', async () => {
    await passCounts(true);
    const j = await job('Listed');
    expect(await waits(j.pane.id)).toBe(false); // nothing changed, so nothing to approve
    j.edit(`${ADD}# listed\n`);
    await check(j.pane.id);
    expect(await waits(j.pane.id)).toBe(true);
    await j.report('pass');
    expect(await waits(j.pane.id)).toBe(false);
    await passCounts(false);
    expect(await waits(j.pane.id)).toBe(true);

    await approve(j.task.id);
    expect(await waits(j.pane.id)).toBe(false);
    j.edit(`${ADD}# changed after approval\n`);
    expect(await waits(j.pane.id)).toBe(true);

    // Back with the agent: not finished any more.
    await w.ok('tasks.update', { id: j.task.id, status: 'working' });
    expect(await waits(j.pane.id)).toBe(false);
  }, 60_000);

  it("lists work that always needs a person, even after a verifier's pass", async () => {
    await passCounts(true);
    const j = await job('Touches the checks');
    j.edit(JSON.stringify({ name: 'demo', scripts: { test: 'node -e 0', docs: 'echo docs' } }, null, 2), 'package.json');
    await check(j.pane.id);
    await j.report('pass');
    expect(await gate(j.pane.id)).toMatchObject({ ok: false, checks: 'checks_altered', needsApproval: true });
    expect(await waits(j.pane.id)).toBe(true);
    await approve(j.task.id);
    expect(await waits(j.pane.id)).toBe(false);
  }, 60_000);
});

describe('changing how the checks run', () => {
  it('needs a person when the test command is replaced', async () => {
    const j = await job('Neuter the tests');
    j.edit('def add(a, b):\n    return BUG\n');
    expect((await check(j.pane.id)).status).toBe('failed');
    j.edit(JSON.stringify({ name: 'demo', scripts: { test: 'node -e 0', docs: 'echo docs' } }, null, 2), 'package.json');
    expect((await check(j.pane.id)).status).toBe('passed');

    const r = await review(j.pane.id);
    expect(r.state).toBe('checks_altered');
    expect(r.smells).toContainEqual(expect.objectContaining({ rule: 'checks_changed', file: 'package.json' }));
    expect(r.changes.find((c: any) => c.file === 'package.json').attention).toBe('careful');

    await j.report('pass');
    expect(await gate(j.pane.id)).toMatchObject({ ok: false, checks: 'checks_altered' });
    await approve(j.task.id);
    expect(await gate(j.pane.id)).toMatchObject({ ok: true });
  }, 60_000);

  it('notices an edited check script, a new pre-hook and a deleted test file', async () => {
    const j = await job('Other ways');
    j.edit('process.exit(0)\n', 'check.js');
    expect((await review(j.pane.id)).smells).toContainEqual(expect.objectContaining({ rule: 'checks_changed', file: 'check.js' }));

    const k = await job('Deleted test');
    fs.rmSync(path.join(k.pane.cwd, 'tests', 'test_calc.py'));
    await check(k.pane.id);
    const r = await review(k.pane.id);
    expect(r.smells).toContainEqual(expect.objectContaining({ rule: 'deleted_tests', file: 'tests/test_calc.py' }));
    expect(r.state).toBe('checks_altered');

    const p = await job('Pre hook');
    p.edit(JSON.stringify({ name: 'demo', scripts: { pretest: 'node -e 1', test: 'node check.js', docs: 'echo docs' } }, null, 2), 'package.json');
    expect((await review(p.pane.id)).smells).toContainEqual(expect.objectContaining({ rule: 'checks_changed', file: 'package.json' }));
  }, 60_000);

  it('leaves unrelated package.json edits alone', async () => {
    const j = await job('Innocent edit');
    j.edit(JSON.stringify({ name: 'demo', version: '2.0.0', scripts: { test: 'node check.js', docs: 'echo more docs' } }, null, 2), 'package.json');
    await check(j.pane.id);
    expect(await review(j.pane.id)).toMatchObject({ state: 'verified', smells: [] });
  }, 60_000);
});

describe('reviews are enforced', () => {
  it('only lets a verifier pass code whose checks passed, and only its own task', async () => {
    const a = await job('Unchecked');
    const b = await job('Someone else');
    a.edit(`${ADD}# a\n`);
    expect(await a.report('pass')).toMatchObject({ ok: false, error: { message: expect.stringMatching(/cic_checks_run/) } });
    expect(await a.report('needs_changes')).toMatchObject({ ok: true });
    expect(await b.report('pass', b.v, a.task.id)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    await check(a.pane.id);
    expect(await a.report('pass')).toMatchObject({ ok: true });
  }, 60_000);

  it("keeps agents off each other's tasks and off approved work", async () => {
    const a = await job('Mine');
    const b = await job('Theirs');
    await approve(a.task.id);
    const invoke = (method: string, params: unknown, pane: string): Promise<any> => w.server.invoke(method, params, as(pane));
    expect(await invoke('agent.task_update', { id: a.task.id, status: 'cancelled' }, b.pane.id)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(await invoke('agent.task_complete', { id: a.task.id, summary: 'stolen' }, b.pane.id)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(await invoke('agent.task_update', { id: a.task.id, status: 'cancelled' }, a.pane.id)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(await invoke('agent.task_complete', { id: b.task.id, summary: 'x' }, b.v.id)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    // Leaving a note for a colleague is still fine, and so is picking up unassigned work.
    expect(await invoke('agent.task_update', { id: a.task.id, note: 'see also calc.py' }, b.pane.id)).toMatchObject({ ok: true, result: { status: 'approved' } });
    const free = await w.ok('tasks.create', { projectId: w.projectId, title: 'Free' });
    expect(await invoke('agent.task_update', { id: free.id, status: 'working' }, b.pane.id)).toMatchObject({ ok: true, result: { paneId: b.pane.id } });
  }, 60_000);
});

describe('check results', () => {
  it("don't count when the code changed while the checks were running", async () => {
    const j = await job('Swap during the run');
    j.edit('def add(a, b):\n    return BUG\n');
    await setChecks(`node -e "setTimeout(()=>process.exit(require('fs').readFileSync('calc.py','utf8').includes('BUG')?1:0),2000)"`);
    const from = w.events.length;
    await w.ok('checks.run', { projectId: w.projectId, paneId: j.pane.id });
    await until(() => w.events.slice(from).find((e) => e.topic === 'check.run' && e.data.signature));
    j.edit(ADD.replace('a + b', 'a + b + 0'));
    const done = await until(() => w.events.slice(from).find((e) => e.topic === 'check.run' && e.data.status !== 'running')?.data);
    expect(done).toMatchObject({ signature: null, note: expect.stringMatching(/changed while/) });
    expect((await review(j.pane.id)).state).not.toBe('verified');
    j.edit('def add(a, b):\n    return BUG\n');
    expect((await review(j.pane.id)).state).not.toBe('verified');
    await setChecks('npm run test');
  }, 60_000);
});

describe('merging', () => {
  it('checks the merged result when main has moved, and leaves main alone if it breaks', async () => {
    const j = await job('Rename add');
    j.edit('def plus(a, b):\n    return a + b\n');
    await w.ok('ship.commit', { paneId: j.pane.id, message: 'Rename add' });
    await check(j.pane.id);
    await approve(j.task.id);
    fs.writeFileSync(path.join(w.repo, 'use.py'), 'from calc import add\nadd(1, 2)\n');
    git(w.repo, 'add', '.');
    git(w.repo, 'commit', '-q', '-m', 'main now uses add');
    const before = git(w.repo, 'rev-parse', 'HEAD');

    const broken = await w.call('ship.merge', { paneId: j.pane.id, base: 'main' });
    expect(broken).toMatchObject({ ok: false, error: { code: 'conflict', message: expect.stringMatching(/together/) } });
    expect(git(w.repo, 'rev-parse', 'HEAD')).toBe(before);
    expect(git(w.repo, 'status', '--porcelain').trim()).toBe('');
    expect(git(w.repo, 'worktree', 'list')).not.toContain('merge-');

    const fine = await job('Harmless');
    git(w.repo, 'commit', '-q', '--allow-empty', '-m', 'main moved again');
    fine.edit('# notes\n', 'notes.py');
    await w.ok('ship.commit', { paneId: fine.pane.id, message: 'Harmless' });
    await check(fine.pane.id);
    await approve(fine.task.id);
    await w.ok('ship.merge', { paneId: fine.pane.id, base: 'main' });
    expect(fs.existsSync(path.join(w.repo, 'notes.py'))).toBe(true);
    expect(git(w.repo, 'log', '-1', '--format=%s').trim()).toBe(`Merge ${fine.pane.branch}`);
  }, 90_000);
});

describe('not losing work', () => {
  it('asks before discarding unmerged work', async () => {
    const j = await job('Precious');
    j.edit(`${ADD}# precious\n`);
    await w.ok('panes.close', { paneId: j.pane.id });
    await until(() => !w.server.panes.isLive(j.pane.id));
    const refused = await w.call('panes.discard', { paneId: j.pane.id });
    expect(refused).toMatchObject({ ok: false, error: { code: 'conflict', message: expect.stringMatching(/1 changed file/) } });
    expect(fs.existsSync(j.pane.cwd)).toBe(true);
    await w.ok('panes.discard', { paneId: j.pane.id, force: true });
    expect(fs.existsSync(j.pane.cwd)).toBe(false);
  }, 60_000);

  it('restores everything exactly, and the restore itself can be undone', async () => {
    const j = await job('Restore');
    j.edit(`${ADD}# old\n`);
    await check(j.pane.id);
    const old = (await review(j.pane.id)).snapshots[0];
    j.edit(`${ADD}# new\n`);
    j.edit('x = 1\n', 'later.py');
    await w.ok('history.restore', { paneId: j.pane.id, snapshotId: old.id, file: null });
    expect(fs.readFileSync(path.join(j.pane.cwd, 'calc.py'), 'utf8')).toContain('# old');
    expect(fs.existsSync(path.join(j.pane.cwd, 'later.py'))).toBe(false);

    const saved = (await review(j.pane.id)).snapshots.find((s: any) => /before restoring/i.test(s.message));
    await w.ok('history.restore', { paneId: j.pane.id, snapshotId: saved.id, file: null });
    expect(fs.readFileSync(path.join(j.pane.cwd, 'calc.py'), 'utf8')).toContain('# new');
    expect(fs.existsSync(path.join(j.pane.cwd, 'later.py'))).toBe(true);
  }, 60_000);
});
