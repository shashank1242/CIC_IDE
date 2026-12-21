import type { Part, PartLevel } from '@cic/protocol';
import type { Arrangement, Rect } from './layout';

const PER_ROW = 5;
const MAX_ROWS = 5;

/** "a uses b": a's code relies on b's, `weight` times. `weak`: so little next to the rest that it is drawn faint. */
export interface Relation {
  from: string;
  to: string;
  weight: number;
  weak: boolean;
}

/**
 * Who uses whom among the parts of a level, one arrow per pair and direction. An arrow far weaker than the one
 * coming back (under a tenth of it) is the same tie seen from the other side, and is left out: it says nothing new.
 */
export function relations(level: Pick<PartLevel, 'children' | 'links'>): Relation[] {
  const ids = new Set(level.children.map((c) => c.id));
  const sum = new Map<string, number>();
  for (const [a, b, w] of level.links) {
    if (a === b || !ids.has(a) || !ids.has(b) || w <= 0) continue;
    sum.set(`${a}\n${b}`, (sum.get(`${a}\n${b}`) ?? 0) + w);
  }
  const strongest = Math.max(0, ...sum.values());
  const out: Relation[] = [];
  for (const [key, w] of sum) {
    const [from, to] = key.split('\n') as [string, string];
    const back = sum.get(`${to}\n${from}`) ?? 0;
    if (back > w * 10) continue;
    out.push({ from, to, weight: w, weak: w < Math.max(3, strongest * 0.01) });
  }
  return out.sort((a, b) => b.weight - a.weight || a.from.localeCompare(b.from) || a.to.localeCompare(b.to));
}

export interface Tiers {
  /** Rows from the top: parts that use others first, what everything stands on last. */
  rows: string[][];
  /** Parts tied to nothing else on this level: shown to one side. */
  aside: string[];
}

/**
 * Rows by how much a part stands on: a part sits above everything it uses (the longest chain of strong arrows
 * below it), so arrows point down. A ring of parts using each other is broken at its weakest arrow.
 */
export function tiers(children: Pick<Part, 'id'>[], rel: Relation[]): Tiers {
  const strong = rel.filter((r) => !r.weak);
  const tied = new Set(rel.flatMap((r) => [r.from, r.to]));
  const main = children.map((c) => c.id).filter((id) => tied.has(id));
  const aside = children.map((c) => c.id).filter((id) => !tied.has(id));
  const down = new Map<string, Relation[]>(main.map((id) => [id, []]));
  for (const r of strong) down.get(r.from)?.push(r);
  // Parts that use each other in a ring share a row (Tarjan): then no arrow has to point up.
  const ring = new Map<string, number>();
  {
    let index = 0;
    const idx = new Map<string, number>();
    const low = new Map<string, number>();
    const stack: string[] = [];
    const on = new Set<string>();
    let n = 0;
    const visit = (v: string) => {
      idx.set(v, index);
      low.set(v, index++);
      stack.push(v);
      on.add(v);
      for (const r of down.get(v) ?? []) {
        if (!idx.has(r.to)) {
          visit(r.to);
          low.set(v, Math.min(low.get(v)!, low.get(r.to)!));
        } else if (on.has(r.to)) low.set(v, Math.min(low.get(v)!, idx.get(r.to)!));
      }
      if (low.get(v) === idx.get(v)) {
        for (let w = stack.pop()!; ; w = stack.pop()!) {
          on.delete(w);
          ring.set(w, n);
          if (w === v) break;
        }
        n++;
      }
    };
    for (const id of main) if (!idx.has(id)) visit(id);
  }
  const height = new Map<string, number>();
  const byRing = new Map<number, number>();
  const measure = (id: string): number => {
    const known = height.get(id);
    if (known !== undefined) return known;
    const g = ring.get(id)!;
    const had = byRing.get(g);
    if (had !== undefined) return had;
    byRing.set(g, 0);
    let h = 0;
    for (const m of main) if (ring.get(m) === g) for (const r of down.get(m) ?? []) if (ring.get(r.to) !== g) h = Math.max(h, measure(r.to) + 1);
    byRing.set(g, h);
    for (const m of main) if (ring.get(m) === g) height.set(m, h);
    return h;
  };
  for (const id of main) measure(id);
  // A part only weakly tied, and that nothing relies on, is not a foundation: it sits above what it uses.
  const relied = new Set(strong.map((r) => r.to));
  for (const id of main) {
    if (height.get(id) !== 0 || relied.has(id)) continue;
    const uses = rel.filter((r) => r.from === id).map((r) => height.get(r.to) ?? 0);
    if (uses.length) height.set(id, Math.max(...uses) + 1);
  }
  const top = Math.max(0, ...height.values());
  const rows: string[][] = Array.from({ length: top + 1 }, () => []);
  for (const id of main) rows[top - height.get(id)!]!.push(id);
  // Within a row, keep parts near what they are tied to in the row above: fewer crossing arrows.
  const order = new Map<string, number>();
  rows.forEach((row, i) => {
    if (i > 0) {
      const pull = (id: string) => {
        const near = rel.filter((r) => r.to === id || r.from === id).map((r) => order.get(r.to === id ? r.from : r.to)).filter((x): x is number => x !== undefined);
        return near.length ? near.reduce((a, b) => a + b, 0) / near.length : Number.MAX_SAFE_INTEGER;
      };
      row.sort((a, b) => pull(a) - pull(b));
    }
    row.forEach((id, j) => order.set(id, j / Math.max(1, row.length - 1)));
  });
  let out = rows.filter((r) => r.length);
  // A long chain would make rows too thin to read: the middle levels share rows, in order. The top stays the top and
  // the base stays the bottom, so an arrow never points up (inside a shared row it goes sideways).
  if (out.length > MAX_ROWS) {
    const last = out.length - 1;
    const middle: string[][] = Array.from({ length: MAX_ROWS - 2 }, () => []);
    out.slice(1, last).forEach((r, i) => middle[Math.floor((i * (MAX_ROWS - 2)) / (last - 1))]!.push(...r));
    out = [out[0]!, ...middle.filter((r) => r.length), out[last]!];
  }
  // Nothing is tied yet (a new project): then the parts are the map, in one row, not a chip beside an empty map.
  if (!out.length) return { rows: aside.length ? [aside] : [], aside: [] };
  return { rows: out, aside };
}

