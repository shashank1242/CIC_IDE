/**
 * Pure geometry for the 3D universe (no three.js, so it is unit-testable).
 *
 * The 3D universe is a set of concentric shells around the Origin: a snippet's
 * shell radius is its depth (the same as its 2D ring), its longitude is its 2D
 * angle (so galaxies keep their sectors), and each shell's snippets are spread
 * over latitude bands so large rings fill a sphere instead of a thin circle.
 * Looking down the pole (+z) gives back the familiar 2D map.
 */

/** Highest latitude used (radians), keeping the poles clear. */
export const MAX_LAT = 1.15;

/** Shell radius for a depth; dark matter sits a little beyond the deepest ring, as in 2D. */
export function shellRadius(depth: number, darkDepth: number, ringGap: number): number {
  return depth >= darkDepth ? ringGap * (darkDepth + 0.6) : ringGap * depth;
}

/** Latitude bands for a shell of n snippets: a roughly square grid over the used band. */
export function shellRows(n: number): number {
  return Math.max(1, Math.round(Math.sqrt((n * MAX_LAT) / Math.PI)));
}

export interface ShellInput {
  x: number;
  y: number;
  depth: number;
}

/**
 * 3D positions (x, y, z triples) for snippets laid out in 2D. Within a shell,
 * snippets are taken in angle order and dealt round the latitude bands, which
 * are spaced for equal area so density stays even towards the poles.
 */
export function shellLayout(nodes: readonly ShellInput[], ringGap: number, darkDepth: number): Float32Array {
  const out = new Float32Array(nodes.length * 3);
  const byDepth = new Map<number, number[]>();
  nodes.forEach((n, i) => {
    const list = byDepth.get(n.depth);
    if (list) list.push(i);
    else byDepth.set(n.depth, [i]);
  });
  const sinMax = Math.sin(MAX_LAT);
  for (const [depth, idx] of byDepth) {
    const theta = idx.map((i) => Math.atan2(nodes[i]!.y, nodes[i]!.x));
    const order = idx.map((_, k) => k).sort((a, b) => theta[a]! - theta[b]! || idx[a]! - idx[b]!);
    const rows = shellRows(idx.length);
    const radius = shellRadius(depth, darkDepth, ringGap);
    order.forEach((k, j) => {
      const row = j % rows;
      const lat = rows === 1 ? 0 : Math.asin((((row + 0.5) / rows) * 2 - 1) * sinMax);
      const t = theta[k]!;
      out[idx[k]! * 3] = radius * Math.cos(lat) * Math.cos(t);
      out[idx[k]! * 3 + 1] = radius * Math.cos(lat) * Math.sin(t);
      out[idx[k]! * 3 + 2] = radius * Math.sin(lat);
    });
  }
  return out;
}

/** Radius of the 2D layout (rings plus the dark-matter ring). */
export function layoutExtent(maxDepth: number, ringGap: number): number {
  return (maxDepth + 1.2) * ringGap;
}

/**
 * Screen-space pick: the visible point under (px, py). Points are in CSS pixels
 * with `radius` their drawn radius; `w` is the clip-space w (distance), used to
 * prefer the nearer point when several overlap. Returns -1 for none.
 */
export function pickNearest(
  sx: Float32Array,
  sy: Float32Array,
  radius: Float32Array,
  w: Float32Array,
  px: number,
  py: number,
  minRadius = 6,
): number {
  let best = -1;
  let bestScore = Infinity;
  for (let i = 0; i < sx.length; i++) {
    const r = radius[i]!;
    if (r <= 0) continue; // hidden or behind the camera
    const reach = Math.max(r, minRadius);
    const dx = sx[i]! - px;
    const dy = sy[i]! - py;
    const d2 = dx * dx + dy * dy;
    if (d2 > reach * reach) continue;
    // Being inside the drawn disc matters most, then nearness to the camera.
    const inside = d2 <= r * r ? 0 : 1;
    const score = inside * 1e12 + w[i]! * 1e3 + d2;
    if (score < bestScore) {
      bestScore = score;
      best = i;
    }
  }
  return best;
}

export interface LabelCandidate {
  x: number;
  y: number;
  width: number;
  height: number;
  /** higher wins */
  priority: number;
  /** placed even if it overlaps */
  force?: boolean;
}

/**
 * Greedy label placement: highest priority first, skipping labels that would
 * overlap one already placed or fall outside the view. Returns candidate indexes.
 */
export function placeLabels(cands: LabelCandidate[], viewW: number, viewH: number, max = 80): number[] {
  const order = cands.map((_, i) => i).sort((a, b) => cands[b]!.priority - cands[a]!.priority);
  const placed: number[] = [];
  const boxes: [number, number, number, number][] = [];
  for (const i of order) {
    if (placed.length >= max) break;
    const c = cands[i]!;
    const x0 = c.x - c.width / 2;
    const y0 = c.y - c.height;
    const x1 = x0 + c.width;
    const y1 = c.y;
    if (!c.force) {
      if (x1 < 0 || y1 < 0 || x0 > viewW || y0 > viewH) continue;
      if (boxes.some(([a0, b0, a1, b1]) => x0 < a1 && x1 > a0 && y0 < b1 && y1 > b0)) continue;
    }
    boxes.push([x0, y0, x1, y1]);
    placed.push(i);
  }
  return placed;
}

/** Ease for camera flights. */
export function easeInOutCubic(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c < 0.5 ? 4 * c * c * c : 1 - (-2 * c + 2) ** 3 / 2;
}
