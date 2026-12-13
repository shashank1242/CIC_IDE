import Graph from 'graphology';
import type { GraphNode, UniverseGraph } from '@cic/protocol';
import { Adjacency } from './adjacency';

export const ORIGIN = '__origin__';
export const galaxyKey = (id: number) => `__g:${id}`;

export type NodeType = 'origin' | 'galaxy' | 'snippet';

export interface NodeAttrs {
  type: NodeType;
  x: number;
  y: number;
  size: number;
  color: string;
  label: string;
  /** snippet nodes only */
  data?: GraphNode;
  /** galaxy nodes only */
  galaxy?: number;
}

export interface EdgeAttrs {
  kind: string;
  weight: number;
  size: number;
  color: string;
  /** links between galaxies / from origin, shown when zoomed out */
  overview: boolean;
}

export type Lens = 'galaxy' | 'language' | 'kind' | 'depth' | 'hotspots' | 'dead' | 'cycles' | 'findings';

export const LENSES: { id: Lens; label: string; hint: string }[] = [
  { id: 'galaxy', label: 'Galaxies', hint: 'Related code clusters' },
  { id: 'language', label: 'Language', hint: 'Colour by language' },
  { id: 'kind', label: 'Kind', hint: 'Functions, classes, types…' },
  { id: 'depth', label: 'Depth', hint: 'Distance from the entry points' },
  { id: 'hotspots', label: 'Hotspots', hint: 'Heavily used, large snippets' },
  { id: 'dead', label: 'Dead code', hint: 'Snippets nothing links to' },
  { id: 'cycles', label: 'Cycles', hint: 'Dependency cycles' },
  { id: 'findings', label: 'Findings', hint: 'Verifier/reviewer findings and failing-check locations' },
];

export const FINDING_COLORS: Record<string, string> = { blocker: '#ff4d5e', major: '#ff7a59', minor: '#f0b35a', info: '#7aa2ff', check: '#ff4d5e' };

/** Colour snippets by their worst finding (only for the findings lens). */
export function applyFindings(g: Graph<NodeAttrs, EdgeAttrs>, worst: Map<string, string>): void {
  g.forEachNode((key, attrs) => {
    if (attrs.type !== 'snippet') return;
    const sev = worst.get(key);
    g.setNodeAttribute(key, 'color', sev ? FINDING_COLORS[sev]! : DIM);
  });
}

/** HSL -> #rrggbb. Sigma's WebGL colour parser only understands hex/rgb, not hsl(). */
export function hslToHex(h: number, s: number, l: number): string {
  const sat = s / 100;
  const lig = l / 100;
  const k = (n: number) => (n + h / 30) % 12;
  const a = sat * Math.min(lig, 1 - lig);
  const f = (n: number) => lig - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  const hex = (x: number) => Math.round(x * 255).toString(16).padStart(2, '0');
  return `#${hex(f(0))}${hex(f(8))}${hex(f(4))}`;
}

/** Distinct, readable hues on a dark background (golden-angle spacing). */
export function categorical(i: number): string {
  const hue = (i * 137.508 + 210) % 360;
  const light = 62 + ((i * 7) % 3) * 6;
  return hslToHex(hue, 72, light);
}

const KIND_COLORS: Record<string, string> = {
  function: '#7aa2ff', method: '#8fb4ff', class: '#c792ea', impl: '#b48ce0', interface: '#6fdc9b',
  type: '#5fc7b0', enum: '#8ee0a8', module: '#f0b35a', constant: '#ff9e64', macro: '#ff7a90',
  rule: '#a0a8c0', section: '#a0a8c0', block: '#6b7390',
};

const langIndex = new Map<string, number>();
function langColor(lang: string): string {
  if (!langIndex.has(lang)) langIndex.set(lang, langIndex.size);
  return categorical(langIndex.get(lang)! * 3 + 1);
}

function ramp(t: number): string {
  // deep blue -> violet -> warm white
  const c = Math.max(0, Math.min(1, t));
  const hue = (230 - c * 200 + 360) % 360;
  return hslToHex(hue, 85, 45 + c * 25);
}

export const DIM = '#2a2f45';

/** Styles, data and prose are used by name from outside the code, so "nothing links to it" says nothing there. */
const NOT_CODE = new Set(['css', 'scss', 'json', 'yaml', 'toml', 'html', 'ini', 'markdown', 'rst', 'asciidoc', 'tex']);
export function isDeadCode(n: GraphNode): boolean {
  return n.dark && !NOT_CODE.has(n.lang) && n.kind !== 'block' && n.kind !== 'section';
}

export function hotspotScore(n: GraphNode): number {
  return Math.log2(1 + n.degIn) * Math.log2(2 + n.loc);
}

export function nodeColor(n: GraphNode, lens: Lens, maxDepth: number, maxHot: number): string {
  switch (lens) {
    case 'galaxy':
      return n.dark ? '#5a6078' : categorical(n.galaxy);
    case 'language':
      return langColor(n.lang);
    case 'kind':
      return KIND_COLORS[n.kind] ?? '#a0a8c0';
    case 'depth':
      return n.dark ? '#5a6078' : ramp((n.depth - 1) / Math.max(1, maxDepth - 2));
    case 'hotspots':
      return ramp(maxHot > 0 ? hotspotScore(n) / maxHot : 0);
    case 'dead':
      return isDeadCode(n) ? '#ff6b7a' : DIM;
    case 'cycles':
      return n.cycle ? '#ffb454' : DIM;
    case 'findings':
      return DIM; // coloured by applyFindings
  }
}

