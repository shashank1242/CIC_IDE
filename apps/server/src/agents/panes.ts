import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import * as pty from '@lydell/node-pty';
import { Topics, type Pane, type PaneScreen, type Project } from '@cic/protocol';
import type { Hub } from '../hub.js';
import { RpcError } from '../errors.js';
import { Deliveries, Screen, leavesWords, screenState, type DeliveryOptions } from './delivery.js';
import type { PaneNotices } from './notices.js';
import { addWorktree, catchUp, isGitRepoWithCommit, moveOnto, removeWorktree, slug } from './git.js';
import { platformLaunch, resolveProfile, systemPrompt, type ProfileDef } from './profiles.js';
import { serializeSkill } from '../skills/store.js';
import type { AgentStore } from './store.js';

const SCROLLBACK_CHARS = 512 * 1024;
const FLUSH_MS = 16;
/** A program printing faster than CIC can read its screen has to wait, from this much unread output until this little. */
const UNREAD_MAX = 64 * 1024;
const UNREAD_OK = 16 * 1024;
/** How often cards get a new picture of a terminal, how tall it is, and how long after its last output an agent counts as working. */
const PICTURE_MS = 500;
const PICTURE_LINES = 14;
const WORKING_MS = 1600;
/** An agent at work that prints nothing for this long, with nobody typing to it, counts as stalled. */
const STALL_MS = 3 * 60_000;
/** What agents show while they wait out a usage or rate limit. */
const LIMITED = [
  /\busage limit\b/i,
  /\b(rate|session|weekly|5-hour|hourly|daily)[ -]limit\b[^\n]{0,40}\b(reached|hit|exceeded|resets?)\b/i,
  /\blimit (reached|exceeded)\b[^\n]{0,60}\bresets?\b/i,
  /\brate limited\b/i,
  /\b429\b[^\n]{0,40}\b(too many requests|rate)/i,
  /\btoo many requests\b/i,
  /\bquota (exceeded|reached)\b/i,
];
/** A limit on screen counts once the agent has printed nothing for this long: code it shows may talk about limits too. */
const LIMIT_QUIET_MS = 15_000;
/** How often to look. */
const STALL_LOOK_MS = 2000;
/** Only the bottom of the screen says what is going on now; a limit it waited out earlier scrolls up. */
const LIMIT_TAIL = 8;

/** The agent's own words when a request failed and it waits to try again. */
const RETRYING = /\bAPI Error\b[^\n]{0,120}\b(429|529|overloaded|rate)|\brate_limit_error\b|\bretrying in \d+/i;

/** Is this agent screen waiting out a usage or rate limit? `retrying`: in the agent's own error format, for certain. */
export function showsLimit(screen: string): 'retrying' | 'limit' | false {
  const lines = screen.split('\n').map((l) => l.trimEnd());
  while (lines.length && !lines.at(-1)) lines.pop();
  const tail = lines.slice(-LIMIT_TAIL).join('\n');
  return RETRYING.test(tail) ? 'retrying' : LIMITED.some((r) => r.test(tail)) ? 'limit' : false;
}

/** What an agent says when the conversation it should continue does not exist (it was opened before, but never used). */
const NO_CONVERSATION = /No conversation found/i;
/** It says so right after it was started. */
const AT_ONCE_MS = 60_000;

interface Live {
  pane: Pane;
  proc: pty.IPty;
  token: string;
  buffer: string;
  /** Characters emitted since start (stream offset of the buffer end). */
  total: number;
  pending: string;
  timer: NodeJS.Timeout | null;
  /** What the user would see in this terminal (agents only). */
  screen: Screen;
  startedAt: number;
  lastOutputAt: number;
  /** Kill requested: no more input. */
  stopping?: boolean;
  /** The last picture sent to browsers, and the output it covers. */
  picture?: { json: string; upTo: number; screen: PaneScreen };
  /** When a person last typed here, and when they last gave the agent something to do. */
  typedAt?: number;
  /** When anything (a person, CIC) last wrote to it. */
  inputAt?: number;
  /** It has work but isn't moving (see `stall`). */
  stalled?: { since: number; why: 'quiet' | 'limit' } | null;
  toldAt?: number;
}

/** A started process that has no pane record yet. */
type Launched = Omit<Live, 'pane'>;

