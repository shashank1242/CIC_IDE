import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { CheckResult, CheckSpec, ChecksConfig } from '@cic/protocol';
import type { Db } from '../db.js';
import { detectSetup } from './setup.js';

const OUTPUT_TAIL = 64 * 1024;

/** Commands we can infer from common project files (suggestions; the user can edit them). */
export function detectChecks(root: string): CheckSpec[] {
  const out: CheckSpec[] = [];
  const has = (f: string) => fs.existsSync(path.join(root, f));
  if (has('package.json')) {
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as { scripts?: Record<string, string> };
      const runner = has('pnpm-lock.yaml') ? 'pnpm' : has('yarn.lock') ? 'yarn' : has('bun.lockb') || has('bun.lock') ? 'bun' : 'npm';
      for (const name of ['typecheck', 'lint', 'test']) {
        const script = pkg.scripts?.[name];
        if (script && !/no test specified/.test(script)) out.push({ name, command: `${runner} run ${name}` });
      }
    } catch {
      // malformed package.json: no suggestions
    }
  }
  if (has('pyproject.toml') || has('pytest.ini') || has('setup.cfg') || has('tox.ini')) out.push({ name: 'test', command: 'python -m pytest -q' });
  if (has('go.mod')) out.push({ name: 'test', command: 'go test ./...' }, { name: 'vet', command: 'go vet ./...' });
  if (has('Cargo.toml')) out.push({ name: 'test', command: 'cargo test' });
  if (has('pom.xml')) out.push({ name: 'test', command: 'mvn -q test' });
  if (has('build.gradle') || has('build.gradle.kts')) out.push({ name: 'test', command: has('gradlew') ? './gradlew test' : 'gradle test' });
  const seen = new Set<string>();
  return out.filter((c) => !seen.has(c.name) && seen.add(c.name));
}

interface Stored {
  checks: CheckSpec[];
  /** Undefined in settings saved before worktree setup existed: use the detected command. */
  setup?: string | null | undefined;
  timeoutSec: number;
  autoRun: boolean;
  autoVerifier: string | null;
  /** Undefined in settings saved before this could be chosen: it counts. */
  verifierApproves?: boolean | undefined;
}

const DEFAULTS = { timeoutSec: 600, autoRun: true, autoVerifier: null, verifierApproves: true };

/**
 * Check configuration. Precedence: cic.config.json in the repo, then settings
 * saved in CIC, then detected commands. Commands only ever run for trusted projects.
 */
export class ChecksSettings {
  constructor(private readonly db: Db) {}

  private stored(projectId: string): Stored | null {
    const row = this.db.prepare('SELECT checks_json FROM project_settings WHERE project_id = ?').get(projectId) as { checks_json: string | null } | undefined;
    return row?.checks_json ? (JSON.parse(row.checks_json) as Stored) : null;
  }

  get(projectId: string, root: string): ChecksConfig {
    const saved = this.stored(projectId);
    const flags = { timeoutSec: saved?.timeoutSec ?? DEFAULTS.timeoutSec, autoRun: saved?.autoRun ?? DEFAULTS.autoRun, autoVerifier: saved?.autoVerifier ?? DEFAULTS.autoVerifier, verifierApproves: saved?.verifierApproves ?? DEFAULTS.verifierApproves, setup: saved?.setup === undefined ? detectSetup(root) : saved.setup };
    const repoFile = path.join(root, 'cic.config.json');
    if (fs.existsSync(repoFile)) {
      try {
        const cfg = JSON.parse(fs.readFileSync(repoFile, 'utf8')) as { checks?: Record<string, string> | CheckSpec[]; timeoutSec?: number; setup?: string | null };
        const checks = Array.isArray(cfg.checks)
          ? cfg.checks.filter((c) => c && typeof c.name === 'string' && typeof c.command === 'string')
          : Object.entries(cfg.checks ?? {}).filter(([, v]) => typeof v === 'string').map(([name, command]) => ({ name, command: command as string }));
        return { source: 'repo', checks, ...flags, timeoutSec: typeof cfg.timeoutSec === 'number' ? cfg.timeoutSec : flags.timeoutSec, setup: cfg.setup === null || typeof cfg.setup === 'string' ? cfg.setup || null : flags.setup };
      } catch {
        // fall through to saved/detected
      }
    }
    if (saved) return { source: 'project', checks: saved.checks, ...flags };
    const detected = detectChecks(root);
    return { source: detected.length ? 'detected' : 'none', checks: detected, ...flags };
  }

  set(projectId: string, value: Stored): void {
    // Upsert just this column: REPLACE would delete the row and other settings with it.
    this.db
      .prepare('INSERT INTO project_settings (project_id, checks_json) VALUES (?, ?) ON CONFLICT(project_id) DO UPDATE SET checks_json = excluded.checks_json')
      .run(projectId, JSON.stringify(value));
  }
}

