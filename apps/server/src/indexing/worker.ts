/**
 * Background thread for the heavy, pure parts of indexing: parsing files, linking a whole
 * project and reading its overall shape. On a large project those take seconds, and on the
 * main thread that would freeze every terminal. It only ever reads the database.
 */
import { DatabaseSync } from 'node:sqlite';
import { parentPort } from 'node:worker_threads';
import { resolveProject, type Edge } from '@cic/indexer';
import { expertOn, type ExpertInput } from '../expert.js';
import type { Careful, Piece } from '@cic/protocol';
import { aboutAll, snippetTies, type AboutInput, type TiesInput, type Words } from '../about.js';
import { overviewOf, type Overview } from '../graph.js';
import type { FileMap } from '../parts.js';
import { drawFiles, type DrawnFile, type PictureInput } from '../picture.js';
import { prepareFile, type PrepareInput, type Prepared } from './prepare.js';
import { IndexStore } from './store.js';

export interface DbInput {
  dbFile: string;
  projectId: string;
}
/** How a project's links differ from the stored ones (usually by a handful). */
export interface LinkDiff {
  put: Edge[];
  remove: Edge[];
}
export interface WorkerTasks {
  prepare: { input: PrepareInput; output: Prepared };
  link: { input: DbInput; output: LinkDiff };
  overview: { input: DbInput; output: Overview };
  files: { input: DbInput; output: FileMap };
  picture: { input: PictureInput; output: DrawnFile[] };
  about: { input: AboutInput; output: (Words | null)[] };
  expert: { input: ExpertInput; output: { careful: Careful[]; pieces: Piece[]; usedIn: Record<string, number> } };
  ties: { input: TiesInput; output: { uses: { id: string; label: string }[]; usedBy: { id: string; label: string }[] } };
}

/** Read with one consistent view of the database, and let go of the file afterwards. */
function reading<T>({ dbFile }: DbInput, fn: (store: IndexStore) => T): T {
  const db = new DatabaseSync(dbFile, { readOnly: true });
  try {
    db.exec('PRAGMA busy_timeout = 5000; PRAGMA cache_size = -65536; BEGIN');
    return fn(new IndexStore(db));
  } finally {
    db.close();
  }
}

export function diffEdges(old: Edge[], next: Edge[]): LinkDiff {
  const key = (e: Edge) => `${e.from}|${e.to}|${e.kind}`;
  const before = new Map(old.map((e) => [key(e), e]));
  const put: Edge[] = [];
  for (const e of next) {
    const k = key(e);
    if (before.get(k)?.weight !== e.weight) put.push(e);
    before.delete(k);
  }
  return { put, remove: [...before.values()] };
}

const run: { [K in keyof WorkerTasks]: (input: WorkerTasks[K]['input']) => WorkerTasks[K]['output'] | Promise<WorkerTasks[K]['output']> } = {
  prepare: prepareFile,
  link: (input) => reading(input, (s) => diffEdges(s.allEdges(input.projectId), resolveProject(s.allExtracts(input.projectId)).edges)),
  overview: (input) => reading(input, (s) => overviewOf(s.allSummaries(input.projectId), s.allEdges(input.projectId))),
  files: (input) => reading(input, (s) => s.fileMap(input.projectId)),
  picture: (input) => reading(input, (s) => drawFiles(s, input)),
  about: (input) => reading(input, (s) => aboutAll(s, input)),
  expert: (input) => reading(input, (s) => expertOn(s, input)),
  ties: (input) => reading(input, (s) => snippetTies(s, input)),
};

parentPort?.on('message', ({ id, task, input }: { id: number; task: keyof WorkerTasks; input: never }) => {
  void Promise.resolve()
    .then(() => run[task](input))
    .then(
      (result) => parentPort!.postMessage({ id, result }),
      (err) => parentPort!.postMessage({ id, error: err instanceof Error ? err.message : String(err) }),
    );
});
