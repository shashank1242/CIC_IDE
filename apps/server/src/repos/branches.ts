import fs from 'node:fs';
import path from 'node:path';
import type { Project, RepoBranches } from '@cic/protocol';
import { git, type GitResult } from '../agents/git.js';
import { RpcError } from '../errors.js';
import { explainCloneFailure } from './clone.js';

const SEP = '\u0000';
const NETWORK_TIMEOUT_MS = 180_000;

const empty = (isGit: boolean, canRun: boolean): RepoBranches => ({
  isGit, canRun, current: null, head: null, dirty: 0, upstream: null, ahead: 0, behind: 0, local: [], remote: [],
});

export interface BranchDeps {
  cicHome: string;
  /** Tests clone from local paths; real use refuses file:// remotes in untrusted clones (as clone does). */
  allowLocalRemotes?: boolean;
  /** The checkout changed (switch, pull): re-index it. */
  onCheckoutChanged(project: Project): void;
}

/**
 * Branches of a project's own checkout. Git runs:
 * - normally in trusted projects (your hooks run, as from a terminal);
 * - in untrusted repositories CIC cloned itself with hooks and fsmonitor
 *   off (their .git/config was written by git, not by the repository);
 * - not at all in untrusted local folders, whose git configuration could
 *   name programs to run.
 */
export class BranchService {
  private readonly queues = new Map<string, Promise<unknown>>();

  constructor(private readonly deps: BranchDeps) {}

  canRun(project: Project): boolean {
    return project.trusted || project.source.kind === 'git';
  }

  branches(project: Project): Promise<RepoBranches> {
    return this.serial(project, () => this.read(project));
  }

  fetch(project: Project): Promise<RepoBranches> {
    return this.serial(project, async () => {
      this.require(project);
      const r = await this.run(project, ['fetch', '--prune', '--quiet'], NETWORK_TIMEOUT_MS);
      if (r.code !== 0) throw this.failure('fetch', r);
      return this.read(project);
    });
  }

  switch(project: Project, branch: string): Promise<RepoBranches> {
    return this.serial(project, async () => {
      this.require(project);
      const before = await this.read(project);
      if (!before.isGit) throw new RpcError('bad_request', 'This project is not a git repository.');
      if (before.dirty > 0) {
        throw new RpcError(
          'conflict',
          `There ${before.dirty === 1 ? 'is 1 changed file' : `are ${before.dirty} changed files`} in the checkout. Commit or stash them first, so switching cannot mix them into another branch.`,
        );
      }
      if (branch === before.current) return before;
      let args: string[];
      if (before.local.some((b) => b.name === branch)) args = ['switch', '--no-guess', branch];
      else {
        const remote = before.remote.find((b) => b.name === branch);
        if (!remote) throw new RpcError('not_found', `No branch named ${branch}. Fetch to see new remote branches.`);
        args = ['switch', '--track', remote.name];
      }
      const r = await this.run(project, args);
      if (r.code !== 0) throw this.failure('switch', r);
      this.deps.onCheckoutChanged(project);
      return this.read(project);
    });
  }

  pull(project: Project): Promise<{ branches: RepoBranches; from: string | null; to: string | null }> {
    return this.serial(project, async () => {
      this.require(project);
      const before = await this.read(project);
      if (!before.current) throw new RpcError('bad_request', 'No branch is checked out (detached HEAD).');
      if (!before.upstream) throw new RpcError('bad_request', `${before.current} has no upstream branch to pull from.`);
      const r = await this.run(project, ['pull', '--ff-only', '--no-rebase', '--quiet'], NETWORK_TIMEOUT_MS);
      if (r.code !== 0) throw this.failure('pull', r);
      const branches = await this.read(project);
      if (branches.head !== before.head) this.deps.onCheckoutChanged(project);
      return { branches, from: before.head, to: branches.head };
    });
  }

  // ---------------------------------------------------------------- internals

