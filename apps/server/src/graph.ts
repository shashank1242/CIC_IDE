import { buildUniverse, type Edge } from '@cic/indexer';
import type { SnippetSummary } from '@cic/protocol';
import type { IndexStore } from './indexing/store.js';
import type { IndexWorkers } from './indexing/workers.js';

/** The shape of a project in a few lines: what agents are told when they start. */
export interface Overview {
  /** Where the code starts, busiest first. */
  entryPoints: string[];
  /** Clusters of code that belong together by their links, largest first. */
  clusters: { label: string; area: string; size: number }[];
}

/** Pure and slow on large projects: run it in a worker. */
export function overviewOf(summaries: SnippetSummary[], edges: Edge[]): Overview {
  const u = buildUniverse(summaries, edges);
  const kinds = new Map(summaries.map((s) => [s.id, s.kind]));
  return {
    entryPoints: u.nodes.filter((n) => n.entry && kinds.get(n.id) !== 'block').sort((a, b) => b.degOut - a.degOut).slice(0, 25).map((n) => n.id),
    clusters: u.galaxies.slice(0, 15).map((g) => ({ label: g.label, area: g.area, size: g.size })),
  };
}

/** Answers questions about a project's links, cached per index version. */
export class GraphService {
  private readonly cache = new Map<string, { version: number; overview: Promise<Overview> }>();

  constructor(
    private readonly store: IndexStore,
    private readonly workers: IndexWorkers,
  ) {}

  overview(projectId: string, version: number): Promise<Overview> {
    const cached = this.cache.get(projectId);
    if (cached?.version === version) return cached.overview;
    const entry = { version, overview: this.workers.run('overview', { dbFile: this.store.file(), projectId }) };
    entry.overview.catch(() => {
      if (this.cache.get(projectId) === entry) this.cache.delete(projectId); // try again next time
    });
    this.cache.set(projectId, entry);
    return entry.overview;
  }

  private readonly links = new Map<string, LinkIndex>();

  /** Directed link index for path/impact queries, cached per index version. */
  linkIndex(projectId: string, version: number): LinkIndex {
    let l = this.links.get(projectId);
    if (!l || l.version !== version) {
      l = new LinkIndex(version, this.store.allEdges(projectId));
      this.links.set(projectId, l);
    }
    return l;
  }

  forget(projectId: string): void {
    this.cache.delete(projectId);
    this.links.delete(projectId);
  }
}

export class LinkIndex {
  readonly out = new Map<string, { to: string; kind: string }[]>();
  readonly inn = new Map<string, { from: string; kind: string }[]>();

  constructor(readonly version: number, edges: { from: string; to: string; kind: string }[]) {
    for (const e of edges) {
      if (!this.out.has(e.from)) this.out.set(e.from, []);
      this.out.get(e.from)!.push({ to: e.to, kind: e.kind });
      if (!this.inn.has(e.to)) this.inn.set(e.to, []);
      this.inn.get(e.to)!.push({ from: e.from, kind: e.kind });
    }
  }

  /** Undirected shortest path. */
  path(from: string, to: string): string[] | null {
    if (from === to) return [from];
    const prev = new Map<string, string>([[from, from]]);
    let frontier = [from];
    while (frontier.length) {
      const next: string[] = [];
      for (const v of frontier) {
        const ns = [...(this.out.get(v) ?? []).map((x) => x.to), ...(this.inn.get(v) ?? []).map((x) => x.from)];
        for (const w of ns) {
          if (prev.has(w)) continue;
          prev.set(w, v);
          if (w === to) {
            const path = [to];
            for (let c = to; c !== from; ) {
              c = prev.get(c)!;
              path.unshift(c);
            }
            return path;
          }
          next.push(w);
        }
      }
      frontier = next;
    }
    return null;
  }

  /**
   * Everything upstream of a snippet (callers, referrers, importers, containers),
   * plus the test snippets pointing at any of them.
   */
  impact(id: string, depth: number): { affected: string[]; tests: string[] } {
    const seen = new Set([id]);
    const tests = new Set<string>();
    let frontier = [id];
    for (let d = 0; d < depth && frontier.length; d++) {
      const next: string[] = [];
      for (const v of frontier) {
        for (const { from, kind } of this.inn.get(v) ?? []) {
          if (kind === 'tests') {
            tests.add(from);
            continue;
          }
          if (seen.has(from)) continue;
          seen.add(from);
          next.push(from);
        }
      }
      frontier = next;
    }
    for (const v of seen) for (const { from, kind } of this.inn.get(v) ?? []) if (kind === 'tests') tests.add(from);
    seen.delete(id);
    return { affected: [...seen], tests: [...tests] };
  }
}
