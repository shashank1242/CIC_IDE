import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Handoff, Pane } from '@cic/protocol';
import { Deliveries, Screen, leavesWords } from '../src/agents/delivery.js';
import { PaneNotices } from '../src/agents/notices.js';
import type { Hub } from '../src/hub.js';
import { Viewers } from '../src/team/viewers.js';
import { sleep, until, world, type World } from './harness.js';

/** Two or three people at the same terminals. */
describe('one size for everybody at a terminal', () => {
  it('is the size of whoever typed there last, else of who came first; just looking changes nothing', () => {
    const sizes: string[] = [];
    const v = new Viewers((pane, cols, rows) => sizes.push(`${pane} ${cols}x${rows}`));
    expect(v.room('p', { conn: 'ann-1', userId: 'ann', cols: 160, rows: 50 })).toBe(true);
    // Bo looks in from a small window: Ann's terminal keeps its size
    expect(v.room('p', { conn: 'bo-1', userId: 'bo', cols: 80, rows: 24 })).toBe(false);
    expect(sizes).toEqual(['p 160x50']);
    // Bo types: now his window counts, and stays counting when he stops
    v.typed('p', 'bo-1');
    expect(sizes.at(-1)).toBe('p 80x24');
    // Ann resizes her window: nothing changes for Bo
    expect(v.room('p', { conn: 'ann-1', userId: 'ann', cols: 200, rows: 60 })).toBe(false);
    // Bo leaves: Ann's window again
    expect(v.left('bo-1')).toEqual([{ paneId: 'p', userId: 'bo' }]);
    expect(sizes.at(-1)).toBe('p 200x60');
    expect(v.watches('bo', 'p')).toBe(false);
    expect(v.watches('ann', 'p')).toBe(true);
  });
});

describe('text CIC types into an agent while a person writes there', () => {
  it('knows when keys leave words unsent in the input box', () => {
    expect(leavesWords('fix the')).toBe(true);
    expect(leavesWords('fix the\r')).toBe(false);
    expect(leavesWords('\rnext')).toBe(true);
    expect(leavesWords('\x1b[200~two\rlines\x1b[201~')).toBe(true);
    expect(leavesWords('\x03')).toBe(false);
    expect(leavesWords('\x1b[A')).toBe(null);
    expect(leavesWords('\x7f')).toBe(null);
  });

  it('waits while someone stopped to think in the middle of a sentence, and not after they sent it', async () => {
    const hub = { broadcast: () => undefined } as unknown as Hub;
    const screen = new Screen(80, 10);
    screen.write(` Claude Code\n\n${'─'.repeat(60)}\r\n❯ \r\n${'─'.repeat(60)}`);
    await sleep(30);
    let held = true;
    const typed: string[] = [];
    const pane = { id: 'p', projectId: 'x', agent: 'claude' } as Pane;
    const d = new Deliveries(() => ({ pane, startedAt: 0, lastOutputAt: 0, screen, held, write: (s) => (typed.push(s), true) }), new PaneNotices(hub), { pollMs: 10, settleMs: 0, typingMs: 30 });
    d.typed('p', true);
    const sent = d.send('p', 'From CIC');
    await sleep(200);
    expect(typed).toEqual([]); // long after their last key, still their sentence
    d.typed('p', false); // they pressed Enter
    expect(await sent).toBe(true);
    expect(typed.join('')).toContain('From CIC');
    // Words left behind by someone who has gone (no keyboard held) don't hold it back.
    d.typed('p', true);
    held = false;
    expect(await d.send('p', 'Again')).toBe(true);
    d.close();
    screen.dispose();
  });
});

