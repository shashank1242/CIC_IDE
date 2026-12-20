import crypto from 'node:crypto';
import { Topics, partSnippet, quoted, type Handoff, type Pane, type Project, type Report, type SnippetSummary, type Task } from '@cic/protocol';
import type { Db } from '../db.js';
import { RpcError } from '../errors.js';
import type { Hub } from '../hub.js';
import type { PartsService } from '../parts.js';
import type { ProjectRegistry } from '../projects/registry.js';
import type { ActivityTracker } from './activity.js';
import { commitOfNow, git, sameFiles, unmergedWork } from './git.js';
import type { PaneManager } from './panes.js';
import { duty, listProfiles, resolveProfile } from './profiles.js';
import { reviewFeedbackPrompt } from '../review/skills.js';
import type { AgentStore } from './store.js';

/** What a woken agent is told of its part, at most: a message, not a manual. The rest is in cic_overview. */
const BRIEF_MOST = 2000;
/** Work handed on from work handed on from work…: past this many steps a person should look. */
const MAX_HOPS = 4;
/** Handoffs agents may start per project and hour. Enough for real work, not for two agents keeping each other busy. */
const MAX_PER_HOUR = 30;
/** Agents fall silent and people change tasks without telling anyone: what waits for that looks again this often. */
const LOOK_AGAIN_MS = 3000;
/** An agent with nothing to do can be put to sleep to make room, unless someone typed there this recently. */
const LEFT_ALONE_MS = 5 * 60_000;

interface Row {
  id: string; project_id: string; kind: string; from_part: string | null; from_pane: string | null; to_part: string; to_pane: string | null;
  title: string; context: string; snippet_ids: string; task_id: string | null; by_whom: string; state: string; reason: string | null; hops: number;
  builds_on: string | null; start_commit: string | null;
  created_at: number; updated_at: number;
}
const toHandoff = (r: Row): Handoff => ({
  id: r.id, projectId: r.project_id, kind: r.kind as Handoff['kind'], fromPart: r.from_part, fromPane: r.from_pane, toPart: r.to_part, toPane: r.to_pane,
  title: r.title, context: r.context, snippetIds: JSON.parse(r.snippet_ids) as string[], taskId: r.task_id, buildsOn: r.builds_on ?? null, by: r.by_whom,
  state: r.state as Handoff['state'], reason: r.reason, createdAt: Number(r.created_at), updatedAt: Number(r.updated_at),
});

/** Words that come from an agent or a file: only CIC's own lines may start the way CIC's lines do. */
const said = quoted;
/** `by` of what CIC says itself. */
const CIC = 'cic';

/** Finished handoffs a project keeps beyond its last day, and the age past which even those go. */
export const KEEP_HANDOFFS = 300;
const KEEP_DAYS = 90;
const DAY = 24 * 60 * 60_000;

/**
 * Forget old, finished handoffs: those past the newest `keep` of a project, and all past 90 days. Never what is still
 * under way, the last day (the hourly limits count it), or a job whose task is still open: its result goes back to
 * whoever handed it over, and that is where CIC finds out who did.
 */
export function pruneHandoffs(db: Db, projectId: string, now = Date.now(), keep = KEEP_HANDOFFS): number {
  const r = db
    .prepare(
      `DELETE FROM handoffs WHERE project_id = ? AND state IN ('delivered', 'cancelled', 'failed') AND created_at < ?
         AND (created_at < ? OR id NOT IN (SELECT id FROM handoffs WHERE project_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?))
         AND NOT (kind = 'work' AND task_id IN (SELECT id FROM tasks WHERE project_id = ? AND status NOT IN ('shipped', 'cancelled')))`,
    )
    .run(projectId, now - DAY, now - KEEP_DAYS * DAY, projectId, keep, projectId);
  return Number(r.changes);
}

export interface HandoffDeps {
  db: Db;
  hub: Hub;
  projects: ProjectRegistry;
  agents: AgentStore;
  panes: PaneManager;
  parts: PartsService;
  activity: ActivityTracker;
  summaries: (projectId: string, ids: string[]) => SnippetSummary[];
  /** Someone is typing in this pane, or has it on screen. */
  inUse: (paneId: string) => boolean;
  /** Runs `fn` once nobody is typing in the pane. */
  whenFree: (paneId: string, fn: () => void) => 'now' | 'queued';
  /** Where a part stands, in lines for an agent that just woke there. `without`: the task it is being given. */
  brief: (project: Project, part: string, without: string | null, most: number) => Promise<string>;
  /** The review that asks for changes to a task, if that was the last word on it. */
  objection: (task: Task) => Report | null;
  log: { warn(obj: unknown, msg?: string): void };
}

export interface SendRequest {
  projectId: string;
  kind: Exclude<Handoff['kind'], 'result'>;
  /** null: a person, rather than another part. */
  fromPart: string | null;
  fromPane?: string | null;
  toPart: string;
  title: string;
  context: string;
  snippetIds?: string[];
  by: string;
  /** Have the sending agent write down what it knows first. */
  ask?: boolean;
  /** A task already on the board. */
  taskId?: string;
  /** A task ("T-5") whose changes the receiver needs although they aren't merged. */
  startFrom?: string;
}

/**
 * Moves context between the agents of a project's parts. A handoff waits until the receiver is there:
 * a sleeping agent is woken, unless too many are awake already or it is in the middle of another task.
 */
