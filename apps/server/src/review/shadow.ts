import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { Snapshot } from '@cic/protocol';
import { ALWAYS_SKIP_DIRS } from '../indexing/discover.js';
import { git } from '../agents/git.js';

/** Never snapshot dependency or build caches, even in projects without a .gitignore. Project skills are code, though: they steer agents. */
const EXCLUDE = `${[...ALWAYS_SKIP_DIRS].filter((d) => d !== '.cic').map((d) => `${d}/`).join('\n')}\n/.cic/*\n!/.cic/skills/\n`;

/**
 * Shadow history: a hidden git directory per project (in CIC's home, never in
 * the user's repo) that snapshots each pane's working tree. Each pane keeps
 * its own index file and branch (refs/heads/<paneId>), so snapshots never
 * touch the pane's real git state. The snapshot tree id doubles as an exact
 * content signature for "were the checks run on this code?".
 */
export class ShadowHistory {
  constructor(private readonly root: string) {}

  private gitDir(projectId: string): string {
    return path.join(this.root, `${projectId}.git`);
  }

  private run(projectId: string, workTree: string, paneId: string, args: string[], input?: string): Promise<{ code: number; stdout: string; stderr: string }> {
    const gitDir = this.gitDir(projectId);
    return new Promise((resolve) => {
      const child = execFile(
        'git',
        ['-c', 'core.autocrlf=false', '-c', 'core.safecrlf=false', '-c', 'core.fsmonitor=false', ...args],
        {
          cwd: workTree,
          maxBuffer: 256 * 1024 * 1024,
          windowsHide: true,
          env: {
            ...process.env,
            GIT_DIR: gitDir,
            GIT_WORK_TREE: workTree,
            GIT_INDEX_FILE: path.join(gitDir, `index-${paneId}`),
            GIT_AUTHOR_NAME: 'CIC',
            GIT_AUTHOR_EMAIL: 'cic@localhost',
            GIT_COMMITTER_NAME: 'CIC',
            GIT_COMMITTER_EMAIL: 'cic@localhost',
            GIT_TERMINAL_PROMPT: '0',
          },
        },
        (err, stdout, stderr) => {
          const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : 1) : 0;
          resolve({ code, stdout: String(stdout), stderr: String(stderr) });
        },
      );
      if (input !== undefined) {
        child.stdin?.write(input);
        child.stdin?.end();
      }
    });
  }

  private readonly creating = new Map<string, Promise<void>>();
  private readonly queues = new Map<string, Promise<unknown>>();

  /**
   * Run shadow git operations for one pane one at a time: they share the pane's
   * index file, and concurrent `git add`s would fail on its lock.
   */
  private serial<T>(paneId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.queues.get(paneId) ?? Promise.resolve();
    const next = prev.catch(() => undefined).then(fn);
    const tail = next.catch(() => undefined);
    this.queues.set(paneId, tail);
    void tail.then(() => {
      if (this.queues.get(paneId) === tail) this.queues.delete(paneId);
    });
    return next;
  }

  /** Create the shadow repo once, even when several callers race to it. */
  private ensure(projectId: string): Promise<void> {
    let p = this.creating.get(projectId);
    if (!p) {
      p = this.create(projectId);
      this.creating.set(projectId, p);
      p.catch(() => this.creating.delete(projectId)); // try again next time
    }
    return p;
  }

  private async create(projectId: string): Promise<void> {
    const dir = this.gitDir(projectId);
    if (!fs.existsSync(path.join(dir, 'HEAD'))) {
      fs.mkdirSync(dir, { recursive: true });
      await new Promise<void>((resolve, reject) =>
        execFile('git', ['init', '--bare', '-q', '--template=', dir], { windowsHide: true }, (err) => (err ? reject(err) : resolve())),
      );
    }
    fs.mkdirSync(path.join(dir, 'info'), { recursive: true });
    fs.writeFileSync(this.excludeFile(projectId), EXCLUDE);
  }

  private excludeFile(projectId: string): string {
    return path.join(this.gitDir(projectId), 'info', 'exclude');
  }

  /** Content signature of the working tree right now (stages into the pane's private index). */
  tree(projectId: string, paneId: string, workTree: string): Promise<string | null> {
    return this.serial(paneId, () => this.treeNow(projectId, paneId, workTree));
  }

  private async treeNow(projectId: string, paneId: string, workTree: string, retry = true): Promise<string | null> {
    await this.ensure(projectId);
    const [add, ignored] = await Promise.all([
      this.run(projectId, workTree, paneId, ['add', '-A', '--', '.']),
      // Files the project's git tracks although ignore rules cover them: they ship too, so they count.
      git(workTree, ['ls-files', '--cached', '--ignored', '--exclude-standard', `--exclude-from=${this.excludeFile(projectId)}`, '-z']),
    ]);
    if (add.code !== 0) return null;
    if (ignored.code === 0 && ignored.stdout) {
      const r = await this.run(projectId, workTree, paneId, ['update-index', '--add', '--remove', '-z', '--stdin'], ignored.stdout);
      if (r.code !== 0) return null;
    }
    const tree = await this.run(projectId, workTree, paneId, ['write-tree']);
    if (tree.code === 0) return tree.stdout.trim();
    // Housekeeping may have dropped what an old index points at: start it again.
    fs.rmSync(path.join(this.gitDir(projectId), `index-${paneId}`), { force: true });
    return retry ? this.treeNow(projectId, paneId, workTree, false) : null;
  }

  private async head(projectId: string, workTree: string, paneId: string): Promise<{ commit: string; tree: string } | null> {
    const r = await this.run(projectId, workTree, paneId, ['rev-parse', `refs/heads/${paneId}`, `refs/heads/${paneId}^{tree}`]);
    if (r.code !== 0) return null;
    const [commit, tree] = r.stdout.trim().split(/\s+/);
    return commit && tree ? { commit, tree } : null;
  }

  /**
   * Snapshot the pane's working tree if it changed since the last snapshot.
   * Returns the current tree id (signature) and whether a new snapshot was made.
   */
  snapshot(projectId: string, paneId: string, workTree: string, message: string): Promise<{ tree: string | null; created: boolean }> {
    return this.serial(paneId, () => this.snapshotNow(projectId, paneId, workTree, message));
  }

  private async snapshotNow(projectId: string, paneId: string, workTree: string, message: string): Promise<{ tree: string | null; created: boolean }> {
    const tree = await this.treeNow(projectId, paneId, workTree);
    if (!tree) return { tree: null, created: false };
    const head = await this.head(projectId, workTree, paneId);
    if (head && head.tree === tree) return { tree, created: false };
    const commit = await this.run(projectId, workTree, paneId, ['commit-tree', tree, ...(head ? ['-p', head.commit] : []), '-F', '-'], message);
    if (commit.code !== 0) return { tree, created: false };
    await this.run(projectId, workTree, paneId, ['update-ref', `refs/heads/${paneId}`, commit.stdout.trim()]);
    return { tree, created: true };
  }

  /** Newest first. The first one ever saved reports 0 files: it has nothing to be compared with. */
  async list(projectId: string, paneId: string, workTree: string, limit = 100): Promise<Snapshot[]> {
    if (!fs.existsSync(path.join(this.gitDir(projectId), 'HEAD'))) return [];
    const r = await this.run(projectId, workTree, paneId, ['-c', 'log.showRoot=false', 'log', `-${limit}`, '--format=%H%x1f%ct%x1f%s', '--shortstat', `refs/heads/${paneId}`]);
    if (r.code !== 0) return [];
    const out: Snapshot[] = [];
    for (const line of r.stdout.split('\n')) {
      if (line.includes('\x1f')) {
        const [id, ct, msg] = line.split('\x1f');
        out.push({ id: id!, at: Number(ct) * 1000, message: msg ?? '', files: 0 });
      } else if (/files? changed/.test(line) && out.length) {
        out[out.length - 1]!.files = Number(/(\d+) files? changed/.exec(line)?.[1] ?? 0);
      }
    }
    return out;
  }

  /** Restore one file (or every file) in the working tree from a snapshot. */
  restore(projectId: string, paneId: string, workTree: string, snapshot: string, file: string | null): Promise<number> {
    return this.serial(paneId, () => this.restoreNow(projectId, paneId, workTree, snapshot, file));
  }

  private async restoreNow(projectId: string, paneId: string, workTree: string, snapshot: string, file: string | null): Promise<number> {
    if (!/^[0-9a-f]{4,64}$/.test(snapshot)) throw new Error('Invalid snapshot id');
    const files = await this.run(projectId, workTree, paneId, ['ls-tree', '-r', '--name-only', snapshot, ...(file ? ['--', file] : [])]);
    if (files.code !== 0) throw new Error(files.stderr.trim() || 'Unknown snapshot');
    const list = files.stdout.split('\n').filter(Boolean);
    if (list.length === 0) throw new Error(file ? `${file} is not in that snapshot` : 'Empty snapshot');
    // Keep the current state first, so a restore can itself be undone.
    const { tree: current } = await this.snapshotNow(projectId, paneId, workTree, 'Before restoring');
    if (!current) throw new Error('Could not save the current state first, so nothing was restored.');
    const r = await this.run(projectId, workTree, paneId, ['checkout', snapshot, '--', ...(file ? [file] : ['.'])]);
    if (r.code !== 0) throw new Error(r.stderr.trim() || 'Restore failed');
    if (!file) {
      // `checkout` only writes files: also remove the ones created after that snapshot.
      const added = await this.run(projectId, workTree, paneId, ['diff', '--name-only', '--no-renames', '--diff-filter=A', '-z', snapshot, current]);
      if (added.code !== 0) throw new Error(added.stderr.trim() || 'Restore failed');
      for (const f of added.stdout.split('\0').filter(Boolean)) fs.rmSync(path.join(workTree, f), { force: true });
    }
    return list.length;
  }

  /** Write every file of a snapshot tree into an empty folder (using `paneId`'s own index). */
  export(projectId: string, paneId: string, tree: string, dest: string): Promise<void> {
    return this.serial(paneId, async () => {
      await this.ensure(projectId);
      const read = await this.run(projectId, dest, paneId, ['read-tree', tree]);
      const write = read.code === 0 ? await this.run(projectId, dest, paneId, ['checkout-index', '-a', '-f']) : read;
      if (write.code !== 0) throw new Error(write.stderr.trim() || 'Could not copy the code');
    });
  }

  removePane(projectId: string, paneId: string): Promise<void> {
    const dir = this.gitDir(projectId);
    return this.serial(paneId, async () => {
      if (!fs.existsSync(path.join(dir, 'HEAD'))) return;
      await this.run(projectId, dir, paneId, ['update-ref', '-d', `refs/heads/${paneId}`]);
      fs.rmSync(path.join(dir, `index-${paneId}`), { force: true });
    });
  }

  /** Pack the snapshots git has piled up as loose files (it decides whether that's worth it). */
  async tidy(projectId: string, signal: AbortSignal): Promise<void> {
    const dir = this.gitDir(projectId);
    if (!fs.existsSync(path.join(dir, 'HEAD'))) return;
    await git(dir, ['-c', 'gc.autoDetach=false', 'gc', '--auto', '--quiet'], 10 * 60_000, { signal });
  }
}