export function nodeSize(n: GraphNode): number {
  return 2.2 + Math.min(7, Math.log2(1 + n.loc) * 0.55 + Math.log2(1 + n.degIn) * 0.9) + (n.entry ? 1.5 : 0);
}

const EDGE_COLORS: Record<string, string> = {
  calls: '#3b4770', references: '#2f3a5a', imports: '#3a3355', tests: '#2f5546', contains: '#28304a',
};

/** Above this many links, links are drawn on demand (see UniverseRenderer) instead of all at once. */
export const STATIC_LINK_LIMIT = 40_000;

export function linkAttrs(kind: string, weight: number): EdgeAttrs {
  return {
    kind,
    weight,
    size: Math.min(3, 0.5 + Math.log2(1 + weight) * 0.5),
    color: EDGE_COLORS[kind] ?? '#2f3a5a',
    overview: false,
  };
}

export interface BuiltUniverse {
  graph: Graph<NodeAttrs, EdgeAttrs>;
  adjacency: Adjacency;
  /** true when snippet links are added on demand rather than all drawn. */
  dynamicLinks: boolean;
}

/** Build the graphology graph Sigma renders, plus the full link index. */
export function buildGraph(u: UniverseGraph, lens: Lens): BuiltUniverse {
  const g = new Graph<NodeAttrs, EdgeAttrs>({ type: 'directed', multi: false, allowSelfLoops: false });
  const maxHot = u.nodes.reduce((m, n) => Math.max(m, hotspotScore(n)), 0);
  const adjacency = new Adjacency(u.nodes.map((n) => n.id), u.edges);
  const dynamicLinks = adjacency.linkCount > STATIC_LINK_LIMIT;

  g.addNode(ORIGIN, { type: 'origin', x: 0, y: 0, size: 14, color: '#ffffff', label: 'Origin' });
  for (const gal of u.galaxies) {
    g.addNode(galaxyKey(gal.id), {
      type: 'galaxy',
      x: gal.x,
      y: gal.y,
      size: 6 + Math.sqrt(gal.size) * 1.6,
      color: categorical(gal.id),
      label: `${galaxyName(gal)}  ·  ${gal.size}`,
      galaxy: gal.id,
    });
    g.addEdge(ORIGIN, galaxyKey(gal.id), { kind: 'origin', weight: 1, size: 0.6, color: '#232a44', overview: true });
  }
  for (const n of u.nodes) {
    g.addNode(n.id, {
      type: 'snippet',
      x: n.x,
      y: n.y,
      size: nodeSize(n),
      color: nodeColor(n, lens, u.maxDepth, maxHot),
      label: n.qualifiedName.replace(/^#(block|section):/, ''),
      data: n,
    });
  }
  if (!dynamicLinks) {
    for (const n of u.nodes) {
      if (n.entry) g.addEdge(ORIGIN, n.id, { kind: 'origin', weight: 1, size: 0.4, color: '#1f2640', overview: false });
    }
    for (const [from, to, kind, weight] of u.edges) {
      if (!g.hasNode(from) || !g.hasNode(to) || g.hasEdge(from, to)) continue;
      g.addEdge(from, to, linkAttrs(kind, weight));
    }
  }
  for (const l of u.galaxyLinks) {
    const a = galaxyKey(l.from);
    const b = galaxyKey(l.to);
    if (g.hasEdge(a, b)) continue;
    g.addEdge(a, b, { kind: 'galaxy', weight: l.weight, size: Math.min(6, 0.6 + Math.log2(1 + l.weight)), color: '#3a4470', overview: true });
  }
  return { graph: g, adjacency, dynamicLinks };
}

/** "folder · hub": recognisable without implying galaxies follow folders. */
export function galaxyName(g: { label: string; area: string }): string {
  const folder = g.area === '.' ? 'root' : g.area.slice(g.area.lastIndexOf('/') + 1);
  return folder === g.label ? g.label : `${folder} · ${g.label}`;
}

/** Re-colour snippet nodes for a lens without rebuilding the graph. */
export function applyLens(g: Graph<NodeAttrs, EdgeAttrs>, u: UniverseGraph, lens: Lens): void {
  const maxHot = u.nodes.reduce((m, n) => Math.max(m, hotspotScore(n)), 0);
  g.forEachNode((key, attrs) => {
    if (attrs.type === 'snippet' && attrs.data) g.setNodeAttribute(key, 'color', nodeColor(attrs.data, lens, u.maxDepth, maxHot));
  });
}

/** Fuzzy match score (higher is better), or -1 for no match. */
export function fuzzyScore(query: string, text: string): number {
  const q = query.toLowerCase();
  const t = text.toLowerCase();
  if (!q) return 0;
  const idx = t.indexOf(q);
  if (idx === 0) return 1000 - t.length;
  if (idx > 0) return 600 - idx - t.length * 0.1;
  let ti = 0;
  let score = 0;
  let streak = 0;
  for (const ch of q) {
    const found = t.indexOf(ch, ti);
    if (found === -1) return -1;
    streak = found === ti ? streak + 1 : 0;
    score += 10 + streak * 5 - (found - ti);
    ti = found + 1;
  }
  return Math.max(1, score - t.length * 0.2);
}