export class Handoffs {
  /** One project's queue is worked through one step at a time. */
  private readonly chains = new Map<string, Promise<void>>();
  private readonly starting = new Map<string, Promise<Pane>>();
  private closed = false;
  /** Projects where something waits for room, or for a busy agent. */
  private readonly held = new Set<string>();
  private readonly again: NodeJS.Timeout;

  constructor(private readonly d: HandoffDeps) {
    this.again = setInterval(() => {
      for (const id of [...this.held]) {
        this.held.delete(id);
        void this.pump(id);
      }
    }, LOOK_AGAIN_MS);
    this.again.unref();
  }

  /** What was under way when CIC stopped. Only once it is certain that no other CIC is handing these over. */
  afterRestart(): void {
    const { db } = this.d;
    // Its agent never saw this work, so it is nobody's: otherwise it could not be sent again.
    db.prepare("UPDATE tasks SET status = 'queued', pane_id = NULL WHERE status = 'working' AND id IN (SELECT task_id FROM handoffs WHERE state = 'sending')").run();
    // Waking agents by itself after a restart would surprise people: they can send it again.
    db.prepare("UPDATE handoffs SET state = 'failed', reason = 'CIC was restarted before this arrived.' WHERE state IN ('writing', 'queued', 'sending') AND kind != 'result'").run();
    db.prepare("UPDATE handoffs SET state = 'queued', reason = 'asleep' WHERE state = 'sending' AND kind = 'result'").run();
    for (const { id } of db.prepare('SELECT id FROM projects').all() as { id: string }[]) pruneHandoffs(db, id);
  }

  private inserted = 0;

  /**
   * Its agents are being stopped (trust withdrawn): what is on its way now arrives nowhere. Say so at once, rather than
   * once the agent it was waking for fails to start, which can take a while.
   */
  stopping(projectId: string): void {
    this.era.set(projectId, (this.era.get(projectId) ?? 0) + 1);
    // Who wakes one of them from now on starts it anew, rather than wait for one that was asked for before.
    for (const key of [...this.starting.keys()]) if (key.startsWith(`${projectId}\n`)) this.starting.delete(key);
    const sending = (this.d.db.prepare("SELECT * FROM handoffs WHERE project_id = ? AND state = 'sending'").all(projectId) as unknown as Row[]).map(toHandoff);
    for (const h of sending) {
      if (h.kind === 'result') {
        this.set(h.id, { state: 'queued', reason: 'asleep' });
        continue;
      }
      // Its agent never saw this work, so it is nobody's: otherwise it could not be sent again.
      const task = h.taskId ? this.d.agents.task(h.taskId) : null;
      if (task?.status === 'working') this.taskChanged(this.d.agents.updateTask(task.id, { status: 'queued', paneId: null }));
      this.set(h.id, { state: 'failed', reason: 'The agents here were stopped before this arrived. Send it again.' });
    }
  }

  close(): void {
    this.closed = true;
    clearInterval(this.again);
  }

  // ---------------------------------------------------------------- records

  list(projectId: string, limit = 60): Handoff[] {
    return (this.d.db.prepare('SELECT * FROM handoffs WHERE project_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?').all(projectId, limit) as unknown as Row[]).map(toHandoff).reverse();
  }

  /** The text giving this task to that agent is still on its way: the agent has not seen the task yet. */
  sending(taskId: string, paneId: string): boolean {
    return !!this.d.db.prepare("SELECT 1 FROM handoffs WHERE task_id = ? AND to_pane = ? AND kind = 'work' AND state = 'sending'").get(taskId, paneId);
  }

  private find(id: string): Handoff | null {
    const r = this.d.db.prepare('SELECT * FROM handoffs WHERE id = ?').get(id) as Row | undefined;
    return r ? toHandoff(r) : null;
  }

  require(id: string, projectId?: string): Handoff {
    const h = this.find(id);
    if (!h || (projectId && h.projectId !== projectId)) throw new RpcError('not_found', `Unknown handoff: ${id}`);
    return h;
  }

  private insert(h: Omit<Handoff, 'createdAt' | 'updatedAt' | 'toPane' | 'reason' | 'buildsOn'> & { toPane?: string | null; buildsOn?: string | null }, hops: number, start: string | null = null): Handoff {
    const now = Date.now();
    this.d.db
      .prepare(
        `INSERT INTO handoffs (id, project_id, kind, from_part, from_pane, to_part, to_pane, title, context, snippet_ids, task_id, by_whom, state, reason, hops, created_at, updated_at, builds_on, start_commit)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?)`,
      )
      .run(h.id, h.projectId, h.kind, h.fromPart, h.fromPane, h.toPart, h.toPane ?? null, h.title, h.context, JSON.stringify(h.snippetIds), h.taskId, h.by, h.state, hops, now, now, h.buildsOn ?? null, start);
    const saved = this.require(h.id);
    this.d.hub.broadcast(Topics.handoff, saved);
    if (++this.inserted % 25 === 0) pruneHandoffs(this.d.db, h.projectId);
    return saved;
  }

  private set(id: string, patch: Partial<Pick<Handoff, 'state' | 'reason' | 'context' | 'toPane'>>): Handoff {
    const before = this.require(id);
    const h = { ...before, ...patch };
    if (JSON.stringify(h) === JSON.stringify(before)) return before;
    h.updatedAt = Date.now();
    this.d.db.prepare('UPDATE handoffs SET state = ?, reason = ?, context = ?, to_pane = ?, updated_at = ? WHERE id = ?').run(h.state, h.reason, h.context, h.toPane, h.updatedAt, id);
    this.d.hub.broadcast(Topics.handoff, h);
    return h;
  }

