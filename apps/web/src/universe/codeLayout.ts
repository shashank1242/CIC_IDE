import type { Rect } from './layout';

/**
 * Where every line of code goes in the picture of a part: each child gets an area, big areas are split
 * into their folders, and files are poured into columns like text on a page. Pure, so it can be tested.
 */

/** A file to place. `i` is its position in the picture. */
export interface Sheet {
  i: number;
  path: string;
  lines: number;
}
/** Lines `from` up to `to` of a file, drawn in a box. */
export interface Piece extends Rect {
  i: number;
  from: number;
  to: number;
}
/** A folder's name above its files. */
export interface Sign extends Rect {
  text: string;
}
export interface Poured {
  pieces: Piece[];
  signs: Sign[];
  /** Width of a column: wide ones have room for file names. */
  column: number;
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/** Splits a box into tiles as square as possible, with areas in proportion to the weights (a squarified treemap). */
export function tiles(weights: number[], box: Rect): Rect[] {
  const order = weights.map((w, i) => ({ w: Math.max(w, 1e-6), i })).sort((a, b) => b.w - a.w || a.i - b.i);
  const out: Rect[] = new Array(weights.length);
  let { x, y, w, h } = box;
  let total = order.reduce((n, o) => n + o.w, 0);
  for (let k = 0; k < order.length; ) {
    const side = Math.max(1e-6, Math.min(w, h));
    const scale = (w * h) / total;
    let row: typeof order = [];
    let sum = 0;
    let worst = Infinity;
    while (k + row.length < order.length) {
      const next = order[k + row.length]!;
      const s = sum + next.w;
      const thick = (s * scale) / side;
      const ratio = Math.max(...[...row, next].map((o) => {
        const long = (o.w * scale) / thick;
        return Math.max(thick / long, long / thick);
      }));
      if (ratio > worst) break;
      row = [...row, next];
      sum = s;
      worst = ratio;
    }
    const thick = (sum * scale) / side;
    let at = 0;
    for (const o of row) {
      const long = (o.w * scale) / thick;
      out[o.i] = w >= h ? { x, y: y + at, w: thick, h: long } : { x: x + at, y, w: long, h: thick };
      at += long;
    }
    if (w >= h) {
      x += thick;
      w -= thick;
    } else {
      y += thick;
      h -= thick;
    }
    total -= sum;
    k += row.length;
  }
  return out;
}

/** Room above a file for its name, where columns are wide enough to read one. */
export const NAME_H = 14;
export const NAMED_FROM = 52;

function attempt(files: Sheet[], box: Rect, perLine: number, squeeze: number, names: boolean, widest: number): { pieces: Piece[]; column: number } | null {
  const column = clamp(perLine * (widest > 230 ? 80 : 38), 4 * squeeze, Math.min(widest, box.w));
  const gapX = Math.max(2 * squeeze, column * 0.13);
  const head = names && column >= NAMED_FROM ? NAME_H : 0;
  const gapY = (clamp(perLine * 5, 2, 9) + (head ? 4 : 0)) * squeeze;
  const bottom = box.y + box.h;
  const pieces: Piece[] = [];
  let x = box.x;
  let y = box.y;
  for (const f of files) {
    const lines = Math.max(1, f.lines);
    let from = 0;
    while (from < lines) {
      const top = y + (from === 0 ? head : 0);
      const left = bottom - top;
      const need = (lines - from) * perLine;
      // Too little room left in this column to be worth starting in.
      if (left < Math.min(need - 0.001, Math.max(12 * squeeze, box.h * 0.14))) {
        if (y === box.y) return null; // not even a whole column is enough
        x += column + gapX;
        y = box.y;
        if (x + column > box.x + box.w + 0.5) return null;
        continue;
      }
      const to = Math.min(lines, from + Math.max(1, Math.floor(left / perLine + 1e-6)));
      pieces.push({ i: f.i, x, y: top, w: column, h: (to - from) * perLine, from, to });
      y = top + (to - from) * perLine + gapY;
      from = to;
    }
  }
  return { pieces, column };
}

/** Pours files into columns, as large as they fit. `most`: pixels a line may take at most; `widest`: pixels a column may. */
export function pour(files: Sheet[], box: Rect, opts: { names?: boolean; most?: number; widest?: number } = {}): { pieces: Piece[]; column: number } {
  if (!files.length || box.w < 3 || box.h < 3) return { pieces: [], column: 0 };
  // Thousands of files in a small box: first the space between them goes, then every other file.
  for (let shown = files, squeeze = 1; ; ) {
    let lo = 0.0005;
    let best = attempt(shown, box, lo, squeeze, Boolean(opts.names), opts.widest ?? 230);
    if (best) {
      let hi = opts.most ?? 5;
      const whole = attempt(shown, box, hi, squeeze, Boolean(opts.names), opts.widest ?? 230);
      if (whole) return whole;
      for (let n = 0; n < 22; n++) {
        const mid = (lo + hi) / 2;
        const r = attempt(shown, box, mid, squeeze, Boolean(opts.names), opts.widest ?? 230);
        if (r) {
          best = r;
          lo = mid;
        } else hi = mid;
      }
      return best;
    }
    if (squeeze > 0.2) squeeze /= 2;
    else if (shown.length > 1) shown = shown.filter((_, i) => i % 2 === 0);
    else return { pieces: [], column: 0 };
  }
}

const weigh = (files: Sheet[]) => files.reduce((n, f) => n + f.lines, 0);

/** The folders inside an area that are worth a name, largest first: at most nine, the rest together. */
export function folders(files: Sheet[], root: string): { name: string; files: Sheet[] }[] {
  const open = (list: Sheet[], base: string, depth: number): { name: string; files: Sheet[] }[] => {
    const by = new Map<string, Sheet[]>();
    for (const f of list) {
      const rest = base ? f.path.slice(base.length + 1) : f.path;
      const dir = rest.includes('/') ? rest.slice(0, rest.indexOf('/')) : '';
      const l = by.get(dir);
      if (l) l.push(f);
      else by.set(dir, [f]);
    }
    const last = base.slice(base.lastIndexOf('/') + 1);
    const inside = (dir: string) => (base ? `${base}/${dir}` : dir);
    const only = by.size === 1 ? [...by.keys()][0]! : null;
    if (only) return open(list, inside(only), depth);
    // One folder that holds most of it says nothing by itself: show what is in it instead.
    const main = depth < 3 ? [...by].find(([dir, l]) => dir && weigh(l) > weigh(list) * 0.55) : undefined;
    const rest = [...by].filter(([dir]) => dir !== main?.[0]).map(([dir, l]) => ({ name: dir || last || 'files', files: l }));
    return main ? [...open(main[1], inside(main[0]), depth + 1), ...rest] : rest;
  };
  const all = open(files, root, 0).sort((a, b) => weigh(b.files) - weigh(a.files));
  if (all.length <= 9) return all;
  return [...all.slice(0, 8), { name: `${all.length - 8} more`, files: all.slice(8).flatMap((f) => f.files) }];
}

const AREA_GAP = 14;
const AREA_HEAD = 30;
const AREA_PAD = 12;
const SIGN_H = 18;

/** An area for every child: larger for more code, but small ones stay big enough to see and click. */
export function areas(sizes: number[], box: Rect): Rect[] {
  if (!sizes.length) return [];
  const most = Math.max(1, ...sizes);
  const g = AREA_GAP;
  return tiles(sizes.map((s) => Math.pow(Math.max(s, most * 0.015, 1), 0.72)), { x: box.x - g / 2, y: box.y - g / 2, w: box.w + g, h: box.h + g }).map((b) => ({
    x: b.x + g / 2, y: b.y + g / 2, w: Math.max(1, b.w - g), h: Math.max(1, b.h - g),
  }));
}

/** The code of one child inside its area, under its name; by folder when there is room for that. */
export function fill(files: Sheet[], area: Rect, root: string | null): Poured {
  const box: Rect = { x: area.x + AREA_PAD, y: area.y + AREA_HEAD, w: area.w - AREA_PAD * 2, h: area.h - AREA_HEAD - AREA_PAD };
  if (box.w < 3 || box.h < 3) return { pieces: [], signs: [], column: 0 };
  const groups = root !== null && box.w * box.h > 46_000 && files.length > 3 ? folders(files, root) : [];
  if (groups.length < 2) return { ...pour(files, box, { names: true }), signs: [] };
  const places = tiles(groups.map((q) => Math.pow(weigh(q.files) + 40, 0.86)), { x: box.x - 6, y: box.y - 4, w: box.w + 12, h: box.h + 8 });
  const out: Poured = { pieces: [], signs: [], column: 0 };
  groups.forEach((q, n) => {
    const p = places[n]!;
    const inner: Rect = { x: p.x + 6, y: p.y + SIGN_H, w: p.w - 12, h: p.h - SIGN_H - 6 };
    const r = pour(q.files, inner, { names: true });
    out.pieces.push(...r.pieces);
    out.column = Math.max(out.column, r.column);
    out.signs.push({ text: q.name, x: inner.x, y: p.y, w: Math.max(0, inner.w), h: SIGN_H });
  });
  return out;
}

/** Where lines `from`..`to` (both included) of a file are in the picture: one box per column they run through. */
export function where(pieces: Piece[], i: number, from: number, to: number): Rect[] {
  const out: Rect[] = [];
  for (const p of pieces) {
    if (p.i !== i || p.to <= from || p.from > to) continue;
    const perLine = p.h / (p.to - p.from);
    const a = Math.max(from, p.from);
    const b = Math.min(to + 1, p.to);
    out.push({ x: p.x, y: p.y + (a - p.from) * perLine, w: p.w, h: Math.max(1.5, (b - a) * perLine) });
  }
  return out;
}

/** The file and line at a point, or null. */
export function at(pieces: Piece[], x: number, y: number): { i: number; line: number } | null {
  for (const p of pieces) {
    if (x < p.x - 2 || x > p.x + p.w + 2 || y < p.y || y >= p.y + p.h) continue;
    return { i: p.i, line: Math.min(p.to - 1, p.from + Math.floor(((y - p.y) / p.h) * (p.to - p.from))) };
  }
  return null;
}
