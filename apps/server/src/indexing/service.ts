import fs from 'node:fs';
import path from 'node:path';
import { watch, type FSWatcher } from 'chokidar';
import { EXTRACTOR_VERSION } from '@cic/indexer';
import { Topics, type IndexStats, type IndexStatus, type Project } from '@cic/protocol';
import type { Hub } from '../hub.js';
import { ALWAYS_SKIP_DIRS, IgnoreMatcher, MAX_FILE_BYTES, discoverFiles } from './discover.js';
import { prepareFile, type Prepared } from './prepare.js';
import type { IndexStore } from './store.js';
import { IndexWorkers } from './workers.js';

export interface IndexLogger {
  warn(obj: unknown, msg?: string): void;
  error(obj: unknown, msg?: string): void;
}

const PROGRESS_INTERVAL_MS = 150;
const WATCH_DEBOUNCE_MS = 300;
const TX_BATCH = 50;
/** Links written per transaction: small enough that terminals don't notice. */
const LINK_BATCH = 2000;
/** Below this many files, parsing them here is quicker than waking the workers. */
const WORKER_FILES = 40;

const yieldToLoop = () => new Promise<void>((r) => setImmediate(r));

interface ProjectState {
  status: IndexStatus;
  /** Serialises jobs: every job chains onto the previous one. */
  queue: Promise<unknown>;
  matcher: IgnoreMatcher;
  watcher: FSWatcher | null;
  pending: Set<string>;
  pendingFull: boolean;
  timer: NodeJS.Timeout | null;
}

/**
 * Keeps each project's snippet index up to date: a full pass on open (reusing
 * unchanged files from the database) and incremental passes from file events.
 * Indexing only reads and parses files; it never executes anything in the project.
 */
export class IndexService {
  private readonly states = new Map<string, ProjectState>();
  private readonly indexedListeners = new Set<(projectId: string) => void>();
  private closed = false;

  /** Called after every pass that changed a project's snippets (the index is up to date). */
  onIndexed(fn: (projectId: string) => void): void {
    this.indexedListeners.add(fn);
  }

  constructor(
    private readonly store: IndexStore,
    private readonly hub: Hub,
    private readonly log: IndexLogger,
    /** Background threads, shared with the universe layout. */
    readonly workers: IndexWorkers = new IndexWorkers(),
  ) {}

  private state(project: Project): ProjectState {
    let s = this.states.get(project.id);
    if (!s) {
      s = {
        status: {
          projectId: project.id,
          state: 'idle',
          phase: null,
          done: 0,
          total: 0,
          error: null,
          stats: this.store.loadStats(project.id),
        },
        queue: Promise.resolve(),
        matcher: new IgnoreMatcher(project.root),
        watcher: null,
        pending: new Set(),
        pendingFull: false,
        timer: null,
      };
      if (s.status.stats) s.status.state = 'ready';
      this.states.set(project.id, s);
    }
    return s;
  }

  status(project: Project): IndexStatus {
    return { ...this.state(project).status };
  }

  private publish(s: ProjectState) {
    this.hub.broadcast(Topics.indexStatus, { ...s.status });
  }

  /** Queue a full pass (unchanged files are reused unless `force`). Resolves when it finishes. */
  index(project: Project, opts: { force?: boolean } = {}): Promise<IndexStatus> {
    const s = this.state(project);
    const job = s.queue.then(() => this.runFull(project, s, opts.force ?? false));
    s.queue = job.catch(() => undefined);
    return job;
  }

  /** Re-index specific files now (e.g. after CIC itself wrote them); resolves when linked. */
  reindexFiles(project: Project, paths: string[]): Promise<void> {
    const st = this.state(project);
    const job = st.queue.then(() => this.runIncremental(project, st, paths));
    st.queue = job.catch(() => undefined);
    return job;
  }

  /** Index on open and keep watching for changes. */
  open(project: Project): IndexStatus {
    const s = this.state(project);
    void this.index(project).catch(() => undefined);
    if (!s.watcher && !this.closed) this.startWatching(project, s);
    return this.status(project);
  }

  forget(projectId: string): void {
    const s = this.states.get(projectId);
    if (!s) return;
    if (s.timer) clearTimeout(s.timer);
    void s.watcher?.close();
    this.states.delete(projectId);
  }

  async close(): Promise<void> {
    this.closed = true;
    const pending: Promise<unknown>[] = [];
    for (const s of this.states.values()) {
      if (s.timer) clearTimeout(s.timer);
      if (s.watcher) pending.push(s.watcher.close());
      pending.push(s.queue);
    }
    await Promise.allSettled(pending);
    await this.workers.close();
  }

