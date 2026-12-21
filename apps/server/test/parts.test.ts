import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PartLevel, SnippetSummary } from '@cic/protocol';
import { MAX_ON_LEVEL, PartTree, type FileMap } from '../src/parts.js';
import { duty } from '../src/agents/profiles.js';
import { world, type World } from './harness.js';

const snippet = (file: string, n: number): SnippetSummary => ({
  id: n.toString(16).padStart(16, '0'), kind: 'function', name: `f${n}`, qualifiedName: `f${n}`, lang: 'typescript', file, startLine: n * 10, endLine: n * 10 + (n % 7), parentId: null,
});
/** A tree over made-up files; every file has `per` snippets. */
function tree(paths: string[], per = 3, links: FileMap['links'] = []) {
  const all = (file: string) => Array.from({ length: per }, (_, i) => snippet(file, paths.indexOf(file) * 1000 + i));
  return new PartTree(1, { files: paths.map((path) => ({ path, snippets: per, lines: 50 })), links, imports: links }, {
    topLevel: (_p, file) => all(file),
    wholeFile: (_p, file) => all(file).map((s) => ({ ...s, code: `function ${s.name}() {}` })),
    linksWithin: () => [],
    summaries: (_p, ids) => paths.flatMap(all).filter((s) => ids.includes(s.id)),
  }, { id: 'p', name: 'demo' });
}
const ids = (l: PartLevel) => l.children.map((c) => c.id);

describe('the parts of a project', () => {
  const app = tree(['package.json', 'README.md', 'apps/server/src/a.ts', 'apps/server/src/b.ts', 'apps/server/test/a.test.ts', 'apps/web/src/main.ts', 'apps/web/index.html', 'packages/core/src/x.ts', 'packages/ui/src/y.ts'], 3, [[3, 2, 5], [5, 2, 2], [7, 2, 1]]);

  it('opens plain containers, so the Origin shows the real parts', () => {
    const origin = app.level('');
    expect(origin.part).toMatchObject({ kind: 'origin', label: 'Origin', files: 9, snippets: 27 });
    expect(origin.trail).toEqual([]);
    // "apps" and "packages" say nothing by themselves, and stray files share one place.
    expect(ids(origin)).toEqual(['apps/server', 'apps/web', 'packages/core/src', 'packages/ui/src', '//files']);
    expect(origin.children.at(-1)).toMatchObject({ kind: 'group', label: '2 files', holds: ['package.json', 'README.md'] });
    expect(duty('//files')).toMatch(/^You look after the loose files at the top in this project/);
    expect(origin.links).toEqual([['apps/web', 'apps/server', 2], ['packages/core/src', 'apps/server', 1]]);
  });

  it('leads down to a file and its snippets, and knows the way back', () => {
    expect(app.level('apps/server').trail.map((t) => t.label)).toEqual(['Origin']);
    const src = app.level('apps/server/src');
    expect(src.trail.map((t) => t.id)).toEqual(['', 'apps/server']);
    expect(src.links).toEqual([['apps/server/src/b.ts', 'apps/server/src/a.ts', 5]]);
    const file = app.level('apps/server/src/a.ts');
    expect(file.children).toHaveLength(3);
    expect(file.children[0]).toMatchObject({ kind: 'snippet', label: 'f2000', code: 'function f2000() {}' });
    const one = app.level(file.children[0]!.id);
    expect(one.trail.map((t) => t.id)).toEqual(['', 'apps/server', 'apps/server/src', 'apps/server/src/a.ts']);
    expect(one.children).toEqual([]);
  });

  it('answers with the nearest part that still exists', () => {
    expect(app.level('apps/server/src/gone.ts').part.id).toBe('apps/server/src');
    expect(app.level('nowhere/at/all').part.id).toBe('');
    expect(app.level('apps/server/src/a.ts#ffffffffffffffff').part.id).toBe('apps/server/src/a.ts');
  });

  it('never shows more than a glance can take in, and loses nothing', () => {
    const many = Array.from({ length: 61 }, (_, i) => `src/m${String(i).padStart(2, '0')}/index.ts`);
    const t = tree(['setup.ts', 'other.ts', ...many]);
    const seen = new Set<string>();
    let at = t.level('');
    for (let step = 0; step < 20; step++) {
      expect(at.children.length).toBeLessThanOrEqual(MAX_ON_LEVEL);
      const more = at.children.find((c) => c.id.includes('//more/'));
      for (const c of at.children) if (c !== more) for (const p of c.kind === 'group' ? c.holds : [c.id]) seen.add(p);
      if (!more) break;
      const next = t.level(more.id);
      expect(next.part.id).toBe(more.id);
      expect(next.trail.length).toBeGreaterThan(at.trail.length);
      at = next;
    }
    for (const f of many) expect([...seen].some((p) => f === p || f.startsWith(`${p}/`)), f).toBe(true);
  });

  it('keeps its size when folders and stray files share a level, and every folder can be reached', () => {
    for (const n of [11, 12, 13, 30]) {
      // The folder that comes last by name is the biggest, so it has to be on the first page.
      const dirs = Array.from({ length: n }, (_, i) => `d${String(i).padStart(2, '0')}`);
      const t = tree(['README.md', 'package.json', ...dirs.flatMap((d, i) => Array.from({ length: i + 1 }, (_, k) => `${d}/${k}.ts`))]);
      const reached = new Set<string>();
      const look = (id: string) => {
        const l = t.level(id);
        expect(l.children.length, `${n} folders, "${id}"`).toBeLessThanOrEqual(MAX_ON_LEVEL);
        for (const c of l.children) (c.id.includes('//more/') ? look(c.id) : reached.add(c.id));
      };
      look('');
      expect([...reached].sort()).toEqual(['//files', ...dirs]);
    }
  });

  it('pages through a file with many snippets', () => {
    const t = tree(['a/big.ts', 'b/x.ts'], 40);
    const first = t.level('a/big.ts');
    expect(first.children).toHaveLength(MAX_ON_LEVEL);
    const more = first.children.at(-1)!;
    expect(more).toMatchObject({ id: 'a/big.ts//more/11', label: '29 more' });
    expect(t.level(more.id).children[0]!.kind).toBe('snippet');
    expect(t.level(more.id).trail.at(-1)!.id).toBe('a/big.ts');
  });

  it('finds parts by name, and refuses to guess between two', () => {
    expect(app.find('server', 5)[0]).toMatchObject({ id: 'apps/server', kind: 'folder' });
    expect(app.named('apps\\web\\')).toBe('apps/web');
    expect(app.named('web')).toBe('apps/web');
    expect(app.named('origin')).toBe('');
    expect(app.named('src')).toBeNull();
    expect(app.named('nothing')).toBeNull();
  });
});

