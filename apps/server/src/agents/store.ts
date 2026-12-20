import crypto from 'node:crypto';
import type { AgentMessage, Pane, Task, TaskStatus } from '@cic/protocol';
import type { Db } from '../db.js';
import { RpcError } from '../errors.js';

interface PaneRow {
  id: string; project_id: string; agent: string; title: string; cwd: string; isolated: number;
  branch: string | null; base_ref: string | null; color: string; status: string; exit_code: number | null;
  intent: string | null; created_at: number; role: string; review_task_id: string | null; started_by: string | null;
  review_signature: string | null; session_id: string | null; launches: number; part: string; spoken: number; builds_on: string | null; stopped_at: number | null;
}
interface TaskRow {
  id: string; project_id: string; number: number; title: string; body: string; snippet_ids: string;
  pane_id: string | null; status: string; intent: string | null; summary: string | null;
  created_by: string; created_at: number; updated_at: number; pr_url: string | null; approved_by: string | null; approved_signature: string | null;
  worked_ms: number; working_since: number | null; cancel_reason: string | null;
}

const toPane = (r: PaneRow): Pane => ({
  id: r.id, projectId: r.project_id, agent: r.agent, title: r.title, cwd: r.cwd, isolated: r.isolated === 1,
  branch: r.branch, baseRef: r.base_ref, buildsOn: r.builds_on ?? null, color: r.color, status: r.status as Pane['status'],
  exitCode: r.exit_code === null ? null : Number(r.exit_code), createdAt: Number(r.created_at), intent: r.intent,
  role: (r.role ?? 'worker') as Pane['role'], reviewTaskId: r.review_task_id ?? null, startedBy: r.started_by ?? null,
  reviewSignature: r.review_signature ?? null, sessionId: r.session_id ?? null, launches: Number(r.launches ?? 1),
  part: r.part, spoken: r.spoken === 1, stoppedAt: r.stopped_at === null ? null : Number(r.stopped_at),
});
const toTask = (r: TaskRow): Task => ({
  id: r.id, number: Number(r.number), projectId: r.project_id, title: r.title, body: r.body,
  snippetIds: JSON.parse(r.snippet_ids) as string[], paneId: r.pane_id, status: r.status as TaskStatus,
  intent: r.intent, summary: r.summary, prUrl: r.pr_url ?? null, approvedBy: r.approved_by ?? null, approvedSignature: r.approved_signature ?? null,
  workedMs: Number(r.worked_ms), workingSince: r.working_since === null ? null : Number(r.working_since), cancelReason: r.cancel_reason ?? null, createdBy: r.created_by, createdAt: Number(r.created_at), updatedAt: Number(r.updated_at),
});

/** Distinct pane colours on a dark background. */
const PANE_COLORS = ['#ff9e64', '#7dcfff', '#c3e88d', '#ff79c6', '#ffd866', '#82aaff', '#f78c6c', '#89ddff'];

export class AgentStore {
  constructor(private readonly db: Db, private readonly now: () => number = Date.now) {}

  // ---------------------------------------------------------------- panes

  createPane(
    p: Omit<Pane, 'id' | 'color' | 'status' | 'exitCode' | 'createdAt' | 'intent' | 'role' | 'reviewTaskId' | 'startedBy' | 'reviewSignature' | 'sessionId' | 'launches' | 'part' | 'spoken' | 'buildsOn' | 'stoppedAt'> & {
      part?: string;
      id?: string;
      role?: Pane['role'];
      reviewTaskId?: string | null;
      startedBy?: string | null;
      reviewSignature?: string | null;
      sessionId?: string | null;
    },
  ): Pane {
    const used = this.listPanes(p.projectId).filter((x) => x.status === 'running').map((x) => x.color);
    const color = PANE_COLORS.find((c) => !used.includes(c)) ?? PANE_COLORS[this.listPanes(p.projectId).length % PANE_COLORS.length]!;
    const pane: Pane = {
      ...p, id: p.id ?? crypto.randomUUID(), buildsOn: null, color, status: 'running', exitCode: null, createdAt: this.now(), intent: null,
      role: p.role ?? 'worker', reviewTaskId: p.reviewTaskId ?? null, startedBy: p.startedBy ?? null,
      reviewSignature: p.reviewSignature ?? null, sessionId: p.sessionId ?? null, launches: 1, part: p.part ?? '', spoken: false, stoppedAt: null,
    };
    this.db
      .prepare(
        `INSERT INTO panes (id, project_id, agent, title, cwd, isolated, branch, base_ref, color, status, exit_code, intent, created_at, role, review_task_id, started_by, review_signature, session_id, part, spoken)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?, ?, ?, ?, ?, 0)`,
      )
      .run(pane.id, pane.projectId, pane.agent, pane.title, pane.cwd, pane.isolated ? 1 : 0, pane.branch, pane.baseRef, pane.color, pane.status, pane.createdAt, pane.role, pane.reviewTaskId, pane.startedBy, pane.reviewSignature, pane.sessionId, pane.part);
    return pane;
  }

