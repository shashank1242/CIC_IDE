import { createRequire } from 'node:module';
import { UndirectedGraph } from 'graphology';
import type * as LouvainModule from 'graphology-communities-louvain';

// graphology-communities-louvain is CommonJS-only and its typings declare `export default`;
// under nodenext that types as a namespace, so load it with require and type the real export.
const require = createRequire(import.meta.url);
const louvain = require('graphology-communities-louvain') as typeof LouvainModule.default.default;
import type { EdgeKind, SnippetKind } from './model.js';

/**
 * The "universe": every snippet placed around a single Origin.
 *
 * - Entry points are the sources of the call/reference graph (nothing points at
 *   them; for cycles, every member of a source cycle). Origin links to them.
 * - Depth is the BFS distance from Origin along outgoing edges.
 * - Unreachable snippets (no links at all) are "dark matter" on the outer ring.
 * - Galaxies are Louvain communities of the link graph, so related code clusters
 *   regardless of folders.
 * - Layout is radial: ring = depth, angular sector = galaxy.
 *
 * Everything here is deterministic for the same input.
 */

export interface UniverseSnippet {
  id: string;
  kind: SnippetKind;
  name: string;
  file: string;
  startLine: number;
  endLine: number;
  parentId: string | null;
}

export interface UniverseEdge {
  from: string;
  to: string;
  kind: EdgeKind;
  weight: number;
}

export interface UniverseNode {
  id: string;
  x: number;
  y: number;
  /** 1 = entry point; maxDepth + 1 for dark matter. */
  depth: number;
  galaxy: number;
  entry: boolean;
  dark: boolean;
  /** Member of a dependency cycle (strongly connected component > 1). */
  cycle: boolean;
  degIn: number;
  degOut: number;
  loc: number;
}

export interface Galaxy {
  id: number;
  /** Name of its most connected snippet. */
  label: string;
  /** Dominant directory of its members. */
  area: string;
  size: number;
  x: number;
  y: number;
  radius: number;
}

export interface Universe {
  nodes: UniverseNode[];
  galaxies: Galaxy[];
  /** Aggregated links between galaxies (for the zoomed-out view). */
  galaxyLinks: { from: number; to: number; weight: number }[];
  maxDepth: number;
  ringGap: number;
}

export const RING_GAP = 120;
const NODE_SPACING = 9;
const MIN_GALAXY_SIZE = 3;

/** Small seeded PRNG so Louvain gives the same galaxies every time. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const dirOf = (file: string) => (file.includes('/') ? file.slice(0, file.lastIndexOf('/')) : '.');

/** Tarjan's strongly connected components, iterative (no stack overflow on deep graphs). */
function stronglyConnected(n: number, out: number[][]): number[] {
  const index = new Int32Array(n).fill(-1);
  const low = new Int32Array(n);
  const onStack = new Uint8Array(n);
  const comp = new Int32Array(n).fill(-1);
  const stack: number[] = [];
  let counter = 0;
  let compCount = 0;
  for (let root = 0; root < n; root++) {
    if (index[root] !== -1) continue;
    const work: [number, number][] = [[root, 0]];
    while (work.length) {
      const frame = work[work.length - 1]!;
      const v = frame[0];
      if (frame[1] === 0) {
        index[v] = low[v] = counter++;
        stack.push(v);
        onStack[v] = 1;
      }
      const edges = out[v]!;
      if (frame[1] < edges.length) {
        const w = edges[frame[1]++]!;
        if (index[w] === -1) work.push([w, 0]);
        else if (onStack[w]) low[v] = Math.min(low[v]!, index[w]!);
        continue;
      }
      work.pop();
      if (work.length) {
        const parent = work[work.length - 1]![0];
        low[parent] = Math.min(low[parent]!, low[v]!);
      }
      if (low[v] === index[v]) {
        let w: number;
        do {
          w = stack.pop()!;
          onStack[w] = 0;
          comp[w] = compCount;
        } while (w !== v);
        compCount++;
      }
    }
  }
  return Array.from(comp);
}

