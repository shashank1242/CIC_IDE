import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { snippetsForRanges } from '../src/agents/activity.js';
import { taskPrompt } from '../src/agents/handlers.js';
import { createServer, type CicServer } from '../src/app.js';

const TOKEN = 'b'.repeat(64);
let server: CicServer;
let port: number;
let home: string;
let repo: string;
let ui: WebSocket;
const events: { topic: string; data: any }[] = [];

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=CIC Test', '-c', 'user.email=test@example.invalid', ...args], { cwd, stdio: 'pipe' }).toString();

function connect(bearer: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { authorization: `Bearer ${bearer}` } });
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

async function until<T>(fn: () => T | undefined | null | false, ms = 15_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 50));
  }
}

const outputOf = (paneId: string) => events.filter((e) => e.topic === 'pane.output' && e.data.paneId === paneId).map((e) => e.data.data).join('');

let projectId: string;

beforeAll(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'cic-home-'));
  repo = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'cic-repo-')));
  fs.writeFileSync(path.join(repo, 'calc.py'), 'def add(a, b):\n    return a + b\n\n\ndef total(xs):\n    return add(xs[0], xs[1])\n');
  fs.writeFileSync(path.join(repo, 'test_calc.py'), 'from calc import total\n\ndef test_total():\n    assert total([1, 2]) == 3\n');
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'init');

  process.env.CIC_LOG_LEVEL = 'silent';
  server = await createServer({
    cicHome: home, workspaceRoot: path.join(home, 'ws'), host: '127.0.0.1', port: 0, extraAllowedPorts: [], webDist: null, token: TOKEN,
  });
  port = await server.listen();
  ui = await connect(TOKEN);
  ui.on('message', (raw) => {
    const m = JSON.parse(raw.toString());
    if (m.t === 'evt') events.push({ topic: m.topic, data: m.data });
  });
  projectId = (await call(ui, 'projects.add', { path: repo })).result.id;
  await call(ui, 'projects.open', { id: projectId });
  await until(() => events.find((e) => e.topic === 'index.status' && e.data.projectId === projectId && e.data.state === 'ready'));
}, 60_000);