export interface PaneManagerDeps {
  store: AgentStore;
  hub: Hub;
  cicHome: string;
  /** ws://127.0.0.1:<port>/ws once the daemon listens. */
  daemonUrl: () => string;
  /** Absolute path of the cic-mcp server script. */
  mcpScript: string;
  notices: PaneNotices;
  /** The project as it is now: trust can be withdrawn, or the project removed, while an agent is being prepared. */
  current: (projectId: string) => Project | null;
  /** An agent was started in a pane (first time or again). */
  onStarted?: (project: Project, pane: Pane) => void;
  /** An agent's folder was brought up to the main checkout. */
  onCaughtUp?: (project: Project, pane: Pane) => void;
  /** An agent stopped. */
  onExited?: (pane: Pane) => void;
  /** An agent with work stalled or moves again: the clocks of its tasks changed. */
  onStalled?: (pane: Pane) => void;
  /** See STALL_MS. */
  stallMs?: number;
  /** Does a person have this pane's keyboard? */
  held?: (paneId: string) => boolean;
  delivery?: Partial<DeliveryOptions>;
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
  private readonly deliveries: Deliveries;

  constructor(private readonly deps: PaneManagerDeps) {
    this.worktreesRoot = path.join(deps.cicHome, 'worktrees');
    this.deliveries = new Deliveries(
      (id) => {
        const l = this.live.get(id);
        // A plain shell never gets text from CIC: it would run it as commands.
        return l && !l.stopping && l.pane.agent !== 'shell'
          ? { pane: l.pane, startedAt: l.startedAt, lastOutputAt: l.lastOutputAt, screen: l.screen, held: this.deps.held?.(id) ?? false, write: (data) => this.write(id, data) }
          : null;
      },
      deps.notices,
      deps.delivery,
    );
    this.painter = setInterval(() => this.paint(), PICTURE_MS);
    this.painter.unref();
  }

  // ---------------------------------------------------------------- pictures for the cards

  private readonly painter: NodeJS.Timeout;

  private look(l: Live): PaneScreen {
    const printing = Date.now() - l.lastOutputAt < WORKING_MS;
    const shows = screenState(l.pane.agent, l.screen.text());
    const state = shows === 'question' ? 'asking' : printing ? (shows === 'unknown' && Date.now() - l.startedAt < 8000 ? 'starting' : 'working') : 'ready';
    return { paneId: l.pane.id, projectId: l.pane.projectId, state, stalled: l.stalled ?? null, lines: l.screen.picture(PICTURE_LINES) };
  }

  /**
   * Is an agent with work moving? Not when it shows a usage or rate limit, nor when it printed nothing and nobody wrote
   * to it for a while. Its work clock stops from when it last moved, and goes on when it moves again.
   */
  private stall(l: Live, now: number): void {
    if (l.stopping || l.pane.agent === 'shell') return;
    const busy = this.deps.store.listTasks(l.pane.projectId).some((t) => t.paneId === l.pane.id && t.status === 'working');
    const last = Math.max(l.lastOutputAt, l.inputAt ?? 0, l.startedAt);
    const shows = busy ? showsLimit(l.screen.text()) : false;
    // Retrying after an error prints a countdown, so it never goes quiet; other words about limits could be code it shows.
    const limit = shows === 'retrying' || (shows === 'limit' && (l.stalled?.why === 'limit' || now - l.lastOutputAt >= Math.min(LIMIT_QUIET_MS, this.deps.stallMs ?? LIMIT_QUIET_MS)));
    const quiet = busy && now - last >= (this.deps.stallMs ?? STALL_MS);
    const was = l.stalled ?? null;
    // A limit counts from when it was first seen: it may have printed a countdown since.
    const next = limit ? { since: was?.why === 'limit' ? was.since : was?.since ?? now, why: 'limit' as const } : quiet ? { since: was?.since ?? last, why: 'quiet' as const } : null;
    if (JSON.stringify(next) === JSON.stringify(was)) return;
    l.stalled = next;
    if (Boolean(next) !== Boolean(was)) {
      this.deps.store.setStalled(l.pane.id, next?.since ?? null);
      this.deps.onStalled?.(l.pane);
    }
    // The card says so at once, even with no new output.
    l.picture = undefined;
  }

