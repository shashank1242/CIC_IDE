import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Handoff, Pane } from '@cic/protocol';
import { git, until, world, type World } from './harness.js';

/** Agents of a project's parts, played by a stand-in for the `claude` CLI. */
describe('handing work between parts', () => {
  let w: World;
  let log: string;
  const oldPath = process.env.PATH;
  const entries = (): { kind: string; value: any; cwd: string }[] => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  const prompts = () => entries().filter((e) => e.kind === 'prompt').map((e) => e.value as string);
  /** The last thing an agent was told, once it holds `text`: "delivered" means typed, and the agent reads it a moment later. */
  const told = (text: string): Promise<string> => until(() => { const p = prompts().at(-1); return p?.includes(text) ? p : null; });
  const pid = () => ({ projectId: w.projectId });
  const panes = (): Promise<Pane[]> => w.ok('panes.list', pid());
  const at = async (part: string) => (await panes()).find((p) => p.part === part && p.status === 'running');
  const handoff = async (id: string): Promise<Handoff> => (await w.ok('handoffs.list', pid())).find((h: Handoff) => h.id === id);
  const reaches = (id: string, state: string) => until(async () => ((await handoff(id)).state === state ? true : null));
  const send = (p: Record<string, unknown>): Promise<Handoff> => w.ok('handoffs.send', { ...pid(), fromPart: null, note: '', work: '', ...p });
  const asAgent = async (pane: Pane, method: string, params: unknown): Promise<unknown> => {
    const r: any = await w.server.invoke(method as never, params as never, { kind: 'agent', paneId: pane.id, projectId: w.projectId });
    if (!r.ok) throw new Error(r.error.message);
    return r.result;
  };
  const stopAll = async () => {
    for (const p of await panes()) if (p.status === 'running') await w.ok('panes.close', { paneId: p.id });
    await until(async () => (await panes()).every((p) => p.status === 'exited'));
  };

  beforeAll(async () => {
    w = await world(
      { 'server/api.py': 'def api():\n    return 1\n', 'server/db.py': 'def db():\n    return 1\n', 'web/page.py': 'def page():\n    return 1\n', 'web/ui.py': 'def ui():\n    return 1\n', 'docs/a.py': 'A = 1\n', 'docs/b.py': 'B = 1\n' },
      { delivery: { pollMs: 40, settleMs: 200, typingMs: 100 } },
    );
    const bin = path.join(w.tmp, 'bin');
    const script = path.join(import.meta.dirname, 'fake-agent.cjs');
    fs.mkdirSync(bin);
    if (process.platform === 'win32') fs.writeFileSync(path.join(bin, 'claude.cmd'), `@"${process.execPath}" "${script}" %*\r\n`);
    else fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`, { mode: 0o755 });
    process.env.PATH = bin + path.delimiter + oldPath;
    log = path.join(w.tmp, 'agent.log');
    process.env.FAKE_AGENT_LOG = log;
    process.env.FAKE_AGENT_ASK = '0';
    await w.ok('projects.setAgents', { id: w.projectId, agent: 'claude' });
    await w.ok('checks.setConfig', { ...pid(), checks: [], setup: null, timeoutSec: 60, autoRun: false, autoVerifier: null });
  }, 60_000);
  beforeEach(() => fs.rmSync(log, { force: true }));
  afterAll(async () => {
    process.env.PATH = oldPath;
    delete process.env.FAKE_AGENT_LOG;
    delete process.env.FAKE_AGENT_ASK;
    delete process.env.FAKE_AGENT_LOST;
    await w.close();
  });

  it('wakes the agent of a part when you tell it something, and only once', async () => {
    const h = await send({ toPart: 'server', work: 'Add a health check' });
    expect(h).toMatchObject({ kind: 'work', fromPart: null, toPart: 'server', state: 'queued' });
    await reaches(h.id, 'delivered');
    const pane = (await at('server'))!;
    expect(pane).toMatchObject({ title: 'server', agent: 'claude', role: 'worker', spoken: true });
    expect(await told('health check')).toMatch(/^\[CIC task T-\d+\] Add a health check/);
    // What it looks after is part of its instructions from the start.
    expect(entries()[0]!.value.join(' ')).toContain('You look after server in this project');
    expect(prompts()).toHaveLength(1);
    const [a, b] = await Promise.all([w.ok('parts.wake', { ...pid(), part: 'server' }), w.ok('parts.wake', { ...pid(), part: 'server' })]);
    expect([a.paneId, b.paneId]).toEqual([pane.id, pane.id]);
  }, 30_000);

  it('reminds the Origin, with every job, to hand the pieces to the parts', async () => {
    const h = await send({ toPart: '', work: 'Make the whole thing faster' });
    await reaches(h.id, 'delivered');
    expect(await told('Make the whole thing faster')).toContain("As the Origin: if this changes more than one or two files, don't edit them yourself.");
    await w.ok('tasks.update', { id: h.taskId, status: 'cancelled' });
    await w.ok('panes.close', { paneId: (await at(''))!.id });
  }, 30_000);

  it('lets an agent hand work to another part, and brings the result back', async () => {
    const server = (await at('server'))!;
    const h: Handoff = (await asAgent(server, 'agent.handoff', { to: 'web', title: 'Show the health', context: 'The route is /health and answers {ok}.' })) as Handoff;
    await reaches(h.id, 'delivered');
    const web = (await at('web'))!;
    const letter = await told('handed over by server] Show the health');
    expect(letter).toContain('The route is /health');
    expect(letter).toContain("From CIC's records about server:\n- It is working on T-1 \"Add a health check\"");

    await asAgent(web, 'agent.task_complete', { id: (await handoff(h.id)).taskId, summary: 'A green dot in the header.' });
    await until(() => prompts().some((p) => p.includes('Back from web') && p.includes('A green dot in the header.')));
    const back = (await w.ok('handoffs.list', pid())).find((x: Handoff) => x.kind === 'result');
    expect(back).toMatchObject({ fromPart: 'web', toPart: 'server', toPane: server.id, taskId: null });
  }, 30_000);

  it('asks the sending agent to write down what it knows first', async () => {
    const server = (await at('server'))!;
    const h = await send({ fromPart: 'server', toPart: 'docs', work: 'Describe the health route', ask: true });
    expect(h.state).toBe('writing');
    await until(() => prompts().some((p) => p.includes(h.id)));
    expect(await at('docs')).toBeUndefined();
    const web = (await at('web'))!;
    await expect(asAgent(web, 'agent.handoff', { to: 'docs', context: 'not mine', handoffId: h.id })).rejects.toThrow(/not yours/);
    await asAgent(server, 'agent.handoff', { to: 'docs', context: 'It never checks the database.', handoffId: h.id });
    await reaches(h.id, 'delivered');
    await told('It never checks the database.');
    expect((await w.ok('tasks.list', pid())).find((t: any) => t.title === 'Describe the health route')).toMatchObject({ status: 'working', body: 'It never checks the database.' });
  }, 30_000);

  it('keeps work for a busy agent back, but shares context right away', async () => {
    const docs = (await at('docs'))!;
    const web = (await at('web'))!;
    const work = (await asAgent(web, 'agent.handoff', { to: 'docs', title: 'Also this', context: 'x' })) as Handoff;
    await until(async () => (await handoff(work.id)).reason === 'busy');
    const note = (await asAgent(web, 'agent.handoff', { to: 'docs', context: 'The dot is called Pulse.', work: false })) as Handoff;
    await reaches(note.id, 'delivered');
    await told('There is nothing to do yet');
    expect((await handoff(work.id)).state).toBe('queued');
    const first = (await w.ok('tasks.list', pid())).find((t: any) => t.title === 'Describe the health route');
    await asAgent(docs, 'agent.task_complete', { id: first.id, summary: 'Described.' });
    await reaches(work.id, 'delivered');
  }, 30_000);

  it('waits when enough agents are awake, until there is room or you say so', async () => {
    await stopAll();
    await w.ok('projects.setAgents', { id: w.projectId, maxAwake: 1 });
    await w.ok('parts.wake', { ...pid(), part: 'server' });
    const a = await send({ toPart: 'web', work: 'One' });
    const b = await send({ toPart: 'docs', work: 'Two' });
    await until(async () => (await handoff(a.id)).reason === 'limit' && (await handoff(b.id)).reason === 'limit');
    await w.ok('handoffs.now', { id: b.id });
    await reaches(b.id, 'delivered');
    expect((await handoff(a.id)).state).toBe('queued');
    const gone = await w.ok('handoffs.cancel', { id: a.id });
    expect(gone.state).toBe('cancelled');
    expect((await w.ok('tasks.list', pid())).find((t: any) => t.title === 'One').status).toBe('cancelled');
    await w.ok('projects.setAgents', { id: w.projectId, maxAwake: 6 });
  }, 30_000);

  it('continues the conversation of a part that was asleep', async () => {
    const before = (await at('docs'))!;
    await stopAll();
    fs.rmSync(log, { force: true });
    expect(await w.ok('parts.wake', { ...pid(), part: 'docs' })).toEqual({ paneId: before.id });
    await until(() => entries().length === 1);
    expect(entries()[0]!.value).toEqual(expect.arrayContaining(['--resume', before.sessionId]));
    // Never told anything: nothing to continue, so it starts clean.
    const quiet = (await w.ok('parts.wake', { ...pid(), part: 'server/api.py' })).paneId;
    await w.ok('panes.close', { paneId: quiet });
    await until(async () => (await panes()).find((p) => p.id === quiet)!.status === 'exited');
    fs.rmSync(log, { force: true });
    expect((await w.ok('parts.wake', { ...pid(), part: 'server/api.py' })).paneId).toBe(quiet);
    await until(() => entries().length === 1);
    expect(entries()[0]!.value).toContain('--session-id');
  }, 30_000);

  it('starts clean, without losing the work, when the earlier conversation is gone', async () => {
    const before = (await at('docs'))!;
    expect(before.spoken).toBe(true);
    await stopAll();
    fs.rmSync(log, { force: true });
    process.env.FAKE_AGENT_LOST = '1';
    const h = await send({ toPart: 'docs', work: 'Once more' });
    await reaches(h.id, 'delivered');
    delete process.env.FAKE_AGENT_LOST;
    const starts = entries().filter((e) => e.kind === 'start').map((e) => (e.value.includes('--resume') ? 'resume' : 'fresh'));
    expect(starts).toEqual(['resume', 'fresh']);
    await told('Once more');
    expect(prompts().filter((p) => p.includes('Once more'))).toHaveLength(1);
    expect((await at('docs'))!.id).toBe(before.id);
  }, 30_000);

  it('starts an agent whose earlier work is merged from the latest code, and leaves unmerged work alone', async () => {
    await stopAll();
    const first = await send({ toPart: 'web/ui.py', work: 'Change the button' });
    await reaches(first.id, 'delivered');
    const pane = (await at('web/ui.py'))!;
    const done = async (h: Handoff) => asAgent(pane, 'agent.task_complete', { id: (await handoff(h.id)).taskId, summary: 'Done.' });
    fs.writeFileSync(path.join(pane.cwd, 'web/ui.py'), 'def ui():\n    return 2\n');
    await asAgent(pane, 'agent.intent', { text: 'Make the button blue' });
    await done(first);
    // Not merged: the next job builds on it, and the record of where the work began stays.
    const second = await send({ toPart: 'web/ui.py', work: 'And its colour' });
    await reaches(second.id, 'delivered');
    expect((await at('web/ui.py'))!).toMatchObject({ baseRef: pane.baseRef, intent: null });
    expect(await told('And its colour')).not.toContain('latest version');
    await done(second);

    git(pane.cwd, 'commit', '-qam', 'Change the button');
    git(w.repo, 'merge', '-q', '--no-ff', '-m', 'Merge it', pane.branch!);
    fs.writeFileSync(path.join(w.repo, 'docs/a.py'), 'A = 2\n');
    git(w.repo, 'commit', '-qam', 'Someone else');
    const head = git(w.repo, 'rev-parse', 'HEAD').trim();

    // What is merged is no longer reported as work the others don't have.
    const note = (await asAgent(pane, 'agent.handoff', { to: 'docs', context: 'The button is 2 now.', work: false })) as Handoff;
    await reaches(note.id, 'delivered');
    expect(await told('The button is 2 now.')).not.toContain('not merged yet');

    const third = await send({ toPart: 'web/ui.py', work: 'Now the label' });
    await reaches(third.id, 'delivered');
    expect((await at('web/ui.py'))!.baseRef).toBe(head);
    expect(fs.readFileSync(path.join(pane.cwd, 'docs/a.py'), 'utf8')).toContain('A = 2');
    expect(await told('Now the label')).toContain('brought up to the latest version');
    expect((await w.ok('review.get', { paneId: pane.id })).changes).toEqual([]);
    await done(third);

    // The same when it was asleep meanwhile.
    await stopAll();
    fs.writeFileSync(path.join(w.repo, 'docs/a.py'), 'A = 3\n');
    git(w.repo, 'commit', '-qam', 'Someone else again');
    await w.ok('parts.wake', { ...pid(), part: 'web/ui.py' });
    expect((await at('web/ui.py'))!.baseRef).toBe(git(w.repo, 'rev-parse', 'HEAD').trim());
    expect(fs.readFileSync(path.join(pane.cwd, 'docs/a.py'), 'utf8')).toContain('A = 3');
  }, 40_000);

  it('lets work start from changes that are not merged, and ships them in the right order', async () => {
    await stopAll();
    for (const t of await w.ok('tasks.list', pid())) if (t.status === 'working') await w.ok('tasks.update', { id: t.id, status: 'cancelled' });
    const ship = (paneId: string, what: string, p = {}) => w.call(what, { paneId, ...p });
    const read = (pane: Pane, f: string) => fs.readFileSync(path.join(pane.cwd, f), 'utf8').replace(/\r\n/g, '\n');
    const write = (pane: Pane, f: string, text: string) => fs.writeFileSync(path.join(pane.cwd, f), text);
    const task = async (h: Handoff) => (await w.ok('tasks.list', pid())).find((t: any) => t.id === h.taskId);
    const approve = async (h: Handoff) => w.ok('tasks.update', { id: h.taskId, status: 'approved' });
    await w.ok('checks.setConfig', { ...pid(), checks: [{ name: 'ok', command: 'node -e "0"' }], setup: null, timeoutSec: 60, autoRun: true, autoVerifier: null });
    const finish = async (pane: Pane, h: Handoff) => {
      await asAgent(pane, 'agent.task_complete', { id: h.taskId, summary: 'Done.' });
      await until(async () => (await w.ok('review.get', { paneId: pane.id })).state === 'verified');
      await approve(h);
      expect(await ship(pane.id, 'ship.commit', { message: (await task(h)).title })).toMatchObject({ ok: true });
    };

    const first = await send({ toPart: 'docs', work: 'Add a shared number' });
    await reaches(first.id, 'delivered');
    const docs = (await at('docs'))!;
    write(docs, 'docs/shared.py', 'SHARED = 1\n');
    write(docs, 'docs/b.py', 'B = 2\n');
    const n = (await task(first)).number;

    // The server part gets a copy that has it, and its own change stays apart from it.
    await expect(asAgent(docs, 'agent.handoff', { to: 'server', title: 'x', context: 'x', startFrom: 'T-999' })).rejects.toThrow(/no task/);
    const second = (await asAgent(docs, 'agent.handoff', { to: 'server', title: 'Use the number', context: 'It is in docs/shared.py.', startFrom: `T-${n}` })) as Handoff;
    expect(second.buildsOn).toBe(first.taskId);
    await reaches(second.id, 'delivered');
    expect(await told('Use the number')).toContain(`This builds on T-${n} "Add a shared number", which is not merged yet. Your copy of the code already has those changes`);
    const server = (await at('server'))!;
    expect(read(server, 'docs/shared.py')).toBe('SHARED = 1\n');
    write(server, 'server/api.py', 'def api():\n    return 2\n');
    expect((await w.ok('review.get', { paneId: server.id })).changes.map((c: any) => c.file)).toEqual(['server/api.py']);

    // Another one, in the middle of something, fetches it.
    const third = await send({ toPart: 'web', work: 'Show the number' });
    await reaches(third.id, 'delivered');
    const web = (await at('web'))!;
    write(web, 'web/page.py', 'def page():\n    return 2\n');
    write(web, 'web/new.py', 'NEW = 1\n');
    expect(await asAgent(web, 'agent.build_on', { task: `T-${n}` })).toEqual({ number: n, title: 'Add a shared number', merged: false, clash: [] });
    expect([read(web, 'docs/shared.py'), read(web, 'web/page.py'), read(web, 'web/new.py')]).toEqual(['SHARED = 1\n', 'def page():\n    return 2\n', 'NEW = 1\n']);
    expect((await w.ok('review.get', { paneId: web.id })).changes.map((c: any) => c.file).sort()).toEqual(['web/new.py', 'web/page.py']);
    await expect(asAgent(docs, 'agent.build_on', { task: `T-${(await task(second)).number}` })).rejects.toThrow(/builds on your work/);

    // It can't ship before what it builds on.
    await finish(server, second);
    expect((await w.ok('ship.status', { paneId: server.id })).gate).toMatchObject({ ok: false, reasons: [expect.stringContaining(`This builds on T-${n}`)] });
    expect(await ship(server.id, 'ship.merge', { base: 'main' })).toMatchObject({ ok: false, error: { code: 'forbidden' } });

    // The first changes its mind, says so to those on top, and ships: without the file they started from.
    await finish(docs, first);
    write(docs, 'docs/b.py', 'B = 3\n');
    fs.renameSync(path.join(docs.cwd, 'docs/shared.py'), path.join(docs.cwd, 'docs/common.py'));
    await finish(docs, first);
    await until(() => prompts().some((p) => p.includes(`T-${n} "Add a shared number", which your work builds on, has changed`)));
    expect(await ship(docs.id, 'ship.merge', { base: 'main' })).toMatchObject({ ok: true });

    // Only its own change arrives, on top of the version that shipped.
    expect(await ship(server.id, 'ship.merge', { base: 'main' })).toMatchObject({ ok: true });
    const inMain = (f: string) => (fs.existsSync(path.join(w.repo, f)) ? fs.readFileSync(path.join(w.repo, f), 'utf8').replace(/\r\n/g, '\n') : null);
    expect([inMain('docs/shared.py'), inMain('docs/common.py'), inMain('docs/b.py'), inMain('server/api.py')]).toEqual([null, 'SHARED = 1\n', 'B = 3\n', 'def api():\n    return 2\n']);
    expect((await at('server'))!).toMatchObject({ buildsOn: null });

    // The other one brings in what shipped. Where both changed the same line, it gets to settle it.
    write(web, 'docs/b.py', 'B = 4\n');
    expect(await asAgent(web, 'agent.build_on', { task: `T-${n}` })).toMatchObject({ merged: true, clash: ['docs/b.py'] });
    expect(read(web, 'docs/b.py')).toMatch(/<{7}[\s\S]*B = 3[\s\S]*={7}[\s\S]*B = 4[\s\S]*>{7}/);
    expect([read(web, 'docs/common.py'), read(web, 'web/new.py')]).toEqual(['SHARED = 1\n', 'NEW = 1\n']);
    expect((await at('web'))!).toMatchObject({ buildsOn: null, baseRef: git(w.repo, 'rev-parse', 'HEAD').trim() });
    await w.ok('checks.setConfig', { ...pid(), checks: [], setup: null, timeoutSec: 60, autoRun: false, autoVerifier: null });
  }, 60_000);

  it('stops work from being passed on forever', async () => {
    await stopAll();
    const parts = ['server', 'web', 'docs', 'server', 'web', 'docs'];
    let h = await send({ toPart: parts[0], work: 'Hot potato' });
    let refused = '';
    for (let i = 0; i < parts.length - 1 && !refused; i++) {
      await reaches(h.id, 'delivered');
      const me = (await at(parts[i]!))!;
      try {
        h = (await asAgent(me, 'agent.handoff', { to: parts[i + 1], title: `Pass ${i}`, context: 'you do it' })) as Handoff;
        await w.ok('handoffs.now', { id: h.id }).catch(() => undefined);
      } catch (err) {
        refused = String(err);
      }
    }
    expect(refused).toMatch(/already been handed on 4 times/);
  }, 60_000);

  it('refuses what makes no sense', async () => {
    expect(await w.call('handoffs.send', { ...pid(), fromPart: null, toPart: 'server', work: ' ', note: '' })).toMatchObject({ ok: false, error: { code: 'invalid_params' } });
    expect(await w.call('handoffs.send', { ...pid(), fromPart: 'web', toPart: 'web', work: 'x', note: '' })).toMatchObject({ ok: false, error: { code: 'invalid_params' } });
    expect(await w.call('handoffs.send', { ...pid(), fromPart: null, toPart: 'gone/folder', work: 'x', note: '' })).toMatchObject({ ok: false, error: { code: 'not_found' } });
    await w.ok('projects.setTrusted', { id: w.projectId, trusted: false });
    expect(await w.call('handoffs.send', { ...pid(), fromPart: null, toPart: 'server', work: 'x', note: '' })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(await w.call('parts.wake', { ...pid(), part: 'web/ui.py' })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    await w.ok('projects.setTrusted', { id: w.projectId, trusted: true });
  });

  it('sends small pictures of the terminals for the cards', async () => {
    await w.ok('parts.wake', { ...pid(), part: '' });
    const origin = (await at(''))!;
    const pic = await until(() => w.events.filter((e) => e.topic === 'pane.screen' && e.data.paneId === origin.id && e.data.state === 'ready').at(-1)?.data);
    expect(pic.lines.map((l: any) => l.map((r: any) => r[0]).join('')).join('\n')).toContain('Claude Code (fake)');
    expect((await w.ok('panes.screens', pid())).map((s: any) => s.paneId)).toContain(origin.id);
    await w.ok('panes.input', { paneId: origin.id, data: 'Q' });
    await until(() => w.events.some((e) => e.topic === 'pane.screen' && e.data.paneId === origin.id && e.data.state === 'asking'));
  }, 30_000);
});
