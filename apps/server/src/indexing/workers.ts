import { createRequire } from 'node:module';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import type { WorkerTasks } from './worker.js';

/** An unused worker keeps parsers and buffers in memory: stop it after this long. */
const IDLE_MS = 60_000;

function startWorker(): Worker {
  // Built: plain JavaScript next to this file. From source (dev server, tests): load TypeScript through tsx.
  if (!import.meta.url.endsWith('.ts')) {
    return new Worker(new URL('./worker.js', import.meta.url), { execArgv: ['--disable-warning=ExperimentalWarning'] });
  }
  const tsx = pathToFileURL(createRequire(import.meta.url).resolve('tsx/esm')).href;
  return new Worker(new URL('./worker.ts', import.meta.url), { execArgv: ['--disable-warning=ExperimentalWarning', '--conditions=source', '--import', tsx] });
}

interface Job {
  resolve(v: unknown): void;
  reject(e: Error): void;
}

/** One background thread, started on first use and stopped when idle. */
class Lane {
  private worker: Worker | null = null;
  private readonly jobs = new Map<number, Job>();
  private seq = 0;
  private idle: NodeJS.Timeout | null = null;

  get load(): number {
    return this.jobs.size;
  }

  run<K extends keyof WorkerTasks>(task: K, input: WorkerTasks[K]['input']): Promise<WorkerTasks[K]['output']> {
    if (this.idle) clearTimeout(this.idle);
    this.idle = null;
    const w = (this.worker ??= this.start());
    w.ref();
    return new Promise((resolve, reject) => {
      const id = ++this.seq;
      this.jobs.set(id, { resolve: resolve as Job['resolve'], reject });
      w.postMessage({ id, task, input });
    });
  }

  private start(): Worker {
    const w = startWorker();
    w.on('message', (m: { id: number; result?: unknown; error?: string }) => {
      const job = this.jobs.get(m.id);
      this.jobs.delete(m.id);
      if (m.error === undefined) job?.resolve(m.result);
      else job?.reject(new Error(m.error));
      if (this.jobs.size > 0) return;
      w.unref();
      this.idle = setTimeout(() => void this.stop(), IDLE_MS);
      this.idle.unref();
    });
    // A crash (say, out of memory) fails what it was doing; the next job starts a new worker.
    const gone = (err: Error) => {
      if (this.worker === w) this.worker = null;
      for (const j of this.jobs.values()) j.reject(err);
      this.jobs.clear();
    };
    w.on('error', gone);
    w.on('exit', (code) => {
      if (this.worker === w) gone(new Error(`The indexing worker stopped (exit code ${code}).`));
    });
    return w;
  }

  async stop(): Promise<void> {
    if (this.idle) clearTimeout(this.idle);
    this.idle = null;
    const w = this.worker;
    this.worker = null;
    for (const j of this.jobs.values()) j.reject(new Error('CIC is shutting down'));
    this.jobs.clear();
    await w?.terminate();
  }
}

/** The background threads for indexing. Several parse files side by side; the rest of the work uses one. */
export class IndexWorkers {
  private readonly lanes: Lane[];
  /** Files worth preparing at the same time. */
  readonly parallel: number;

  constructor(size = Math.min(4, Math.max(1, os.availableParallelism() - 2))) {
    this.lanes = Array.from({ length: size }, () => new Lane());
    this.parallel = size;
  }

  run<K extends keyof WorkerTasks>(task: K, input: WorkerTasks[K]['input']): Promise<WorkerTasks[K]['output']> {
    const lane = this.lanes.reduce((a, b) => (b.load < a.load ? b : a));
    return lane.run(task, input);
  }

  async close(): Promise<void> {
    await Promise.all(this.lanes.map((l) => l.stop()));
  }
}