  private lookedForStalls = 0;

  private paint(): void {
    const now = Date.now();
    if (now - this.lookedForStalls >= Math.min(STALL_LOOK_MS, (this.deps.stallMs ?? STALL_MS) / 4)) {
      this.lookedForStalls = now;
      for (const l of this.live.values()) this.stall(l, now);
    }
    if (this.deps.hub.size === 0) return;
    for (const l of this.live.values()) {
      // Nothing printed since, and its state has settled: the last picture still holds.
      if (l.picture && l.picture.upTo === l.total && l.picture.screen.state !== 'working' && l.picture.screen.state !== 'starting') continue;
      const screen = this.look(l);
      const json = JSON.stringify(screen);
      const changed = l.picture?.json !== json;
      l.picture = { json, upTo: l.total, screen };
      if (changed) this.deps.hub.broadcast(Topics.paneScreen, screen);
    }
  }

  screens(projectId: string): PaneScreen[] {
    return [...this.live.values()].filter((l) => l.pane.projectId === projectId).map((l) => this.look(l));
  }

  /** What an agent is doing, or null when it isn't running. */
  stateOf(paneId: string): PaneScreen['state'] | null {
    const l = this.live.get(paneId);
    return l ? this.look(l).state : null;
  }

  lastTyped(paneId: string): number {
    return this.live.get(paneId)?.typedAt ?? 0;
  }

  /** When a person last gave this agent something to do, since it was started. */
  lastTold(paneId: string): number {
    return this.live.get(paneId)?.toldAt ?? 0;
  }

  /** A person gave this agent something to do. */
  told(paneId: string): void {
    const l = this.live.get(paneId);
    if (l) l.toldAt = Date.now();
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
      /** Internal: run in this folder instead of making a worktree. */
      cwd?: string;
      /** Internal: `cwd` is a worktree made for this pane (a verifier's frozen copy), to be removed with it. */
      ownCopy?: { id: string; baseRef: string; signature: string };
      role?: Pane['role'];
      part?: string | undefined;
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
    const id = opts.ownCopy?.id ?? crypto.randomUUID();
    const title = (opts.title?.trim() || resolved.def.label).slice(0, 80);
    let cwd = opts.cwd ?? project.root;
    let branch: string | null = null;
    let baseRef: string | null = opts.ownCopy?.baseRef ?? null;
    if (isolate) {
      cwd = path.join(this.worktreesRoot, project.id, id.slice(0, 8));
      branch = `cic/${slug(title)}-${id.slice(0, 6)}`;
      try {
        baseRef = (await addWorktree(project.root, cwd, branch)).baseRef;
      } catch (err) {
        throw new RpcError('internal', err instanceof Error ? err.message : String(err));
      }
    }

    const sessionId = resolved.def.ownSessionId ? crypto.randomUUID() : null;
    const size = { cols: opts.cols ?? 100, rows: opts.rows ?? 30 };
    let live: Launched;
    try {
      live = this.spawn(project, { id, cwd, part: opts.part ?? '' }, resolved.def, resolved.exe, { ...size, sessionId, resume: false, extraSkills: opts.extraSkills ?? [] });
    } catch (err) {
      if (isolate && branch) await removeWorktree(project.root, cwd, branch, this.worktreesRoot).catch(() => undefined);
      throw err;
    }
    const pane = this.deps.store.createPane({
      id, projectId: project.id, agent: resolved.def.id, title, cwd, isolated: isolate || Boolean(opts.ownCopy), branch, baseRef,
      role: opts.role ?? 'worker', reviewTaskId: opts.reviewTaskId ?? null, startedBy: opts.startedBy ?? null,
      reviewSignature: opts.ownCopy?.signature ?? null, sessionId, part: opts.part ?? '',
    });
    this.adopt(live, project, pane);
    return pane;
  }

