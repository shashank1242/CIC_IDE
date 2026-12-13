import { buildUniverse, type Edge } from '@cic/indexer';
import type { GraphNode, SnippetSummary, UniverseGraph } from '@cic/protocol';
import type { IndexStore } from './indexing/store.js';
import type { IndexWorkers } from './indexing/workers.js';

/** The universe of a project before anyone's pinned positions: everything but `version`. */
export type UniverseLayout = Omit<UniverseGraph, 'nodes' | 'version'> & { nodes: Omit<GraphNode, 'pinned'>[] };

/** Place every snippet. Pure and slow on large projects: run it in a worker. */
export function layoutUniverse(summaries: SnippetSummary[], edges: Edge[]): UniverseLayout {
  const u = buildUniverse(summaries, edges);
  const byId = new Map(summaries.map((s) => [s.id, s]));
  return {
    nodes: u.nodes.map((n) => {
      const s = byId.get(n.id)!;
      return {
        id: n.id,
        name: s.name,
        qualifiedName: s.qualifiedName,
        kind: s.kind,
        lang: s.lang,
        file: s.file,
        startLine: s.startLine,
        endLine: s.endLine,
        parentId: s.parentId,
        x: n.x,
        y: n.y,
        depth: n.depth,
        galaxy: n.galaxy,
        entry: n.entry,
        dark: n.dark,
        cycle: n.cycle,
        degIn: n.degIn,
        degOut: n.degOut,
        loc: n.loc,
      };
    }),
    edges: edges.map((e) => [e.from, e.to, e.kind, e.weight] as [string, string, typeof e.kind, number]),
    galaxies: u.galaxies,
    galaxyLinks: u.galaxyLinks,
    maxDepth: u.maxDepth,
    ringGap: u.ringGap,
  };
}

/**
 * Lays out the universe of a project's index and caches it per index version;
 * pinned (user-dragged) positions are merged on every request.
 */
export class GraphService {
  private readonly cache = new Map<string, { version: number; layout: Promise<UniverseLayout> }>();

  constructor(
    private readonly store: IndexStore,
    private readonly workers: IndexWorkers,
  ) {}

  private layout(projectId: string, version: number): Promise<UniverseLayout> {
    const cached = this.cache.get(projectId);
    if (cached?.version === version) return cached.layout;
    const entry = { version, layout: this.workers.run('universe', { dbFile: this.store.file(), projectId }) };
    entry.layout.catch(() => {
      if (this.cache.get(projectId) === entry) this.cache.delete(projectId); // try again next time
    });
    this.cache.set(projectId, entry);
    return entry.layout;
  }

  async get(projectId: string, version: number): Promise<UniverseGraph> {
    const base = await this.layout(projectId, version);
    const pins = this.store.positions(projectId);
    return {
      ...base,
      version,
      nodes: base.nodes.map((n) => {
        const p = pins.get(n.id);
        return p ? { ...n, x: p.x, y: p.y, pinned: true } : { ...n, pinned: false };
      }),
    };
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
