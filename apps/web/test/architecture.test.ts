import { describe, expect, it } from 'vitest';
import { mapPlan, relations, tidy, tiers } from '../src/universe/architecture';
import { tourOf } from '../src/universe/tour';
import { cast, tell } from '../src/universe/story';
import { made } from '../src/universe/processes';

// CIC's own top level, as parts.level gives it.
const ids = ['.github', 'apps/server', 'apps/web', 'packages/indexer', 'packages/mcp', 'packages/protocol', '//files'];
const children = ids.map((id) => ({ id }));
const links: [string, string, number][] = [
  ['apps/server', 'packages/protocol', 863], ['apps/server', 'packages/indexer', 125], ['apps/server', 'apps/web', 16], ['apps/web', 'apps/server', 220],
  ['apps/web', 'packages/protocol', 410], ['apps/web', 'packages/indexer', 6], ['packages/indexer', 'apps/server', 7], ['packages/indexer', 'apps/web', 1],
  ['packages/mcp', 'apps/server', 1], ['packages/mcp', 'packages/indexer', 1], ['packages/protocol', 'apps/server', 1],
];
const rel = relations({ children: children as never, links });
const t = tiers(children, rel);

describe('the map of parts', () => {
  it('keeps one arrow per tie, dropping the faint echo of a strong one', () => {
    expect(rel.find((r) => r.from === 'apps/server' && r.to === 'apps/web')).toBeUndefined();
    expect(rel.find((r) => r.from === 'packages/protocol')).toBeUndefined();
    expect(rel[0]).toMatchObject({ from: 'apps/server', to: 'packages/protocol', weak: false });
    expect(rel.find((r) => r.from === 'packages/mcp')?.weak).toBe(true);
  });

  it('puts what people start at on top and what everything stands on at the bottom', () => {
    expect(t.rows[0]).toEqual(expect.arrayContaining(['apps/web', 'packages/mcp']));
    expect(t.rows[1]).toEqual(['apps/server']);
    expect(t.rows.at(-1)).toEqual(expect.arrayContaining(['packages/protocol', 'packages/indexer']));
    expect(t.aside).toEqual(['.github', '//files']);
  });

  it('drops faint arrows that point back up', () => {
    const shown = tidy(rel, t);
    expect(shown.find((r) => r.from === 'packages/indexer' && r.to === 'apps/web')).toBeUndefined();
    expect(shown.find((r) => r.from === 'packages/mcp' && r.to === 'apps/server')).toBeDefined();
  });

  it('survives parts that use each other in a ring', () => {
    const ring = relations({ children: [{ id: 'a' }, { id: 'b' }, { id: 'c' }] as never, links: [['a', 'b', 50], ['b', 'c', 50], ['c', 'a', 40]] });
    const r = tiers([{ id: 'a' }, { id: 'b' }, { id: 'c' }], ring);
    expect(r.rows.flat().sort()).toEqual(['a', 'b', 'c']);
  });

  it('places every part without overlap, left of the panel', () => {
    const plan = mapPlan(children, t, 1460, 760)!;
    const boxes = plan.slots;
    for (const [i, a] of boxes.entries()) {
      expect(a.x + a.w).toBeLessThanOrEqual(plan.center.x);
      for (const b of boxes.slice(i + 1)) expect(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y).toBe(true);
    }
    expect(mapPlan(children, t, 700, 500)).toBeNull();
  });
});

describe('the tour', () => {
  const parts = children.map((c) => ({ id: c.id, label: c.id.split('/').pop()!, words: c.id === 'apps/server' ? 'daemon (Fastify + ws)' : null, inside: [] }));
  const stops = tourOf({ project: 'cic', says: 'A graph-first IDE', parts, rel: tidy(rel, t), tiers: t, awake: [{ part: 'packages/mcp', state: 'asking' }], processes: [{ number: 1, goal: 'Show readiness', in: ['', 'apps/server'], out: ['packages/mcp'] }] });

  it('tells the whole first, then each part from the top down, then what is going on, then the map', () => {
    expect(stops[0]!.title).toBe('cic, in one minute');
    expect(stops.map((s) => s.id).slice(1, 6)).toEqual(t.rows.flat().map((id) => `part:${id}`));
    expect(stops.at(-2)!.id).toBe('now');
    expect(stops.at(-1)!.id).toBe('map');
  });

  it('says what a part is and what it connects, and lights exactly that', () => {
    const server = stops.find((s) => s.id === 'part:apps/server')!;
    expect(server.words[0]).toBe('daemon (Fastify + ws). ');
    expect(server.words).toContainEqual({ part: 'packages/protocol' });
    expect(server.spot).toEqual(['apps/server']);
    expect(server.lit).toEqual(expect.arrayContaining(['packages/protocol', 'apps/web']));
  });

  it('puts what needs a person in gold', () => {
    expect(stops.find((s) => s.id === 'now')!.spot).toEqual(['packages/mcp']);
  });
});

describe('a process told as a story', () => {
  const p = made('p', ids, 1_000_000_000);
  const root = p.subtrees.find((s) => s.parent === null)!;
  const lines = tell(root, p);

  it('opens with who started it and whom it left out, and ends with where it stands', () => {
    expect(lines[0]!.kind).toBe('open');
    expect(lines[0]!.leftOut.map((m) => m.part)).toEqual(['packages/indexer', 'packages/mcp']);
    expect(lines.at(-1)!.kind).toBe('now');
  });

  it('tells the process inside it, indented, in time order', () => {
    const inner = lines.filter((l) => l.depth === 1);
    expect(inner[0]!.kind).toBe('open');
    expect(inner.length).toBeGreaterThan(2);
    const times = lines.slice(0, -1).map((l) => l.at);
    expect([...times].sort((a, b) => a - b)).toEqual(times);
  });

  it('keeps what agents said as a quote, and outside information with its source', () => {
    const fetch = lines.find((l) => l.kind === 'fetch')!;
    expect(fetch.to).toBe('outside');
    expect(fetch.words.join(' ')).toContain('fastify.dev');
    expect(typeof fetch.quote).toBe('string');
  });

  it('counts a part as left out only if no process of the family needed it', () => {
    const c = cast(root, p);
    expect(c.in).toContain('packages/indexer');
    expect(c.out.map((o) => o.part)).toEqual(['packages/mcp']);
  });
});

describe('calm at rest', () => {
  it('draws only each part’s strongest one or two ties', async () => {
    const { quiet } = await import('../src/universe/architecture');
    const shown = quiet(tidy(rel, t), 2);
    expect([...shown].every((r) => !r.weak)).toBe(true);
    for (const id of ids) expect([...shown].filter((r) => r.from === id).length).toBeLessThanOrEqual(2);
  });

  it('keeps README badges and link targets off the cards', async () => {
    const { plain } = await import('../src/universe/architecture');
    expect(plain('[![npm](https://x/y.svg)](https://npm/x) Fast web framework, see [docs](http://d).')).toBe('Fast web framework, see docs.');
  });
});
