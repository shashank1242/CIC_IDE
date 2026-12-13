import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { createServer, type CicServer } from '../src/app.js';
import { detectChecks, evidenceLine, parseLocations } from '../src/review/checks.js';
import { detectSmells } from '../src/review/smells.js';

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=CIC Test', '-c', 'user.email=test@example.invalid', ...args], { cwd, stdio: 'pipe' }).toString();

describe('smells', () => {
  it('flags weakened tests, suppressions and lowered thresholds', () => {
    const diff = [
      'diff --git a/src/calc.py b/src/calc.py',
      '--- a/src/calc.py',
      '+++ b/src/calc.py',
      '@@ -1,2 +1,3 @@',
      ' def add(a, b):',
      '-    return a + b',
      '+    return a + b  # type: ignore',
      'diff --git a/tests/test_calc.py b/tests/test_calc.py',
      '--- a/tests/test_calc.py',
      '+++ b/tests/test_calc.py',
      '@@ -3,4 +3,4 @@',
      '+@pytest.mark.skip(reason="flaky")',
      ' def test_add():',
      '-    assert add(1, 2) == 3',
      '-    assert add(0, 0) == 0',
      '+    assert add(1, 2) == 3',
      'diff --git a/jest.config.js b/jest.config.js',
      '--- a/jest.config.js',
      '+++ b/jest.config.js',
      '@@ -2,1 +2,1 @@',
      '-  coverageThreshold: { global: { lines: 90 } },',
      '+  coverageThreshold: { global: { lines: 60 } },',
    ].join('\n');
    const rules = detectSmells(diff).map((s) => `${s.rule}@${s.file}${s.line ? `:${s.line}` : ''}`);
    expect(rules).toEqual(expect.arrayContaining([
      'tests_with_code@tests/test_calc.py',
      'deleted_assertions@tests/test_calc.py',
      'skipped_tests@tests/test_calc.py:3',
      'new_suppressions@src/calc.py:2',
      'lowered_thresholds@jest.config.js:2',
    ]));
  });

  it('stays quiet on ordinary changes', () => {
    const diff = 'diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-const x = 1;\n+const x = term.fit(2);\n';
    expect(detectSmells(diff)).toEqual([]);
  });
});

describe('checks helpers', () => {
  it('detects commands from project files', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cic-detect-'));
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ scripts: { test: 'vitest run', lint: 'eslint .', build: 'tsc' } }));
    fs.writeFileSync(path.join(dir, 'pnpm-lock.yaml'), '');
    expect(detectChecks(dir)).toEqual([{ name: 'lint', command: 'pnpm run lint' }, { name: 'test', command: 'pnpm run test' }]);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('finds file:line mentions that exist in the working tree', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cic-loc-'));
    fs.mkdirSync(path.join(dir, 'src'));
    fs.writeFileSync(path.join(dir, 'src', 'calc.py'), 'x');
    const out = `FAILED tests\n  File "src/calc.py", line 12, in add\nsrc/calc.py:3: AssertionError\n${path.join(dir, 'src', 'calc.py')}:7:2 error\nnode_modules/x/y.js:1\nmissing.py:4`;
    expect(parseLocations(out, dir)).toEqual([
      { file: 'src/calc.py', line: 12 },
      { file: 'src/calc.py', line: 3 },
      { file: 'src/calc.py', line: 7 },
    ]);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('quotes the line that decided a result', () => {
    expect(evidenceLine([{ name: 'test', exitCode: 1, timedOut: false, output: 'collecting\nFAILED test_calc.py::test_total - assert 4 == 3\n1 failed' }])).toBe(
      'test: 1 failed',
    );
    expect(evidenceLine([{ name: 'test', exitCode: 0, timedOut: false, output: '3 passed in 0.1s' }])).toBe('test: 3 passed in 0.1s');
    expect(evidenceLine([{ name: 'lint', exitCode: null, timedOut: true, output: '' }])).toBe('lint: timed out');
  });
});

// ---------------------------------------------------------------- end to end