  pane(id: string): Pane | null {
    const r = this.db.prepare('SELECT * FROM panes WHERE id = ?').get(id) as PaneRow | undefined;
    return r ? toPane(r) : null;
  }

  requirePane(id: string): Pane {
    const p = this.pane(id);
    if (!p) throw new RpcError('not_found', `Unknown pane: ${id}`);
    return p;
  }

  listPanes(projectId: string): Pane[] {
    return (this.db.prepare('SELECT * FROM panes WHERE project_id = ? ORDER BY created_at').all(projectId) as unknown as PaneRow[]).map(toPane);
  }

  setPaneStatus(id: string, status: Pane['status'], exitCode: number | null): Pane {
    this.stalled.delete(id);
    this.db.prepare('UPDATE panes SET status = ?, exit_code = ?, stopped_at = ? WHERE id = ?').run(status, exitCode, status === 'exited' ? this.now() : null, id);
    this.setClocks(id, status === 'running');
    return this.requirePane(id);
  }

  /** The pane's agent was started again. */
  setPaneRelaunched(id: string, sessionId: string | null, continued: boolean): Pane {
    this.stalled.delete(id);
    this.db.prepare("UPDATE panes SET status = 'running', exit_code = NULL, stopped_at = NULL, launches = launches + 1, session_id = ?, spoken = spoken AND ? WHERE id = ?").run(sessionId, continued ? 1 : 0, id);
    this.setClocks(id, true);
    return this.requirePane(id);
  }

  /** It was given something to do, so there is a conversation worth continuing (or it turned out there is none). */
  setPaneSpoken(id: string, spoken = true): Pane {
    this.db.prepare('UPDATE panes SET spoken = ? WHERE id = ?').run(spoken ? 1 : 0, id);
    return this.requirePane(id);
  }

  /** Its folder now starts from another commit. */
  setPaneBase(id: string, baseRef: string, buildsOn: string | null): Pane {
    this.db.prepare('UPDATE panes SET base_ref = ?, builds_on = ? WHERE id = ?').run(baseRef, buildsOn, id);
    return this.requirePane(id);
  }

  setPaneIntent(id: string, intent: string | null): Pane {
    this.db.prepare('UPDATE panes SET intent = ? WHERE id = ?').run(intent, id);
    return this.requirePane(id);
  }

  deletePane(id: string): void {
    this.db.prepare('DELETE FROM claims WHERE pane_id = ?').run(id);
    this.db.prepare('UPDATE tasks SET pane_id = NULL WHERE pane_id = ?').run(id);
    this.db.prepare('DELETE FROM panes WHERE id = ?').run(id);
  }

  /** Panes cannot outlive the daemon process: mark leftovers as exited at startup. Nobody worked while CIC was off. */
  markAllExited(): void {
    this.db.prepare("UPDATE panes SET status = 'exited' WHERE status = 'running'").run();
    this.db.prepare('UPDATE tasks SET working_since = NULL WHERE working_since IS NOT NULL').run();
  }

  // ---------------------------------------------------------------- how long tasks take

  /** Awake agents that are not moving: waiting out a usage limit, or silent with nobody typing to them. */
  private readonly stalled = new Set<string>();

  /**
   * An awake agent stalled (`since` it last moved) or moves again (null). Its tasks' clocks stop at `since`, and go
   * on from now: waiting out a usage limit is not work.
   */
  setStalled(paneId: string, since: number | null): void {
    if (since === null) {
      if (!this.stalled.delete(paneId)) return;
      if (this.pane(paneId)?.status === 'running') this.setClocks(paneId, true);
      return;
    }
    this.stalled.add(paneId);
    const at = Math.min(since, this.now());
    this.db.prepare('UPDATE tasks SET worked_ms = worked_ms + MAX(0, ? - working_since), working_since = NULL WHERE pane_id = ? AND working_since IS NOT NULL').run(at, paneId);
  }

