export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Arrangement {
  center: Rect;
  /** One place per child, in order: down the left, along the bottom, down the right. */
  slots: Rect[];
}

const PAD = 20;
const GAP = 14;
/** Room between the terminal in the middle and the ones around it, for the lines between them. */
const REACH = 56;
/** The outer terminals sit on a slight curve, so they read as being around something. */
const CURVE = 16;
const CARD_MAX_H = 178;
const PER_SIDE = 4;

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/**
 * Places the terminal you are at in the middle and up to 12 others around it, without overlap and
 * without scrolling. Null when the window is too small for that: then everything is stacked.
 */
export function arrange(n: number, width: number, height: number): Arrangement | null {
  if (width < 960 || height < 440) return null;
  const inner = height - PAD * 2;
  if (n === 0) {
    const w = Math.min(width - PAD * 2, 1180);
    return { center: { x: Math.round((width - w) / 2), y: PAD, w: Math.round(w), h: inner }, slots: [] };
  }
  const below = Math.max(0, n - PER_SIDE * 2);
  const sides = n - below;
  const left = Math.ceil(sides / 2);
  const right = sides - left;
  const cw = Math.round(clamp(width * 0.172, 188, 268));
  const ch = Math.round(Math.min(CARD_MAX_H, (inner - GAP * (PER_SIDE - 1)) / PER_SIDE));
  const cx = PAD + cw + REACH;
  const center: Rect = { x: cx, y: PAD, w: width - cx * 2, h: inner - (below ? ch + Math.round(REACH * 0.6) : 0) };

  const column = (count: number, x: number, inward: 1 | -1): Rect[] => {
    const gap = count > 1 ? Math.min(34, (inner - ch * count) / (count - 1)) : 0;
    const top = PAD + (inner - ch * count - gap * (count - 1)) / 2;
    const mid = (count - 1) / 2;
    return Array.from({ length: count }, (_, i) => {
      const off = mid ? (i - mid) / mid : 0;
      return { x: Math.round(x + inward * CURVE * off * off), y: Math.round(top + i * (ch + gap)), w: cw, h: ch };
    });
  };
  const row = (count: number): Rect[] => {
    if (!count) return [];
    const w = Math.min(cw, Math.floor((center.w - GAP * (count - 1)) / count));
    const gap = count > 1 ? Math.min(34, (center.w - w * count) / (count - 1)) : 0;
    const start = center.x + (center.w - w * count - gap * (count - 1)) / 2;
    return Array.from({ length: count }, (_, i) => ({ x: Math.round(start + i * (w + gap)), y: PAD + inner - ch, w, h: ch }));
  };
  return { center, slots: [...column(left, PAD, 1), ...row(below), ...column(right, width - PAD - cw, -1)] };
}

export interface Point {
  x: number;
  y: number;
}
const middle = (r: Rect): Point => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });

/** Where a line towards `to` leaves the box `from`. */
function exit(from: Rect, to: Point): { at: Point; out: Point } {
  const c = middle(from);
  const dx = to.x - c.x;
  const dy = to.y - c.y;
  // Which side the line goes through: compare the direction with the box's own diagonal.
  if (Math.abs(dx) * from.h >= Math.abs(dy) * from.w) {
    const s = Math.sign(dx) || 1;
    return { at: { x: c.x + (s * from.w) / 2, y: clamp(to.y, from.y + from.h * 0.2, from.y + from.h * 0.8) }, out: { x: s, y: 0 } };
  }
  const s = Math.sign(dy) || 1;
  return { at: { x: clamp(to.x, from.x + from.w * 0.12, from.x + from.w * 0.88), y: c.y + (s * from.h) / 2 }, out: { x: 0, y: s } };
}

/** A soft curve from the edge of one box to the edge of another, as an SVG path. */
export function cable(a: Rect, b: Rect): string {
  const from = exit(a, middle(b));
  const to = exit(b, from.at);
  const reach = Math.max(18, Math.min(160, Math.hypot(to.at.x - from.at.x, to.at.y - from.at.y) * 0.45));
  const p = (v: Point) => `${Math.round(v.x)} ${Math.round(v.y)}`;
  return `M${p(from.at)}C${p({ x: from.at.x + from.out.x * reach, y: from.at.y + from.out.y * reach })} ${p({ x: to.at.x + to.out.x * reach, y: to.at.y + to.out.y * reach })} ${p(to.at)}`;
}

/** The way something handed over takes: out of one terminal, in a bow, into the other. Long enough to follow with your eyes. */
export function route(a: Rect, b: Rect): string {
  const inside = (r: Rect, towards: Point): Point => {
    const c = middle(r);
    // Big terminals are entered part way, not in their middle, so the path stays clear of what is being read.
    const k = r.w > 420 ? 0.45 : 0;
    return { x: c.x + clamp((towards.x - c.x) * k, -r.w * 0.32, r.w * 0.32), y: c.y + clamp((towards.y - c.y) * k, -r.h * 0.32, r.h * 0.32) };
  };
  const p = inside(a, middle(b));
  const q = inside(b, middle(a));
  const dx = q.x - p.x;
  const dy = q.y - p.y;
  const bow = clamp(Math.hypot(dx, dy) * 0.22, 24, 120) * (dx < 0 || (dx === 0 && dy < 0) ? 1 : -1);
  const d = Math.hypot(dx, dy) || 1;
  const n = { x: (-dy / d) * bow, y: (dx / d) * bow };
  const at = (t: number): string => `${Math.round(p.x + dx * t + n.x)} ${Math.round(p.y + dy * t + n.y)}`;
  return `M${Math.round(p.x)} ${Math.round(p.y)}C${at(0.3)} ${at(0.7)} ${Math.round(q.x)} ${Math.round(q.y)}`;
}

export type Direction = 'left' | 'right' | 'up' | 'down';

/** The box an arrow key leads to: the nearest one roughly in that direction, or null. */
export function neighbour(from: Rect, all: Rect[], dir: Direction): number | null {
  const c = middle(from);
  let best: { i: number; score: number } | null = null;
  all.forEach((r, i) => {
    const m = middle(r);
    const dx = m.x - c.x;
    const dy = m.y - c.y;
    const along = dir === 'left' ? -dx : dir === 'right' ? dx : dir === 'up' ? -dy : dy;
    const aside = Math.abs(dir === 'left' || dir === 'right' ? dy : dx);
    if (along <= 4) return;
    const score = along + aside * 2;
    if (!best || score < best.score) best = { i, score };
  });
  return (best as { i: number } | null)?.i ?? null;
}