  private project(id: string): Project {
    const p = this.d.projects.get(id);
    if (!p) throw new RpcError('not_found', `Unknown project: ${id}`);
    return p;
  }

  private taskChanged(t: Task): Task {
    this.d.hub.broadcast(Topics.taskChanged, t);
    return t;
  }

  // ---------------------------------------------------------------- the agents of parts

  private workers(projectId: string): Pane[] {
    return this.d.panes.livePanes().filter((p) => p.projectId === projectId && p.role === 'worker' && p.agent !== 'shell');
  }

  /** Running, and not on the way to sleep: those hear nothing any more. */
  private awake(projectId: string): Pane[] {
    return this.workers(projectId).filter((p) => !this.d.panes.isStopping(p.id));
  }

  /** The running agent that looks after exactly this part. */
  agentOf(projectId: string, part: string): Pane | null {
    return this.awake(projectId).filter((p) => p.part === part).at(-1) ?? null;
  }

  /** The agent every part of this project uses. */
  mainAgent(project: Project): string {
    const usable = listProfiles().filter((p) => p.command && p.id !== 'shell');
    const chosen = usable.find((p) => p.id === project.agent) ?? usable.find((p) => p.cicTools) ?? usable[0];
    if (!chosen) throw new RpcError('not_found', 'No agent is installed on this computer. Install Claude Code or Codex, then try again.');
    return chosen.id;
  }

  /** Get a part's agent running: the one that is, the one that stopped (with its conversation), or a new one. */
  wake(project: Project, part: string, by: string | null, size: { cols?: number | undefined; rows?: number | undefined } = {}): Promise<Pane> {
    const running = this.agentOf(project.id, part);
    if (running) return Promise.resolve(running);
    const key = `${project.id}\n${part}`;
    let p = this.starting.get(key);
    if (!p) {
      const era = this.era.get(project.id) ?? 0;
      const started: Promise<Pane> = this.start(project, part, by, { ...(size.cols ? { cols: size.cols } : {}), ...(size.rows ? { rows: size.rows } : {}) })
        .then((pane) => {
          // The project's agents were stopped while this one was starting, and perhaps trusted again since: it was asked for before.
          if ((this.era.get(project.id) ?? 0) === era) return pane;
          this.d.panes.close(pane.id);
          throw new RpcError('forbidden', 'The agents in this project were stopped while this one was starting.');
        })
        .finally(() => {
          if (this.starting.get(key) === started) this.starting.delete(key);
        });
      p = started;
      this.starting.set(key, p);
    }
    return p;
  }

  /** Counts how often a project's agents were stopped: an agent that was starting meanwhile mustn't stay. */
  private readonly era = new Map<string, number>();

  private async start(project: Project, part: string, by: string | null, size: { cols?: number; rows?: number }): Promise<Pane> {
    if (!project.trusted) throw new RpcError('forbidden', 'Trust this project before starting agents in it.');
    const tree = await this.d.parts.tree(project);
    if (tree.nearest(part) !== part) throw new RpcError('not_found', 'That part of the project no longer exists. It was moved, renamed or deleted.');
    const agent = this.mainAgent(project);
    // It is just going to sleep: let it, then continue where it stopped.
    for (const p of this.workers(project.id)) if (p.part === part) await this.d.panes.stopped(p.id);
    const earlier = this.d.agents.listPanes(project.id).filter((x) => x.part === part && x.role === 'worker' && x.agent === agent && x.status === 'exited').at(-1);
    if (earlier) {
      try {
        // Nothing was ever said to it: there is no conversation to continue.
        return await this.d.panes.resume(project, earlier.id, { ...size, fresh: !earlier.spoken });
      } catch (err) {
        this.d.log.warn({ err, pane: earlier.id }, "could not continue the part's last agent; starting a new one");
      }
    }
    return this.d.panes.create(project, { agent, part, title: tree.level(part).part.label, startedBy: by, ...size });
  }

  // ---------------------------------------------------------------- sending