  isStalled(paneId: string): boolean {
    return this.stalled.has(paneId);
  }

  /** An agent woke up or stopped: the clocks of the tasks it is working on do the same. */
  private setClocks(paneId: string, running: boolean): void {
    if (running) this.db.prepare("UPDATE tasks SET working_since = ? WHERE pane_id = ? AND status = 'working' AND working_since IS NULL").run(this.now(), paneId);
    else this.db.prepare('UPDATE tasks SET worked_ms = worked_ms + MAX(0, ? - working_since), working_since = NULL WHERE pane_id = ? AND working_since IS NOT NULL').run(this.now(), paneId);
  }

  /** Save what the running clocks show so far. Called now and then, so little is lost if CIC is killed. */
  saveClocks(): void {
    const now = this.now();
    this.db.prepare('UPDATE tasks SET worked_ms = worked_ms + MAX(0, ? - working_since), working_since = ? WHERE working_since IS NOT NULL').run(now, now);
  }

  // ---------------------------------------------------------------- tasks

  createTask(t: { projectId: string; title: string; body: string; snippetIds: string[]; createdBy: string }): Task {
    const row = this.db.prepare('SELECT COALESCE(MAX(number), 0) + 1 AS n FROM tasks WHERE project_id = ?').get(t.projectId) as { n: number };
    const task: Task = {
      id: crypto.randomUUID(), number: Number(row.n), projectId: t.projectId, title: t.title, body: t.body,
      snippetIds: t.snippetIds, paneId: null, status: 'queued', intent: null, summary: null, prUrl: null, approvedBy: null, approvedSignature: null, workedMs: 0, workingSince: null, cancelReason: null, createdBy: t.createdBy,
      createdAt: this.now(), updatedAt: this.now(),
    };
    this.db
      .prepare(
        `INSERT INTO tasks (id, project_id, number, title, body, snippet_ids, pane_id, status, intent, summary, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, NULL, ?, NULL, NULL, ?, ?, ?)`,
      )
      .run(task.id, task.projectId, task.number, task.title, task.body, JSON.stringify(task.snippetIds), task.status, task.createdBy, task.createdAt, task.updatedAt);
    return task;
  }

  task(id: string): Task | null {
    const r = this.db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as TaskRow | undefined;
    return r ? toTask(r) : null;
  }

  requireTask(id: string, projectId?: string): Task {
    const t = this.task(id);
    if (!t || (projectId && t.projectId !== projectId)) throw new RpcError('not_found', `Unknown task: ${id}`);
    return t;
  }

  listTasks(projectId: string): Task[] {
    return (this.db.prepare('SELECT * FROM tasks WHERE project_id = ? ORDER BY number').all(projectId) as unknown as TaskRow[]).map(toTask);
  }

  /** The task a pane is currently working on (latest non-finished one assigned to it). */
  activeTask(paneId: string): Task | null {
    const r = this.db
      .prepare(`SELECT * FROM tasks WHERE pane_id = ? AND status IN ('queued', 'working') ORDER BY updated_at DESC LIMIT 1`)
      .get(paneId) as TaskRow | undefined;
    return r ? toTask(r) : null;
  }

  updateTask(id: string, patch: Partial<Pick<Task, 'title' | 'body' | 'status' | 'paneId' | 'intent' | 'summary' | 'prUrl' | 'approvedBy' | 'approvedSignature' | 'cancelReason'>>): Task {
    const cur = this.requireTask(id);
    const next = { ...cur, ...patch, updatedAt: this.now() };
    // Moving a task back out of "approved" takes the approval with it.
    if (patch.status && patch.status !== 'approved' && patch.status !== 'shipped') {
      next.approvedBy = null;
      next.approvedSignature = null;
    }
    // Why it was cancelled only stays while it is cancelled (e.g. "Put back in the queue" forgets it).
    if (next.status !== 'cancelled') next.cancelReason = null;
    // Its clock runs while it is being worked on by an agent that is awake.
    if (next.status === 'working' && next.paneId && this.pane(next.paneId)?.status === 'running' && !this.stalled.has(next.paneId)) next.workingSince ??= next.updatedAt;
    else if (next.workingSince !== null) {
      next.workedMs += Math.max(0, next.updatedAt - next.workingSince);
      next.workingSince = null;
    }
    this.db
      .prepare('UPDATE tasks SET title = ?, body = ?, status = ?, pane_id = ?, intent = ?, summary = ?, pr_url = ?, approved_by = ?, approved_signature = ?, worked_ms = ?, working_since = ?, cancel_reason = ?, updated_at = ? WHERE id = ?')
      .run(next.title, next.body, next.status, next.paneId, next.intent, next.summary, next.prUrl, next.approvedBy, next.approvedSignature, next.workedMs, next.workingSince, next.cancelReason, next.updatedAt, id);
    return next;
  }