describe('parts of a real index', () => {
  let w: World;
  beforeAll(async () => {
    w = await world({
      'core/shape.ts': "export class Shape {\n  area() { return this.side(); }\n  side() { return 1; }\n}\nexport function make() { return new Shape(); }\n",
      'app/main.ts': "import { make } from '../core/shape';\nexport function main() { make(); }\n",
      'app/extra.ts': 'export const extra = 1;\n',
    });
  }, 60_000);
  afterAll(() => w.close());

  it('serves levels, and places a snippet in its part', async () => {
    const origin: PartLevel = await w.ok('parts.level', { projectId: w.projectId, part: '' });
    expect(ids(origin)).toEqual(['app', 'core']);
    expect(origin.links).toEqual([['app', 'core', expect.any(Number)]]);
    const file: PartLevel = await w.ok('parts.level', { projectId: w.projectId, part: 'core/shape.ts' });
    const shape = file.children.find((c) => c.label === 'Shape')!;
    expect(shape.code).toContain('export class Shape');
    expect(shape.holds).toHaveLength(2);
    const inside: PartLevel = await w.ok('parts.level', { projectId: w.projectId, part: shape.id });
    expect(inside.children.map((c) => c.label)).toEqual(['area', 'side']);
    expect(await w.ok('parts.locate', { projectId: w.projectId, snippetId: inside.children[0]!.snippet!.id })).toEqual({ part: inside.children[0]!.id });
    expect(await w.ok('parts.locate', { projectId: w.projectId, snippetId: 'f'.repeat(16) })).toEqual({ part: null });
  });
});