/** The arrows drawn at rest: each part's strongest one or two. The rest appear when a part they join is pointed at or told of. */
export function quiet(rel: Relation[], perPart = 2): Set<Relation> {
  const out = new Set<Relation>();
  const strong = rel.filter((r) => !r.weak);
  for (const id of new Set(strong.flatMap((r) => [r.from, r.to]))) for (const r of strong.filter((x) => x.from === id || x.to === id).slice(0, perPart)) out.add(r);
  return out;
}

export interface MapPlan extends Arrangement {
  /** The area the map of parts takes, left of the panel. */
  map: Rect;
  /** Where outside information comes in from, for a story that fetches some. */
  outside: Rect;
  /** Which row of the map each child is in; -1 for one to the side. */
  rowOf: number[];
}

const PAD = 20;

/**
 * The working view: the map of parts on the left, in rows by what they stand on, and the panel (the terminal you
 * are at, or the tour) on the right. Null when the window is too small: then everything is stacked.
 */
export function mapPlan(children: Pick<Part, 'id'>[], t: Tiers, width: number, height: number): MapPlan | null {
  if (width < 960 || height < 440) return null;
  const panelW = Math.round(Math.min(640, Math.max(440, width * 0.4)));
  const center: Rect = { x: width - PAD - panelW, y: PAD, w: panelW, h: height - PAD * 2 };
  const map: Rect = { x: PAD, y: PAD, w: center.x - PAD * 2 - 8, h: height - PAD * 2 };
  const asideW = t.aside.length ? Math.round(Math.min(200, map.w * 0.22)) : 0;
  const mainW = map.w - (asideW ? asideW + 28 : 0);
  // Rows of more than four are wrapped; the legend below the map takes 44px.
  const rows = t.rows.flatMap((r) => Array.from({ length: Math.ceil(r.length / PER_ROW) }, (_, i) => r.slice(i * PER_ROW, (i + 1) * PER_ROW)));
  const rowsOf = rows.length || 1;
  const top = map.y + 54;
  const usable = map.h - 54 - 44;
  const gapY = rowsOf > 1 ? Math.min(72, Math.max(34, usable * 0.12)) : 0;
  const cardH = Math.round(Math.min(132, (usable - gapY * (rowsOf - 1)) / rowsOf));
  const block = cardH * rowsOf + gapY * (rowsOf - 1);
  const y0 = top + Math.max(0, (usable - block) / 2);
  const slots = new Map<string, Rect>();
  const rowOf = new Map<string, number>();
  rows.forEach((row, i) => {
    const gapX = 28;
    const w = Math.round(Math.min(236, (mainW - gapX * (row.length - 1)) / row.length));
    const span = w * row.length + gapX * (row.length - 1);
    const x0 = map.x + (mainW - span) / 2;
    row.forEach((id, j) => {
      slots.set(id, { x: Math.round(x0 + j * (w + gapX)), y: Math.round(y0 + i * (cardH + gapY)), w, h: cardH });
      rowOf.set(id, i);
    });
  });
  if (t.aside.length) {
    const n = t.aside.length;
    const h = Math.round(Math.max(60, Math.min(cardH, 128, (usable - 12 * (n - 1)) / n)));
    const ys = Math.max(top, y0 + (block - (h * n + 12 * (n - 1))) / 2);
    t.aside.forEach((id, i) => slots.set(id, { x: map.x + map.w - asideW, y: Math.round(ys + i * (h + 12)), w: asideW, h }));
  }
  const outside: Rect = { x: map.x + mainW - 150, y: map.y, w: 150, h: 28 };
  return {
    center, map, outside,
    slots: children.map((c) => slots.get(c.id) ?? { x: map.x, y: map.y, w: 0, h: 0 }),
    rowOf: children.map((c) => rowOf.get(c.id) ?? -1),
  };
}

