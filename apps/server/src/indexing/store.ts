import type { Edge, FileExtract } from '@cic/indexer';
import type { IndexStats, SnippetDetail, SnippetKind, SnippetLink, SnippetSummary } from '@cic/protocol';
import type { Db } from '../db.js';

export interface FileRow {
  path: string;
  size: number;
  mtime_ms: number;
  hash: string | null;
  lang: string | null;
  status: 'indexed' | 'skipped';
  reason: string | null;
}

interface SnippetRow {
  id: string;
  file: string;
  lang: string;
  kind: SnippetKind;
  name: string;
  qualified_name: string;
  parent_id: string | null;
  start_line: number;
  end_line: number;
  code?: string;
}

const SUMMARY_COLS = 'id, file, lang, kind, name, qualified_name, parent_id, start_line, end_line';

function summary(r: SnippetRow): SnippetSummary {
  return {
    id: r.id,
    kind: r.kind,
    name: r.name,
    qualifiedName: r.qualified_name,
    lang: r.lang,
    file: r.file,
    startLine: r.start_line,
    endLine: r.end_line,
    parentId: r.parent_id,
  };
}

function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/** All index tables for all projects. Every method is synchronous (node:sqlite). */
export class IndexStore {
  constructor(private readonly db: Db) {}

  transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN');
    try {
      const out = fn();
      this.db.exec('COMMIT');
      return out;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  fileRows(projectId: string): Map<string, FileRow> {
    const rows = this.db
      .prepare('SELECT path, size, mtime_ms, hash, lang, status, reason FROM index_files WHERE project_id = ?')
      .all(projectId) as unknown as FileRow[];
    return new Map(rows.map((r) => [r.path, r]));
  }

  touchFile(projectId: string, path: string, size: number, mtimeMs: number): void {
    this.db
      .prepare('UPDATE index_files SET size = ?, mtime_ms = ? WHERE project_id = ? AND path = ?')
      .run(size, mtimeMs, projectId, path);
  }

  putSkipped(projectId: string, path: string, size: number, mtimeMs: number, reason: string, hash: string | null = null): void {
    this.deleteSnippets(projectId, path);
    this.db
      .prepare(
        `INSERT OR REPLACE INTO index_files (project_id, path, size, mtime_ms, hash, lang, status, reason, parser, extract_json)
         VALUES (?, ?, ?, ?, ?, NULL, 'skipped', ?, NULL, NULL)`,
      )
      .run(projectId, path, size, mtimeMs, hash, reason);
  }

  putIndexed(projectId: string, size: number, mtimeMs: number, hash: string, extract: FileExtract, text: string): void {
    this.deleteSnippets(projectId, extract.path);
    this.db
      .prepare(
        `INSERT OR REPLACE INTO index_files (project_id, path, size, mtime_ms, hash, lang, status, reason, parser, extract_json)
         VALUES (?, ?, ?, ?, ?, ?, 'indexed', NULL, ?, ?)`,
      )
      .run(projectId, extract.path, size, mtimeMs, hash, extract.lang, extract.parser, JSON.stringify(extract));
    const insert = this.db.prepare(
      `INSERT OR REPLACE INTO snippets (project_id, id, file, lang, kind, name, qualified_name, parent_id,
         start_line, end_line, start_index, end_index, code)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const s of extract.snippets) {
      insert.run(
        projectId, s.id, extract.path, extract.lang, s.kind, s.name, s.qualifiedName, s.parentId,
        s.startLine, s.endLine, s.startIndex, s.endIndex, text.slice(s.startIndex, s.endIndex),
      );
    }
  }

  deleteFile(projectId: string, path: string): void {
    this.deleteSnippets(projectId, path);
    this.db.prepare('DELETE FROM index_files WHERE project_id = ? AND path = ?').run(projectId, path);
  }

  private deleteSnippets(projectId: string, path: string): void {
    this.db.prepare('DELETE FROM snippets WHERE project_id = ? AND file = ?').run(projectId, path);
  }

  allExtracts(projectId: string): FileExtract[] {
    const rows = this.db
      .prepare("SELECT extract_json FROM index_files WHERE project_id = ? AND status = 'indexed' ORDER BY path")
      .all(projectId) as { extract_json: string }[];
    return rows.map((r) => JSON.parse(r.extract_json) as FileExtract);
  }

  /** The database file, for background threads that open it themselves. */
  file(): string {
    const row = this.db.prepare('PRAGMA database_list').all().find((r) => r.name === 'main') as { file: string };
    return row.file;
  }

  putEdges(projectId: string, edges: Edge[]): void {
    const put = this.db.prepare('INSERT OR REPLACE INTO edges (project_id, src, dst, kind, weight) VALUES (?, ?, ?, ?, ?)');
    for (const e of edges) put.run(projectId, e.from, e.to, e.kind, e.weight);
  }

  deleteEdges(projectId: string, edges: Edge[]): void {
    const del = this.db.prepare('DELETE FROM edges WHERE project_id = ? AND src = ? AND dst = ? AND kind = ?');
    for (const e of edges) del.run(projectId, e.from, e.to, e.kind);
  }

  /** How many other snippets link to this one (not counting the class or file it sits in). */
  fanIn(projectId: string, id: string): number {
    const r = this.db.prepare("SELECT COUNT(*) AS n FROM edges WHERE project_id = ? AND dst = ? AND kind != 'contains'").get(projectId, id) as { n: number };
    return Number(r.n);
  }

  saveStats(projectId: string, stats: IndexStats, extractorVersion: number): void {
    this.db
      .prepare('INSERT OR REPLACE INTO index_meta (project_id, stats_json, extractor_version) VALUES (?, ?, ?)')
      .run(projectId, JSON.stringify(stats), extractorVersion);
  }

  /** Extractor version the stored per-file results were produced with (0 = none). */
  extractorVersion(projectId: string): number {
    const row = this.db.prepare('SELECT extractor_version FROM index_meta WHERE project_id = ?').get(projectId) as
      | { extractor_version: number }
      | undefined;
    return row ? Number(row.extractor_version) : 0;
  }

  loadStats(projectId: string): IndexStats | null {
    const row = this.db.prepare('SELECT stats_json FROM index_meta WHERE project_id = ?').get(projectId) as
      | { stats_json: string }
      | undefined;
    return row ? (JSON.parse(row.stats_json) as IndexStats) : null;
  }

  counts(projectId: string): { snippets: number; edges: number } {
    const s = this.db.prepare('SELECT COUNT(*) AS n FROM snippets WHERE project_id = ?').get(projectId) as { n: number };
    const e = this.db.prepare('SELECT COUNT(*) AS n FROM edges WHERE project_id = ?').get(projectId) as { n: number };
    return { snippets: Number(s.n), edges: Number(e.n) };
  }

  languageBreakdown(projectId: string): IndexStats['languages'] {
    const rows = this.db
      .prepare(
        `SELECT f.lang AS lang, COUNT(DISTINCT f.path) AS files, COUNT(s.id) AS snippets
         FROM index_files f LEFT JOIN snippets s ON s.project_id = f.project_id AND s.file = f.path
         WHERE f.project_id = ? AND f.status = 'indexed'
         GROUP BY f.lang ORDER BY snippets DESC`,
      )
      .all(projectId) as { lang: string; files: number; snippets: number }[];
    return rows.map((r) => ({ lang: r.lang, files: Number(r.files), snippets: Number(r.snippets) }));
  }

  skippedBreakdown(projectId: string): Record<string, number> {
    const rows = this.db
      .prepare("SELECT reason, COUNT(*) AS n FROM index_files WHERE project_id = ? AND status = 'skipped' GROUP BY reason")
      .all(projectId) as { reason: string; n: number }[];
    return Object.fromEntries(rows.map((r) => [r.reason, Number(r.n)]));
  }

  search(
    projectId: string,
    opts: { query?: string; kind?: SnippetKind; file?: string; limit?: number; offset?: number },
  ): { total: number; items: SnippetSummary[] } {
    const where = ['project_id = ?'];
    const args: (string | number)[] = [projectId];
    let order = 'file, start_line';
    const q = opts.query?.trim();
    if (q) {
      const like = `%${escapeLike(q)}%`;
      where.push("(name LIKE ? ESCAPE '\\' OR qualified_name LIKE ? ESCAPE '\\' OR file LIKE ? ESCAPE '\\')");
      args.push(like, like, like);
      // exact name, then name prefix, then name contains, then file/qualified matches
      order = `CASE WHEN name = ? THEN 0 WHEN name LIKE ? ESCAPE '\\' THEN 1 WHEN name LIKE ? ESCAPE '\\' THEN 2 ELSE 3 END, length(name), file, start_line`;
    }
    if (opts.kind) {
      where.push('kind = ?');
      args.push(opts.kind);
    }
    if (opts.file) {
      where.push('file = ?');
      args.push(opts.file);
    }
    const whereSql = where.join(' AND ');
    const total = this.db.prepare(`SELECT COUNT(*) AS n FROM snippets WHERE ${whereSql}`).get(...args) as { n: number };
    const orderArgs = q ? [q, `${escapeLike(q)}%`, `%${escapeLike(q)}%`] : [];
    const rows = this.db
      .prepare(`SELECT ${SUMMARY_COLS} FROM snippets WHERE ${whereSql} ORDER BY ${order} LIMIT ? OFFSET ?`)
      .all(...args, ...orderArgs, opts.limit ?? 100, opts.offset ?? 0) as unknown as SnippetRow[];
    return { total: Number(total.n), items: rows.map(summary) };
  }

  /** Every snippet (no code) for building the universe. */
  allSummaries(projectId: string): SnippetSummary[] {
    const rows = this.db
      .prepare(`SELECT ${SUMMARY_COLS} FROM snippets WHERE project_id = ?`)
      .all(projectId) as unknown as SnippetRow[];
    return rows.map(summary);
  }

  allEdges(projectId: string): Edge[] {
    const rows = this.db
      .prepare('SELECT src, dst, kind, weight FROM edges WHERE project_id = ?')
      .all(projectId) as { src: string; dst: string; kind: Edge['kind']; weight: number }[];
    return rows.map((r) => ({ from: r.src, to: r.dst, kind: r.kind, weight: Number(r.weight) }));
  }

  /** Where a snippet lives in its file, plus the code we indexed. */
  location(projectId: string, id: string): { file: string; start: number; end: number; code: string } | null {
    const row = this.db
      .prepare('SELECT file, start_index, end_index, code FROM snippets WHERE project_id = ? AND id = ?')
      .get(projectId, id) as { file: string; start_index: number; end_index: number; code: string } | undefined;
    return row ? { file: row.file, start: Number(row.start_index), end: Number(row.end_index), code: row.code } : null;
  }

  /** The snippet starting at an offset in a file (to follow a snippet whose id changed on rename). */
  findAt(projectId: string, file: string, start: number): string | null {
    const row = this.db
      .prepare(
        `SELECT id FROM snippets WHERE project_id = ? AND file = ? AND start_index <= ? AND end_index > ?
         ORDER BY (end_index - start_index) ASC LIMIT 1`,
      )
      .get(projectId, file, start, start) as { id: string } | undefined;
    return row?.id ?? null;
  }

  positions(projectId: string): Map<string, { x: number; y: number }> {
    const rows = this.db
      .prepare('SELECT snippet_id, x, y FROM graph_positions WHERE project_id = ?')
      .all(projectId) as { snippet_id: string; x: number; y: number }[];
    return new Map(rows.map((r) => [r.snippet_id, { x: Number(r.x), y: Number(r.y) }]));
  }

  pin(projectId: string, positions: { id: string; x: number; y: number }[]): number {
    const stmt = this.db.prepare('INSERT OR REPLACE INTO graph_positions (project_id, snippet_id, x, y) VALUES (?, ?, ?, ?)');
    for (const p of positions) stmt.run(projectId, p.id, p.x, p.y);
    return positions.length;
  }

  unpin(projectId: string, ids: string[] | null): number {
    if (ids === null) return Number(this.db.prepare('DELETE FROM graph_positions WHERE project_id = ?').run(projectId).changes);
    const stmt = this.db.prepare('DELETE FROM graph_positions WHERE project_id = ? AND snippet_id = ?');
    let n = 0;
    for (const id of ids) n += Number(stmt.run(projectId, id).changes);
    return n;
  }

  summaries(projectId: string, ids: string[]): SnippetSummary[] {
    const stmt = this.db.prepare(`SELECT ${SUMMARY_COLS} FROM snippets WHERE project_id = ? AND id = ?`);
    const out: SnippetSummary[] = [];
    for (const id of ids) {
      const r = stmt.get(projectId, id) as SnippetRow | undefined;
      if (r) out.push(summary(r));
    }
    return out;
  }

  /** Snippets of one file with their line ranges (for mapping changed lines to snippets). */
  inFile(projectId: string, file: string): { id: string; parentId: string | null; startLine: number; endLine: number }[] {
    return (this.db.prepare('SELECT id, parent_id, start_line, end_line FROM snippets WHERE project_id = ? AND file = ?').all(projectId, file) as {
      id: string; parent_id: string | null; start_line: number; end_line: number;
    }[]).map((r) => ({ id: r.id, parentId: r.parent_id, startLine: Number(r.start_line), endLine: Number(r.end_line) }));
  }

  get(projectId: string, id: string): SnippetDetail | null {
    const row = this.db
      .prepare(`SELECT ${SUMMARY_COLS}, code FROM snippets WHERE project_id = ? AND id = ?`)
      .get(projectId, id) as SnippetRow | undefined;
    if (!row) return null;
    const links = (sql: string): SnippetLink[] =>
      (this.db.prepare(sql).all(projectId, id) as unknown as (SnippetRow & { edge_kind: SnippetLink['kind']; weight: number })[]).map(
        (r) => ({ kind: r.edge_kind, weight: Number(r.weight), snippet: summary(r) }),
      );
    const cols = SUMMARY_COLS.split(', ').map((c) => `s.${c}`).join(', ');
    return {
      ...summary(row),
      code: row.code ?? '',
      outgoing: links(
        `SELECT ${cols}, e.kind AS edge_kind, e.weight FROM edges e JOIN snippets s
           ON s.project_id = e.project_id AND s.id = e.dst
         WHERE e.project_id = ? AND e.src = ? ORDER BY e.kind, e.weight DESC LIMIT 200`,
      ),
      incoming: links(
        `SELECT ${cols}, e.kind AS edge_kind, e.weight FROM edges e JOIN snippets s
           ON s.project_id = e.project_id AND s.id = e.src
         WHERE e.project_id = ? AND e.dst = ? ORDER BY e.kind, e.weight DESC LIMIT 200`,
      ),
    };
  }
}
