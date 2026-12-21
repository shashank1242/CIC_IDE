import crypto from 'node:crypto';
import { Topics, type Note, type Task } from '@cic/protocol';
import type { Db } from '../db.js';
import { RpcError } from '../errors.js';
import type { Hub } from '../hub.js';

interface Row {
  id: string; project_id: string; part: string; text: string; by_whom: string; edited_by: string | null; task_id: string | null; created_at: number; updated_at: number;
}
const toNote = (r: Row): Note => ({
  id: r.id, projectId: r.project_id, part: r.part, text: r.text, by: r.by_whom, editedBy: r.edited_by, taskId: r.task_id, createdAt: Number(r.created_at), updatedAt: Number(r.updated_at),
});
/** Kept per part; what agents say at the end of every task would otherwise pile up for years. */
const PER_PART = 40;
/** "Done." is not worth keeping. */
const LEAST = 25;
/** The newest of a project, enough for every part that is looked at. */
const LISTED = 300;

/** What agents and people wrote down about the parts of a project (after idle-c). One query, nothing looked up per note. */
export class Notes {
  constructor(private readonly d: { db: Db; hub: Hub }) {}

  list(projectId: string): Note[] {
    return (this.d.db.prepare('SELECT * FROM notes WHERE project_id = ? ORDER BY updated_at DESC, rowid DESC LIMIT ?').all(projectId, LISTED) as unknown as Row[]).map(toNote);
  }

  private changed(projectId: string): void {
    this.d.hub.broadcast(Topics.notesChanged, { projectId });
  }

  add(n: { projectId: string; part: string; text: string; by: string; taskId?: string | null }): string {
    const id = crypto.randomUUID();
    const now = Date.now();
    this.d.db
      .prepare('INSERT INTO notes (id, project_id, part, text, by_whom, edited_by, task_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?)')
      .run(id, n.projectId, n.part, n.text.trim(), n.by, n.taskId ?? null, now, now);
    // What people wrote or corrected stays longest.
    this.d.db
      .prepare('DELETE FROM notes WHERE project_id = ? AND part = ? AND id NOT IN (SELECT id FROM notes WHERE project_id = ? AND part = ? ORDER BY (task_id IS NULL OR edited_by IS NOT NULL) DESC, updated_at DESC LIMIT ?)')
      .run(n.projectId, n.part, n.projectId, n.part, PER_PART);
    this.changed(n.projectId);
    return id;
  }

  /** An agent finished a task: what it said then is what the next one should know. Said again, it replaces what it said before, unless a person corrected that. */
  finished(task: Task, part: string): void {
    const text = task.summary?.trim() ?? '';
    const before = this.d.db.prepare('SELECT * FROM notes WHERE task_id = ?').get(task.id) as Row | undefined;
    if (text.length < LEAST || before?.edited_by) return;
    if (before) this.d.db.prepare('DELETE FROM notes WHERE id = ?').run(before.id);
    this.add({ projectId: task.projectId, part, text, by: task.paneId ?? task.createdBy, taskId: task.id });
  }

  /** A person writes a note, or corrects one. */
  save(projectId: string, by: string, n: { id?: string | undefined; part: string; text: string }): string {
    if (!n.id) return this.add({ projectId, part: n.part, text: n.text, by });
    const r = this.d.db.prepare('UPDATE notes SET text = ?, edited_by = ?, updated_at = ? WHERE id = ? AND project_id = ?').run(n.text.trim(), by, Date.now(), n.id, projectId);
    if (!Number(r.changes)) throw new RpcError('not_found', 'That note was removed meanwhile.');
    this.changed(projectId);
    return n.id;
  }

  remove(projectId: string, id: string): boolean {
    const gone = Number(this.d.db.prepare('DELETE FROM notes WHERE id = ? AND project_id = ?').run(id, projectId).changes) > 0;
    if (gone) this.changed(projectId);
    return gone;
  }
}