/** Without the faint arrows that point back up the rows: a stray reference the other way, not how the parts are built. */
export function tidy(rel: Relation[], t: Tiers): Relation[] {
  const row = new Map(t.rows.flatMap((r, i) => r.map((id) => [id, i] as const)));
  return rel.filter((r) => !r.weak || (row.get(r.from) ?? 0) <= (row.get(r.to) ?? 0));
}

/** An arrow from the bottom of one box into the top of another (or across, side by side), as an SVG path. */
export function arrow(a: Rect, b: Rect): string {
  const p = (x: number, y: number) => `${Math.round(x)} ${Math.round(y)}`;
  const ac = a.x + a.w / 2;
  const bc = b.x + b.w / 2;
  if (b.y >= a.y + a.h - 1) {
    const sx = a.x + a.w * (0.5 + Math.max(-0.3, Math.min(0.3, (bc - ac) / (a.w * 4))));
    const ex = b.x + b.w * (0.5 + Math.max(-0.3, Math.min(0.3, (ac - bc) / (b.w * 4))));
    const sy = a.y + a.h;
    const ey = b.y - 3;
    const k = Math.max(20, (ey - sy) * 0.5);
    return `M${p(sx, sy)}C${p(sx, sy + k)} ${p(ex, ey - k)} ${p(ex, ey)}`;
  }
  if (a.y >= b.y + b.h - 1) {
    // Upwards (a weak tie back): out of the side, round, into the bottom.
    const sx = a.x + (bc < ac ? 0 : a.w);
    const sy = a.y + a.h * 0.3;
    const ex = b.x + b.w / 2;
    const ey = b.y + b.h + 3;
    return `M${p(sx, sy)}C${p(sx + (bc < ac ? -40 : 40), sy)} ${p(ex, ey + 40)} ${p(ex, ey)}`;
  }
  const right = bc > ac;
  const sx = right ? a.x + a.w : a.x;
  const ex = right ? b.x - 3 : b.x + b.w + 3;
  const sy = a.y + a.h * 0.5;
  const ey = b.y + b.h * 0.5;
  const k = Math.max(16, Math.abs(ex - sx) * 0.4);
  return `M${p(sx, sy)}C${p(sx + (right ? k : -k), sy)} ${p(ex + (right ? -k : k), ey)} ${p(ex, ey)}`;
}

/** "uses protocol and indexer" */
export function listWords(names: string[], most = 4): string {
  if (names.length <= 1) return names[0] ?? '';
  const shown = names.slice(0, most);
  const rest = names.length - shown.length;
  if (rest > 0) return `${shown.join(', ')} and ${rest} more`;
  return `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}`;
}

/** Words from a README without its badges, images and link targets: "[![npm](…)](…)" says nothing on a card. */
export const plain = (s: string): string => s.replace(/!?\[(!\[[^\]]*\]\([^)]*\))?[^\]]*\]\([^)]*\)/g, (m) => (m.startsWith('[') && !m.startsWith('[!') ? m.slice(1, m.indexOf(']')) : '')).replace(/\s+/g, ' ').trim();