export function buildUniverse(snippets: UniverseSnippet[], edges: UniverseEdge[]): Universe {
  const n = snippets.length;
  if (n === 0) return { nodes: [], galaxies: [], galaxyLinks: [], maxDepth: 0, ringGap: RING_GAP };
  // Stable order so results don't depend on query order.
  const sorted = [...snippets].sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.startLine - b.startLine || (a.id < b.id ? -1 : 1)));
  const idx = new Map(sorted.map((s, i) => [s.id, i]));

  // ---- adjacency
  const out: number[][] = Array.from({ length: n }, () => []);
  const inn: number[][] = Array.from({ length: n }, () => []);
  const undirected = new Map<string, number>();
  for (const e of edges) {
    const a = idx.get(e.from);
    const b = idx.get(e.to);
    if (a === undefined || b === undefined || a === b) continue;
    out[a]!.push(b);
    inn[b]!.push(a);
    const key = a < b ? `${a},${b}` : `${b},${a}`;
    undirected.set(key, (undirected.get(key) ?? 0) + (e.kind === 'contains' ? 2 : Math.max(1, e.weight)));
  }
  for (const list of out) list.sort((x, y) => x - y);

  // ---- cycles and entry points (source components of the condensation)
  const comp = stronglyConnected(n, out);
  const compSize = new Map<number, number>();
  for (const c of comp) compSize.set(c, (compSize.get(c) ?? 0) + 1);
  const compHasIncoming = new Set<number>();
  for (let v = 0; v < n; v++) for (const w of out[v]!) if (comp[v] !== comp[w]) compHasIncoming.add(comp[w]!);
  const linked = (v: number) => out[v]!.length > 0 || inn[v]!.length > 0;
  const entries: number[] = [];
  for (let v = 0; v < n; v++) if (linked(v) && !compHasIncoming.has(comp[v]!)) entries.push(v);

  // ---- depth by BFS from Origin
  const depth = new Int32Array(n).fill(0);
  const bfsParent = new Int32Array(n).fill(-1);
  let frontier = entries.slice();
  for (const v of frontier) depth[v] = 1;
  let maxDepth = frontier.length ? 1 : 0;
  while (frontier.length) {
    const next: number[] = [];
    for (const v of frontier) {
      for (const w of out[v]!) {
        if (depth[w] === 0) {
          depth[w] = depth[v]! + 1;
          bfsParent[w] = v;
          next.push(w);
        }
      }
    }
    if (next.length) maxDepth = depth[next[0]!]!;
    frontier = next;
  }
  const darkDepth = maxDepth + 1;
  for (let v = 0; v < n; v++) if (depth[v] === 0) depth[v] = darkDepth;

  // ---- galaxies: Louvain on the undirected link graph
  const g = new UndirectedGraph();
  for (let v = 0; v < n; v++) g.addNode(String(v));
  for (const [key, w] of undirected) {
    const [a, b] = key.split(',');
    g.addEdge(a!, b!, { weight: w });
  }
  const raw: Record<string, number> = g.size > 0 ? louvain(g, { rng: mulberry32(42), getEdgeWeight: 'weight' }) : {};
  const community = new Int32Array(n);
  for (let v = 0; v < n; v++) community[v] = raw[String(v)] ?? -1;

  // Fold tiny communities into their most connected neighbour community.
  const members = new Map<number, number[]>();
  const rebuild = () => {
    members.clear();
    for (let v = 0; v < n; v++) {
      const c = community[v]!;
      if (c < 0) continue;
      if (!members.has(c)) members.set(c, []);
      members.get(c)!.push(v);
    }
  };
  rebuild();
  for (const [c, vs] of [...members].sort((a, b) => a[1].length - b[1].length)) {
    if (vs.length >= MIN_GALAXY_SIZE) continue;
    const pull = new Map<number, number>();
    for (const v of vs) {
      for (const w of [...out[v]!, ...inn[v]!]) {
        const cw = community[w]!;
        if (cw !== c && cw >= 0) pull.set(cw, (pull.get(cw) ?? 0) + 1);
      }
    }
    const best = [...pull].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0];
    if (best) for (const v of vs) community[v] = best[0];
  }

  // Unlinked snippets join the galaxy that holds most of their file, else one for their directory.
  rebuild();
  const fileCommunity = new Map<string, Map<number, number>>();
  for (let v = 0; v < n; v++) {
    const c = community[v]!;
    if (!linked(v) || c < 0) continue;
    const f = sorted[v]!.file;
    if (!fileCommunity.has(f)) fileCommunity.set(f, new Map());
    const m = fileCommunity.get(f)!;
    m.set(c, (m.get(c) ?? 0) + 1);
  }
  const byDir = new Map<string, number[]>();
  for (let v = 0; v < n; v++) {
    if (linked(v) && community[v]! >= 0 && (members.get(community[v]!)?.length ?? 0) >= MIN_GALAXY_SIZE) continue;
    const s = sorted[v]!;
    const byFile = fileCommunity.get(s.file);
    const best = byFile ? [...byFile].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0] : undefined;
    if (best && (members.get(best[0])?.length ?? 0) >= MIN_GALAXY_SIZE) {
      community[v] = best[0];
      continue;
    }
    const dir = dirOf(s.file);
    byDir.set(dir, [...(byDir.get(dir) ?? []), v]);
  }
  // A directory with only a snippet or two joins the one above it, rather than cluttering the sky.
  const parts = (d: string) => (d === '.' ? 0 : d.split('/').length);
  let nextId = community.reduce((m, c) => Math.max(m, c), -1) + 1;
  for (let depth = Math.max(0, ...[...byDir.keys()].map(parts)); depth >= 0; depth--) {
    for (const [dir, vs] of [...byDir].filter(([d]) => parts(d) === depth)) {
      if (vs.length < MIN_GALAXY_SIZE && depth > 0) byDir.set(dirOf(dir), [...(byDir.get(dirOf(dir)) ?? []), ...vs]);
      else {
        for (const v of vs) community[v] = nextId;
        nextId++;
      }
    }
  }
  rebuild();

  // Renumber galaxies 0..k by size (largest first) for stable colors.
  const order = [...members].sort((a, b) => b[1].length - a[1].length || a[1][0]! - b[1][0]!);
  const galaxyOf = new Int32Array(n);
  order.forEach(([, vs], gi) => vs.forEach((v) => (galaxyOf[v] = gi)));

  // ---- layout: galaxies get angular sectors sized by member count
  const k = order.length;
  const total = n;
  // Small galaxies get a visible sliver, but together at most a fifth of the circle: the rest follows size.
  const minAngle = Math.min(0.08, (0.2 * 2 * Math.PI) / Math.max(k, 1));
  const flexible = 2 * Math.PI - minAngle * k;
  const sector: { start: number; width: number }[] = [];
  let angle = -Math.PI / 2;
  for (const [, vs] of order) {
    const width = minAngle + flexible * (vs.length / total);
    sector.push({ start: angle, width });
    angle += width;
  }

  const x = new Float64Array(n);
  const y = new Float64Array(n);
  const theta = new Float64Array(n);
  for (let gi = 0; gi < k; gi++) {
    const vs = order[gi]![1];
    const { start, width } = sector[gi]!;
    const byDepth = new Map<number, number[]>();
    for (const v of vs) {
      const d = depth[v]!;
      if (!byDepth.has(d)) byDepth.set(d, []);
      byDepth.get(d)!.push(v);
    }
    for (const d of [...byDepth.keys()].sort((a, b) => a - b)) {
      const ring = byDepth.get(d)!;
      // Keep families together: order by where the BFS parent sits, then by file and line.
      ring.sort((a, b) => {
        const pa = bfsParent[a]! >= 0 ? theta[bfsParent[a]!]! : -10;
        const pb = bfsParent[b]! >= 0 ? theta[bfsParent[b]!]! : -10;
        return pa - pb || (sorted[a]!.file < sorted[b]!.file ? -1 : sorted[a]!.file > sorted[b]!.file ? 1 : sorted[a]!.startLine - sorted[b]!.startLine);
      });
      const baseR = d === darkDepth ? RING_GAP * (darkDepth + 0.6) : RING_GAP * d;
      const usable = width * 0.86;
      const arc = usable * baseR;
      const bands = Math.max(1, Math.ceil((ring.length * NODE_SPACING) / Math.max(arc, 1)));
      const perBand = Math.ceil(ring.length / bands);
      ring.forEach((v, i) => {
        const band = Math.floor(i / perBand);
        const inBand = i % perBand;
        const countInBand = Math.min(perBand, ring.length - band * perBand);
        const t = countInBand === 1 ? 0.5 : inBand / (countInBand - 1);
        const a = start + width * 0.07 + usable * t;
        const r = baseR + (bands > 1 ? (band / (bands - 1) - 0.5) * RING_GAP * 0.8 : 0);
        theta[v] = a;
        x[v] = Math.cos(a) * r;
        y[v] = Math.sin(a) * r;
      });
    }
  }

  // ---- node and galaxy records
  const nodes: UniverseNode[] = sorted.map((s, v) => ({
    id: s.id,
    x: Math.round(x[v]! * 10) / 10,
    y: Math.round(y[v]! * 10) / 10,
    depth: depth[v]!,
    galaxy: galaxyOf[v]!,
    entry: depth[v] === 1 && linked(v),
    dark: depth[v] === darkDepth,
    cycle: (compSize.get(comp[v]!) ?? 1) > 1,
    degIn: inn[v]!.length,
    degOut: out[v]!.length,
    loc: s.endLine - s.startLine + 1,
  }));

  const galaxies: Galaxy[] = order.map(([, vs], gi) => {
    // Name the galaxy after its most connected definition (blocks/sections only if nothing else).
    const named = vs.filter((v) => sorted[v]!.kind !== 'block' && sorted[v]!.kind !== 'section');
    const pool = named.length ? named : vs;
    const hub = pool.reduce((best, v) => (out[v]!.length + inn[v]!.length > out[best]!.length + inn[best]!.length ? v : best), pool[0]!);
    const dirs = new Map<string, number>();
    for (const v of vs) dirs.set(dirOf(sorted[v]!.file), (dirs.get(dirOf(sorted[v]!.file)) ?? 0) + 1);
    const area = [...dirs].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]![0];
    // Place the galaxy marker in the middle of its sector at its members' mean distance from
    // Origin (a plain centroid of an arc sits too close to the centre and markers pile up there).
    const meanR = vs.reduce((acc, v) => acc + Math.hypot(x[v]!, y[v]!), 0) / vs.length;
    const mid = sector[gi]!.start + sector[gi]!.width / 2;
    const cx = Math.cos(mid) * meanR;
    const cy = Math.sin(mid) * meanR;
    const radius = Math.sqrt(vs.reduce((acc, v) => acc + (x[v]! - cx) ** 2 + (y[v]! - cy) ** 2, 0) / vs.length);
    return {
      id: gi,
      label: sorted[hub]!.name.replace(/^#(block|section):/, ''),
      area,
      size: vs.length,
      x: Math.round(cx),
      y: Math.round(cy),
      radius: Math.round(radius),
    };
  });

  const linkMap = new Map<string, number>();
  for (let v = 0; v < n; v++) {
    for (const w of out[v]!) {
      const a = galaxyOf[v]!;
      const b = galaxyOf[w]!;
      if (a === b) continue;
      const key = `${a},${b}`;
      linkMap.set(key, (linkMap.get(key) ?? 0) + 1);
    }
  }
  const galaxyLinks = [...linkMap].map(([key, weight]) => {
    const [from, to] = key.split(',').map(Number);
    return { from: from!, to: to!, weight };
  });

  return { nodes, galaxies, galaxyLinks, maxDepth: darkDepth, ringGap: RING_GAP };
}