const TOKEN = 'd'.repeat(64);
let server: CicServer;
let port: number;
let home: string;
let repo: string;
let ui: WebSocket;
let projectId: string;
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
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'cic-home-'));
  repo = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'cic-repo-')));
  fs.writeFileSync(path.join(repo, 'calc.py'), 'def add(a, b):\n    return a + b\n\n\ndef total(xs):\n    return add(xs[0], xs[1])\n');
  // A tiny "test suite": fails when calc.py contains BUG, and names the line.
  fs.writeFileSync(
    path.join(repo, 'check.js'),
    "const fs=require('fs');const t=fs.readFileSync('calc.py','utf8');const i=t.split('\\n').findIndex(l=>l.includes('BUG'));if(i>=0){console.log('calc.py:'+(i+1)+': found BUG');console.log('1 failed');process.exit(1)}console.log('2 passed');\n",
  );
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'init');
  process.env.CIC_LOG_LEVEL = 'silent';
  server = await createServer({ cicHome: home, workspaceRoot: path.join(home, 'ws'), host: '127.0.0.1', port: 0, extraAllowedPorts: [], webDist: null, token: TOKEN });
  port = await server.listen();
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
}, 60_000);

afterAll(async () => {
  ui?.close();
  await server?.close();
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

describe('review flow', () => {
  let paneId: string;
  let cwd: string;
  const runDone = (after: number) => until(() => events.slice(after).find((e) => e.topic === 'check.run' && e.data.status !== 'running')?.data);

  it('configures checks per project', async () => {
    expect((await call('checks.config', { projectId })).result).toMatchObject({ source: 'none', checks: [] });
    const set = await call('checks.setConfig', { projectId, checks: [{ name: 'test', command: 'node check.js' }], timeoutSec: 60, autoRun: true, autoVerifier: null });
    expect(set.result).toMatchObject({ source: 'project', checks: [{ name: 'test', command: 'node check.js' }] });
    expect(await call('checks.setConfig', { projectId, checks: [], timeoutSec: 60, autoRun: true, autoVerifier: 'shell' })).toMatchObject({ ok: false });
  });

  it('tracks verification state through edits and check runs', async () => {
    const pane = (await call('panes.create', { projectId, agent: 'shell', title: 'Worker' })).result;
    paneId = pane.id;
    cwd = pane.cwd;
    expect((await call('review.get', { paneId })).result.state).toBe('no_changes');

    fs.writeFileSync(path.join(cwd, 'calc.py'), 'def add(a, b):\n    return a + b  # BUG\n\n\ndef total(xs):\n    return add(xs[0], xs[1])\n');
    let review = (await call('review.get', { paneId })).result;
    expect(review.state).toBe('never_checked');
    expect(review.changes).toMatchObject([{ file: 'calc.py', status: 'modified', additions: 1, deletions: 1 }]);
    expect(review.changes[0].snippetIds).toHaveLength(1);

    const before = events.length;
    const started = await call('checks.run', { projectId, paneId });
    expect(started.result.status).toBe('running');
    const failed = await runDone(before);
    expect(failed.status).toBe('failed');
    expect(failed.results[0].locations).toEqual([{ file: 'calc.py', line: 2, snippetId: review.changes[0].snippetIds[0] }]);
    review = (await call('review.get', { paneId })).result;
    expect(review.state).toBe('failed');
    expect(review.evidence).toBe('test: 1 failed');

    fs.writeFileSync(path.join(cwd, 'calc.py'), 'def add(a, b):\n    return a + b\n\n\ndef total(xs):\n    return add(xs[0], xs[1]) if xs else 0\n');
    expect((await call('review.get', { paneId })).result.state).toBe('checked_then_edited');

    const before2 = events.length;
    await call('checks.run', { projectId, paneId });
    expect((await runDone(before2)).status).toBe('passed');
    review = (await call('review.get', { paneId })).result;
    expect(review.state).toBe('verified');
    expect(review.snapshots.length).toBeGreaterThanOrEqual(2);
    // The first version saved has nothing to be compared with: it must not claim every file changed.
    expect(review.snapshots.at(-1).files).toBe(0);
    expect(review.snapshots[0].files).toBe(1);
  }, 60_000);

  it('shows the before/after of a changed file and refuses paths outside the worktree', async () => {
    const v = (await call('review.file', { paneId, file: 'calc.py' })).result;
    expect(v.before).toContain('return add(xs[0], xs[1])\n');
    expect(v.after).toContain('if xs else 0');
    expect(await call('review.file', { paneId, file: '../escape.txt' })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
  });

  it('restores files from shadow history without touching the real repo', async () => {
    const review = (await call('review.get', { paneId })).result;
    const buggy = review.snapshots.find((s: any, i: number) => i > 0) ?? review.snapshots.at(-1);
    const restored = await call('history.restore', { paneId, snapshotId: buggy.id, file: 'calc.py' });
    expect(restored.result.restored).toBe(1);
    expect(fs.readFileSync(path.join(cwd, 'calc.py'), 'utf8')).toContain('# BUG');
    expect(git(repo, 'status', '--porcelain').trim()).toBe('');
    expect(git(repo, 'log', '--oneline').trim().split('\n')).toHaveLength(1);
    expect(await call('history.restore', { paneId, snapshotId: 'zzzz', file: null })).toMatchObject({ ok: false });
  });

  it('records verifier reports, resolves findings to snippets, and only accepts them from verifier panes', async () => {
    const task = (await call('tasks.create', { projectId, title: 'Fix total' })).result;
    const worker = { kind: 'agent' as const, paneId, projectId };
    const done = await server.invoke('agent.task_complete', { id: task.id, summary: 'guarded empty lists' }, worker);
    expect(done).toMatchObject({ ok: true, result: { status: 'verifying', paneId } });

    const verifierPane = server.agents.createPane({
      projectId, agent: 'claude', title: 'Verify T-1', cwd, isolated: false, branch: null, baseRef: null, role: 'verifier', reviewTaskId: task.id,
    });
    const verifier = { kind: 'agent' as const, paneId: verifierPane.id, projectId };

    // The verifier sees the worker's diff and state, not its own.
    const diff = await server.invoke('agent.diff', {}, verifier);
    expect(diff).toMatchObject({ ok: true, result: { paneId } });
    expect((diff as any).result.diff).toContain('calc.py');
    expect(await server.invoke('agent.verification_status', {}, verifier)).toMatchObject({ ok: true });

    const findings = [{ severity: 'major', message: 'total() still crashes on a one-element list', file: 'calc.py', line: 6 }];
    expect(await server.invoke('agent.report_submit', { taskId: task.id, verdict: 'pass', summary: 'x' }, worker)).toMatchObject({
      ok: false, error: { code: 'forbidden' },
    });
    const report = await server.invoke('agent.report_submit', { taskId: task.id, verdict: 'needs_changes', summary: 'Edge case missed', findings }, verifier);
    expect(report).toMatchObject({ ok: true, result: { kind: 'verifier', verdict: 'needs_changes', paneId, author: verifierPane.id } });
    const totalId = (await call('snippets.search', { projectId, query: 'total' })).result.items.find((s: any) => s.name === 'total').id;
    expect((report as any).result.findings[0]).toMatchObject({ severity: 'major', snippetId: totalId, file: 'calc.py', line: 6 });
    // Names for ids (task chips), leaving out ids that are no longer in the code.
    const named = (await call('snippets.summaries', { projectId, ids: ['0000000000000000', totalId] })).result;
    expect(named).toHaveLength(1);
    expect(named[0]).toMatchObject({ id: totalId, name: 'total', file: 'calc.py' });
    expect(named[0]).not.toHaveProperty('code');

    // Back to the worker; a plain shell worker never gets the feedback pasted.
    const tasks = (await call('tasks.list', { projectId })).result;
    expect(tasks.find((t: any) => t.id === task.id).status).toBe('working');
    const out = events.filter((e) => e.topic === 'pane.output' && e.data.paneId === paneId).map((e) => e.data.data).join('');
    expect(out).not.toContain('[CIC review');
    expect((await call('reports.list', { projectId })).result.map((r: any) => r.id)).toContain((report as any).result.id);
    expect((await call('review.get', { paneId })).result.reports).toHaveLength(1);
  }, 60_000);

  it('refuses to run checks or start reviewers in untrusted projects', async () => {
    await call('projects.setTrusted', { id: projectId, trusted: false });
    expect(await call('checks.run', { projectId, paneId: null })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    await call('projects.setTrusted', { id: projectId, trusted: true });
    await call('panes.close', { paneId });
  }, 30_000);
});
