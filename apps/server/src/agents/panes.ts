import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import * as pty from '@lydell/node-pty';
import { Topics, type Pane, type Project } from '@cic/protocol';
import type { Hub } from '../hub.js';
import { RpcError } from '../errors.js';
import { addWorktree, isGitRepoWithCommit, removeWorktree, slug } from './git.js';
import { SYSTEM_PROMPT, platformLaunch, resolveProfile } from './profiles.js';
import { serializeSkill } from '../skills/store.js';
import type { AgentStore } from './store.js';

const SCROLLBACK_CHARS = 512 * 1024;
const FLUSH_MS = 16;

interface Live {
  pane: Pane;
  proc: pty.IPty;
  token: string;
  buffer: string;
  /** Characters emitted since start (stream offset of the buffer end). */
  total: number;
  pending: string;
  timer: NodeJS.Timeout | null;
  /** Kill requested: no more input. */
  stopping?: boolean;
}

export interface PaneManagerDeps {
  store: AgentStore;
  hub: Hub;
  cicHome: string;
  /** ws://127.0.0.1:<port>/ws once the daemon listens. */
  daemonUrl: () => string;
  /** Absolute path of the cic-mcp server script. */
  mcpScript: string;
  log: { warn(obj: unknown, msg?: string): void };
  /** Skills a pane in this project should get (project + global + built-in, enabled). */
  skillsFor?: (project: Project) => { name: string; description: string; body: string; dir: string }[];
}

export type AgentScope = { paneId: string; projectId: string };

/**
 * Terminal agents. Each pane is a PTY running an agent CLI in its own git
 * worktree (or the project folder), with its own token for CIC's MCP tools.
 */
export class PaneManager {
  private shutDown = false;
  private readonly live = new Map<string, Live>();
  private readonly byToken = new Map<string, AgentScope>();
  readonly worktreesRoot: string;

  constructor(private readonly deps: PaneManagerDeps) {
    this.worktreesRoot = path.join(deps.cicHome, 'worktrees');
    deps.store.markAllExited();
  }

  private publish(pane: Pane) {
    this.deps.hub.broadcast(Topics.paneChanged, pane);
  }

  isLive(paneId: string): boolean {
    return this.live.has(paneId);
  }

  async create(
    project: Project,
    opts: {
      agent: string;
      title?: string;
      isolate?: boolean;
      cols?: number;
      rows?: number;
      /** Internal: run in this folder (e.g. a verifier in the worker's worktree). */
      cwd?: string;
      role?: Pane['role'];
      reviewTaskId?: string;
      /** User who started it. */
      startedBy?: string | null;
      /** Internal: also load these skills even if disabled (skill testing). */
      extraSkills?: { name: string; description: string; body: string; dir: string }[];
    },
  ): Promise<Pane> {
    if (!project.trusted) throw new RpcError('forbidden', 'Trust this project before starting agents in it.');
    const resolved = resolveProfile(opts.agent);
    if (!resolved) throw new RpcError('invalid_params', `Unknown agent: ${opts.agent}`);
    if (!resolved.exe) throw new RpcError('not_found', `${resolved.def.label} is not installed (\`${resolved.def.binary}\` was not found on PATH).`);

    const isGit = await isGitRepoWithCommit(project.root);
    const isolate = opts.cwd ? false : (opts.isolate ?? isGit);
    if (isolate && !isGit) {
      throw new RpcError('invalid_params', 'Isolated panes need a git repository with at least one commit. Turn isolation off to work in the folder directly.');
    }
    const id = crypto.randomUUID();
    const title = (opts.title?.trim() || resolved.def.label).slice(0, 80);
    let cwd = opts.cwd ?? project.root;
    let branch: string | null = null;
    let baseRef: string | null = null;
    if (isolate) {
      cwd = path.join(this.worktreesRoot, project.id, id.slice(0, 8));
      branch = `cic/${slug(title)}-${id.slice(0, 6)}`;
      try {
        baseRef = (await addWorktree(project.root, cwd, branch)).baseRef;
      } catch (err) {
        throw new RpcError('internal', err instanceof Error ? err.message : String(err));
      }
    }

    const token = crypto.randomBytes(32).toString('hex');
    const stateDir = path.join(this.deps.cicHome, 'panes', id);
    fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    const pluginDir = this.writeSkillsPlugin(stateDir, project, opts.extraSkills ?? []);
    const launch = platformLaunch(
      resolved.def.launch(resolved.exe, {
        mcpCommand: process.execPath,
        mcpArgs: [this.deps.mcpScript],
        mcpEnv: { CIC_DAEMON_URL: this.deps.daemonUrl(), CIC_AGENT_TOKEN: token },
        stateDir,
        systemPrompt: SYSTEM_PROMPT,
        pluginDir,
      }),
    );
    // Never hand the daemon's own session token to an agent.
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && k !== 'CIC_TOKEN') env[k] = v;
    env.TERM = 'xterm-256color';
    env.COLORTERM = 'truecolor';
    env.CIC_PANE_ID = id;

