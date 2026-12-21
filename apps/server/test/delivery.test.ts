import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as pty from '@lydell/node-pty';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Screen, plainText, screenState } from '../src/agents/delivery.js';
import { platformLaunch } from '../src/agents/profiles.js';
import { git, sleep, until, world, type World } from './harness.js';

const BOX = '─'.repeat(60);

describe('reading an agent screen', () => {
  it('knows the real start screens of Claude Code and Codex', () => {
    const claudeReady = ` Claude Code v2.1.346\n\n${BOX}\n❯ Try "fix typecheck errors"\n${BOX}\n  auto mode on (shift+tab to cycle)`;
    const claudeTrust = "Accessing workspace:\n\nQuick safety check: Is this a project you created or one you trust?\n\n❯ No, exit\n  Yes, I trust this folder and its repository\n\nenter to confirm · esc to cancel";
    const codexUpdate = '  ✨ Update available! 0.154.0 -> 0.177.3\n\n› 1. Update now (runs `powershell install.ps1`)\n  2. Skip\n  3. Skip until next version\n\n  Press enter to continue';
    const codexLoading = '│ model:     loading   /model to change │\n│ directory: loading │\n\n› Ask Codex to do anything\n\n  ? for shortcuts';
    expect(screenState('claude', claudeReady)).toBe('ready');
    expect(screenState('claude', claudeTrust)).toBe('question');
    expect(screenState('codex', codexUpdate)).toBe('question');
    expect(screenState('codex', codexLoading)).toBe('unknown');
    expect(screenState('codex', codexLoading.replaceAll('loading ', 'gpt     '))).toBe('ready');
    expect(screenState('claude', '')).toBe('unknown');
  });

  it('sees permission prompts, where Enter would approve something', () => {
    expect(screenState('claude', `${BOX}\n Bash command\n   rm -rf build\n\n Do you want to proceed?\n ❯ 1. Yes\n   2. No\n\n Esc to cancel`)).toBe('question');
    expect(screenState('gemini', 'Apply this change? [y/N]')).toBe('question');
  });

  it('only looks at the bottom of the screen', () => {
    const chat = `press enter to continue\n${'line\n'.repeat(20)}${BOX}\n❯ \n${BOX}`;
    expect(screenState('claude', chat)).toBe('ready');
  });
});

describe('a window that changes size while an agent prints', () => {
  it('keeps reading its terminal, narrower and lower too', async () => {
    const s = new Screen(47, 10);
    s.write(`\x1b[2J\x1b[H${'a'.repeat(43)}\r\n${'b'.repeat(45)}\r\nc\r\nd`);
    await sleep(30);
    s.resize(13, 5);
    // Agents draw their whole screen again after a change of size, down to the last row.
    s.write('\x1b[2J\x1b[H1\r\n2\r\n3\r\n4\r\nstill here');
    await sleep(30);
    expect(s.text()).toBe('1\n2\n3\n4\nstill here');
    // Turning a phone, dragging a window's corner: every size has to keep every row.
    for (let i = 0; i < 60; i++) {
      s.write(`\x1b[2J\x1b[H${`${'─'.repeat((i * 37) % 140)}\r\n`.repeat(60)}`);
      await sleep(1);
      s.resize(20 + ((i * 53) % 120), 3 + ((i * 17) % 50));
    }
    s.write('\r\nand here');
    await sleep(30);
    expect(s.text()).toContain('and here');
    expect(s.picture(2).flat().map(([t]) => t).join('')).toContain('and here');
    s.dispose();
  });
});

