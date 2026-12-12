import type { EdgeKind } from '@cic/protocol';

export interface LinkRecord {
  from: string;
  to: string;
  kind: EdgeKind;
  weight: number;
}

/**
 * Compact (CSR) adjacency over all snippet links. Large universes keep links
 * here instead of in the render graph: traversal (paths, focus, neighbours)
 * reads this, and only the links worth drawing are added to the graph.
 */
export class Adjacency {
  private readonly index = new Map<string, number>();
  private readonly offsets: Int32Array;
  private readonly other: Int32Array;
  /** Index into `links` for each adjacency slot. */
  private readonly link: Int32Array;
  private readonly links: LinkRecord[];

  constructor(readonly ids: string[], edges: readonly (readonly [string, string, EdgeKind, number])[]) {
    ids.forEach((id, i) => this.index.set(id, i));
    const n = ids.length;
    const degree = new Int32Array(n + 1);
    this.links = [];
    for (const [from, to, kind, weight] of edges) {
      const a = this.index.get(from);
      const b = this.index.get(to);
      if (a === undefined || b === undefined || a === b) continue;
      this.links.push({ from, to, kind, weight });
      degree[a]!++;
      degree[b]!++;
    }
    this.offsets = new Int32Array(n + 1);
    for (let i = 0; i < n; i++) this.offsets[i + 1] = this.offsets[i]! + degree[i]!;
    this.other = new Int32Array(this.offsets[n]!);
    this.link = new Int32Array(this.offsets[n]!);
    const fill = this.offsets.slice(0, n);
    this.links.forEach((l, li) => {
      const a = this.index.get(l.from)!;
      const b = this.index.get(l.to)!;
      this.other[fill[a]!] = b;
      this.link[fill[a]!++] = li;
      this.other[fill[b]!] = a;
      this.link[fill[b]!++] = li;
    });
  }

  get linkCount(): number {
    return this.links.length;
  }

  /** Every link, once. */
  forEachLink(fn: (link: LinkRecord) => void): void {
    for (const l of this.links) fn(l);
  }

  has(id: string): boolean {
    return this.index.has(id);
  }

  /** Distinct neighbours, either direction. */
  neighbors(id: string): string[] {
    const i = this.index.get(id);
    if (i === undefined) return [];
    const out = new Set<string>();
    for (let k = this.offsets[i]!; k < this.offsets[i + 1]!; k++) out.add(this.ids[this.other[k]!]!);
    return [...out];
  }

  /** Links touching a snippet, each once. */
  incident(id: string, limit = Infinity): LinkRecord[] {
    const i = this.index.get(id);
    if (i === undefined) return [];
    const out: LinkRecord[] = [];
    for (let k = this.offsets[i]!; k < this.offsets[i + 1]! && out.length < limit; k++) out.push(this.links[this.link[k]!]!);
    return out;
  }

  /** The link between two snippets, if any (either direction). */
  between(a: string, b: string): LinkRecord | null {
    for (const l of this.incident(a)) if ((l.from === a && l.to === b) || (l.from === b && l.to === a)) return l;
    return null;
  }

  /** Undirected BFS shortest path (null when unconnected). */
  shortestPath(from: string, to: string): string[] | null {
    if (!this.has(from) || !this.has(to)) return null;
    if (from === to) return [from];
    const prev = new Map<string, string>([[from, from]]);
    let frontier = [from];
    while (frontier.length) {
      const next: string[] = [];
      for (const v of frontier) {
        for (const w of this.neighbors(v)) {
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

  /** Snippets within `hops` links of a snippet. */
  neighbourhood(start: string, hops: number): Set<string> {
    const seen = new Set([start]);
    let frontier = [start];
    for (let h = 0; h < hops; h++) {
      const next: string[] = [];
      for (const v of frontier) {
        for (const w of this.neighbors(v)) {
          if (seen.has(w)) continue;
          seen.add(w);
          next.push(w);
        }
      }
      frontier = next;
    }
    return seen;
  }
}