afterAll(async () => {
  ui?.close();
  await server?.close();
  // Windows keeps ConPTY handles briefly: retry the cleanup.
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

describe('agent panes', () => {
  it('refuses to start agents in an untrusted project', async () => {
    const r = await call(ui, 'panes.create', { projectId, agent: 'shell' });
    expect(r).toMatchObject({ ok: false, error: { code: 'forbidden' } });
  });

  it('lists agent profiles with what is installed', async () => {
    const r = await call(ui, 'agents.profiles');
    const ids = r.result.map((p: any) => p.id);
    expect(ids).toEqual(expect.arrayContaining(['claude', 'codex', 'gemini', 'opencode', 'aider', 'shell']));
    expect(r.result.find((p: any) => p.id === 'shell').command).toBeTruthy();
    expect(r.result.find((p: any) => p.id === 'claude').cicTools).toBe(true);
  });

  let paneId: string;

  it('starts a terminal in its own git worktree and streams it', async () => {
    await call(ui, 'projects.setTrusted', { id: projectId, trusted: true });
    process.env.CIC_HOME = 'the-home-of-this-daemon';
    const r = await call(ui, 'panes.create', { projectId, agent: 'shell', title: 'Worker one', cols: 100, rows: 30 });
    delete process.env.CIC_HOME;
    expect(r.ok).toBe(true);
    const pane = r.result;
    paneId = pane.id;
    expect(pane).toMatchObject({ isolated: true, status: 'running', agent: 'shell' });
    expect(pane.branch).toMatch(/^cic\/worker-one-/);
    expect(fs.existsSync(path.join(pane.cwd, 'calc.py'))).toBe(true);
    expect(git(repo, 'branch', '--list', pane.branch).trim()).toContain(pane.branch);

    await call(ui, 'panes.input', { paneId, data: 'echo cic-ping-$((20+22))\r' });
    await call(ui, 'panes.input', { paneId, data: process.platform === 'win32' ? 'Write-Output ("cic-ping-" + (20+22))\r' : 'echo cic-ping-$((20+22))\r' });
    await until(() => outputOf(paneId).includes('cic-ping-42'));
    const attach = await call(ui, 'panes.attach', { paneId });
    expect(attach.result.buffer).toContain('cic-ping-42');
    // The daemon's own settings stay its own: an agent working on CIC may start the one it builds.
    await call(ui, 'panes.input', { paneId, data: process.platform === 'win32' ? 'Write-Output ("home=[" + $env:CIC_HOME + "]")\r' : 'echo "home=[$CIC_HOME]"\r' });
    await until(() => /home=\[(the-home[^\]]*)?\]/.test(outputOf(paneId)));
    expect(outputOf(paneId)).toContain('home=[]');
  }, 30_000);

  it('gives the agent CIC tools through cic-mcp, scoped to its pane', async () => {
    const agentToken = server.panes.tokenFor(paneId)!;
    expect(agentToken).toMatch(/^[0-9a-f]{64}$/);

    // The agent token only opens agent.* methods, and the user token cannot call them.
    const agentWs = await connect(agentToken);
    expect(await call(agentWs, 'projects.list')).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(await call(ui, 'agent.overview')).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    agentWs.close();
    await expect(connect('c'.repeat(64))).rejects.toThrow(/401/);

    const require = createRequire(import.meta.url);
    const script = path.join(path.dirname(require.resolve('@cic/mcp/package.json')), 'dist', 'cic-mcp.js');
    const client = new Client({ name: 'cic-test', version: '1.0.0' });
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [script],
        env: { ...process.env, CIC_DAEMON_URL: `ws://127.0.0.1:${port}/ws`, CIC_AGENT_TOKEN_FILE: path.join(home, 'panes', paneId, 'token') } as Record<string, string>,
        stderr: 'pipe',
      }),
    );
    try {
      const tools = (await client.listTools()).tools.map((t) => t.name);
      expect(tools).toEqual(expect.arrayContaining(['cic_overview', 'cic_search', 'cic_snippet', 'cic_impact', 'cic_intent', 'cic_task_complete', 'cic_claim']));

      const text = async (name: string, args: Record<string, unknown> = {}) => {
        const r = (await client.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
        return { text: r.content.map((c) => c.text).join('\n'), isError: Boolean(r.isError) };
      };

      const overview = await text('cic_overview');
      expect(overview.text).toContain('Working directory:');
      expect(overview.text).toContain('isolated worktree');

      const found = await text('cic_search', { query: 'add' });
      const addId = /function add .* id=([0-9a-f]{16})/.exec(found.text)![1]!;
      const snippet = await text('cic_snippet', { id: addId });
      expect(snippet.text).toContain('return a + b');
      expect(snippet.text).toContain('Used by: total');

      const impact = await text('cic_impact', { id: addId });
      expect(impact.text).toMatch(/Affected \(\d+\):[\s\S]*total/);
      expect(impact.text).toMatch(/Tests to run \(1\):[\s\S]*test_total/);

      const created = await text('cic_task_create', { title: 'Handle empty lists in total' });
      expect(created.isError).toBe(false);
      await text('cic_intent', { text: 'Make add() validate numbers', snippetIds: [addId] });
      const tasks = await call(ui, 'tasks.list', { projectId });
      expect(tasks.result.map((t: any) => t.title)).toContain('Handle empty lists in total');
      expect((await call(ui, 'panes.list', { projectId })).result[0].intent).toBe('Make add() validate numbers');

      const claim = await text('cic_claim', { snippetIds: [addId] });
      expect(claim.text).toContain('"contention": []');
      // Asking again says the same: 0 would read as a refusal.
      expect((await text('cic_claim', { snippetIds: [addId] })).text).toContain('"claimed": 1');
      const bad = await text('cic_snippet', { id: '0000000000000000' });
      expect(bad.isError).toBe(true);
    } finally {
      await client.close();
    }
  }, 60_000);

  it('never pastes tasks into a plain shell pane (it would run them as commands)', async () => {
    const created = await call(ui, 'tasks.create', { projectId, title: 'Rename total to sum_pair', body: 'Keep behaviour.', paneId });
    expect(created).toMatchObject({ ok: false, error: { code: 'invalid_params' } });
    expect(created.error.message).toMatch(/plain terminal/);
    const queued = await call(ui, 'tasks.create', { projectId, title: 'Rename total to sum_pair' });
    expect(queued.result).toMatchObject({ status: 'queued', paneId: null });
    expect(await call(ui, 'tasks.assign', { id: queued.result.id, paneId })).toMatchObject({ ok: false });
    expect(outputOf(paneId)).not.toContain('Rename total to sum_pair');
  }, 20_000);

  it('maps edits in the worktree to the snippets they touch', async () => {
    const pane = (await call(ui, 'panes.list', { projectId })).result.find((p: any) => p.id === paneId);
    fs.writeFileSync(path.join(pane.cwd, 'calc.py'), 'def add(a, b):\n    return a + b\n\n\ndef total(xs):\n    return add(xs[0], xs[1]) if xs else 0\n');
    // A quiet terminal's folder is looked at every 5th poll (activity.ts): up to 20 s.
    const activity = await until(() => events.filter((e) => e.topic === 'pane.activity' && e.data.paneId === paneId && e.data.touched.length > 0).at(-1), 24_000);
    const names = (await call(ui, 'snippets.search', { projectId, query: 'total' })).result.items;
    const totalId = names.find((s: any) => s.name === 'total').id;
    expect(activity.data.touched).toEqual([totalId]);
    expect(activity.data.changedFiles).toEqual(['calc.py']);
    expect(activity.data.claimed.length).toBe(1);
  }, 30_000);

  it('stops a pane, revokes its token, and discards its worktree and branch', async () => {
    const token = server.panes.tokenFor(paneId)!;
    await call(ui, 'panes.close', { paneId });
    await until(() => events.find((e) => e.topic === 'pane.changed' && e.data.id === paneId && e.data.status === 'exited'));
    await expect(connect(token)).rejects.toThrow(/401/);
    const pane = (await call(ui, 'panes.list', { projectId })).result.find((p: any) => p.id === paneId);
    expect(await call(ui, 'panes.discard', { paneId })).toMatchObject({ ok: false, error: { code: 'conflict' } }); // unmerged edit
    expect((await call(ui, 'panes.discard', { paneId, force: true })).ok).toBe(true);
    expect(fs.existsSync(pane.cwd)).toBe(false);
    expect(git(repo, 'branch', '--list', pane.branch).trim()).toBe('');
    expect((await call(ui, 'panes.list', { projectId })).result).toEqual([]);
  }, 30_000);
});

