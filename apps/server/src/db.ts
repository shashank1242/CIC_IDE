import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/**
 * Ordered schema migrations. Never edit a shipped entry; append a new one.
 * Index + 1 is the schema version stored in `user_version`.
 */
const MIGRATIONS: string[] = [
  `CREATE TABLE projects (
     id            TEXT PRIMARY KEY,
     name          TEXT NOT NULL,
     root          TEXT NOT NULL UNIQUE,
     source_json   TEXT NOT NULL,
     trusted       INTEGER NOT NULL DEFAULT 0,
     added_at      INTEGER NOT NULL,
     last_opened_at INTEGER
   );`,
  `CREATE TABLE index_files (
     project_id   TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
     path         TEXT NOT NULL,
     size         INTEGER NOT NULL,
     mtime_ms     REAL NOT NULL,
     hash         TEXT,
     lang         TEXT,
     status       TEXT NOT NULL,
     reason       TEXT,
     parser       TEXT,
     extract_json TEXT,
     PRIMARY KEY (project_id, path)
   );
   CREATE TABLE snippets (
     project_id     TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
     id             TEXT NOT NULL,
     file           TEXT NOT NULL,
     lang           TEXT NOT NULL,
     kind           TEXT NOT NULL,
     name           TEXT NOT NULL,
     qualified_name TEXT NOT NULL,
     parent_id      TEXT,
     start_line     INTEGER NOT NULL,
     end_line       INTEGER NOT NULL,
     start_index    INTEGER NOT NULL,
     end_index      INTEGER NOT NULL,
     code           TEXT NOT NULL,
     PRIMARY KEY (project_id, id)
   );
   CREATE INDEX snippets_by_file ON snippets(project_id, file);
   CREATE INDEX snippets_by_name ON snippets(project_id, name);
   CREATE TABLE edges (
     project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
     src        TEXT NOT NULL,
     dst        TEXT NOT NULL,
     kind       TEXT NOT NULL,
     weight     INTEGER NOT NULL,
     PRIMARY KEY (project_id, src, dst, kind)
   );
   CREATE INDEX edges_by_dst ON edges(project_id, dst);
   CREATE TABLE index_meta (
     project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
     stats_json TEXT NOT NULL
   );`,
  `CREATE TABLE graph_positions (
     project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
     snippet_id TEXT NOT NULL,
     x          REAL NOT NULL,
     y          REAL NOT NULL,
     PRIMARY KEY (project_id, snippet_id)
   );`,
  `ALTER TABLE index_meta ADD COLUMN extractor_version INTEGER NOT NULL DEFAULT 0;`,
  `CREATE TABLE panes (
     id          TEXT PRIMARY KEY,
     project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
     agent       TEXT NOT NULL,
     title       TEXT NOT NULL,
     cwd         TEXT NOT NULL,
     isolated    INTEGER NOT NULL,
     branch      TEXT,
     base_ref    TEXT,
     color       TEXT NOT NULL,
     status      TEXT NOT NULL,
     exit_code   INTEGER,
     intent      TEXT,
     created_at  INTEGER NOT NULL
   );
   CREATE TABLE tasks (
     id          TEXT PRIMARY KEY,
     project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
     number      INTEGER NOT NULL,
     title       TEXT NOT NULL,
     body        TEXT NOT NULL,
     snippet_ids TEXT NOT NULL,
     pane_id     TEXT,
     status      TEXT NOT NULL,
     intent      TEXT,
     summary     TEXT,
     created_by  TEXT NOT NULL,
     created_at  INTEGER NOT NULL,
     updated_at  INTEGER NOT NULL,
     UNIQUE (project_id, number)
   );
   CREATE TABLE claims (
     project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
     snippet_id TEXT NOT NULL,
     pane_id    TEXT NOT NULL,
     created_at INTEGER NOT NULL,
     PRIMARY KEY (project_id, snippet_id, pane_id)
   );
   CREATE TABLE messages (
     id         TEXT PRIMARY KEY,
     project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
     from_pane  TEXT NOT NULL,
     to_pane    TEXT,
     text       TEXT NOT NULL,
     created_at INTEGER NOT NULL
   );
   CREATE TABLE message_reads (
     message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
     pane_id    TEXT NOT NULL,
     PRIMARY KEY (message_id, pane_id)
   );`,
  `ALTER TABLE panes ADD COLUMN role TEXT NOT NULL DEFAULT 'worker';
   ALTER TABLE panes ADD COLUMN review_task_id TEXT;
   CREATE TABLE check_runs (
     id          TEXT PRIMARY KEY,
     project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
     pane_id     TEXT,
     task_id     TEXT,
     signature   TEXT,
     status      TEXT NOT NULL,
     started_at  INTEGER NOT NULL,
     finished_at INTEGER,
     results_json TEXT NOT NULL
   );
   CREATE INDEX check_runs_by_pane ON check_runs(pane_id, started_at);
   CREATE TABLE reports (
     id         TEXT PRIMARY KEY,
     project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
     task_id    TEXT,
     pane_id    TEXT,
     author     TEXT NOT NULL,
     kind       TEXT NOT NULL,
     verdict    TEXT NOT NULL,
     summary    TEXT NOT NULL,
     findings_json TEXT NOT NULL,
     created_at INTEGER NOT NULL
   );
   CREATE TABLE project_settings (
     project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
     checks_json TEXT
   );`,
  `ALTER TABLE project_settings ADD COLUMN disabled_skills_json TEXT;`,
  `ALTER TABLE tasks ADD COLUMN pr_url TEXT;
   CREATE TABLE app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);`,
  // Multiplayer: people, their sessions (only secret hashes are stored), invites and an audit log.
  `CREATE TABLE users (
     id TEXT PRIMARY KEY,
     name TEXT NOT NULL,
     color TEXT NOT NULL,
     role TEXT NOT NULL,
     kind TEXT NOT NULL,
     github_login TEXT UNIQUE COLLATE NOCASE,
     created_at INTEGER NOT NULL,
     last_seen_at INTEGER,
     disabled_at INTEGER
   );
   CREATE TABLE sessions (
     id TEXT PRIMARY KEY,
     secret_hash TEXT NOT NULL UNIQUE,
     user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     created_at INTEGER NOT NULL,
     last_seen_at INTEGER NOT NULL,
     user_agent TEXT
   );
   CREATE TABLE invites (
     id TEXT PRIMARY KEY,
     code_hash TEXT NOT NULL UNIQUE,
     name TEXT NOT NULL,
     created_by TEXT NOT NULL,
     created_at INTEGER NOT NULL,
     expires_at INTEGER NOT NULL,
     used_at INTEGER,
     used_by TEXT,
     revoked_at INTEGER
   );
   CREATE TABLE audit (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     at INTEGER NOT NULL,
     user_id TEXT,
     action TEXT NOT NULL,
     detail TEXT NOT NULL
   );
   ALTER TABLE panes ADD COLUMN started_by TEXT;`,
  `ALTER TABLE tasks ADD COLUMN approved_by TEXT;`,
  // Approvals and verdicts belong to one exact version of the code.
  `ALTER TABLE tasks ADD COLUMN approved_signature TEXT;
   ALTER TABLE reports ADD COLUMN signature TEXT;
   ALTER TABLE check_runs ADD COLUMN note TEXT;
   ALTER TABLE panes ADD COLUMN review_signature TEXT;
   ALTER TABLE panes ADD COLUMN session_id TEXT;
   ALTER TABLE panes ADD COLUMN launches INTEGER NOT NULL DEFAULT 1;`,
  // Everything lists and searches show, without reading every snippet's code from disk.
  `CREATE INDEX snippets_summary ON snippets(project_id, file, start_line, id, lang, kind, name, qualified_name, parent_id, end_line);
   DROP INDEX snippets_by_file;`,
  // GitHub names can be given up and taken by someone else; the account number can't.
  `ALTER TABLE users ADD COLUMN github_id TEXT;`,
  // Agents live in parts of the project ('' is the Origin) and hand context to each other. The map with
  // hand-placed snippets is gone.
  `ALTER TABLE panes ADD COLUMN part TEXT NOT NULL DEFAULT '';
   ALTER TABLE panes ADD COLUMN spoken INTEGER NOT NULL DEFAULT 1;
   ALTER TABLE projects ADD COLUMN agent TEXT;
   ALTER TABLE projects ADD COLUMN max_awake INTEGER NOT NULL DEFAULT 6;
   DROP TABLE graph_positions;
   CREATE TABLE handoffs (
     id TEXT PRIMARY KEY,
     project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
     kind TEXT NOT NULL,
     from_part TEXT,
     from_pane TEXT,
     to_part TEXT NOT NULL,
     to_pane TEXT,
     title TEXT NOT NULL,
     context TEXT NOT NULL,
     snippet_ids TEXT NOT NULL,
     task_id TEXT,
     by_whom TEXT NOT NULL,
     state TEXT NOT NULL,
     reason TEXT,
     hops INTEGER NOT NULL DEFAULT 0,
     created_at INTEGER NOT NULL,
     updated_at INTEGER NOT NULL
   );
   CREATE INDEX handoffs_by_project ON handoffs(project_id, created_at);`,
  // work that starts from changes that aren't merged yet
  `ALTER TABLE panes ADD COLUMN builds_on TEXT;
   ALTER TABLE handoffs ADD COLUMN builds_on TEXT;
   ALTER TABLE handoffs ADD COLUMN start_commit TEXT;`,
  // how long agents have worked on a task, and since when the clock runs now
  `ALTER TABLE tasks ADD COLUMN worked_ms INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE tasks ADD COLUMN working_since INTEGER;`,
  // why a person cancelled a task, if they said
  `ALTER TABLE tasks ADD COLUMN cancel_reason TEXT;`,
  // People come back later and ask how long ago an agent stopped.
  `ALTER TABLE panes ADD COLUMN stopped_at INTEGER;`,
  // What agents and people wrote down about a part (after idle-c). What agents said at the end of earlier tasks is where it starts.
  `CREATE TABLE notes (
     id TEXT PRIMARY KEY,
     project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
     part TEXT NOT NULL,
     text TEXT NOT NULL,
     by_whom TEXT NOT NULL,
     edited_by TEXT,
     task_id TEXT,
     created_at INTEGER NOT NULL,
     updated_at INTEGER NOT NULL
   );
   CREATE INDEX notes_by_project ON notes(project_id, updated_at);
   INSERT INTO notes (id, project_id, part, text, by_whom, task_id, created_at, updated_at)
     SELECT lower(hex(randomblob(16))), t.project_id, p.part, t.summary, p.id, t.id, t.updated_at, t.updated_at
     FROM tasks t JOIN panes p ON p.id = t.pane_id WHERE length(t.summary) >= 25;`,
  // Subtrees: one process wakes only the panes its goal needs, and every message between them is a flow.
  `CREATE TABLE subtrees (
     id TEXT PRIMARY KEY,
     project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
     number INTEGER NOT NULL,
     goal TEXT NOT NULL,
     root_pane TEXT NOT NULL,
     root_part TEXT NOT NULL,
     parent TEXT,
     depth INTEGER NOT NULL,
     state TEXT NOT NULL,
     members TEXT NOT NULL,
     created_by TEXT NOT NULL,
     reason TEXT,
     result TEXT,
     created_at INTEGER NOT NULL,
     updated_at INTEGER NOT NULL
   );
   CREATE INDEX subtrees_by_project ON subtrees(project_id, created_at);
   CREATE TABLE subtree_flows (
     id TEXT PRIMARY KEY,
     subtree_id TEXT NOT NULL REFERENCES subtrees(id) ON DELETE CASCADE,
     from_part TEXT NOT NULL,
     to_part TEXT NOT NULL,
     kind TEXT NOT NULL,
     summary TEXT NOT NULL,
     size INTEGER NOT NULL,
     source TEXT,
     text TEXT,
     from_pane TEXT,
     to_pane TEXT,
     pending INTEGER NOT NULL DEFAULT 0,
     answered INTEGER NOT NULL DEFAULT 0,
     at INTEGER NOT NULL
   );
   CREATE INDEX subtree_flows_by_subtree ON subtree_flows(subtree_id, at);`,
];

