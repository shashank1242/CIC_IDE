import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Project, ProjectSource } from '@cic/protocol';
import type { Db } from '../db.js';
import { RpcError } from '../errors.js';

interface ProjectRow {
  id: string;
  name: string;
  root: string;
  source_json: string;
  trusted: number;
  added_at: number;
  last_opened_at: number | null;
  agent: string | null;
  max_awake: number;
}

function toProject(row: ProjectRow): Project {
  return {
    id: row.id,
    name: row.name,
    root: row.root,
    source: JSON.parse(row.source_json) as ProjectSource,
    trusted: row.trusted === 1,
    addedAt: row.added_at,
    lastOpenedAt: row.last_opened_at,
    agent: row.agent,
    maxAwake: Number(row.max_awake),
  };
}

/** Resolve a user-supplied path to the canonical directory it names, or throw. */
export function canonicalDir(input: string): string {
  if (!path.isAbsolute(input)) {
    throw new RpcError('invalid_params', `Path must be absolute: ${input}`);
  }
  let real: string;
  try {
    real = fs.realpathSync.native(path.resolve(input));
  } catch {
    throw new RpcError('not_found', `Folder does not exist: ${input}`);
  }
  if (!fs.statSync(real).isDirectory()) {
    throw new RpcError('invalid_params', `Not a folder: ${input}`);
  }
  return real;
}

export class ProjectRegistry {
  constructor(
    private readonly db: Db,
    private readonly now: () => number = Date.now,
  ) {}

  list(): Project[] {
    const rows = this.db
      .prepare(
        'SELECT * FROM projects ORDER BY COALESCE(last_opened_at, added_at) DESC, name ASC',
      )
      .all() as unknown as ProjectRow[];
    return rows.map(toProject);
  }

  get(id: string): Project | null {
    const row = this.db.prepare('SELECT * FROM projects WHERE id = ?').get(id) as
      | ProjectRow
      | undefined;
    return row ? toProject(row) : null;
  }

  findByRoot(root: string): Project | null {
    const row = this.db.prepare('SELECT * FROM projects WHERE root = ?').get(root) as
      | ProjectRow
      | undefined;
    return row ? toProject(row) : null;
  }

  /** Register a folder. Adding a folder that is already registered returns the existing project. */
  add(inputPath: string, source: ProjectSource = { kind: 'local' }): { project: Project; created: boolean } {
    const root = canonicalDir(inputPath);
    const existing = this.findByRoot(root);
    if (existing) return { project: existing, created: false };
    const project: Project = {
      id: crypto.randomUUID(),
      name: path.basename(root) || root,
      root,
      source,
      trusted: false,
      addedAt: this.now(),
      lastOpenedAt: null,
      agent: null,
      maxAwake: 6,
    };
    this.db
      .prepare(
        `INSERT INTO projects (id, name, root, source_json, trusted, added_at, last_opened_at)
         VALUES (?, ?, ?, ?, 0, ?, NULL)`,
      )
      .run(project.id, project.name, project.root, JSON.stringify(project.source), project.addedAt);
    return { project, created: true };
  }

  /** Forget a project. Never touches files on disk. */
  remove(id: string): boolean {
    const result = this.db.prepare('DELETE FROM projects WHERE id = ?').run(id);
    return Number(result.changes) > 0;
  }

  setTrusted(id: string, trusted: boolean): Project {
    const result = this.db.prepare('UPDATE projects SET trusted = ? WHERE id = ?').run(trusted ? 1 : 0, id);
    if (Number(result.changes) === 0) throw new RpcError('not_found', `Unknown project: ${id}`);
    return this.get(id)!;
  }

  /** Which agent the project's parts use, and how many may be awake at once. */
  setAgents(id: string, set: { agent?: string | undefined; maxAwake?: number | undefined }): Project {
    this.db.prepare('UPDATE projects SET agent = COALESCE(?, agent), max_awake = COALESCE(?, max_awake) WHERE id = ?').run(set.agent ?? null, set.maxAwake ?? null, id);
    const p = this.get(id);
    if (!p) throw new RpcError('not_found', `Unknown project: ${id}`);
    return p;
  }

  markOpened(id: string): Project {
    const result = this.db
      .prepare('UPDATE projects SET last_opened_at = ? WHERE id = ?')
      .run(this.now(), id);
    if (Number(result.changes) === 0) throw new RpcError('not_found', `Unknown project: ${id}`);
    return this.get(id)!;
  }
}
