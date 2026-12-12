import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export interface GitResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** Run git without a shell. Only call this for trusted projects (git runs repo hooks). */
export function git(cwd: string, args: string[], timeoutMs = 60_000): Promise<GitResult> {
  return new Promise((resolve) => {
    execFile(
      'git',
      args,
      { cwd, timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } },
      (err, stdout, stderr) => {
        const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? ((err as { code: number }).code) : 1) : 0;
        resolve({ code, stdout: String(stdout), stderr: String(stderr) });
      },
    );
  });
}

export async function isGitRepoWithCommit(root: string): Promise<boolean> {
  if (!fs.existsSync(path.join(root, '.git'))) return false;
  const r = await git(root, ['rev-parse', '--verify', 'HEAD']);
  return r.code === 0;
}

export function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30) || 'pane';
}

/** Create `<dir>` as a new worktree on a new branch from HEAD. */
export async function addWorktree(root: string, dir: string, branch: string): Promise<{ baseRef: string }> {
  const head = await git(root, ['rev-parse', 'HEAD']);
  if (head.code !== 0) throw new Error(`Cannot read HEAD: ${head.stderr.trim()}`);
  const baseRef = head.stdout.trim();
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  const r = await git(root, ['worktree', 'add', '-b', branch, dir, baseRef], 180_000);
  if (r.code !== 0) throw new Error(`git worktree add failed: ${r.stderr.trim() || r.stdout.trim()}`);
  return { baseRef };
}

/** Remove a worktree and its branch. Refuses paths that are not CIC worktrees. */
export async function removeWorktree(root: string, dir: string, branch: string | null, worktreesRoot: string): Promise<void> {
  const resolved = path.resolve(dir);
  if (!resolved.startsWith(path.resolve(worktreesRoot) + path.sep)) throw new Error('Refusing to remove a folder outside CIC worktrees');
  await git(root, ['worktree', 'remove', '--force', resolved]);
  if (fs.existsSync(resolved)) fs.rmSync(resolved, { recursive: true, force: true });
  await git(root, ['worktree', 'prune']);
  if (branch && branch.startsWith('cic/')) await git(root, ['branch', '-D', branch]);
}

export interface ChangedRange {
  file: string;
  /** 0-based inclusive line ranges in the new version; empty = whole file (new/untracked). */
  ranges: [number, number][];
}

/** Lines changed in a worktree compared with its base commit (committed + uncommitted + untracked). */
export async function changedRanges(cwd: string, baseRef: string): Promise<ChangedRange[]> {
  const out = new Map<string, ChangedRange>();
  const diff = await git(cwd, ['diff', '--unified=0', '--no-color', '--no-ext-diff', baseRef, '--']);
  if (diff.code === 0) {
    let file: string | null = null;
    for (const line of diff.stdout.split('\n')) {
      if (line.startsWith('+++ ')) {
        const p = line.slice(4).trim();
        file = p === '/dev/null' ? null : p.replace(/^b\//, '');
        if (file && !out.has(file)) out.set(file, { file, ranges: [] });
      } else if (line.startsWith('@@') && file) {
        const m = /\+(\d+)(?:,(\d+))?/.exec(line);
        if (!m) continue;
        const start = Number(m[1]);
        const count = m[2] === undefined ? 1 : Number(m[2]);
        // count 0 = pure deletion: mark the line where text was removed
        const s0 = Math.max(0, start - 1);
        out.get(file)!.ranges.push([s0, count === 0 ? s0 : s0 + count - 1]);
      }
    }
  }
  const untracked = await git(cwd, ['ls-files', '--others', '--exclude-standard', '-z']);
  if (untracked.code === 0) {
    for (const f of untracked.stdout.split('\0').filter(Boolean)) out.set(f, { file: f, ranges: [] });
  }
  return [...out.values()];
}