  async send(req: SendRequest): Promise<Handoff> {
    const project = this.project(req.projectId);
    if (!project.trusted) throw new RpcError('forbidden', 'Trust this project before giving agents work in it.');
    const tree = await this.d.parts.tree(project);
    if (tree.nearest(req.toPart) !== req.toPart) throw new RpcError('not_found', 'That part of the project no longer exists. It was moved, renamed or deleted.');
    if (req.fromPart !== null && req.fromPart === req.toPart) throw new RpcError('invalid_params', 'A part cannot hand something to itself.');
    const byAgent = !req.by.startsWith('user:');
    const hops = byAgent ? this.hopsOf(req.by) + 1 : 0;
    if (byAgent) this.limit(project.id, hops);

    const source = req.fromPane ? this.d.agents.pane(req.fromPane) : req.fromPart === null ? null : this.agentOf(project.id, req.fromPart);
    const writer = req.ask && source && this.d.panes.isLive(source.id) && resolveProfile(source.agent)?.def.cicTools ? source : null;
    const snippetIds = req.snippetIds ?? [];
    // As it is now: by the time the receiver is there, its author may be in the middle of the next change.
    const start = req.startFrom && req.kind === 'work' ? await this.codeOf(project, req.startFrom) : null;
    const given = req.taskId ? this.d.agents.requireTask(req.taskId, project.id) : null;
    if (given && given.status !== 'queued') throw new RpcError('conflict', `T-${given.number} is no longer waiting for an agent.`);
    const task = given ?? (req.kind === 'work' ? this.taskChanged(this.d.agents.createTask({ projectId: project.id, title: req.title, body: req.context, snippetIds, createdBy: req.by })) : null);
    const h = this.insert(
      {
        id: crypto.randomUUID(), projectId: project.id, kind: req.kind, fromPart: req.fromPart, fromPane: source?.id ?? null, toPart: req.toPart,
        title: req.title, context: req.context, snippetIds, taskId: task?.id ?? null, by: req.by, state: writer ? 'writing' : 'queued',
        buildsOn: start?.task.id ?? null,
      },
      hops,
      start?.commit,
    );
    if (!writer) {
      void this.pump(project.id);
      return h;
    }
    const to = req.toPart === '' ? 'the Origin' : this.nameOf(req.toPart);
    const ask =
      `[CIC] A person is handing ${req.kind === 'work' ? `this work to the agent of ${to}: "${req.title}".` : `what you know to the agent of ${to}.`}` +
      `${req.context ? `\nThey added: ${req.context}` : ''}` +
      `\nWrite down what that agent needs to know from you: what you found out, decisions and why, the files that matter, what to watch out for. It has not seen your conversation. ` +
      `Send it with cic_handoff: handoffId "${h.id}", to "${req.toPart}", and your text as context. Then carry on with what you were doing.`;
    void this.d.panes.deliver(writer.id, ask).then((sent) => {
      if (!sent && !this.closed && this.find(h.id)?.state === 'writing') void this.now(h.id).catch(() => undefined);
    });
    return h;
  }

  /**
   * How many times what this agent is busy with was already handed on: the last thing it was given, whether or
   * not it said that work is done, and its task. A person telling it something in its terminal starts anew.
   */
  private hopsOf(paneId: string): number {
    const told = this.d.panes.lastTold(paneId);
    const r = this.d.db
      .prepare(
        `SELECT MAX(hops) AS hops FROM (
           SELECT * FROM (SELECT hops FROM handoffs WHERE to_pane = ? AND state IN ('sending', 'delivered') AND updated_at > ? ORDER BY updated_at DESC, rowid DESC LIMIT 1)
           UNION ALL SELECT hops FROM handoffs WHERE to_pane = ? AND task_id = ? AND updated_at > ?)`,
      )
      .get(paneId, told, paneId, this.d.agents.activeTask(paneId)?.id ?? null, told) as { hops: number | null };
    return Number(r.hops ?? 0);
  }

  private limit(projectId: string, hops: number): void {
    if (hops > MAX_HOPS) throw new RpcError('forbidden', `This work has already been handed on ${MAX_HOPS} times. Finish it yourself, or ask the person in your terminal.`);
    const r = this.d.db
      .prepare("SELECT COUNT(*) AS n FROM handoffs WHERE project_id = ? AND by_whom NOT LIKE 'user:%' AND kind != 'result' AND created_at > ?")
      .get(projectId, Date.now() - 3600_000) as { n: number };
    if (Number(r.n) >= MAX_PER_HOUR) throw new RpcError('forbidden', `Agents have handed over ${MAX_PER_HOUR} times in the last hour, which is the limit. Ask the person in your terminal how to go on.`);
  }

  /** The sending agent wrote down what it knows. */
  wrote(id: string, paneId: string, projectId: string, context: string): Handoff {
    const h = this.require(id, projectId);
    if (h.fromPane !== paneId) throw new RpcError('forbidden', 'That handoff is not yours.');
    if (h.state !== 'writing') throw new RpcError('conflict', 'That handoff was already sent or cancelled.');
    const said = h.context ? `${h.context}\n\n${context}` : context;
    const next = this.set(id, { context: said, state: 'queued' });
    if (h.taskId) this.taskChanged(this.d.agents.updateTask(h.taskId, { body: said }));
    void this.pump(projectId);
    return next;
  }

  /** Don't wait any longer. */
  async now(id: string): Promise<Handoff> {
    const h = this.require(id);
    if (h.state !== 'writing' && h.state !== 'queued' && h.state !== 'failed') throw new RpcError('conflict', 'That handoff is already on its way.');
    if (!this.project(h.projectId).trusted) throw new RpcError('forbidden', 'Trust this project before giving agents work in it.');
    this.set(id, { state: 'queued', reason: null });
    await this.pump(h.projectId, id);
    return this.require(id);
  }

  cancel(id: string): Handoff {
    const h = this.require(id);
    if (h.state === 'delivered' || h.state === 'cancelled') throw new RpcError('conflict', `That handoff was already ${h.state}.`);
    // Text already on its way into a terminal can't be called back.
    if (h.state === 'sending' && h.toPane && h.reason !== 'typing') throw new RpcError('conflict', 'It is already being given to the agent. Tell the agent itself to stop.');
    const task = h.taskId ? this.d.agents.task(h.taskId) : null;
    if (task?.status === 'queued' || (h.reason === 'typing' && task?.status === 'working' && task.paneId === h.toPane)) this.taskChanged(this.d.agents.updateTask(task.id, { status: 'cancelled' }));
    const next = this.set(id, { state: 'cancelled', reason: null });
    void this.pump(h.projectId);
    return next;
  }

  // ---------------------------------------------------------------- building on work that isn't merged

