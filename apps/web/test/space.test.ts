import { describe, expect, it } from 'vitest';
import { MAX_LAT, easeInOutCubic, pickNearest, placeLabels, shellLayout, shellRadius, shellRows } from '../src/universe/space';

describe('3D universe geometry', () => {
  it('puts each depth on its own shell, keeping the 2D angle and spreading big shells over latitude', () => {
    expect(shellRadius(2, 5, 100)).toBe(200);
    expect(shellRadius(5, 5, 100)).toBe(560); // dark matter sits just beyond the deepest ring, as in 2D
    expect(shellRows(1)).toBe(1);
    expect(shellRows(400)).toBeGreaterThan(5);

    const nodes = [];
    for (let k = 0; k < 400; k++) {
      const a = (k / 400) * Math.PI * 2 - Math.PI + 0.001;
      nodes.push({ x: Math.cos(a) * 300, y: Math.sin(a) * 300, depth: 3 });
    }
    nodes.push({ x: 0, y: -100, depth: 1 }); // a lone snippet stays on the equator
    const pos = shellLayout(nodes, 100, 9);
    const zs = new Set<number>();
    nodes.forEach((n, i) => {
      const [x, y, z] = [pos[i * 3]!, pos[i * 3 + 1]!, pos[i * 3 + 2]!];
      expect(Math.hypot(x, y, z)).toBeCloseTo(shellRadius(n.depth, 9, 100), 1);
      expect(Math.abs(Math.asin(z / Math.hypot(x, y, z)))).toBeLessThanOrEqual(MAX_LAT + 1e-6);
      // same longitude as in the 2D layout
      expect(Math.abs(Math.atan2(y, x) - Math.atan2(n.y, n.x))).toBeLessThan(1e-4);
      if (n.depth === 3) zs.add(Math.round(z));
    });
    expect(zs.size).toBe(shellRows(400));
    expect(pos[400 * 3 + 2]).toBe(0);
  });

  it('picks the point under the cursor, preferring the disc it is inside, then the nearer one', () => {
    const sx = Float32Array.from([100, 104, 300, 50]);
    const sy = Float32Array.from([100, 100, 300, 50]);
    const r = Float32Array.from([10, 3, 8, 0]); // index 3 hidden
    const w = Float32Array.from([500, 100, 100, 1]);
    // inside 0's big disc but within 3px of 1 (nearer to the camera): 1 wins only if inside its disc
    expect(pickNearest(sx, sy, r, w, 104, 101)).toBe(1);
    expect(pickNearest(sx, sy, r, w, 96, 100)).toBe(0);
    expect(pickNearest(sx, sy, r, w, 300, 305)).toBe(2);
    expect(pickNearest(sx, sy, r, w, 50, 50)).toBe(-1); // hidden point is never picked
    expect(pickNearest(sx, sy, r, w, 200, 200)).toBe(-1);
    // tiny points still get a minimum reach
    expect(pickNearest(Float32Array.from([10]), Float32Array.from([10]), Float32Array.from([1]), Float32Array.from([1]), 15, 10)).toBe(0);
  });

  it('places labels by priority without overlaps, keeping forced ones', () => {
    const placed = placeLabels(
      [
        { x: 100, y: 100, width: 80, height: 16, priority: 1 },
        { x: 110, y: 104, width: 80, height: 16, priority: 5 }, // overlaps the first, higher priority
        { x: 400, y: 100, width: 80, height: 16, priority: 2 },
        { x: -500, y: 100, width: 80, height: 16, priority: 9 }, // off screen
        { x: 105, y: 100, width: 80, height: 16, priority: 0, force: true }, // forced through the overlap
      ],
      800,
      600,
    );
    expect(placed.sort()).toEqual([1, 2, 4]);
    expect(placeLabels([{ x: 10, y: 20, width: 5, height: 5, priority: 1 }, { x: 100, y: 20, width: 5, height: 5, priority: 1 }], 800, 600, 1)).toHaveLength(1);
  });

  it('eases camera flights from 0 to 1', () => {
    expect(easeInOutCubic(0)).toBe(0);
    expect(easeInOutCubic(1)).toBe(1);
    expect(easeInOutCubic(0.5)).toBeCloseTo(0.5);
    expect(easeInOutCubic(2)).toBe(1);
  });
});