  /** Resolves once all queued work for a project is done (tests). */
  async idle(projectId: string): Promise<void> {
    const s = this.states.get(projectId);
    if (!s) return;
    for (;;) {
      if (s.timer) {
        await new Promise((r) => setTimeout(r, 20));
        continue;
      }
      const q = s.queue;
      await q;
      if (q === s.queue && !s.timer) return;
    }
  }

  // ---------------------------------------------------------------- full pass

  private async runFull(project: Project, s: ProjectState, forceRequested: boolean): Promise<IndexStatus> {
    const started = Date.now();
    // Results cached by an older extractor are re-extracted even if files are unchanged.
    const force = forceRequested || this.store.extractorVersion(project.id) !== EXTRACTOR_VERSION;
    s.status = { ...s.status, state: 'indexing', phase: 'discover', done: 0, total: 0, error: null };
    this.publish(s);
    try {
      if (!fs.existsSync(project.root)) throw new Error(`Project folder is missing: ${project.root}`);
      s.matcher = new IgnoreMatcher(project.root);
      const { files, skipped } = await discoverFiles(project.root, s.matcher);
      const existing = this.store.fileRows(project.id);
      s.status = { ...s.status, phase: 'parse', total: files.length };
      this.publish(s);

      let lastPublish = Date.now();
      // Did any stored extract change? If not, the links are still valid and linking is skipped.
      let changed = force;
      const stale = files.filter((f) => {
        const prev = existing.get(f.path);
        return force || !prev || prev.size !== f.size || prev.mtime_ms !== f.mtimeMs;
      });
      const inWorkers = stale.length > WORKER_FILES;
      s.status.done = files.length - stale.length;
      for (let i = 0; i < stale.length; i += TX_BATCH) {
        const batch = stale.slice(i, i + TX_BATCH);
        const input = (f: (typeof batch)[number]) => ({ root: project.root, rel: f.path, prevHash: existing.get(f.path)?.hash ?? null, force });
        const results: Prepared[] = [];
        if (inWorkers) results.push(...(await Promise.all(batch.map((f) => this.workers.run('prepare', input(f))))));
        else {
          for (const f of batch) {
            results.push(await prepareFile(input(f)));
            await yieldToLoop();
          }
        }
        this.store.transaction(() => results.forEach((r, j) => this.apply(project.id, batch[j]!.path, batch[j]!.size, batch[j]!.mtimeMs, r)));
        if (results.some((r) => r.op !== 'touch')) changed = true;
        s.status.done += batch.length;
        if (Date.now() - lastPublish > PROGRESS_INTERVAL_MS) {
          lastPublish = Date.now();
          this.publish(s);
        }
        await yieldToLoop();
      }

      const present = new Set(files.map((f) => f.path));
      this.store.transaction(() => {
        for (const sk of skipped) {
          present.add(sk.path);
          if (existing.get(sk.path)?.reason !== sk.reason) changed = true;
          const st = safeStat(path.join(project.root, sk.path));
          this.store.putSkipped(project.id, sk.path, st?.size ?? 0, st?.mtimeMs ?? 0, sk.reason);
        }
        for (const p of existing.keys()) {
          if (!present.has(p)) {
            this.store.deleteFile(project.id, p);
            changed = true;
          }
        }
      });

      if (changed || !s.status.stats) await this.link(project, s, started);
      else {
        s.status = { ...s.status, state: 'ready', phase: null, done: s.status.total, error: null };
        this.publish(s);
      }
    } catch (err) {
      this.log.error({ err, project: project.id }, 'indexing failed');
      s.status = { ...s.status, state: 'error', phase: null, error: err instanceof Error ? err.message : String(err) };
      this.publish(s);
    }
    return { ...s.status };
  }

  /** Store what `prepareFile` found (inside a transaction). */
  private apply(projectId: string, rel: string, size: number, mtimeMs: number, r: Prepared): void {
    switch (r.op) {
      case 'gone':
        return this.store.deleteFile(projectId, rel);
      case 'touch':
        return this.store.touchFile(projectId, rel, size, mtimeMs);
      case 'skip':
        if (r.reason === 'parse_error') this.log.warn({ file: rel }, 'extraction failed');
        return this.store.putSkipped(projectId, rel, size, mtimeMs, r.reason, r.hash);
      case 'index':
        return this.store.putIndexed(projectId, size, mtimeMs, r.hash, r.extract, r.text);
    }
  }

