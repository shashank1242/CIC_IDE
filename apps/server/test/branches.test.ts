import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Project } from '@cic/protocol';
import { BranchService } from '../src/repos/branches.js';

let tmp: string;
let remote: string;
const changed: string[] = [];
let service: BranchService;

const g = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'core.autocrlf=false', ...args], { cwd, stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
const write = (file: string, text: string) => fs.writeFileSync(file, text);
const proj = (root: string, opts: Partial<Project> = {}): Project => ({
  id: path.basename(root), name: path.basename(root), root, source: { kind: 'local' }, trusted: true, addedAt: 0, lastOpenedAt: null, agent: null, maxAwake: 6, ...opts,
});
function cloneOf(name: string): string {
  const dir = path.join(tmp, name);
  execFileSync('git', ['clone', '-q', remote, dir], { stdio: 'ignore' });
  return dir;
}
/** Someone else pushes a commit to the remote's main. */
function pushUpstream(file: string, text: string) {
  const other = cloneOf(`other-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`);
  write(path.join(other, file), text);
  g(other, 'add', '.');
  g(other, 'commit', '-qm', `upstream ${file}`);
  g(other, 'push', '-q', 'origin', 'main');
}

beforeAll(() => {
  tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'cic-branches-')));
  const src = path.join(tmp, 'src');
  fs.mkdirSync(src);
  g(src, 'init', '-q', '-b', 'main');
  write(path.join(src, 'app.py'), 'def main():\n    return 1\n');
  g(src, 'add', '.');
  g(src, 'commit', '-qm', 'first');
  g(src, 'switch', '-qc', 'feature');
  write(path.join(src, 'feature.py'), 'def feature():\n    return 2\n');
  g(src, 'add', '.');
  g(src, 'commit', '-qm', 'feature');
  g(src, 'switch', '-q', 'main');
  remote = path.join(tmp, 'remote.git');
  execFileSync('git', ['clone', '-q', '--bare', src, remote], { stdio: 'ignore' });
  service = new BranchService({ cicHome: path.join(tmp, 'home'), allowLocalRemotes: true, onCheckoutChanged: (p) => changed.push(p.id) });
});

afterAll(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('branches of a checkout', () => {
  it('lists local and remote branches with upstream and state', async () => {
    const b = await service.branches(proj(cloneOf('work1')));
    expect(b).toMatchObject({
      isGit: true, canRun: true, current: 'main', dirty: 0, upstream: 'origin/main', ahead: 0, behind: 0,
      local: [{ name: 'main', upstream: 'origin/main' }],
      remote: [{ name: 'origin/feature', remote: 'origin', branch: 'feature' }],
    });
    expect(b.head).toMatch(/^[0-9a-f]{7,}$/);
  });

  it('switches to a remote branch (tracking it) and back, and re-indexes', async () => {
    const root = cloneOf('work2');
    const p = proj(root);
    const b = await service.switch(p, 'origin/feature');
    expect(b).toMatchObject({ current: 'feature', upstream: 'origin/feature', remote: [] });
    expect(fs.existsSync(path.join(root, 'feature.py'))).toBe(true);
    expect(changed).toContain(p.id);
    expect((await service.switch(p, 'main')).current).toBe('main');
    expect(fs.existsSync(path.join(root, 'feature.py'))).toBe(false);
    await expect(service.switch(p, 'nope')).rejects.toMatchObject({ code: 'not_found' });
  });

  it('refuses to switch over uncommitted changes (untracked files are fine)', async () => {
    const root = cloneOf('work3');
    const p = proj(root);
    write(path.join(root, 'notes.txt'), 'untracked');
    write(path.join(root, 'app.py'), 'def main():\n    return 42\n');
    await expect(service.switch(p, 'origin/feature')).rejects.toMatchObject({ code: 'conflict', message: expect.stringMatching(/1 changed file/) });
    expect(g(root, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('main');
    expect(fs.readFileSync(path.join(root, 'app.py'), 'utf8')).toContain('42');
    g(root, 'checkout', '--', 'app.py');
    expect((await service.switch(p, 'origin/feature')).current).toBe('feature');
  });

  it('fetches and fast-forwards; refuses to pull when the branches diverged', async () => {
    const root = cloneOf('work4');
    const p = proj(root);
    pushUpstream('up.py', 'x = 1\n');
    expect((await service.branches(p)).behind).toBe(0); // not fetched yet
    expect((await service.fetch(p)).behind).toBe(1);
    const pulled = await service.pull(p);
    expect(pulled.from).not.toBe(pulled.to);
    expect(pulled.branches).toMatchObject({ behind: 0, ahead: 0 });
    expect(fs.readFileSync(path.join(root, 'up.py'), 'utf8').replace(/\r/g, '')).toBe('x = 1\n');

    // Diverged: a local commit and a new upstream commit.
    write(path.join(root, 'mine.py'), 'y = 2\n');
    g(root, 'add', '.');
    g(root, 'commit', '-qm', 'mine');
    pushUpstream('theirs.py', 'z = 3\n');
    await service.fetch(p);
    const before = g(root, 'rev-parse', 'HEAD');
    await expect(service.pull(p)).rejects.toMatchObject({ code: 'conflict', message: expect.stringMatching(/diverged/) });
    expect(g(root, 'rev-parse', 'HEAD')).toBe(before);
    expect(fs.existsSync(path.join(root, 'theirs.py'))).toBe(false);
  });

  it('runs no git at all in an untrusted local folder', async () => {
    const root = cloneOf('work5');
    // A hostile folder could carry a .git/config that runs programs (fsmonitor runs on status).
    const marker = path.join(tmp, 'fsmonitor-ran').replace(/\\/g, '/');
    g(root, 'config', 'core.fsmonitor', `echo ran > "${marker}"`);
    const p = proj(root, { trusted: false });
    expect(await service.branches(p)).toMatchObject({ isGit: true, canRun: false, local: [] });
    await expect(service.switch(p, 'origin/feature')).rejects.toMatchObject({ code: 'forbidden' });
    await expect(service.pull(p)).rejects.toMatchObject({ code: 'forbidden' });
    expect(fs.existsSync(marker)).toBe(false);
  });

  it('in an untrusted clone made by CIC, git runs without hooks or fsmonitor', async () => {
    const root = cloneOf('work6');
    const marker = path.join(tmp, 'hook-ran').replace(/\\/g, '/');
    const fsm = path.join(tmp, 'fsm-ran').replace(/\\/g, '/');
    write(path.join(root, '.git', 'hooks', 'post-checkout'), `#!/bin/sh\necho ran > "${marker}"\n`);
    fs.chmodSync(path.join(root, '.git', 'hooks', 'post-checkout'), 0o755);
    g(root, 'config', 'core.fsmonitor', `echo ran > "${fsm}"`);
    const untrusted = proj(root, { trusted: false, source: { kind: 'git', url: remote } });
    expect((await service.switch(untrusted, 'origin/feature')).current).toBe('feature');
    expect(fs.existsSync(marker)).toBe(false);
    expect(fs.existsSync(fsm)).toBe(false);
    // Trusted, the same repository's hook runs (as it would from a terminal): proof the hardening is what stopped it.
    await service.switch({ ...untrusted, trusted: true }, 'main');
    expect(fs.existsSync(marker)).toBe(true);
  });
});
