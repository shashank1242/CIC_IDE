import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface GitResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** Run git without a shell. Only call this for trusted projects (git runs repo hooks). */
export function git(cwd: string, args: string[], timeoutMs = 60_000, opts: { env?: NodeJS.ProcessEnv; signal?: AbortSignal } = {}): Promise<GitResult> {
  return new Promise((resolve) => {
    execFile(
      'git',
      args,
      { cwd, timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...opts.env }, ...(opts.signal ? { signal: opts.signal } : {}) },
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

/**
 * A worktree without a branch, at a commit. With `empty` no files are written, but git
 * already knows the commit's files, so whatever is put there diffs against it.
 */
export async function addDetachedWorktree(root: string, dir: string, commit: string, empty = false): Promise<void> {
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  const r = await git(root, ['worktree', 'add', '--detach', ...(empty ? ['--no-checkout'] : []), dir, commit], 180_000);
  if (r.code !== 0) throw new Error(`git worktree add failed: ${r.stderr.trim() || r.stdout.trim()}`);
  if (empty) {
    const idx = await git(dir, ['read-tree', 'HEAD']);
    if (idx.code !== 0) throw new Error(`git read-tree failed: ${idx.stderr.trim()}`);
  }
}

/** Work in a worktree that exists nowhere else: uncommitted files, and commits not in the main checkout or on the remote. */
export async function unmergedWork(root: string, dir: string): Promise<{ files: number; commits: number }> {
  if (!fs.existsSync(dir)) return { files: 0, commits: 0 };
  const status = await git(dir, ['status', '--porcelain', '--untracked-files=all']);
  const main = (await git(root, ['rev-parse', 'HEAD'])).stdout.trim();
  const commits = await git(dir, ['rev-list', '--count', 'HEAD', ...(main ? [`^${main}`] : []), '--not', '--remotes']);
  return { files: status.stdout.split('\n').filter(Boolean).length, commits: commits.code === 0 ? Number(commits.stdout.trim()) : 0 };
}

/**
 * Bring a worktree up to the main checkout, if nothing in it would be lost or mixed in: no changed files, and no
 * commits that aren't in the main checkout yet. Returns the commit it is at then, or null when it was left alone.
 */
export async function catchUp(root: string, dir: string, baseRef: string | null): Promise<string | null> {
  const status = await git(dir, ['status', '--porcelain', '--untracked-files=all']);
  if (status.code !== 0 || status.stdout.trim()) return null;
  const head = await commitAt(root);
  if (!head) return null;
  // Fails when the branch has commits that aren't in the main checkout: its own, or someone's it started from and added nothing to.
  if ((await git(dir, ['merge', '--ff-only', head], 180_000)).code !== 0 && ((await commitAt(dir)) !== baseRef || (await git(dir, ['reset', '--keep', head], 180_000)).code !== 0)) return null;
  return (await commitAt(dir)) === head ? head : null;
}

const commitAt = async (dir: string, ref = 'HEAD'): Promise<string> => (await git(dir, ['rev-parse', ref])).stdout.trim();
/** Both hold exactly the same files. */
export const sameFiles = async (dir: string, a: string, b: string): Promise<boolean> => (await commitAt(dir, `${a}^{tree}`)) === (await commitAt(dir, `${b}^{tree}`));

/** For commits that only carry work from one copy to another: they work without knowing who the person is. */
const AS_CIC = { GIT_AUTHOR_NAME: 'CIC', GIT_AUTHOR_EMAIL: 'cic@localhost', GIT_COMMITTER_NAME: 'CIC', GIT_COMMITTER_EMAIL: 'cic@localhost' };

/** A worktree as it is now, new files included, as a commit on top of its own. Its branch, index and files stay as they are. */
export function commitOfNow(dir: string, message: string): Promise<string> {
  return withIndex(dir, async (run) => {
    const need = (r: GitResult) => {
      if (r.code !== 0) throw new Error(r.stderr.trim() || 'Cannot read the files of that copy');
      return r.stdout.trim();
    };
    need(await run(['read-tree', 'HEAD']));
    need(await run(['add', '-A', '--', '.'], 180_000));
    const tree = need(await run(['write-tree']));
    if (tree === (await commitAt(dir, 'HEAD^{tree}'))) return commitAt(dir);
    return need(await git(dir, ['commit-tree', tree, '-p', 'HEAD', '-m', message], 60_000, { env: AS_CIC }));
  });
}

/**
 * In a throwaway worktree: put what changed between two commits on top of the one it is at, as a single commit.
 * Returns the files where both changed the same lines; those are left with conflict markers, and nothing is committed.
 */
export async function pick(dir: string, from: string, work: string, asCic = false): Promise<string[]> {
  if (await sameFiles(dir, from, work)) return [];
  const env = asCic ? { env: AS_CIC } : {};
  const message = (await git(dir, ['log', '-1', '--format=%B', work])).stdout.trim() || 'Changes';
  // One commit with all of it: its history may hold merges, which can't be repeated one by one.
  const one = await git(dir, ['commit-tree', `${work}^{tree}`, '-p', from, '-m', message], 60_000, env);
  if (one.code !== 0) throw new Error(one.stderr.trim());
  const r = await git(dir, ['cherry-pick', '--allow-empty', '--keep-redundant-commits', one.stdout.trim()], 180_000, env);
  if (r.code === 0) return [];
  const clash = [...new Set((await git(dir, ['ls-files', '--unmerged', '-z'])).stdout.split('\0').filter(Boolean).map((l) => l.slice(l.indexOf('\t') + 1)))];
  if (!clash.length) throw new Error(r.stderr.trim() || 'Git could not put the changes together');
  return clash;
}

/**
 * Move a worktree to another commit and put what it changed since `base` on top, not committed. Returns the files
 * where both changed the same lines: they get conflict markers, or with `keep` the worktree stays as it was.
 * `spare` is a free folder for trying that out.
 */
export async function moveOnto(root: string, dir: string, base: string, onto: string, at: { spare: string; worktreesRoot: string }, keep: boolean): Promise<string[]> {
  const before = await commitAt(dir);
  const now = await commitOfNow(dir, 'Before it moved');
  let next = onto;
  let clash: string[] = [];
  if (!(await sameFiles(dir, base, now))) {
    try {
      await addDetachedWorktree(root, at.spare, onto);
      clash = await pick(at.spare, base, now, true);
      if (clash.length && keep) return clash;
      if (clash.length) await git(at.spare, ['add', '-A']);
      next = (await git(at.spare, ['write-tree'])).stdout.trim();
    } finally {
      await removeWorktree(root, at.spare, null, at.worktreesRoot).catch(() => undefined);
    }
  }
  const put = async (files: string, head: string) =>
    (await git(dir, ['add', '-A'])).code === 0 && (await git(dir, ['read-tree', '--reset', '-u', files], 180_000)).code === 0 && (await git(dir, ['reset', '-q', '--mixed', head])).code === 0;
  if (next && (await put(next, onto))) return clash;
  await put(now, before);
  throw new Error('Git could not change the files. Is one of them open in another program?');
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
  /** 0-based inclusive line ranges in the new version; empty = whole file (new/untracked). A deleted file counts as every line. */
  ranges: [number, number][];
}

/** Changed lines per file in a `--unified=0` (or any) patch. */
export function patchRanges(patch: string): ChangedRange[] {
  const out = new Map<string, ChangedRange>();
  let file: string | null = null;
  let before = '';
  let header = false;
  let line = 0;
  let open: [number, number] | null = null;
  /** Lines were removed here and (so far) nothing was put in their place. */
  let removed = false;
  const mark = (at: number) => {
    if (!file) return;
    if (open && at <= open[1] + 1) open[1] = Math.max(open[1], at);
    else out.get(file)!.ranges.push((open = [at, at]));
  };
  const flush = () => {
    if (removed) mark(Math.max(0, line - 1));
    removed = false;
  };
  for (const l of patch.split('\n')) {
    if (l.startsWith('diff --git ')) {
      flush();
      header = true;
      file = null;
    } else if (header && l.startsWith('--- ')) {
      before = l.slice(4).trim().replace(/^a\//, '');
    } else if (header && l.startsWith('+++ ')) {
      header = false;
      const p = l.slice(4).trim();
      if (p === '/dev/null') {
        out.set(before, { file: before, ranges: [[0, Number.MAX_SAFE_INTEGER]] });
        continue;
      }
      file = p.replace(/^b\//, '');
      if (!out.has(file)) out.set(file, { file, ranges: [] });
    } else if (l.startsWith('@@') && file) {
      flush();
      const m = /\+(\d+)(?:,(\d+))?/.exec(l);
      if (!m) continue;
      // "+5,0": text was removed after line 5, so mark that line.
      line = m[2] === '0' ? Number(m[1]) : Number(m[1]) - 1;
      open = null;
    } else if (file && !header) {
      if (l.startsWith('+')) {
        removed = false;
        mark(line++);
      } else if (l.startsWith('-')) removed = true;
      else if (l.startsWith(' ')) {
        flush();
        line++;
      }
    }
  }
  flush();
  return [...out.values()];
}

/** Lines changed in a worktree compared with its base commit (committed + uncommitted + untracked). Cheap enough to poll. */
export async function changedRanges(cwd: string, baseRef: string): Promise<ChangedRange[]> {
  const [diff, untracked] = await Promise.all([
    git(cwd, ['-c', 'core.quotepath=off', 'diff', '--unified=0', '--no-color', '--no-ext-diff', baseRef, '--']),
    git(cwd, ['ls-files', '--others', '--exclude-standard', '-z']),
  ]);
  const out = new Map(diff.code === 0 ? patchRanges(diff.stdout).map((r) => [r.file, r]) : []);
  if (untracked.code === 0) {
    for (const f of untracked.stdout.split('\0').filter(Boolean)) out.set(f, { file: f, ranges: [] });
  }
  return [...out.values()];
}

/** Use a private index for a worktree, so nothing changes in the agent's own git state. */
async function withIndex<T>(cwd: string, fn: (run: (args: string[], timeoutMs?: number) => Promise<GitResult>, file: string) => Promise<T>): Promise<T> {
  const file = path.join(os.tmpdir(), `cic-index-${crypto.randomUUID()}`);
  try {
    return await fn((args, timeoutMs) => git(cwd, args, timeoutMs, { env: { GIT_INDEX_FILE: file } }), file);
  } finally {
    fs.rmSync(file, { force: true });
    fs.rmSync(`${file}.lock`, { force: true });
  }
}

export interface WorktreeChanges {
  /** Unified diff against the base, new files included. */
  patch: string;
  files: { file: string; status: 'added' | 'modified' | 'deleted' | 'renamed'; from?: string }[];
}

/** Everything that differs between a worktree and its base, including what the agent's git was told to overlook. */
export function worktreeChanges(cwd: string, baseRef: string): Promise<WorktreeChanges> {
  return withIndex(cwd, async (run, index) => {
    const own = (await git(cwd, ['rev-parse', '--git-path', 'index'])).stdout.trim();
    try {
      const from = path.resolve(cwd, own);
      fs.copyFileSync(from, index); // keeps git's record of unchanged files: much faster
      // and its time, which git needs: a file written in the same second as the index, at the same size, is only
      // re-read when git sees it as no older than the index. A fresh copy is newer, and such an edit would go unseen.
      const { atime, mtime } = fs.statSync(from);
      fs.utimesSync(index, atime, mtime);
    } catch {
      await run(['read-tree', 'HEAD']);
    }
    // `update-index --assume-unchanged` / `--skip-worktree` hide a file from every diff.
    const flagged = (await run(['ls-files', '-v', '-z'])).stdout.split('\0').filter((l) => /^([a-z]|S) /.test(l)).map((l) => l.slice(2)).filter((f) => fs.existsSync(path.join(cwd, f)));
    for (let i = 0; i < flagged.length; i += 200) {
      const some = flagged.slice(i, i + 200);
      await run(['update-index', '--no-assume-unchanged', '--', ...some]);
      await run(['update-index', '--no-skip-worktree', '--', ...some]);
    }
    await run(['add', '--intent-to-add', '--', '.']);
    const [patch, names] = await Promise.all([
      run(['-c', 'core.quotepath=off', 'diff', '--no-color', '--no-ext-diff', '--no-textconv', baseRef, '--']),
      run(['diff', '--name-status', '-z', baseRef, '--']),
    ]);
    const files: WorktreeChanges['files'] = [];
    const parts = names.stdout.split('\0');
    for (let i = 0; i + 1 < parts.length; ) {
      const s = parts[i++]!;
      const first = parts[i++]!;
      if (s.startsWith('R')) files.push({ file: parts[i++]!, status: 'renamed', from: first });
      else if (s.startsWith('C')) files.push({ file: parts[i++]!, status: 'added' });
      else files.push({ file: first, status: s === 'A' ? 'added' : s === 'D' ? 'deleted' : 'modified' });
    }
    return { patch: patch.stdout, files };
  });
}

/**
 * Files in a worktree that differ from a commit, compared by content: the agent's own index
 * (and anything it was told to skip) plays no part.
 */
export function differsFromCommit(cwd: string, commit: string): Promise<string[]> {
  return withIndex(cwd, async (run) => {
    const read = await run(['read-tree', commit]);
    if (read.code !== 0) throw new Error(read.stderr.trim() || `Cannot read ${commit}`);
    await run(['add', '--intent-to-add', '--', '.']);
    const diff = await run(['diff', '--name-only', '--no-ext-diff', '-z', commit, '--'], 180_000);
    if (diff.code !== 0) throw new Error(diff.stderr.trim() || 'Cannot compare the files with the commit');
    return diff.stdout.split('\0').filter(Boolean);
  });
}