  /** Recompute all edges from the stored per-file extracts, then publish stats. */
  private async link(project: Project, s: ProjectState, started: number) {
    s.status = { ...s.status, phase: 'link' };
    this.publish(s);
    const { put, remove } = await this.workers.run('link', { dbFile: this.store.file(), projectId: project.id });
    const inBatches = async <T>(items: T[], write: (batch: T[]) => void) => {
      for (let i = 0; i < items.length; i += LINK_BATCH) {
        if (this.states.get(project.id) !== s) return; // the project was removed meanwhile
        this.store.transaction(() => write(items.slice(i, i + LINK_BATCH)));
        await yieldToLoop();
      }
    };
    await inBatches(remove, (b) => this.store.deleteEdges(project.id, b));
    await inBatches(put, (b) => this.store.putEdges(project.id, b));
    if (this.states.get(project.id) !== s) return;
    const counts = this.store.counts(project.id);
    const languages = this.store.languageBreakdown(project.id);
    const stats: IndexStats = {
      files: languages.reduce((n, l) => n + l.files, 0),
      snippets: counts.snippets,
      edges: counts.edges,
      skipped: this.store.skippedBreakdown(project.id),
      languages,
      durationMs: Date.now() - started,
      indexedAt: Date.now(),
    };
    this.store.saveStats(project.id, stats, EXTRACTOR_VERSION);
    s.status = { ...s.status, state: 'ready', phase: null, done: s.status.total, error: null, stats };
    this.publish(s);
    for (const fn of this.indexedListeners) {
      try {
        fn(project.id);
      } catch (err) {
        this.log.error({ err }, 'index listener failed');
      }
    }
  }

  // ---------------------------------------------------------------- watching

  private startWatching(project: Project, s: ProjectState) {
    const root = project.root;
    const relOf = (abs: string) => path.relative(root, abs).split(path.sep).join('/');
    s.watcher = watch(root, {
      ignoreInitial: true,
      followSymlinks: false,
      ignored: (abs, stats) => {
        const rel = relOf(abs);
        if (!rel || rel.startsWith('..')) return false;
        if (rel.split('/').some((seg) => ALWAYS_SKIP_DIRS.has(seg))) return true;
        return s.matcher.ignores(rel, stats?.isDirectory() ?? false);
      },
    });
    const onChange = (abs: string) => {
      const rel = relOf(abs);
      if (!rel || rel.startsWith('..')) return;
      if (rel === '.gitignore' || rel.endsWith('/.gitignore')) s.pendingFull = true;
      s.pending.add(rel);
      if (s.timer) clearTimeout(s.timer);
      s.timer = setTimeout(() => {
        s.timer = null;
        this.flush(project, s);
      }, WATCH_DEBOUNCE_MS);
    };
    s.watcher.on('add', onChange).on('change', onChange).on('unlink', onChange).on('unlinkDir', onChange);
    s.watcher.on('error', (err) => this.log.warn({ err, project: project.id }, 'file watcher error'));
  }

  private flush(project: Project, s: ProjectState) {
    if (s.pendingFull) {
      s.pendingFull = false;
      s.pending.clear();
      void this.index(project).catch(() => undefined);
      return;
    }
    const paths = [...s.pending];
    s.pending.clear();
    const job = s.queue.then(() => this.runIncremental(project, s, paths));
    s.queue = job.catch(() => undefined);
  }

  private async runIncremental(project: Project, s: ProjectState, paths: string[]) {
    const started = Date.now();
    try {
      const existing = this.store.fileRows(project.id);
      const writes: (() => void)[] = [];
      let changed = false;
      for (const rel of paths) {
        const st = lstatSafe(path.join(project.root, rel));
        if (!st) {
          // Deleted file, or deleted directory: drop everything beneath it.
          for (const p of existing.keys()) {
            if (p !== rel && !p.startsWith(`${rel}/`)) continue;
            writes.push(() => this.store.deleteFile(project.id, p));
            changed = true;
          }
          continue;
        }
        if (!st.isFile() || s.matcher.ignores(rel, false)) continue;
        const r: Prepared = st.size > MAX_FILE_BYTES
          ? { op: 'skip', reason: 'too_large', hash: null }
          : await prepareFile({ root: project.root, rel, prevHash: existing.get(rel)?.hash ?? null, force: false });
        writes.push(() => this.apply(project.id, rel, st.size, st.mtimeMs, r));
        if (r.op !== 'touch') changed = true;
      }
      if (writes.length === 0) return;
      this.store.transaction(() => writes.forEach((w) => w()));
      if (!changed) return; // contents unchanged (e.g. only the mtime moved)
      s.status = { ...s.status, state: 'indexing', total: paths.length, done: paths.length };
      await this.link(project, s, started);
    } catch (err) {
      this.log.error({ err, project: project.id }, 'incremental indexing failed');
    }
  }
}

/** Like discovery, never follow a symlink: it could point outside the project. */
function lstatSafe(p: string): fs.Stats | null {
  try {
    return fs.lstatSync(p);
  } catch {
    return null;
  }
}

function safeStat(p: string): fs.Stats | null {
  try {
    return fs.statSync(p);
  } catch {
    return null;
  }
}