describe('answering what programs ask their terminal', () => {
  const ask = async (question: string) => {
    const replies: string[] = [];
    const s = new Screen(80, 24, (d) => replies.push(d));
    s.write(question);
    await sleep(50);
    s.dispose();
    return replies;
  };

  it('answers once itself, so no browser has to', async () => {
    expect(await ask('\x1b[c')).toEqual([expect.stringMatching(/^\x1b\[\?[\d;]+c$/)]);
    expect(await ask('abc\x1b[6n')).toEqual(['\x1b[1;4R']);
    // Claude Code and others pick a light or dark theme from this.
    expect(await ask('\x1b]11;?\x1b\\')).toEqual(['\x1b]11;rgb:0a0a/0a0a/0a0a\x1b\\']);
  });

  it('says nothing to ordinary output, or when a program sets a colour', async () => {
    expect(await ask('hello \x1b[31mred\x1b[0m\x1b]11;#101010\x07')).toEqual([]);
  });
});

describe('what a program prints or an agent writes', () => {
  it('cannot make the small picture of a terminal huge', async () => {
    const s = new Screen(80, 24);
    await new Promise<void>((done) => s.write(`a${'\u0301'.repeat(500_000)} b`, done));
    expect(JSON.stringify(s.picture(14)).length).toBeLessThan(200);
    expect(s.text().length).toBeLessThan(5000);
    s.dispose();
  });

  it('reaches another agent without keys or letters nobody can see', () => {
    expect(plainText('a\x1b[201~\rb\x9b31m\u202ec\u{e0041}d\u{e0101}e\u200ff')).toBe('a[201~\nb31mcdef');
  });
});

describe.skipIf(process.platform !== 'win32')('starting agents installed as Windows batch files', () => {
  it('runs the program behind an npm shim directly, so arguments arrive untouched', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cic shim '));
    fs.mkdirSync(path.join(dir, 'node_modules', 'x'), { recursive: true });
    const cli = path.join(dir, 'node_modules', 'x', 'cli.js');
    fs.writeFileSync(cli, '');
    const shim = path.join(dir, 'x.cmd');
    fs.writeFileSync(shim, '@ECHO off\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\x\\cli.js" %*\r\n');
    const l = platformLaunch({ file: shim, args: ['--prompt', 'two\nlines & "quotes"'] });
    expect(l.file).toMatch(/node(\.exe)?$/i);
    expect(l.args).toEqual([cli, '--prompt', 'two\nlines & "quotes"']);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('passes spaces and special characters safely through any other batch file', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cic batch '));
    const out = path.join(dir, 'out.json');
    const script = path.join(dir, 'args.cjs');
    fs.writeFileSync(script, `require('fs').writeFileSync(${JSON.stringify(out)}, JSON.stringify(process.argv.slice(2)))`);
    const cmd = path.join(dir, 'tool.cmd');
    fs.writeFileSync(cmd, `@"${process.execPath}" "${script}" %*\r\n`);
    const args = ['plain', 'with space', 'say "hi" & echo PWNED', '100% ^sure', 'C:\\dir with space\\'];
    const l = platformLaunch({ file: cmd, args });
    const proc = pty.spawn(l.file, l.args, { cols: 80, rows: 24, cwd: dir });
    await new Promise<void>((r) => proc.onExit(() => r()));
    expect(JSON.parse(fs.readFileSync(out, 'utf8'))).toEqual(args);
    await sleep(300);
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }, 20_000);
});

describe('giving text to a running agent', () => {
  let w: World;
  let log: string;
  const oldPath = process.env.PATH;
  const entries = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  const prompts = () => entries().filter((e) => e.kind === 'prompt').map((e) => e.value as string);
  const notice = (paneId: string) => w.events.filter((e) => e.topic === 'pane.notice' && e.data.paneId === paneId).at(-1)?.data;
  const start = (title: string): Promise<any> => w.ok('panes.create', { projectId: w.projectId, agent: 'claude', title });
  const give = (paneId: string, title: string): Promise<any> => w.ok('tasks.create', { projectId: w.projectId, title, paneId });

  beforeAll(async () => {
    w = await world({ 'calc.py': 'def add(a, b):\n    return a + b\n', 'check.js': "process.exit(require('fs').readFileSync('calc.py','utf8').includes('BUG')?1:0)\n" },
      { delivery: { pollMs: 40, settleMs: 400, typingMs: 300 } });
    const bin = path.join(w.tmp, 'bin');
    const script = path.join(import.meta.dirname, 'fake-agent.cjs');
    fs.mkdirSync(bin);
    if (process.platform === 'win32') fs.writeFileSync(path.join(bin, 'claude.cmd'), `@"${process.execPath}" "${script}" %*\r\n`);
    else fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`, { mode: 0o755 });
    process.env.PATH = bin + path.delimiter + oldPath;
    log = path.join(w.tmp, 'agent.log');
    process.env.FAKE_AGENT_LOG = log;
    await w.ok('checks.setConfig', { projectId: w.projectId, checks: [{ name: 'test', command: 'node check.js' }], setup: null, timeoutSec: 60, autoRun: false, autoVerifier: null });
  }, 60_000);
  beforeEach(() => {
    fs.rmSync(log, { force: true });
    process.env.FAKE_AGENT_ASK = '0';
  });
  afterAll(async () => {
    process.env.PATH = oldPath;
    delete process.env.FAKE_AGENT_LOG;
    delete process.env.FAKE_AGENT_ASK;
    await w.close();
  });

  it('waits out a start-up question instead of pressing Enter on it', async () => {
    process.env.FAKE_AGENT_ASK = '1';
    const pane = await start('Asks first');
    const task = await give(pane.id, 'Only after the question');
    await until(() => notice(pane.id)?.delivery?.reason === 'question');
    await sleep(1200);
    expect(entries().filter((e) => e.kind !== 'start')).toEqual([]);

    await w.ok('panes.input', { paneId: pane.id, data: 'y' });
    await until(() => prompts().length === 1);
    expect(prompts()[0]).toContain(`[CIC task T-${task.number}] Only after the question`);
    await until(() => notice(pane.id)?.delivery === null);
  }, 30_000);

  it('holds text back while the agent asks for permission mid-work', async () => {
    const pane = await start('Asks later');
    await give(pane.id, 'First');
    await until(() => prompts().length === 1);
    await w.ok('panes.input', { paneId: pane.id, data: 'Q' });
    await sleep(500);
    await give(pane.id, 'Second');
    await until(() => notice(pane.id)?.delivery?.reason === 'question');
    await sleep(800);
    expect(prompts()).toHaveLength(1);
    expect(entries().some((e) => e.kind === 'answer')).toBe(false);
    await w.ok('panes.input', { paneId: pane.id, data: 'y' });
    await until(() => prompts().length === 2);
  }, 30_000);

  it('puts a task back on the board when the agent stops before seeing it', async () => {
    process.env.FAKE_AGENT_ASK = '1';
    const pane = await start('Quits');
    const task = await give(pane.id, 'Never seen');
    await until(() => notice(pane.id)?.delivery?.reason === 'question');
    await w.ok('panes.close', { paneId: pane.id });
    await until(async () => (await w.ok('tasks.list', { projectId: w.projectId })).find((t: any) => t.id === task.id && t.status === 'queued' && t.paneId === null));
  }, 30_000);

  it('continues a stopped conversation, or starts a fresh one, in the same worktree', async () => {
    const pane = await start('Resumable');
    await until(() => entries().length === 1);
    expect(entries()[0].value).toEqual(expect.arrayContaining(['--session-id', pane.sessionId]));
    fs.writeFileSync(path.join(pane.cwd, 'wip.txt'), 'half done');
    expect(await w.call('panes.resume', { paneId: pane.id })).toMatchObject({ ok: false, error: { code: 'conflict' } });
    const stop = async () => {
      await w.ok('panes.close', { paneId: pane.id });
      await until(() => !w.server.panes.isLive(pane.id));
    };
    await stop();

    const again = await w.ok('panes.resume', { paneId: pane.id });
    expect(again).toMatchObject({ id: pane.id, status: 'running', cwd: pane.cwd, branch: pane.branch, launches: 2, sessionId: pane.sessionId });
    await until(() => entries().length === 2);
    expect(entries()[1].value).toEqual(expect.arrayContaining(['--resume', pane.sessionId]));
    expect(fs.realpathSync.native(entries()[1].cwd)).toBe(fs.realpathSync.native(pane.cwd));
    expect(fs.existsSync(path.join(pane.cwd, 'wip.txt'))).toBe(true);
    await stop();

    const fresh = await w.ok('panes.resume', { paneId: pane.id, fresh: true });
    expect(fresh.sessionId).not.toBe(pane.sessionId);
    await until(() => entries().length === 3);
    expect(entries()[2].value).toEqual(expect.arrayContaining(['--session-id', fresh.sessionId]));
  }, 40_000);

  it('gives a verifier its own frozen copy of the work', async () => {
    const worker = await w.ok('panes.create', { projectId: w.projectId, agent: 'shell', title: 'Worker' });
    const task = await w.ok('tasks.create', { projectId: w.projectId, title: 'Review me' });
    await w.server.invoke('agent.task_complete', { id: task.id, summary: 'done' }, { kind: 'agent', paneId: worker.id, projectId: w.projectId });
    const seen = 'def add(a, b):\n    return b + a\n';
    fs.writeFileSync(path.join(worker.cwd, 'calc.py'), seen);
    fs.writeFileSync(path.join(worker.cwd, 'new.py'), 'x = 1\n');

    const { paneId } = await w.ok('verify.start', { taskId: task.id, role: 'verifier', agent: 'claude' });
    const v = (await w.ok('panes.list', { projectId: w.projectId })).find((p: any) => p.id === paneId);
    const asV = { kind: 'agent' as const, paneId, projectId: w.projectId };
    expect(v.cwd).not.toBe(worker.cwd);
    expect(fs.readFileSync(path.join(v.cwd, 'calc.py'), 'utf8')).toBe(seen);
    expect(git(v.cwd, 'status', '--porcelain').split('\n').filter(Boolean).map((l) => l.trim())).toEqual(['M calc.py', '?? new.py']);
    await until(() => prompts().some((p) => p.includes('You are the VERIFIER')));

    // The worker moves on; the verifier still sees, tests and judges what it was given.
    fs.writeFileSync(path.join(worker.cwd, 'calc.py'), 'def add(a, b):\n    return BUG\n');
    const diff: any = await w.server.invoke('agent.diff', { taskId: task.id }, asV);
    expect(diff.result).toMatchObject({ paneId: worker.id });
    expect(diff.result.diff).toContain('+    return b + a');
    expect(await w.server.invoke('agent.checks_run', {}, asV)).toMatchObject({ ok: true, result: { status: 'passed', paneId: worker.id } });
    expect(await w.server.invoke('agent.report_submit', { taskId: task.id, verdict: 'pass', summary: 'fine' }, asV)).toMatchObject({ ok: true });
    expect((await w.ok('ship.status', { paneId: worker.id })).gate).toMatchObject({ ok: false, approved: false });

    fs.writeFileSync(path.join(worker.cwd, 'calc.py'), seen);
    expect((await w.ok('ship.status', { paneId: worker.id })).gate).toMatchObject({ ok: true, approvedBy: 'verifier report' });

    // Discarding it needs no confirmation and leaves the worker alone.
    await w.ok('panes.close', { paneId });
    await until(() => !w.server.panes.isLive(paneId));
    await w.ok('panes.discard', { paneId });
    expect(fs.existsSync(v.cwd)).toBe(false);
    expect(fs.existsSync(path.join(worker.cwd, 'new.py'))).toBe(true);
  }, 40_000);
});