export type Db = DatabaseSync;

/**
 * CIC's state (session token, agent tokens, database) must be private to you.
 * On shared POSIX hosts (a typical SSH box) that means mode 0700; Windows
 * profile folders are already private to the user.
 */
export function restrictToOwner(dir: string): void {
  if (process.platform === 'win32') return;
  if ((fs.statSync(dir).mode & 0o077) !== 0) fs.chmodSync(dir, 0o700);
}

export function openDb(cicHome: string): Db {
  fs.mkdirSync(cicHome, { recursive: true, mode: 0o700 });
  restrictToOwner(cicHome);
  const db = new DatabaseSync(path.join(cicHome, 'cic.db'));
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL; PRAGMA cache_size = -65536; PRAGMA temp_store = MEMORY; PRAGMA wal_autocheckpoint = 16000; PRAGMA journal_size_limit = 67108864;');
  migrate(db);
  return db;
}

export function migrate(db: Db): void {
  const row = db.prepare('PRAGMA user_version').get() as { user_version: number };
  let version = row.user_version;
  if (version > MIGRATIONS.length) {
    throw new Error(
      `Database schema v${version} is newer than this CIC build (v${MIGRATIONS.length}). Update CIC.`,
    );
  }
  while (version < MIGRATIONS.length) {
    const sql = MIGRATIONS[version]!;
    db.exec('BEGIN');
    try {
      db.exec(sql);
      db.exec(`PRAGMA user_version = ${version + 1}`);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
    version += 1;
  }
}