  // ---------------------------------------------------------------- claims

  claim(projectId: string, paneId: string, snippetIds: string[]): number {
    const stmt = this.db.prepare('INSERT OR IGNORE INTO claims (project_id, snippet_id, pane_id, created_at) VALUES (?, ?, ?, ?)');
    let n = 0;
    for (const id of snippetIds) n += Number(stmt.run(projectId, id, paneId, this.now()).changes);
    return n;
  }

  release(paneId: string, snippetIds: string[] | null): number {
    if (snippetIds === null) return Number(this.db.prepare('DELETE FROM claims WHERE pane_id = ?').run(paneId).changes);
    const stmt = this.db.prepare('DELETE FROM claims WHERE pane_id = ? AND snippet_id = ?');
    let n = 0;
    for (const id of snippetIds) n += Number(stmt.run(paneId, id).changes);
    return n;
  }

  claimsOf(paneId: string): string[] {
    return (this.db.prepare('SELECT snippet_id FROM claims WHERE pane_id = ?').all(paneId) as { snippet_id: string }[]).map((r) => r.snippet_id);
  }

  /** Other panes holding any of these snippets. */
  contention(projectId: string, paneId: string, snippetIds: string[]): { snippetId: string; paneId: string }[] {
    const stmt = this.db.prepare('SELECT pane_id FROM claims WHERE project_id = ? AND snippet_id = ? AND pane_id != ?');
    const out: { snippetId: string; paneId: string }[] = [];
    for (const id of snippetIds) for (const r of stmt.all(projectId, id, paneId) as { pane_id: string }[]) out.push({ snippetId: id, paneId: r.pane_id });
    return out;
  }

  // ---------------------------------------------------------------- messages

  addMessage(projectId: string, from: string, to: string | null, text: string): AgentMessage {
    const m: AgentMessage = { id: crypto.randomUUID(), from, to, text, createdAt: this.now() };
    this.db.prepare('INSERT INTO messages (id, project_id, from_pane, to_pane, text, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(m.id, projectId, from, to, text, m.createdAt);
    return m;
  }

  listMessages(projectId: string, limit = 200): AgentMessage[] {
    const rows = this.db
      .prepare('SELECT * FROM messages WHERE project_id = ? ORDER BY created_at DESC LIMIT ?')
      .all(projectId, limit) as { id: string; from_pane: string; to_pane: string | null; text: string; created_at: number }[];
    return rows.reverse().map((r) => ({ id: r.id, from: r.from_pane, to: r.to_pane, text: r.text, createdAt: Number(r.created_at) }));
  }

  /** Unread messages for a pane (direct or broadcast, not its own), marking them read. */
  takeUnread(projectId: string, paneId: string): AgentMessage[] {
    const rows = this.db
      .prepare(
        `SELECT m.* FROM messages m
         WHERE m.project_id = ? AND m.from_pane != ? AND (m.to_pane IS NULL OR m.to_pane = ?)
           AND NOT EXISTS (SELECT 1 FROM message_reads r WHERE r.message_id = m.id AND r.pane_id = ?)
         ORDER BY m.created_at`,
      )
      .all(projectId, paneId, paneId, paneId) as { id: string; from_pane: string; to_pane: string | null; text: string; created_at: number }[];
    const mark = this.db.prepare('INSERT OR IGNORE INTO message_reads (message_id, pane_id) VALUES (?, ?)');
    for (const r of rows) mark.run(r.id, paneId);
    return rows.map((r) => ({ id: r.id, from: r.from_pane, to: r.to_pane, text: r.text, createdAt: Number(r.created_at) }));
  }
}
