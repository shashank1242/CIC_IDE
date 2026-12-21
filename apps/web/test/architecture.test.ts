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

  // A new project has no code that ties its parts together yet: its parts are the map, not a chip beside an empty one.
  it('shows a project whose parts use nothing of each other as one row', () => {
    const fresh = tiers([{ id: 'engine' }, { id: 'learner' }, { id: 'web' }], []);
    expect(fresh).toEqual({ rows: [['engine', 'learner', 'web']], aside: [] });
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
    // They use each other: one row, so no arrow has to point up.
    expect(r.rows).toEqual([expect.arrayContaining(['a', 'b', 'c'])]);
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

describe('marks of a story on the map', async () => {
  const { marks, reasonOf, tell: tellOf } = await import('../src/universe/story');
  const base = { projectId: 'p', createdBy: 'x', updatedAt: 0, reason: null, result: null, state: 'working' as const };
  const m = (part: string, state: 'working' | 'answered' | 'left-out', why = '', ask = '') => ({ part, paneId: null, ask, why, state });
  const s1 = { ...base, id: 's1', number: 1, goal: 'Show readiness', rootPane: 'o', rootPart: '', parent: null, depth: 1, createdAt: 1,
    members: [m('packages/protocol', 'answered', '', 'Add a type'), m('apps/server', 'working', '', 'Answer it'), m('apps/web', 'working', '', 'Show it'), m('packages/mcp', 'left-out', 'It is for: agent tools'), m('packages/indexer', 'left-out', 'Apps/server/src uses it')] };
  const s2 = { ...base, id: 's2', number: 2, goal: 'When is the index ready', rootPane: 'srv', rootPart: 'apps/server', parent: 's1', depth: 2, createdAt: 5,
    members: [m('packages/indexer', 'answered', '', 'When is it ready?'), m('packages/mcp', 'working', '', 'How would agents hear it?'), m('apps/web/index.html', 'left-out', 'Its name says index'), m('packages/protocol/src', 'left-out', 'It holds agents.ts')] };
  const p = { subtrees: [s1, s2], flows: [
    { id: 'f1', subtreeId: 's1', from: '', to: 'apps/server', kind: 'ask' as const, summary: 'a', size: 1, at: 2, source: null },
    { id: 'f2', subtreeId: 's2', from: 'apps/server', to: 'packages/indexer', kind: 'ask' as const, summary: 'b', size: 1, at: 6, source: null },
  ] };
  const top = ['apps/server', 'apps/web', 'packages/protocol', 'packages/indexer', 'packages/mcp'];
  const onMap = (part: string) => (part === '' ? '' : top.find((t) => part === t || part.startsWith(`${t}/`)) ?? null);

  it('never marks a card left out for a part inside it', () => {
    const r = marks(s1, p, 's2', onMap);
    expect(r.out.has('apps/web')).toBe(false);
    expect(r.out.has('packages/protocol')).toBe(false);
    expect(r.notes.get('apps/web')!.tone).toBe('in');
  });

  it('keeps a part lit, not left out, when a process inside the family uses it', () => {
    const r = marks(s1, p, 's1', onMap);
    expect(r.lit.has('packages/mcp')).toBe(true);
    expect(r.out.size).toBe(0);
    expect(r.notes.get('packages/mcp')!.label).toBe('2 · at work');
  });

  it('prefers the current line’s process for a card’s note', () => {
    expect(marks(s1, p, 's2', onMap).notes.get('apps/server')!.label).toBe('2 · opened it');
    expect(marks(s1, p, 's1', onMap).notes.get('apps/server')!.label).toBe('1 · at work');
  });

  it('marks a part left out only of the process shown, with a reason that is a reason', () => {
    const r = marks(s2, { subtrees: [s2], flows: [] }, 's2', onMap);
    expect(r.out.size).toBe(0);
    expect(r.notes.get('apps/web')).toEqual({ label: 'inside', text: 'index.html left out', tone: 'quiet' });
    expect(reasonOf('It is for: agent tools')).toBeNull();
    expect(reasonOf('Apps/server/src uses it')).toBe('apps/server/src uses it');
  });

  it('numbers flows once per story, nested ones included', () => {
    const lines = tellOf(s1, p);
    expect(lines.filter((l) => l.n !== null && l.kind !== 'now').map((l) => [l.n, l.process])).toEqual([[1, 1], [2, 2]]);
  });
});

describe('rows by depth', () => {
  it('keeps the base at the bottom and never lets an arrow point up, even on a long chain', () => {
    const ids7 = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
    const kids = ids7.map((id) => ({ id }));
    const chain = relations({ children: kids as never, links: ids7.slice(0, -1).map((id, i) => [id, ids7[i + 1]!, 50] as [string, string, number]) });
    const r = tiers(kids, chain);
    expect(r.rows.length).toBeLessThanOrEqual(5);
    expect(r.rows[0]).toEqual(['a']);
    expect(r.rows.at(-1)).toEqual(['g']);
    const row = (id: string) => r.rows.findIndex((x) => x.includes(id));
    for (const e of chain) expect(row(e.from)).toBeLessThanOrEqual(row(e.to));
  });
});
