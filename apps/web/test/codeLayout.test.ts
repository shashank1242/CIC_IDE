import { describe, expect, it } from 'vitest';
import { areas, at, fill, folders, pour, tiles, where, type Sheet } from '../src/universe/codeLayout';
import type { Rect } from '../src/universe/layout';

const sheets = (lines: number[], dir = 'src'): Sheet[] => lines.map((n, i) => ({ i, path: `${dir}/f${i}.ts`, lines: n }));
const inside = (r: Rect, b: Rect, slack = 0.6) => r.x >= b.x - slack && r.y >= b.y - slack && r.x + r.w <= b.x + b.w + slack && r.y + r.h <= b.y + b.h + slack;
const overlap = (a: Rect, b: Rect, slack = 0.01) => a.x < b.x + b.w - slack && b.x < a.x + a.w - slack && a.y < b.y + b.h - slack && b.y < a.y + a.h - slack;
/** A repeatable stream of numbers. */
const random = (seed: number) => () => (seed = (seed * 16807) % 2147483647) / 2147483647;

describe('the picture of the code', () => {
  it('splits a box completely and in proportion', () => {
    const box = { x: 10, y: 20, w: 900, h: 500 };
    const weights = [50, 1, 20, 20, 5, 3, 1];
    const t = tiles(weights, box);
    expect(t.reduce((n, r) => n + r.w * r.h, 0)).toBeCloseTo(box.w * box.h, 3);
    t.forEach((r, i) => {
      expect(r.w * r.h).toBeCloseTo((weights[i]! / 100) * box.w * box.h, 3);
      expect(inside(r, box)).toBe(true);
      t.slice(i + 1).forEach((q) => expect(overlap(r, q)).toBe(false));
    });
  });

  it('draws every line of every file exactly once, inside its box', () => {
    const next = random(7);
    for (let round = 0; round < 40; round++) {
      const files = sheets(Array.from({ length: 1 + Math.floor(next() * 80) }, () => Math.floor(next() ** 3 * 2500) + 1));
      const box = { x: 5, y: 9, w: 40 + next() * 900, h: 40 + next() * 600 };
      const { pieces } = pour(files, box, { names: round % 2 === 0 });
      for (const f of files) {
        const mine = pieces.filter((p) => p.i === f.i);
        let line = 0;
        for (const p of mine) {
          expect(p.from).toBe(line);
          line = p.to;
        }
        expect(line).toBe(f.lines);
      }
      pieces.forEach((p, n) => {
        expect(inside(p, box), `round ${round}`).toBe(true);
        pieces.slice(n + 1).forEach((q) => expect(overlap(p, q)).toBe(false));
      });
    }
  });

  it('still shows something when thousands of files share a small card', () => {
    const { pieces } = pour(sheets(Array.from({ length: 4000 }, (_, i) => (i % 50) + 5)), { x: 0, y: 0, w: 230, h: 90 });
    expect(pieces.length).toBeGreaterThan(50);
    for (const p of pieces) expect(inside(p, { x: 0, y: 0, w: 230, h: 90 })).toBe(true);
    expect(pour([], { x: 0, y: 0, w: 10, h: 10 }).pieces).toEqual([]);
  });

  it('gives every child an area that can be seen and clicked, however small it is', () => {
    const a = areas([60_000, 12, 800, 1, 25_000, 0], { x: 0, y: 0, w: 1400, h: 740 });
    for (const r of a) expect(Math.min(r.w, r.h)).toBeGreaterThan(24);
    a.forEach((r, i) => a.slice(i + 1).forEach((q) => expect(overlap(r, q)).toBe(false)));
  });

  it('names the folders inside, opening the one that holds nearly everything', () => {
    const f = (path: string, lines: number, i: number): Sheet => ({ i, path, lines });
    const files = [f('app/package.json', 30, 0), f('app/src/a/x.ts', 400, 1), f('app/src/a/y.ts', 300, 2), f('app/src/b/z.ts', 500, 3), f('app/src/main.ts', 200, 4), f('app/test/t.ts', 300, 5)];
    expect(folders(files, 'app').map((g) => [g.name, g.files.length])).toEqual([['a', 2], ['b', 1], ['test', 1], ['src', 1], ['app', 1]]);
    const many = Array.from({ length: 14 }, (_, i) => f(`r/d${i}/x.ts`, 100 + i, i));
    const g = folders(many, 'r');
    expect(g).toHaveLength(9);
    expect(g.at(-1)).toMatchObject({ name: '6 more' });
    expect(g.flatMap((q) => q.files)).toHaveLength(14);
  });

  it('finds a place on screen back as a line, and a range of lines as a place', () => {
    const files = sheets([900, 40, 300]);
    const { pieces } = fill(files, { x: 0, y: 0, w: 300, h: 260 }, null);
    for (const [i, line] of [[0, 0], [0, 611], [1, 39], [2, 150]] as const) {
      const [r] = where(pieces, i, line, line);
      expect(at(pieces, r!.x + 2, r!.y + 0.01)).toMatchObject({ i });
      expect(Math.abs(at(pieces, r!.x + 2, r!.y + 0.01)!.line - line)).toBeLessThanOrEqual(1);
    }
    expect(where(pieces, 0, 0, 899).length).toBe(pieces.filter((p) => p.i === 0).length);
    expect(at(pieces, -50, -50)).toBeNull();
  });
});
