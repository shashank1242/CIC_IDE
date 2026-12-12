import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Project } from '@cic/protocol';
import { Topics } from '@cic/protocol';
import type { Hub } from '../hub.js';
import type { ProjectRegistry } from '../projects/registry.js';
import { RpcError } from '../errors.js';
import { parseRepoUrl, workspaceSegments, type ParsedRepoUrl } from './url.js';

export interface CloneRequest {
  url: string;
  branch?: string;
  submodules?: boolean;
}

export type CloneStart =
  | { status: 'started'; jobId: string; target: string }
  | { status: 'exists'; target: string; projectId: string | null };

interface Job {
  id: string;
  target: string;
  child: ChildProcess;
  cancelled: boolean;
}

const STALL_MS = 120_000;
const BRANCH = /^(?!-)(?!.*\.\.)[A-Za-z0-9._/-]{1,200}$/;

/** Map git's stderr to a message and a concrete next step for the user. */
export function explainCloneFailure(stderr: string): { message: string; hint: string } {
  const s = stderr;
  const last = s.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(-3).join(' · ') || 'git clone failed';
  if (/Remote branch .* not found/i.test(s)) {
    return { message: 'That branch does not exist', hint: 'Leave the branch empty to clone the default branch.' };
  }
  if (/Permission denied \(publickey/i.test(s)) {
    return { message: 'SSH key was rejected', hint: 'Add your SSH key to the git host (or use the https URL instead).' };
  }
  if (/Authentication failed|could not read Username|terminal prompts disabled|HTTP Basic: Access denied|\b40[13]\b/i.test(s)) {
    return {
      message: 'This repository needs you to sign in',
      hint: 'Sign in once in a terminal so your credential helper remembers you: run `git clone <url>` there (Git Credential Manager opens a sign-in window), or `gh auth login` followed by `gh auth setup-git`. Then try again.',
    };
  }
  if (/Repository not found|not found|does not exist|\b404\b/i.test(s)) {
    return {
      message: 'Repository not found',
      hint: 'Check the URL. Private repositories also look "not found" until you are signed in with an account that can see them.',
    };
  }
  if (/Could not resolve host|unable to access|Connection (timed out|refused)|Failed to connect|network is unreachable/i.test(s)) {
    return { message: 'Could not reach the git host', hint: 'Check your internet connection, VPN or proxy settings.' };
  }
  if (/No space left on device/i.test(s)) {
    return { message: 'The disk is full', hint: 'Free some space or choose a different workspace folder.' };
  }
  return { message: last, hint: 'See the message from git above.' };
}

/** Parse "Receiving objects:  45% (450/1000)" style progress lines. */
export function parseProgress(line: string): { phase: string; percent: number | null } | null {
  const m = /^(?:remote:\s*)?([A-Za-z][A-Za-z ]+?):\s+(\d{1,3})%/.exec(line.trim());
  if (m) return { phase: m[1]!, percent: Math.min(100, Number(m[2])) };
  if (/^Cloning into/.test(line.trim())) return { phase: 'Connecting', percent: null };
  return null;
}

export class CloneManager {
  private readonly jobs = new Map<string, Job>();

  constructor(
    private readonly workspaceRoot: string,
    private readonly projects: ProjectRegistry,
    private readonly hub: Hub,
    /** Tests only: allow file:// remotes, which the URL parser otherwise rejects. */
    private readonly allowLocalRemotes = false,
  ) {}

  preview(url: string): ParsedRepoUrl & { target: string; exists: boolean } {
    const parsed = this.parse(url);
    const target = this.targetFor(parsed);
    return { ...parsed, target, exists: fs.existsSync(target) };
  }

  private parse(url: string): ParsedRepoUrl {
    if (this.allowLocalRemotes && url.startsWith('file://')) {
      const name = path.basename(url).replace(/\.git$/, '');
      return { cloneUrl: url, host: 'local', segments: [name], name, branch: null };
    }
    return parseRepoUrl(url);
  }

  private targetFor(parsed: ParsedRepoUrl): string {
    const target = path.resolve(this.workspaceRoot, ...workspaceSegments(parsed));
    const root = path.resolve(this.workspaceRoot) + path.sep;
    if (!target.startsWith(root)) throw new RpcError('forbidden', 'Refusing to clone outside the workspace folder');
    return target;
  }

  start(req: CloneRequest): CloneStart {
    const parsed = this.parse(req.url);
    const branch = req.branch?.trim() || parsed.branch || null;
    if (branch && !BRANCH.test(branch)) throw new RpcError('invalid_params', `Invalid branch name: ${branch}`);
    const target = this.targetFor(parsed);
    if (fs.existsSync(target)) {
      let projectId: string | null = null;
      try {
        projectId = this.projects.findByRoot(fs.realpathSync.native(target))?.id ?? null;
      } catch {
        // unreadable; treat as unknown
      }
      return { status: 'exists', target, projectId };
    }
    for (const j of this.jobs.values()) {
      if (j.target === target) throw new RpcError('conflict', 'This repository is already being cloned');
    }

    fs.mkdirSync(path.dirname(target), { recursive: true });
    const args = [
      '-c', 'protocol.ext.allow=never',
      '-c', 'protocol.fd.allow=never',
      ...(this.allowLocalRemotes ? [] : ['-c', 'protocol.file.allow=never']),
      'clone', '--progress',
      ...(branch ? ['--branch', branch] : []),
      ...(req.submodules ? ['--recurse-submodules'] : []),
      '--', parsed.cloneUrl, target,
    ];
    const child = spawn('git', args, {
      stdio: ['ignore', 'ignore', 'pipe'],
      windowsHide: true,
      // Never block on a terminal password prompt; credential helpers still work.
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    });
    const id = crypto.randomUUID();
    const job: Job = { id, target, child, cancelled: false };
    this.jobs.set(id, job);

    let stderr = '';
    let lastSent = 0;
    let stalled = false;
    // git can wait forever on a hidden prompt (ssh host key, passphrase): give up after silence.
    let watchdog = setTimeout(onStall, STALL_MS);
    function onStall() {
      stalled = true;
      child.kill();
    }
    child.stderr!.setEncoding('utf8');
    child.stderr!.on('data', (chunk: string) => {
      stderr = (stderr + chunk).slice(-20_000);
      clearTimeout(watchdog);
      watchdog = setTimeout(onStall, STALL_MS);
      const lines = chunk.split(/[\r\n]+/).filter(Boolean);
      const latest = lines.map(parseProgress).filter(Boolean).at(-1);
      if (latest && Date.now() - lastSent > 100) {
        lastSent = Date.now();
        this.hub.broadcast(Topics.cloneProgress, { jobId: id, ...latest });
      }
    });

    let finished = false;
    const finish = (code: number | null, spawnError?: Error) => {
      if (finished) return;
      finished = true;
      clearTimeout(watchdog);
      this.jobs.delete(id);
      if (code === 0 && !job.cancelled) {
        let project: Project;
        try {
          project = this.projects.add(target, { kind: 'git', url: parsed.cloneUrl }).project;
        } catch (err) {
          this.hub.broadcast(Topics.cloneFailed, { jobId: id, message: String(err), hint: '' });
          return;
        }
        this.hub.broadcast(Topics.projectsChanged, this.projects.list());
        this.hub.broadcast(Topics.cloneDone, { jobId: id, project });
        return;
      }
      // We created this folder (it did not exist before), so removing it is safe.
      fs.rmSync(target, { recursive: true, force: true });
      if (job.cancelled) {
        this.hub.broadcast(Topics.cloneFailed, { jobId: id, message: 'Clone cancelled', hint: '' });
      } else if (stalled) {
        this.hub.broadcast(Topics.cloneFailed, {
          jobId: id,
          message: 'git stopped responding',
          hint: 'It may be waiting for an SSH host-key confirmation or key passphrase. Run the same clone once in a terminal, then try again.',
        });
      } else if (spawnError) {
        this.hub.broadcast(Topics.cloneFailed, {
          jobId: id,
          message: 'git is not installed or not on PATH',
          hint: 'Install Git (https://git-scm.com) and restart the CIC daemon.',
        });
      } else {
        this.hub.broadcast(Topics.cloneFailed, { jobId: id, ...explainCloneFailure(stderr) });
      }
    };
    child.on('error', (err) => finish(null, err));
    child.on('close', (code) => finish(code));
    return { status: 'started', jobId: id, target };
  }

  cancel(jobId: string): boolean {
    const job = this.jobs.get(jobId);
    if (!job) return false;
    job.cancelled = true;
    job.child.kill();
    return true;
  }

  closeAll(): void {
    for (const id of this.jobs.keys()) this.cancel(id);
  }
}