  /** A task ("T-5" or its id) and its code as it is now. When that is all in the main checkout, `merged` is true and the code is the main checkout's. */
  private async codeOf(project: Project, ref: string): Promise<{ task: Task; commit: string; merged: boolean }> {
    const number = /^T?-?(\d+)$/i.exec(ref.trim())?.[1];
    const task = this.d.agents.listTasks(project.id).find((t) => (number ? t.number === Number(number) : t.id === ref.trim()));
    if (!task) throw new RpcError('not_found', `There is no task "${ref}". cic_tasks lists them.`);
    const pane = task.paneId ? this.d.agents.pane(task.paneId) : null;
    if (task.status === 'cancelled' || !pane) throw new RpcError('invalid_params', `T-${task.number} ${pane ? 'was cancelled' : 'has no agent yet'}, so there is no code to start from.`);
    const { files, commits } = await unmergedWork(project.root, pane.cwd);
    if (files + commits === 0) return { task, commit: (await git(project.root, ['rev-parse', 'HEAD'])).stdout.trim(), merged: true };
    if (!pane.isolated) throw new RpcError('invalid_params', `T-${task.number} is worked on in the project folder itself, not in a copy.`);
    return { task, commit: await commitOfNow(pane.cwd, `T-${task.number} so far: ${task.title}`), merged: false };
  }

  /** Does this task's code start from work in that pane, directly or through others? Then neither could ship first. */
  private leansOn(task: Task, paneId: string): boolean {
    for (let t: Task | null = task, steps = 0; t && steps < 50; steps++) {
      if (t.paneId === paneId) return true;
      const before: string | null = (t.paneId && this.d.agents.pane(t.paneId)?.buildsOn) || null;
      t = before ? this.d.agents.task(before) : null;
    }
    return false;
  }

  /** An agent needs what another one changed: bring it into its copy, under its own changes. */
  async buildOn(paneId: string, ref: string): Promise<{ number: number; title: string; merged: boolean; clash: string[] }> {
    const pane = this.d.agents.requirePane(paneId);
    const project = this.project(pane.projectId);
    const { task, commit, merged } = await this.codeOf(project, ref);
    if (!merged && this.leansOn(task, paneId)) throw new RpcError('conflict', task.paneId === paneId ? `T-${task.number} is your own work: it is in your copy already.` : `T-${task.number} builds on your work, so yours can't build on it. Put what both need into one of the two.`);
    const before = pane.buildsOn && pane.buildsOn !== task.id ? this.d.agents.task(pane.buildsOn) : null;
    if (before && before.status !== 'shipped' && (await git(pane.cwd, ['merge-base', '--is-ancestor', pane.baseRef!, commit])).code !== 0) {
      throw new RpcError('conflict', `Your copy already builds on T-${before.number}, which is not merged yet, and it can only build on one. Read T-${task.number} with cic_diff, or ask for it to be done on top of T-${before.number}.`);
    }
    return { number: task.number, title: task.title, merged, clash: await this.d.panes.buildOn(project, paneId, commit, merged ? null : task.id) };
  }

  // ---------------------------------------------------------------- delivering

  /** Something changed that a waiting handoff may have been waiting for. */
  pump(projectId: string, force?: string): Promise<void> {
    const next = (this.chains.get(projectId) ?? Promise.resolve())
      .then(() => this.step(projectId, force))
      .catch((err) => {
        if (!this.closed) this.d.log.warn({ err }, 'handing over failed');
      });
    this.chains.set(projectId, next);
    return next;
  }

  private async step(projectId: string, force?: string): Promise<void> {
    if (this.closed || !this.d.projects.get(projectId)?.trusted) return;
    const waiting = (this.d.db.prepare("SELECT * FROM handoffs WHERE project_id = ? AND state = 'queued' ORDER BY created_at, rowid").all(projectId) as unknown as Row[]).map(toHandoff);
    for (const h of waiting) {
      const project = this.d.projects.get(projectId);
      if (this.closed || !project) return;
      if (this.find(h.id)?.state !== 'queued') continue;
      await this.deliver(project, h, h.id === force);
    }
  }

  private async deliver(project: Project, h: Handoff, forced: boolean): Promise<void> {
    const news = h.kind === 'result';
    let standing = '';
    let to = (news && h.toPane ? this.awake(project.id).find((p) => p.id === h.toPane) : null) ?? this.agentOf(project.id, h.toPart);
    if (to && h.kind === 'work' && !forced && !h.by.startsWith('user:') && this.d.agents.activeTask(to.id)) {
      // It would mix two jobs. A person telling it something is different: they can see it is busy.
      this.set(h.id, { reason: 'busy' });
      this.held.add(project.id);
      return;
    }
    if (!to) {
      // A result is news, not a reason to start an agent.
      if (news) {
        this.set(h.id, { reason: 'asleep' });
        return;
      }
      if (!forced && this.awake(project.id).length >= project.maxAwake && !this.makeRoom(project.id)) {
        this.set(h.id, { reason: 'limit' });
        this.held.add(project.id);
        return;
      }
      this.set(h.id, { state: 'sending', reason: null });
      // Before it is awake: afterwards its own open ends would look as if they were in hand.
      standing = await this.standing(project.id, h.toPart, h.taskId);
      try {
        to = await this.wake(project, h.toPart, h.by.startsWith('user:') ? h.by.slice(5) : null);
      } catch (err) {
        if (!this.closed && this.find(h.id)?.state === 'sending') this.set(h.id, { state: 'failed', reason: err instanceof Error ? err.message : String(err) });
        return;
      }
      if (this.closed || this.find(h.id)?.state !== 'sending') return; // cancelled meanwhile
    }
    await this.give(this.require(h.id), to, standing);
  }