  private async read(project: Project): Promise<RepoBranches> {
    const isGit = fs.existsSync(path.join(project.root, '.git'));
    if (!isGit) return empty(false, this.canRun(project));
    if (!this.canRun(project)) return empty(true, false);
    const out: RepoBranches = empty(true, true);
    const sym = await this.run(project, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
    out.current = sym.code === 0 ? sym.stdout.trim() || null : null;
    const head = await this.run(project, ['rev-parse', '--short', 'HEAD']);
    out.head = head.code === 0 ? head.stdout.trim() || null : null;

    const refs = await this.run(project, ['for-each-ref', '--format=%(refname)%00%(upstream:short)', 'refs/heads', 'refs/remotes']);
    const localNames = new Set<string>();
    const remotes: RepoBranches['remote'] = [];
    for (const line of refs.stdout.split('\n')) {
      const [ref, upstream] = line.split(SEP);
      if (!ref) continue;
      if (ref.startsWith('refs/heads/')) {
        const name = ref.slice('refs/heads/'.length);
        localNames.add(name);
        out.local.push({ name, upstream: upstream || null });
      } else if (ref.startsWith('refs/remotes/')) {
        const name = ref.slice('refs/remotes/'.length);
        const slash = name.indexOf('/');
        if (slash < 0 || name.endsWith('/HEAD')) continue;
        remotes.push({ name, remote: name.slice(0, slash), branch: name.slice(slash + 1) });
      }
    }
    out.remote = remotes.filter((r) => !localNames.has(r.branch));
    out.upstream = out.local.find((b) => b.name === out.current)?.upstream ?? null;

    if (out.upstream) {
      const counts = await this.run(project, ['rev-list', '--left-right', '--count', 'HEAD...@{upstream}']);
      const [ahead, behind] = counts.stdout.trim().split(/\s+/).map(Number);
      out.ahead = Number.isFinite(ahead) ? ahead! : 0;
      out.behind = Number.isFinite(behind) ? behind! : 0;
    }
    // Tracked changes only: untracked files never block a switch.
    const status = await this.run(project, ['status', '--porcelain=v1', '--untracked-files=no']);
    out.dirty = status.stdout.split('\n').filter((l) => l.trim()).length;
    return out;
  }

  private require(project: Project): void {
    if (!this.canRun(project)) {
      throw new RpcError('forbidden', 'Trust this project first: CIC runs git in a local folder only after you trust it (its git settings could run programs).');
    }
  }

  private run(project: Project, args: string[], timeoutMs = 60_000): Promise<GitResult> {
    const harden = project.trusted
      ? []
      : [
          '-c', `core.hooksPath=${path.join(this.deps.cicHome, 'no-hooks')}`,
          '-c', 'core.fsmonitor=false',
          '-c', 'protocol.ext.allow=never',
          '-c', 'protocol.fd.allow=never',
          ...(this.deps.allowLocalRemotes ? [] : ['-c', 'protocol.file.allow=never']),
        ];
    return git(project.root, [...harden, ...args], timeoutMs);
  }

  private failure(what: string, r: GitResult): RpcError {
    const s = r.stderr;
    if (/Not possible to fast-forward|diverg/i.test(s)) {
      return new RpcError('conflict', 'This branch and its upstream have diverged, so pull cannot fast-forward. Merge or rebase in a terminal (or an agent pane).');
    }
    if (/would be overwritten/i.test(s)) {
      return new RpcError('conflict', `git ${what} stopped: it would overwrite local changes. Commit or stash them first.`);
    }
    const { message, hint } = explainCloneFailure(s || `git ${what} failed`);
    return new RpcError('internal', hint && !hint.startsWith('See the message') ? `${message}. ${hint}` : `git ${what} failed: ${message}`);
  }

  private serial<T>(project: Project, fn: () => Promise<T>): Promise<T> {
    const prev = this.queues.get(project.id) ?? Promise.resolve();
    const job = prev.then(fn, fn);
    this.queues.set(project.id, job.catch(() => undefined));
    return job;
  }
}
