import { describe, expect, it } from 'vitest';
import { arrange, cable, neighbour, route, type Rect } from '../src/universe/layout';

const overlap = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

describe('terminals around a terminal', () => {
  it('never overlap or leave the window, whatever its size and however many there are', () => {
    for (const [w, h] of [[960, 440], [1100, 620], [1366, 640], [1500, 800], [1920, 980], [3440, 1300]] as const) {
      for (let n = 0; n <= 12; n++) {
        const a = arrange(n, w, h)!;
        const all = [a.center, ...a.slots];
        expect(a.slots).toHaveLength(n);
        for (const r of all) {
          expect(r.x, `${n} at ${w}x${h}`).toBeGreaterThanOrEqual(0);
          expect(r.y).toBeGreaterThanOrEqual(0);
          expect(r.x + r.w).toBeLessThanOrEqual(w);
          expect(r.y + r.h).toBeLessThanOrEqual(h);
        }
        all.forEach((p, i) => all.slice(i + 1).forEach((q) => expect(overlap(p, q), `${n} at ${w}x${h}`).toBe(false)));
        // The one you work in always gets most of the room.
        for (const s of a.slots) expect(a.center.w * a.center.h).toBeGreaterThan(s.w * s.h * 2);
      }
    }
  });

  it('gives up on windows too small for it', () => {
    expect(arrange(5, 800, 700)).toBeNull();
    expect(arrange(5, 1400, 300)).toBeNull();
  });

  it('can be walked with the arrow keys, from the middle to every terminal and back', () => {
    const a = arrange(11, 1500, 800)!;
    const all = [a.center, ...a.slots];
    const reached = new Set([0]);
    const open = [0];
    while (open.length) {
      const from = open.pop()!;
      const others = all.map((_, i) => i).filter((i) => i !== from);
      for (const dir of ['left', 'right', 'up', 'down'] as const) {
        const i = neighbour(all[from]!, others.map((o) => all[o]!), dir);
        if (i !== null && !reached.has(others[i]!)) {
          reached.add(others[i]!);
          open.push(others[i]!);
        }
      }
    }
    expect(reached.size).toBe(all.length);
    expect(neighbour(a.center, a.slots, 'left')).toBeLessThan(4);
  });

  it('draws lines that start and end at the terminals', () => {
    const a = arrange(8, 1500, 800)!;
    for (const s of a.slots) {
      expect(cable(a.center, s)).toMatch(/^M-?\d+ -?\d+C(-?\d+ -?\d+ ?){3}$/);
      const [x, y] = route(a.center, s).split(' ').slice(-2).map(Number) as [number, number];
      expect(x).toBeGreaterThan(s.x);
      expect(x).toBeLessThan(s.x + s.w);
      expect(y).toBeGreaterThan(s.y);
      expect(y).toBeLessThan(s.y + s.h);
    }
  });
});