  private async give(h: Handoff, to: Pane, standing: string): Promise<void> {
    if (h.taskId) {
      const t = this.d.agents.task(h.taskId);
      if (!t || t.status !== 'queued') {
        // Cancelled, or given to someone else on the board.
        this.set(h.id, { state: 'cancelled', reason: null });
        return;
      }
      this.taskChanged(this.d.agents.updateTask(h.taskId, { paneId: to.id, status: 'working' }));
      // What it meant to do for the last task is not what it does now: the line under its terminal said both.
      if (this.d.agents.pane(to.id)?.intent) this.d.hub.broadcast(Topics.paneChanged, this.d.agents.setPaneIntent(to.id, null));
    }
    this.set(h.id, { state: 'sending', reason: null, toPane: to.id });
    const another = this.d.agents.listTasks(h.projectId).some((t) => t.paneId === to.id && t.id !== h.taskId && t.status === 'working');
    const current = h.kind === 'work' && !another && (await this.d.panes.catchUp(this.project(h.projectId), to.id));
    const start = h.buildsOn ? await this.startFrom(h, to, another) : null;
    const text = await this.letter(h, to, standing, start ?? (current && to.spoken ? 'Your copy of the code was brought up to the latest version, which includes what you finished before. Files may differ from what you read earlier.' : null));
    /** Nobody cancelled the task or gave it to someone else while this waited. */
    const wanted = () => {
      const t = h.taskId ? this.d.agents.task(h.taskId) : null;
      return !h.taskId || (t?.paneId === to.id && t.status === 'working');
    };
    const send = () => {
      if (this.closed || this.find(h.id)?.state !== 'sending') return; // cancelled while someone was typing
      this.set(h.id, { reason: null });
      void this.d.panes.deliver(to.id, text, wanted).then((sent) => {
        if (this.closed || !this.find(h.id)) return;
        if (sent) this.set(h.id, { state: 'delivered', reason: null });
        // It stopped before it saw any of this.
        else if (h.kind === 'result') this.set(h.id, { state: 'queued', reason: 'asleep' });
        else if (!wanted()) this.set(h.id, { state: 'cancelled', reason: null });
        else {
          if (h.taskId) this.taskChanged(this.d.agents.updateTask(h.taskId, { status: 'queued', paneId: null }));
          // It had no earlier conversation after all: start it clean and try once more.
          if (to.spoken && this.d.agents.pane(to.id)?.spoken === false) {
            this.set(h.id, { state: 'queued', reason: null });
            void this.pump(h.projectId);
          } else this.set(h.id, { state: 'failed', reason: 'The agent stopped before it got this.' });
        }
      });
    };
    // Held back by a person, who may not know, and for as long as they like: say so.
    if (this.d.whenFree(to.id, send) === 'queued') this.set(h.id, { reason: 'typing' });
  }

  /** Put the receiver's copy on the code its work needs. Returns what it has to know about that. */
  private async startFrom(h: Handoff, to: Pane, busy: boolean): Promise<string> {
    const task = this.d.agents.requireTask(h.buildsOn!);
    const { start_commit: commit } = this.d.db.prepare('SELECT start_commit FROM handoffs WHERE id = ?').get(h.id) as { start_commit: string };
    const name = `T-${task.number} "${task.title}"`;
    const project = this.project(h.projectId);
    let put = task.paneId === to.id;
    try {
      const { merged } = await this.codeOf(project, task.id);
      // Merged meanwhile: it came with the latest version.
      if (merged && (await this.d.panes.catchUp(project, to.id))) return `This builds on ${name}, which is merged: your copy of the code has it.`;
      put ||= !busy && !this.leansOn(task, to.id) && !(await this.d.panes.buildOn(project, to.id, commit, task.id, true)).length;
    } catch (err) {
      this.d.log.warn({ err, pane: to.id }, 'could not start from unmerged work');
    }
    return put
      ? `This builds on ${name}, which is not merged yet. Your copy of the code already has those changes as they were when this was handed over. Build on them, but leave them to their agent: your change is only what you add, and CIC ships T-${task.number} first. If they change, cic_build_on brings you the new version.`
      : `This builds on ${name}, which is not merged yet, and your copy could not be moved there because of other work in it. Read those changes with cic_diff, taskId ${task.id}.`;
  }

  /** Put an agent with nothing to do to sleep. It keeps its folder and its conversation. */
  private makeRoom(projectId: string): boolean {
    const idle = this.awake(projectId).find((p) => {
      if (p.part === '' || !p.spoken || this.d.inUse(p.id) || !resolveProfile(p.agent)?.def.resume) return false;
      if (this.d.agents.activeTask(p.id) || this.d.panes.stateOf(p.id) !== 'ready') return false;
      if (Date.now() - this.d.panes.lastTyped(p.id) < LEFT_ALONE_MS) return false;
      return !this.d.db.prepare("SELECT 1 AS x FROM handoffs WHERE state IN ('sending', 'writing') AND (to_pane = ? OR from_pane = ?)").get(p.id, p.id);
    });
    if (!idle) return false;
    this.d.panes.close(idle.id);
    return true;
  }

  // ---------------------------------------------------------------- words