  /** Start a stopped pane's agent again, in the same folder: continue its conversation, or begin a new one. */
  async resume(project: Project, paneId: string, opts: { fresh?: boolean; cols?: number; rows?: number } = {}): Promise<Pane> {
    if (!project.trusted) throw new RpcError('forbidden', 'Trust this project before starting agents in it.');
    const old = this.deps.store.requirePane(paneId);
    if (this.live.has(paneId)) throw new RpcError('conflict', 'That agent is still running.');
    const resolved = resolveProfile(old.agent);
    if (!resolved?.exe) throw new RpcError('not_found', `${resolved?.def.label ?? old.agent} is not installed any more.`);
    if (!fs.existsSync(old.cwd)) throw new RpcError('not_found', `The folder this agent worked in is gone: ${old.cwd}`);
    const resume = !opts.fresh && resolved.def.resume;
    if (!this.deps.store.activeTask(paneId)) await this.catchUp(project, paneId);
    if (this.live.has(paneId)) throw new RpcError('conflict', 'That agent is still running.');
    const sessionId = resume ? old.sessionId : resolved.def.ownSessionId ? crypto.randomUUID() : null;
    const live = this.spawn(project, old, resolved.def, resolved.exe, { cols: opts.cols ?? 100, rows: opts.rows ?? 30, sessionId, resume, extraSkills: [] });
    const pane = this.deps.store.setPaneRelaunched(paneId, sessionId, resume);
    this.adopt(live, project, pane);
    return pane;
  }

  /**
   * Before new work: give an agent whose earlier work is all merged (or that did none) today's code. Agents keep their
   * folder, so without this they would build on the code of their first day, and everything they ever
   * did would count as part of the new change. False when its folder holds work that isn't merged.
   */
  async catchUp(project: Project, paneId: string): Promise<boolean> {
    const pane = this.deps.store.requirePane(paneId);
    if (!pane.isolated || !pane.branch || pane.role !== 'worker' || !fs.existsSync(pane.cwd)) return false;
    const at = await catchUp(project.root, pane.cwd, pane.baseRef);
    if (!at) return false;
    if (at !== pane.baseRef || pane.buildsOn) this.setBase(project, paneId, at, null);
    return true;
  }

  /** An agent's folder starts from another commit now. */
  setBase(project: Project, paneId: string, baseRef: string, buildsOn: string | null): void {
    const now = this.deps.store.setPaneBase(paneId, baseRef, buildsOn);
    const l = this.live.get(paneId);
    if (l) l.pane = now;
    this.publish(now);
    if (l) this.deps.onCaughtUp?.(project, now);
  }

  /**
   * Let an agent build on code that isn't merged: its folder starts from that commit, with its own changes on top.
   * Returns the files where both changed the same lines (see `moveOnto`).
   */
  async buildOn(project: Project, paneId: string, commit: string, taskId: string | null, keep = false): Promise<string[]> {
    const pane = this.deps.store.requirePane(paneId);
    if (!pane.isolated || !pane.branch || !pane.baseRef) throw new RpcError('invalid_params', 'This agent works in the project folder itself, so it has no copy that could start from other code.');
    const spare = path.join(this.worktreesRoot, project.id, `try-${crypto.randomUUID().slice(0, 8)}`);
    const clash = await moveOnto(project.root, pane.cwd, pane.baseRef, commit, { spare, worktreesRoot: this.worktreesRoot }, keep);
    if (!clash.length || !keep) this.setBase(project, paneId, commit, taskId);
    return clash;
  }

  /** Launch the CLI. The caller records the pane and then adopts the returned process. */
  private spawn(
    project: Project,
    at: { id: string; cwd: string; part: string },
    def: ProfileDef,
    exe: string,
    opts: { cols: number; rows: number; sessionId: string | null; resume: boolean; extraSkills: { name: string; description: string; body: string; dir: string }[] },
  ): Launched {
    if (this.shutDown) throw new RpcError('conflict', 'CIC is stopping.');
    if (!this.deps.current(project.id)?.trusted) throw new RpcError('forbidden', 'Trust this project before starting agents in it.');
    const { id, cwd } = at;
    const token = crypto.randomBytes(32).toString('hex');
    const stateDir = path.join(this.deps.cicHome, 'panes', id);
    fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    const pluginDir = this.writeSkillsPlugin(stateDir, project, opts.extraSkills);
    // Through a private file, not a setting: some CLIs take settings on their command line, which every user of the machine can read.
    const tokenFile = path.join(stateDir, 'token');
    fs.writeFileSync(tokenFile, token, { mode: 0o600 });
    const launch = platformLaunch(
      def.launch(exe, {
        mcpCommand: process.execPath,
        mcpArgs: [this.deps.mcpScript],
        mcpEnv: { CIC_DAEMON_URL: this.deps.daemonUrl(), CIC_AGENT_TOKEN_FILE: tokenFile },
        stateDir,
        systemPrompt: systemPrompt(at.part),
        pluginDir,
        sessionId: opts.sessionId,
        resume: opts.resume,
      }),
    );
    // Nothing the daemon was started with (CIC_TOKEN, CIC_HOME, CIC_PORT): an agent that works on CIC
    // itself and starts the one it builds would open this one's database.
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !/^CIC_/i.test(k)) env[k] = v;
    env.TERM = 'xterm-256color';
    env.COLORTERM = 'truecolor';
    env.CIC_PANE_ID = id;