describe('helpers', () => {
  it('maps changed line ranges to the innermost snippets', () => {
    const snippets = [
      { id: 'cls', parentId: null, startLine: 0, endLine: 20 },
      { id: 'm1', parentId: 'cls', startLine: 2, endLine: 8 },
      { id: 'm2', parentId: 'cls', startLine: 10, endLine: 18 },
      { id: 'f', parentId: null, startLine: 22, endLine: 30 },
    ];
    expect(snippetsForRanges(snippets, [[4, 5]])).toEqual(['m1']);
    expect(snippetsForRanges(snippets, [[19, 19]])).toEqual(['cls']);
    expect(snippetsForRanges(snippets, [[8, 11], [25, 25]]).sort()).toEqual(['f', 'm1', 'm2']);
  });

  it('builds a task prompt that names the snippets and the task id', () => {
    const text = taskPrompt(
      { id: 'task-id', number: 7, projectId: 'p', title: 'Fix it', body: 'Details', snippetIds: ['s1'], paneId: null, status: 'queued', intent: null, summary: null, prUrl: null, createdBy: 'user', createdAt: 0, updatedAt: 0 },
      [{ id: 's1', kind: 'function', name: 'f', qualifiedName: 'f', lang: 'python', file: 'a.py', startLine: 0, endLine: 3, parentId: null }],
    );
    expect(text).toContain('[CIC task T-7] Fix it');
    expect(text).toContain('- f (a.py:1-4) id=s1');
    expect(text).toContain('task id task-id');
  });
});