describe('two people and the same agent', () => {
  let w: World;
  const oldPath = process.env.PATH;
  const bo = { kind: 'user' as const, userId: 'bo', role: 'member' as const, name: 'Bo', conn: 'bo-tab' };
  const owner = { kind: 'user' as const, userId: 'owner', role: 'owner' as const, name: 'Ann', conn: 'ann-tab' };
  const as = async (scope: typeof bo | typeof owner, method: string, params: unknown) => w.server.invoke(method, params, scope) as Promise<any>;
  const handoff = async (id: string): Promise<Handoff> => (await w.ok('handoffs.list', { projectId: w.projectId })).find((h: Handoff) => h.id === id);

  beforeAll(async () => {
    w = await world({ 'server/api.py': 'def api():\n    return 1\n', 'web/page.py': 'def page():\n    return 1\n' }, { delivery: { pollMs: 40, settleMs: 200, typingMs: 100 } });
    const bin = path.join(w.tmp, 'bin');
    const script = path.join(import.meta.dirname, 'fake-agent.cjs');
    fs.mkdirSync(bin);
    if (process.platform === 'win32') fs.writeFileSync(path.join(bin, 'claude.cmd'), `@"${process.execPath}" "${script}" %*\r\n`);
    else fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`, { mode: 0o755 });
    process.env.PATH = bin + path.delimiter + oldPath;
    process.env.FAKE_AGENT_LOG = path.join(w.tmp, 'agent.log');
    process.env.FAKE_AGENT_ASK = '0';
    await w.ok('projects.setAgents', { id: w.projectId, agent: 'claude' });
    await w.ok('checks.setConfig', { projectId: w.projectId, checks: [], setup: null, timeoutSec: 60, autoRun: false, autoVerifier: null });
  }, 60_000);
  afterAll(async () => {
    process.env.PATH = oldPath;
    delete process.env.FAKE_AGENT_LOG;
    delete process.env.FAKE_AGENT_ASK;
    await w.close();
  });

  it('does not put an agent to sleep under someone typing to it, and says why', async () => {
    const { paneId } = await w.ok('parts.wake', { projectId: w.projectId, part: 'server' });
    expect(await as(bo, 'panes.input', { paneId, data: 'half a' })).toMatchObject({ ok: true });
    expect(await as(owner, 'panes.close', { paneId })).toMatchObject({ ok: false, error: { code: 'pane_in_use', message: expect.stringContaining('Bo is typing') } });
    // A handoff waits for Bo, says so, and can still be called off
    const h: Handoff = await w.ok('handoffs.send', { projectId: w.projectId, fromPart: null, toPart: 'server', work: 'While Bo types', note: '' });
    await until(async () => (await handoff(h.id)).reason === 'typing');
    expect(await handoff(h.id)).toMatchObject({ state: 'sending' });
    expect(await w.ok('handoffs.cancel', { id: h.id })).toMatchObject({ state: 'cancelled' });
    expect((await w.ok('tasks.list', { projectId: w.projectId })).find((t: any) => t.id === h.taskId)).toMatchObject({ status: 'cancelled' });
    // Bo goes elsewhere: the keyboard is free, and the cancelled one does not arrive
    expect(await as(bo, 'panes.detach', { paneId })).toMatchObject({ ok: true });
    expect((await w.ok('panes.locks', {})).filter((l: any) => l.paneId === paneId && l.userId)).toEqual([]);
    await sleep(500);
    expect(fs.existsSync(process.env.FAKE_AGENT_LOG!) ? fs.readFileSync(process.env.FAKE_AGENT_LOG!, 'utf8') : '').not.toContain('While Bo types');
    // Who types may put it to sleep
    expect(await as(bo, 'panes.input', { paneId, data: 'x' })).toMatchObject({ ok: true });
    expect(await as(bo, 'panes.close', { paneId })).toMatchObject({ ok: true });
    await until(async () => (await w.ok('panes.list', { projectId: w.projectId })).find((p: Pane) => p.id === paneId)?.status === 'exited');
    // Keys racing the agent's exit take no keyboard of a terminal that isn't there
    expect(await as(bo, 'panes.input', { paneId, data: 'y' })).toMatchObject({ ok: true, result: { ok: false } });
    expect((await w.ok('panes.locks', {})).filter((l: any) => l.paneId === paneId && l.userId)).toEqual([]);
  }, 30_000);

  it('lets a handoff that waited for someone fail plainly when the agent stops, instead of hanging', async () => {
    const { paneId } = await w.ok('parts.wake', { projectId: w.projectId, part: 'web' });
    await as(bo, 'panes.input', { paneId, data: 'mine' });
    const h: Handoff = await w.ok('handoffs.send', { projectId: w.projectId, fromPart: null, toPart: 'web', work: 'Waits for Bo', note: '' });
    await until(async () => (await handoff(h.id)).reason === 'typing');
    await as(bo, 'panes.close', { paneId });
    await until(async () => (await handoff(h.id)).state === 'failed');
  }, 30_000);
});