    let proc: pty.IPty;
    try {
      proc = pty.spawn(launch.file, launch.args, { name: 'xterm-256color', cols: opts.cols, rows: opts.rows, cwd, env });
    } catch (err) {
      throw new RpcError('internal', `Could not start ${def.label}: ${err instanceof Error ? err.message : String(err)}`);
    }

    const now = Date.now();
    const screen = new Screen(opts.cols, opts.rows, (data) => {
      try {
        proc.write(data);
      } catch {
        // The program asked something and exited before the answer.
      }
    });
    return { proc, token, buffer: '', total: 0, pending: '', timer: null, screen, startedAt: now, lastOutputAt: now };
  }

  /** Wire a launched process to its pane: output, exit, access token. */
  private adopt(launched: Launched, project: Project, pane: Pane): void {
    const live: Live = { ...launched, pane };
    const { proc, token } = live;
    const { id } = pane;
    this.live.set(id, live);
    this.byToken.set(token, { paneId: id, projectId: project.id });

    let unread = 0;
    let waiting = false;
    proc.onData((data) => {
      live.buffer += data;
      // Cut now and then: doing it for every few letters means copying half a megabyte each time.
      if (live.buffer.length > 2 * SCROLLBACK_CHARS) live.buffer = live.buffer.slice(-SCROLLBACK_CHARS);
      live.total += data.length;
      live.lastOutputAt = Date.now();
      unread += data.length;
      live.screen.write(data, () => {
        unread -= data.length;
        if (!waiting || unread > UNREAD_OK) return;
        waiting = false;
        proc.resume();
      });
      if (!waiting && unread > UNREAD_MAX) {
        waiting = true;
        proc.pause();
      }
      live.pending += data;
      live.timer ??= setTimeout(() => this.flush(live), FLUSH_MS);
    });
    // On Windows, node-pty's input pipe has no error listener: a keystroke that races the
    // process exiting (EAGAIN/EPIPE) would be an uncaught exception and take the daemon down.
    const inSocket = (proc as unknown as { _agent?: { inSocket?: NodeJS.EventEmitter } })._agent?.inSocket;
    inSocket?.on('error', (err: Error) => this.deps.log.warn({ err, paneId: id }, 'pane input pipe error (pane exiting?)'));
    // The output side is the same on every platform: node-pty rethrows its errors unless someone else listens too.
    (proc as unknown as NodeJS.EventEmitter).on('error', (err: Error) => this.deps.log.warn({ err, paneId: id }, 'pane output pipe error (pane exiting?)'));
    proc.onExit(({ exitCode }) => {
      if (live.timer) clearTimeout(live.timer);
      this.byToken.delete(token);
      this.live.delete(id);
      this.deliveries.drop(id);
      live.screen.dispose();
      // Exit events can arrive after the daemon shut down (state already closed).
      if (this.shutDown) return;
      if (live.pending) this.deps.hub.output(id, live.pending, live.total - live.pending.length);
      // Its project was removed from CIC, and everything known about the pane with it.
      if (!this.deps.store.pane(id)) return;
      let gone = this.deps.store.setPaneStatus(id, 'exited', exitCode);
      // Continuing again would fail the same way: next time it starts clean. (Not when it merely printed these words some time.)
      const atOnce = !live.stopping && Date.now() - live.startedAt < AT_ONCE_MS;
      if (gone.spoken && exitCode !== 0 && atOnce && NO_CONVERSATION.test(live.buffer.slice(-4000))) gone = this.deps.store.setPaneSpoken(id, false);
      this.publish(gone);
      this.deps.onExited?.(gone);
    });
    this.publish(pane);
    this.deps.onStarted?.(project, pane);
  }

  /** Send browsers what was printed since the last time. */
  private flush(live: Live): void {
    if (live.timer) clearTimeout(live.timer);
    live.timer = null;
    const chunk = live.pending;
    live.pending = '';
    if (chunk) this.deps.hub.output(live.pane.id, chunk, live.total - chunk.length);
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

  attach(paneId: string): { pane: Pane; buffer: string; end: number; cols: number; rows: number } {
    const pane = this.deps.store.requirePane(paneId);
    const l = this.live.get(paneId);
    return { pane, buffer: l?.buffer.slice(-SCROLLBACK_CHARS) ?? '', end: l?.total ?? 0, ...(l?.screen.size ?? { cols: 100, rows: 30 }) };
  }

  write(paneId: string, data: string): boolean {
    const l = this.live.get(paneId);
    if (!l || l.stopping) return false;
    l.inputAt = Date.now();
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
    const { cols: wasCols, rows: wasRows } = l.screen.size;
    if (cols === wasCols && rows === wasRows) return true;
    try {
      l.proc.resize(cols, rows);
      l.screen.resize(cols, rows);
      // What was printed until now was drawn for the old size.
      this.flush(l);
      this.deps.hub.broadcast(Topics.paneSize, { paneId, cols, rows });
    } catch (err) {
      this.deps.log.warn({ err }, 'pty resize failed');
    }
    return true;
  }

  /** Keyboard input from a person. */
  type(paneId: string, data: string): boolean {
    const l = this.live.get(paneId);
    const shows = l ? screenState(l.pane.agent, l.screen.text()) : 'unknown';
    // Keys that answer a question don't end up in the input box.
    this.deliveries.typed(paneId, shows === 'question' ? false : leavesWords(data));
    if (l) l.typedAt = Date.now();
    // Answering a start-up question with Enter is not yet a conversation; text in the input box is.
    if (l && data.includes('\r') && shows === 'ready') {
      l.toldAt = Date.now();
      this.spoken(paneId);
    }
    return this.write(paneId, data);
  }

  /** Remember that this agent was told something, so waking it later continues that conversation. */
  private spoken(paneId: string): void {
    const l = this.live.get(paneId);
    if (!l || l.pane.spoken) return;
    l.pane = this.deps.store.setPaneSpoken(paneId);
    this.publish(l.pane);
  }

  /** Give the agent a message as soon as its input box is ready. Resolves false if it stopped before that, or if it was no longer `wanted`. */
  deliver(paneId: string, text: string, wanted?: () => boolean): Promise<boolean> {
    return this.deliveries.send(paneId, text, wanted).then((sent) => {
      if (sent && !this.shutDown) this.spoken(paneId);
      return sent;
    });
  }

  /** The user says the agent is ready for what CIC is holding back. */
  deliverNow(paneId: string): boolean {
    return this.deliveries.now(paneId);
  }

  close(paneId: string): boolean {
    const l = this.live.get(paneId);
    if (!l) return false;
    l.stopping = true;
    this.deliveries.drop(paneId);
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
    this.deps.notices.forget(paneId);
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

  /** The daemon is shutting down. */
  get closing(): boolean {
    return this.shutDown;
  }

  /** When a running pane last printed something. */
  lastOutputAt(paneId: string): number {
    return this.live.get(paneId)?.lastOutputAt ?? 0;
  }

  livePanes(): Pane[] {
    return [...this.live.values()].map((l) => l.pane);
  }

  /** Told to stop, but its program has not ended yet. */
  isStopping(paneId: string): boolean {
    return this.live.get(paneId)?.stopping ?? false;
  }

  /** Resolves once a pane that was told to stop has stopped (or won't). */
  async stopped(paneId: string): Promise<void> {
    for (let i = 0; i < 200 && this.isStopping(paneId); i++) await new Promise((r) => setTimeout(r, 50));
  }

  /** Daemon shutdown: stop every pane; their exit events are ignored from now on. */
  closeAll(): void {
    this.shutDown = true;
    clearInterval(this.painter);
    this.deliveries.close();
    for (const id of [...this.live.keys()]) this.close(id);
  }
}