    let proc: pty.IPty;
    try {
      proc = pty.spawn(launch.file, launch.args, { name: 'xterm-256color', cols: opts.cols ?? 100, rows: opts.rows ?? 30, cwd, env });
    } catch (err) {
      if (isolate && branch) await removeWorktree(project.root, cwd, branch, this.worktreesRoot).catch(() => undefined);
      throw new RpcError('internal', `Could not start ${resolved.def.label}: ${err instanceof Error ? err.message : String(err)}`);
    }

    const pane = this.deps.store.createPane({
      id, projectId: project.id, agent: resolved.def.id, title, cwd, isolated: isolate, branch, baseRef,
      role: opts.role ?? 'worker', reviewTaskId: opts.reviewTaskId ?? null, startedBy: opts.startedBy ?? null,
    });
    const live: Live = { pane, proc, token, buffer: '', total: 0, pending: '', timer: null };
    this.live.set(id, live);
    this.byToken.set(token, { paneId: id, projectId: project.id });

    proc.onData((data) => {
      live.buffer = (live.buffer + data).slice(-SCROLLBACK_CHARS);
      live.total += data.length;
      live.pending += data;
      live.timer ??= setTimeout(() => {
        live.timer = null;
        const chunk = live.pending;
        live.pending = '';
        this.deps.hub.broadcast(Topics.paneOutput, { paneId: id, data: chunk, start: live.total - chunk.length });
      }, FLUSH_MS);
    });
    // On Windows, node-pty's input pipe has no error listener: a keystroke that races the
    // process exiting (EAGAIN/EPIPE) would be an uncaught exception and take the daemon down.
    const inSocket = (proc as unknown as { _agent?: { inSocket?: NodeJS.EventEmitter } })._agent?.inSocket;
    inSocket?.on('error', (err: Error) => this.deps.log.warn({ err, paneId: id }, 'pane input pipe error (pane exiting?)'));
    proc.onExit(({ exitCode }) => {
      if (live.timer) clearTimeout(live.timer);
      this.byToken.delete(token);
      this.live.delete(id);
      // Exit events can arrive after the daemon shut down (state already closed).
      if (this.shutDown) return;
      if (live.pending) this.deps.hub.broadcast(Topics.paneOutput, { paneId: id, data: live.pending, start: live.total - live.pending.length });
      this.publish(this.deps.store.setPaneStatus(id, 'exited', exitCode));
    });
    this.publish(pane);
    return pane;
  }

  /**
   * Write the Claude plugin that carries a pane's skills (in the pane's private
   * folder, never in the worktree). Returns its path, or null without skills.
   */
  private writeSkillsPlugin(stateDir: string, project: Project, extra: { name: string; description: string; body: string; dir: string }[]): string | null {
    const skills = [...(this.deps.skillsFor?.(project) ?? [])];
    for (const e of extra) if (!skills.some((s) => s.name === e.name)) skills.push(e);
    const root = path.join(stateDir, 'cic-skills');
    fs.rmSync(root, { recursive: true, force: true });
    if (skills.length === 0) return null;
    fs.mkdirSync(path.join(root, '.claude-plugin'), { recursive: true });
    fs.writeFileSync(
      path.join(root, '.claude-plugin', 'plugin.json'),
      JSON.stringify({ name: 'cic-skills', version: '0.1.0', description: 'Skills managed in CIC' }, null, 2),
    );
    for (const s of skills) {
      const dest = path.join(root, 'skills', s.name);
      fs.cpSync(s.dir, dest, { recursive: true });
      fs.writeFileSync(path.join(dest, 'SKILL.md'), serializeSkill(s));
    }
    return root;
  }

  /** Rebuild the skills plugin of running Claude panes in a project (they pick it up with /reload-skills). */
  refreshSkills(project: Project): number {
    let n = 0;
    for (const l of this.live.values()) {
      if (l.pane.projectId !== project.id || l.pane.agent !== 'claude') continue;
      this.writeSkillsPlugin(path.join(this.deps.cicHome, 'panes', l.pane.id), project, []);
      n++;
    }
    return n;
  }

  attach(paneId: string): { pane: Pane; buffer: string; end: number } {
    const pane = this.deps.store.requirePane(paneId);
    const l = this.live.get(paneId);
    return { pane, buffer: l?.buffer ?? '', end: l?.total ?? 0 };
  }

  write(paneId: string, data: string): boolean {
    const l = this.live.get(paneId);
    if (!l || l.stopping) return false;
    try {
      l.proc.write(data);
    } catch (err) {
      this.deps.log.warn({ err, paneId }, 'pty write failed');
      return false;
    }
    return true;
  }

  resize(paneId: string, cols: number, rows: number): boolean {
    const l = this.live.get(paneId);
    if (!l) return false;
    try {
      l.proc.resize(cols, rows);
    } catch (err) {
      this.deps.log.warn({ err }, 'pty resize failed');
    }
    return true;
  }

  /** Paste text into the agent as one bracketed paste, then press Enter. */
  paste(paneId: string, text: string): boolean {
    const clean = text.replace(/\x1b/g, '').replace(/\r\n/g, '\n');
    if (!this.write(paneId, `\x1b[200~${clean}\x1b[201~`)) return false;
    setTimeout(() => this.write(paneId, '\r'), 200);
    return true;
  }

  close(paneId: string): boolean {
    const l = this.live.get(paneId);
    if (!l) return false;
    l.stopping = true;
    try {
      l.proc.kill();
    } catch (err) {
      this.deps.log.warn({ err }, 'pty kill failed');
    }
    return true;
  }

  /** Delete a stopped pane together with its worktree and branch. */
  async discard(project: Project, paneId: string): Promise<void> {
    const pane = this.deps.store.requirePane(paneId);
    if (this.live.has(paneId)) throw new RpcError('conflict', 'Stop the agent before discarding its pane.');
    if (pane.isolated) {
      try {
        await removeWorktree(project.root, pane.cwd, pane.branch, this.worktreesRoot);
      } catch (err) {
        throw new RpcError('internal', `Could not remove the worktree: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    fs.rmSync(path.join(this.deps.cicHome, 'panes', paneId), { recursive: true, force: true });
    this.deps.store.deletePane(paneId);
  }

  /** Map an agent token to its pane (only while the pane runs). */
  authenticate(token: string | null): AgentScope | null {
    if (!token) return null;
    const scope = this.byToken.get(token);
    return scope ?? null;
  }

  /** The token a running pane hands to its MCP server (used by tests and diagnostics). */
  tokenFor(paneId: string): string | null {
    return this.live.get(paneId)?.token ?? null;
  }

  livePanes(): Pane[] {
    return [...this.live.values()].map((l) => l.pane);
  }

  /** Daemon shutdown: stop every pane; their exit events are ignored from now on. */
  closeAll(): void {
    this.shutDown = true;
    for (const id of [...this.live.keys()]) this.close(id);
  }
}
