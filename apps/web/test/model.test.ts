import { describe, expect, it } from 'vitest';
import { mix, ramp } from '../src/universe/model';

const light = (c: string) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));

describe('map colours', () => {
  it('mixes two colours and clamps out-of-range strengths', () => {
    expect(mix('#000000', '#ffffff', 0.5)).toBe('#808080');
    expect(mix('#102030', '#ffffff', -1)).toBe('#102030');
    expect(mix('#000000', '#a0b0c0', 4)).toBe('#a0b0c0');
  });

  it('goes from cool to warm without passing through green, which would read as its own category', () => {
    for (let t = 0; t <= 1; t += 0.05) {
      const [r, g, b] = light(ramp(t)) as [number, number, number];
      expect(g, `at ${t.toFixed(2)}: ${ramp(t)}`).toBeLessThan(Math.max(r, b));
    }
    const [r0, , b0] = light(ramp(0)) as [number, number, number];
    const [r1, , b1] = light(ramp(1)) as [number, number, number];
    expect(b0).toBeGreaterThan(r0);
    expect(r1).toBeGreaterThan(b1);
  });
});
