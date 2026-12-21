import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { worktreeChanges } from '../src/agents/git.js';

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

describe('what changed in an agent’s folder', () => {
  // Git trusts a file's size and time over its content, except for files no older than its index. An edit at the
  // same size, in the same second as the index was written, is seen only if the index keeps its time.
  it('sees an edit of the same size made in the same second as git’s index', async () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'cic-git-'));
    dirs.push(cwd);
    const git = (...args: string[]) => execFileSync('git', args, { cwd, stdio: 'pipe' });
    git('init', '-q');
    git('config', 'user.name', 'Test');
    git('config', 'user.email', 'test@example.invalid');
    git('config', 'core.trustctime', 'false');
    const file = path.join(cwd, 'shape.ts');
    fs.writeFileSync(file, 'return 2;\n');
    git('add', '.');
    git('commit', '-q', '-m', 'base');
    const second = new Date(Math.floor(Date.now() / 1000 - 60) * 1000);
    fs.utimesSync(file, second, second);
    git('update-index', '--refresh');
    const index = path.join(cwd, '.git', 'index');
    fs.utimesSync(index, second, second);
    fs.writeFileSync(file, 'return 3;\n');
    fs.utimesSync(file, second, second);

    const { files } = await worktreeChanges(cwd, 'HEAD');
    expect(files).toEqual([{ file: 'shape.ts', status: 'modified' }]);
  });
});