/** Run one shell command (the user's configured check) with a timeout, keeping the tail of its output. */
export function runCommand(cwd: string, check: CheckSpec, timeoutSec: number, signal?: AbortSignal): Promise<Omit<CheckResult, 'locations'>> {
  const started = Date.now();
  return new Promise((resolve) => {
    const env: NodeJS.ProcessEnv = { ...process.env, CI: '1', FORCE_COLOR: '0', NO_COLOR: '1' };
    // The daemon's own settings are not for the code being checked (it may be CIC itself).
    for (const k of Object.keys(env)) if (/^CIC_/i.test(k)) delete env[k];
    // Its own process group on POSIX, so a timeout can stop everything the command started.
    const child = spawn(check.command, { cwd, shell: true, env, windowsHide: true, detached: process.platform !== 'win32' });
    let output = '';
    const onData = (d: Buffer) => {
      output = (output + d.toString('utf8')).slice(-OUTPUT_TAIL * 2);
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child.pid);
    }, timeoutSec * 1000);
    const stop = () => killTree(child.pid);
    signal?.addEventListener('abort', stop, { once: true });
    if (signal?.aborted) stop();
    const done = (code: number | null) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
      resolve({
        name: check.name,
        command: check.command,
        exitCode: timedOut ? null : code,
        timedOut,
        durationMs: Date.now() - started,
        output: output.slice(-OUTPUT_TAIL),
      });
    };
    child.on('error', (err) => {
      output += `\n${err.message}`;
      done(127);
    });
    child.on('close', (code) => done(code));
  });
}

function killTree(pid: number | undefined) {
  if (!pid) return;
  if (process.platform === 'win32') spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true });
  else {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // already gone
      }
    }
  }
}

const EXTS = 'ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|kt|cs|rb|php|c|cc|cpp|h|hpp|swift|scala|ex|exs|lua|zig|vue|svelte';
/** Absolute paths may contain spaces (C:\\Users\\Jane Doe\\...). */
const ABSOLUTE = new RegExp(`((?:[A-Za-z]:[\\\\/]|/)[^\\n:"'<>|?*]*?\\.(?:${EXTS}))(?::|", line |\\()(\\d+)`, 'g');
const LOCATION = /(?:^|[\s("'`])((?:[A-Za-z]:)?[\w./\\@-]+\.(?:ts|tsx|js|jsx|mjs|cjs|py|go|rs|java|kt|cs|rb|php|c|cc|cpp|h|hpp|swift|scala|ex|exs|lua|zig|vue|svelte))(?::|", line |\()(\d+)/g;

/** A place mentioned in output is near the start of its line; scanning huge lines (minified code, progress bars) is slow. */
const MAX_LINE = 2000;

/** file:line mentions in check output, relative to the working tree. */
export function parseLocations(output: string, cwd: string): { file: string; line: number }[] {
  const seen = new Set<string>();
  const out: { file: string; line: number }[] = [];
  const base = path.resolve(cwd);
  output = output.split('\n').map((l) => l.slice(0, MAX_LINE)).join('\n');
  const matches = [...output.matchAll(ABSOLUTE), ...output.matchAll(LOCATION)].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
  for (const m of matches) {
    let file = m[1]!.replace(/\\/g, '/');
    if (path.isAbsolute(m[1]!)) {
      const rel = path.relative(base, m[1]!);
      if (rel.startsWith('..') || path.isAbsolute(rel)) continue;
      file = rel.split(path.sep).join('/');
    }
    file = file.replace(/^\.\//, '');
    if (file.includes('node_modules/') || !fs.existsSync(path.join(base, file))) continue;
    const key = `${file}:${m[2]}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ file, line: Number(m[2]) });
    if (out.length >= 50) break;
  }
  return out;
}

/** The output line that best explains a result (quoted as evidence). */
export function evidenceLine(results: { exitCode: number | null; timedOut: boolean; output: string; name: string }[]): string | null {
  const failed = results.find((r) => r.timedOut || r.exitCode !== 0);
  const target = failed ?? results.at(-1);
  if (!target) return null;
  if (target.timedOut) return `${target.name}: timed out`;
  const lines = target.output.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const pattern = failed ? /(fail|error|✗|×|assert|panic|exception)/i : /(pass|ok|✓|success|\d+ tests?)/i;
  const hit = [...lines].reverse().find((l) => pattern.test(l)) ?? lines.at(-1);
  return hit ? `${target.name}: ${hit.slice(0, 300)}` : `${target.name}: exit ${target.exitCode}`;
}
