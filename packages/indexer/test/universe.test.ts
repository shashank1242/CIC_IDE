import { describe, expect, it } from 'vitest';
import { RING_GAP, buildUniverse, type UniverseEdge, type UniverseSnippet } from '../src/index.js';

const s = (id: string, file = 'src/a.ts', line = 0): UniverseSnippet => ({
  id, kind: 'function', name: id, file, startLine: line, endLine: line + 4, parentId: null,
});
const e = (from: string, to: string, kind: UniverseEdge['kind'] = 'calls'): UniverseEdge => ({ from, to, kind, weight: 1 });

describe('buildUniverse', () => {
  it('handles an empty project', () => {
    expect(buildUniverse([], [])).toMatchObject({ nodes: [], galaxies: [], maxDepth: 0 });
  });

  it('makes call-graph sources the entry points and measures depth from Origin', () => {
    const snippets = ['main', 'parse', 'lex', 'emit', 'unused'].map((id, i) => s(id, 'src/a.ts', i * 10));
    const u = buildUniverse(snippets, [e('main', 'parse'), e('parse', 'lex'), e('main', 'emit'), e('emit', 'lex')]);
    const n = Object.fromEntries(u.nodes.map((x) => [x.id, x]));
    expect(n.main).toMatchObject({ entry: true, depth: 1, degOut: 2, degIn: 0 });
    expect(n.parse!.depth).toBe(2);
    expect(n.emit!.depth).toBe(2);
    expect(n.lex!.depth).toBe(3); // shortest path wins
    expect(n.unused).toMatchObject({ dark: true, entry: false, depth: 4 });
    expect(u.maxDepth).toBe(4);
    // distance from Origin grows with depth
    const r = (id: string) => Math.hypot(n[id]!.x, n[id]!.y);
    expect(r('main')).toBeCloseTo(RING_GAP, 0);
    expect(r('lex')).toBeGreaterThan(r('parse'));
    expect(r('unused')).toBeGreaterThan(r('lex'));
  });

  it('treats a cycle with no outside caller as an entry and flags it', () => {
    const u = buildUniverse([s('a'), s('b', 'src/a.ts', 10), s('c', 'src/a.ts', 20)], [e('a', 'b'), e('b', 'a'), e('b', 'c')]);
    const n = Object.fromEntries(u.nodes.map((x) => [x.id, x]));
    expect(n.a).toMatchObject({ entry: true, cycle: true, depth: 1 });
    expect(n.b).toMatchObject({ entry: true, cycle: true, depth: 1 });
    expect(n.c).toMatchObject({ entry: false, cycle: false, depth: 2 });
  });

  it('groups tightly linked code into galaxies regardless of folders', () => {
    const snippets: UniverseSnippet[] = [];
    const edges: UniverseEdge[] = [];
    // two cliques spread across two folders each, one weak bridge
    for (const [group, files] of [['x', ['api/a.ts', 'db/b.ts']], ['y', ['api/c.ts', 'ui/d.ts']]] as const) {
      for (let i = 0; i < 6; i++) snippets.push(s(`${group}${i}`, files[i % 2], i * 10));
      for (let i = 0; i < 6; i++) for (let j = 0; j < 6; j++) if (i !== j) edges.push(e(`${group}${i}`, `${group}${j}`));
    }
    edges.push(e('x0', 'y0'));
    const u = buildUniverse(snippets, edges);
    const gal = Object.fromEntries(u.nodes.map((x) => [x.id, x.galaxy]));
    expect(new Set(['x0', 'x1', 'x2', 'x3', 'x4', 'x5'].map((id) => gal[id])).size).toBe(1);
    expect(new Set(['y0', 'y1', 'y2', 'y3', 'y4', 'y5'].map((id) => gal[id])).size).toBe(1);
    expect(gal.x0).not.toBe(gal.y0);
    expect(u.galaxies).toHaveLength(2);
    expect(u.galaxyLinks).toEqual([{ from: gal.x0, to: gal.y0, weight: 1 }]);
  });

  it('puts unlinked snippets in the galaxy of their file', () => {
    const snippets = [s('a', 'm/f.ts', 0), s('b', 'm/f.ts', 10), s('c', 'm/f.ts', 20), s('lonely', 'm/f.ts', 30), s('far', 'other/z.ts')];
    const u = buildUniverse(snippets, [e('a', 'b'), e('b', 'c'), e('c', 'a')]);
    const gal = Object.fromEntries(u.nodes.map((x) => [x.id, x.galaxy]));
    expect(gal.lonely).toBe(gal.a);
    expect(gal.far).not.toBe(gal.a);
  });

  it('gives large galaxies most of the sky, however many tiny ones there are', () => {
    const snippets: UniverseSnippet[] = [];
    const edges: UniverseEdge[] = [];
    for (let i = 0; i < 2000; i++) {
      snippets.push(s(`big${i}`, 'core/a.ts', i * 10));
      if (i) edges.push(e('big0', `big${i}`));
    }
    for (let i = 0; i < 300; i++) for (let j = 0; j < 3; j++) snippets.push(s(`tiny${i}_${j}`, `x/d${i}/f.ts`, j * 10));
    const u = buildUniverse(snippets, edges);
    const angles = u.nodes.filter((n) => n.id.startsWith('big') && n.depth === 2).map((n) => Math.atan2(n.y, n.x));
    const covered = new Set(angles.map((a) => Math.floor(((a + Math.PI) / (2 * Math.PI)) * 36))).size;
    expect(covered).toBeGreaterThan(15); // of 36 slices of the circle
  });

  it('gathers stray snippets of nearly empty folders into one galaxy', () => {
    const strays = Array.from({ length: 40 }, (_, i) => s(`s${i}`, `lang/l${i}/index.ts`));
    const u = buildUniverse([...strays, s('root', 'one.ts')], []);
    expect(u.galaxies.map((g) => g.size)).toEqual([40, 1]);
  });

  it('is deterministic and never stacks two nodes on one spot', () => {
    const snippets = Array.from({ length: 300 }, (_, i) => s(`n${i}`, `d${i % 7}/f${i % 13}.ts`, i));
    const edges = Array.from({ length: 600 }, (_, i) => e(`n${(i * 7) % 300}`, `n${(i * 13 + 1) % 300}`));
    const a = buildUniverse(snippets, edges);
    const b = buildUniverse([...snippets].reverse(), [...edges].reverse());
    expect(b.nodes).toEqual(a.nodes);
    const spots = new Set(a.nodes.map((n) => `${n.x},${n.y}`));
    expect(spots.size).toBe(a.nodes.length);
  });

  it('scales to a large graph quickly', () => {
    const N = 20_000;
    const snippets = Array.from({ length: N }, (_, i) => s(`n${i}`, `d${i % 50}/f${i % 400}.ts`, i));
    const edges = Array.from({ length: N * 2 }, (_, i) => e(`n${(i * 7919) % N}`, `n${(i * 104729 + 3) % N}`));
    const t = performance.now();
    const u = buildUniverse(snippets, edges);
    expect(u.nodes).toHaveLength(N);
    expect(performance.now() - t).toBeLessThan(8000);
  });
});