  private nameOf(part: string | null): string {
    if (part === null) return 'the person you work for';
    return part === '' ? 'the Origin' : part.replace(/#[0-9a-f]{16}$/, '').replace(/\/\/.*$/, '') || 'the loose files at the top';
  }

  /** What the receiver reads. `standing`: where its part stands, when it just woke. `copy`: what happened to its copy of the code. */
  private async letter(h: Handoff, to: Pane, standing: string, copy: string | null): Promise<string> {
    const tools = resolveProfile(to.agent)?.def.cicTools ?? false;
    const task = h.taskId ? this.d.agents.task(h.taskId) : null;
    const from = this.nameOf(h.fromPart);
    const out: string[] = [];
    const title = said(h.title.replace(/\s+/g, ' '));
    if (h.kind === 'work') out.push(`[CIC task T-${task?.number}${h.fromPart === null ? '' : `, handed over by ${from}`}] ${title}`);
    else if (h.kind === 'context') out.push(`[CIC] Shared with you by ${from}${title ? `: ${title}` : ''}. There is nothing to do yet; keep it in mind.`);
    else if (h.by === CIC) out.push(`[CIC] ${title}`);
    else out.push(`[CIC] Back from ${from}: ${title}`);
    if (h.context) out.push(said(h.context));
    const facts = h.kind === 'result' ? null : await this.facts(h);
    if (facts) out.push(said(facts));
    if (copy) out.push(said(copy));
    out.push(standing);
    const about = partSnippet(h.toPart);
    const snippets = h.kind === 'result' ? [] : [...new Set([...h.snippetIds, ...(about ? [about] : [])])];
    if (snippets.length) {
      out.push(`Snippets this is about:\n${this.d.summaries(h.projectId, snippets).map((s) => `- ${s.qualifiedName.replace(/^#(block|section):/, '')} (${s.file}:${s.startLine + 1}-${s.endLine + 1}) id=${s.id}`).join('\n')}`);
    }
    if (h.kind === 'work') {
      // Claude is told at start what it looks after; the others read it here.
      if (to.agent !== 'claude') out.push(duty(to.part));
      // What the work says outweighs what an agent was told at start: the Origin did every job itself while this said "call cic_intent before editing".
      if (tools && to.part === '') {
        out.push(
          `As the Origin: if this changes more than one or two files, don't edit them yourself. Find the parts with cic_parts, settle what the pieces share, and hand each piece to its part with cic_handoff (startFrom for changes one needs from another). ` +
            `Call cic_task_complete with task id ${h.taskId} when the whole job is done: your own changes, if any, and a summary of what came back.`,
        );
      } else if (tools) {
        out.push(
          `Use the cic tools for context (cic_snippet, cic_neighbors, cic_impact). Call cic_intent before editing, cic_claim for snippets you change, ` +
            `and cic_task_complete with task id ${h.taskId} when done.${h.fromPart === null ? '' : ` Your summary goes back to ${from}.`}`,
        );
      }
    }
    return out.filter(Boolean).join('\n\n');
  }

  /** Nice to know, so never a reason not to deliver. */
  private standing(projectId: string, part: string, without: string | null): Promise<string> {
    return this.d.brief(this.project(projectId), part, without, BRIEF_MOST).then(said).catch((err) => {
      this.d.log.warn({ err, part }, 'could not sum up a part');
      return '';
    });
  }

  /** Have the agent that stopped in the middle of a task take it up again, knowing where it stands. */
  async pickUp(taskId: string): Promise<Pane> {
    const task = this.d.agents.requireTask(taskId);
    const project = this.project(task.projectId);
    let pane = task.paneId ? this.d.agents.pane(task.paneId) : null;
    if (!pane || task.status !== 'working') throw new RpcError('conflict', `T-${task.number} has no agent that stopped in the middle of it.`);
    const objection = this.d.objection(task);
    const standing = await this.standing(project.id, pane.part, task.id);
    if (!this.d.panes.isLive(pane.id)) pane = await this.d.panes.resume(project, pane.id, { fresh: !pane.spoken });
    const { id } = pane;
    const text = [
      `[CIC task T-${task.number}] Carry on with this: ${said(task.title)}`,
      said(task.body),
      objection ? reviewFeedbackPrompt(task, objection.verdict, said(objection.summary), objection.findings.map((f) => ({ ...f, message: said(f.message) }))) : `You stopped before it was done.${task.intent ? ` The last thing you said you were doing: ${said(task.intent)}` : ''} Look at what is already changed in your folder, then finish it and call cic_task_complete with task id ${task.id}.`,
      standing,
    ].filter(Boolean).join('\n\n');
    this.d.whenFree(id, () => void this.d.panes.deliver(id, text));
    return pane;
  }

  /** What CIC itself has on record about the sender's work, so nothing depends on the agent remembering to say it. */
  private async facts(h: Handoff): Promise<string | null> {
    const pane = h.fromPane ? this.d.agents.pane(h.fromPane) : null;
    if (!pane) return null;
    const task = this.d.agents.listTasks(h.projectId).filter((t) => t.paneId === pane.id && t.id !== h.taskId && t.status !== 'cancelled').at(-1);
    let changed = this.d.activity.activity(h.projectId).find((a) => a.paneId === pane.id)?.changedFiles ?? [];
    // The receiver starts from them: the letter says so.
    if (h.buildsOn && this.d.agents.task(h.buildsOn)?.paneId === pane.id) changed = [];
    if (changed.length && pane.isolated) {
      const { files, commits } = await unmergedWork(this.project(h.projectId).root, pane.cwd);
      if (files + commits === 0) changed = [];
    }
    const lines: string[] = [];
    if (task) lines.push(`- It ${task.status === 'working' ? 'is working' : 'worked'} on T-${task.number} "${task.title}"${task.summary ?? task.intent ? `: ${task.summary ?? task.intent}` : '.'}`);
    if (changed.length) {
      const names = `${changed.slice(0, 12).join(', ')}${changed.length > 12 ? ` and ${changed.length - 12} more` : ''}`;
      lines.push(`- Files it changed that are not merged yet${pane.branch ? ` (branch ${pane.branch})` : ''}: ${names}. You don't have these changes.${task ? ` Read them with cic_diff, taskId ${task.id}.` : ''}`);
    }
    return lines.length ? `From CIC's records about ${this.nameOf(h.fromPart)}:\n${lines.join('\n')}` : null;
  }

  // ---------------------------------------------------------------- what happens elsewhere

  /** Work that was handed over is done: tell whoever handed it over. */
  onTaskComplete(task: Task, again = false): void {
    const r = this.d.db.prepare("SELECT * FROM handoffs WHERE task_id = ? AND kind = 'work' AND from_part IS NOT NULL ORDER BY created_at DESC LIMIT 1").get(task.id) as Row | undefined;
    const worker = task.paneId ? this.d.agents.pane(task.paneId) : null;
    // Saying it twice is no news.
    if (!again && r?.from_pane && worker) {
      // The agent that handed it over was deleted since: whoever looks after its part next gets it, and the sender hears so.
      const gone = !this.d.agents.pane(r.from_pane);
      const branch = worker.branch
        ? `The changes are in that agent's own copy, not merged: nobody else has them yet. CIC checks them next, and then they can ship. Read them with cic_diff, taskId ${task.id}. To work on top of them, bring them into your copy with cic_build_on, or hand work over with startFrom "T-${task.number}".`
        : '';
      this.insert(
        {
          id: crypto.randomUUID(), projectId: r.project_id, kind: 'result', fromPart: r.to_part, fromPane: worker.id, toPart: r.from_part!, toPane: gone ? null : r.from_pane,
          title: `T-${task.number} "${task.title}" is done`, context: [task.summary ?? '', branch].filter(Boolean).join('\n\n'), snippetIds: [], taskId: null, by: worker.id, state: 'queued',
        },
        // Back with whoever handed it over, and as far along as they were.
        Math.max(0, Number(r.hops) - 1),
      );
      if (gone) this.tellSender(worker, r.from_part!, `T-${task.number} "${task.title}"`);
    }
    void this.tellThoseOnTop(task).catch((err) => this.d.log.warn({ err }, 'could not tell who builds on this work'));
    void this.pump(task.projectId);
  }

  /**
   * What `sender` sent can't reach the agent it was for: that one was deleted. It waits for the next agent of `part`,
   * which may never come, so the sender should know.
   */
  private tellSender(sender: Pane, part: string, what: string): void {
    const name = this.nameOf(part);
    this.insert(
      {
        id: crypto.randomUUID(), projectId: sender.projectId, kind: 'result', fromPart: null, fromPane: null, toPart: sender.part, toPane: sender.id,
        title: `Your result for ${what} did not reach ${name}`,
        context: `The agent of ${name} that handed you this was deleted. CIC keeps your result for the next agent of ${name}. If it matters now, say so in your terminal, where a person reads it.`,
        snippetIds: [], taskId: null, by: CIC, state: 'queued',
      },
      0,
    );
  }

  /** An agent is about to be deleted: what was on its way to it goes to the next agent of its part, and its senders hear so. */
  paneDeleted(pane: Pane): void {
    const waiting = (this.d.db.prepare("SELECT * FROM handoffs WHERE to_pane = ? AND kind = 'result' AND state = 'queued'").all(pane.id) as unknown as Row[]).map(toHandoff);
    for (const h of waiting) {
      this.set(h.id, { toPane: null });
      const sender = h.fromPane ? this.d.agents.pane(h.fromPane) : null;
      // A finished job's result is worth telling about; news that code changed goes to whoever looks after the part next.
      if (sender && sender.id !== pane.id && h.by !== CIC && h.title.endsWith(' is done')) this.tellSender(sender, pane.part, h.title.slice(0, -' is done'.length));
    }
  }

  /** Work that others started from changed after they did. */
  private async tellThoseOnTop(task: Task): Promise<void> {
    const own = task.paneId ? this.d.agents.pane(task.paneId) : null;
    const others = this.d.agents.listPanes(task.projectId).filter((p) => p.buildsOn === task.id && p.baseRef);
    if (!own || !others.length) return;
    const now = await commitOfNow(own.cwd, `T-${task.number} so far: ${task.title}`);
    for (const p of others) {
      if (this.closed || (await sameFiles(own.cwd, p.baseRef!, now))) continue;
      this.insert(
        {
          id: crypto.randomUUID(), projectId: task.projectId, kind: 'result', fromPart: own.part, fromPane: own.id, toPart: p.part, toPane: p.id,
          title: `T-${task.number} "${task.title}", which your work builds on, has changed`,
          context: `Bring the new version into your copy with cic_build_on, task "T-${task.number}", and see whether your work still fits.`, snippetIds: [], taskId: null, by: own.id, state: 'queued',
        },
        0,
      );
    }
    void this.pump(task.projectId);
  }
}
