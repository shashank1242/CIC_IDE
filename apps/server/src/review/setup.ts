import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { CheckResult } from '@cic/protocol';
import { runCommand } from './checks.js';

/** Installing dependencies can be much slower than a check. */
const SETUP_TIMEOUT_SEC = 20 * 60;

/** Files that decide what the setup command installs: when one changes, setup runs again. */
const INPUTS = [
  'package-lock.json', 'npm-shrinkwrap.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb',
  'uv.lock', 'poetry.lock', 'Pipfile.lock', 'Gemfile.lock', 'composer.lock',
];

/** The command that prepares a fresh worktree, inferred from its lockfile. */
export function detectSetup(root: string): string | null {
  const has = (f: string) => fs.existsSync(path.join(root, f));
  if (has('pnpm-lock.yaml')) return 'pnpm install --frozen-lockfile';
  if (has('yarn.lock')) return has('.yarnrc.yml') ? 'yarn install --immutable' : 'yarn install --frozen-lockfile';
  if (has('bun.lock') || has('bun.lockb')) return 'bun install --frozen-lockfile';
  if (has('package-lock.json') || has('npm-shrinkwrap.json')) return 'npm ci';
  if (has('uv.lock')) return 'uv sync';
  if (has('poetry.lock')) return 'poetry install';
  return null;
}

export type SetupResult = Omit<CheckResult, 'locations'>;

/**
 * Prepares agents' worktrees. A git worktree only has the tracked files, so a project's
 * checks can't run in it until its dependencies are installed. Runs at most once per
 * worktree and lockfile; callers asking meanwhile share the same run.
 */
export class WorktreeSetup {
  private readonly running = new Map<string, { promise: Promise<SetupResult>; abort: AbortController }>();

  constructor(private readonly stateDir: string) {}

  private marker(dir: string): string {
    return path.join(this.stateDir, `${crypto.createHash('sha256').update(path.resolve(dir)).digest('hex').slice(0, 24)}.txt`);
  }

  private key(dir: string, command: string): string {
    const h = crypto.createHash('sha256').update(command);
    for (const f of INPUTS) {
      try {
        h.update(`\0${f}\0`).update(fs.readFileSync(path.join(dir, f)));
      } catch {
        // not used by this project
      }
    }
    return h.digest('hex');
  }

  /** True when `ensure` would have nothing to do. */
  ready(dir: string, command: string | null): boolean {
    if (!command) return true;
    try {
      return fs.readFileSync(this.marker(dir), 'utf8') === this.key(dir, command);
    } catch {
      return false;
    }
  }

  /** Run the setup command in `dir` if it hasn't succeeded there yet. Null when nothing had to run. */
  ensure(dir: string, command: string | null): Promise<SetupResult> | null {
    const current = this.running.get(dir);
    if (current) return current.promise;
    if (!command || this.ready(dir, command)) return null;
    const abort = new AbortController();
    const key = this.key(dir, command);
    const promise = runCommand(dir, { name: 'setup', command }, SETUP_TIMEOUT_SEC, abort.signal)
      .then((r) => {
        if (r.exitCode === 0 && !abort.signal.aborted) {
          fs.mkdirSync(this.stateDir, { recursive: true });
          fs.writeFileSync(this.marker(dir), key);
        }
        return r;
      })
      .finally(() => this.running.delete(dir));
    this.running.set(dir, { promise, abort });
    return promise;
  }

  /** Stop any setup still running there and forget it (the worktree is being deleted). */
  async forget(dir: string): Promise<void> {
    const r = this.running.get(dir);
    r?.abort.abort();
    await r?.promise.catch(() => undefined);
    fs.rmSync(this.marker(dir), { force: true });
  }

  async close(): Promise<void> {
    const all = [...this.running.values()];
    for (const r of all) r.abort.abort();
    await Promise.all(all.map((r) => r.promise.catch(() => undefined)));
  }
}
