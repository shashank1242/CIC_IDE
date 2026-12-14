import { describe, expect, it } from 'vitest';
import { partHolds, type Part, type SnippetSummary } from '@cic/protocol';
import { MAX_ON_LEVEL, PartTree, type FileMap } from '../src/parts.js';

/** The same numbers every run: a failure names its seed. */
function dice(seed: number) {
  let s = seed >>> 0;
  return (n: number) => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return Math.floor((s / 2 ** 32) * n);
  };
}

const NAMES = ['src', 'lib', 'test', 'apps', 'web', 'server', 'core', 'ui', 'docs', 'a', 'b', 'zebra', 'C#', 'x y', 'ünï', '[id]', '(group)', '.github', 'index.ts', 'origin', 'more', 'files', 'constructor'];

/** A made-up project: paths, how many snippets each file has, and links between files. */
function invent(seed: number) {
  const roll = dice(seed);
  const sizes = new Map<string, number>();
  const folders = [''];
  for (let i = roll(40); i > 0; i--) {
    const at = folders[roll(folders.length)]!;
    const name = roll(3) ? NAMES[roll(NAMES.length)]! : `d${roll(60)}`;
    const dir = at ? `${at}/${name}` : name;
    if (!folders.includes(dir)) folders.push(dir);
  }
  // Wide folders are where paging happens: give some of them many files or folders.
  for (const d of folders.slice()) {
    if (roll(5) === 0) for (let i = roll(30); i > 0; i--) folders.push(`${d ? `${d}/` : ''}m${roll(50)}`);
    for (let i = roll(6) === 0 ? roll(40) : roll(4); i > 0; i--) sizes.set(`${d ? `${d}/` : ''}${roll(2) ? `f${roll(99)}.ts` : `${NAMES[roll(NAMES.length)]}.x`}`, 1 + (roll(8) ? roll(6) : roll(40)));
  }
  for (const d of new Set(folders)) if (d && roll(2)) sizes.set(`${d}/only.ts`, 1 + roll(9));
  // A path can't be a file and a folder at once.
  const paths = [...sizes.keys()].filter((p) => ![...sizes.keys()].some((q) => q.startsWith(`${p}/`))).sort();
  const links: FileMap['links'] = Array.from({ length: roll(40) }, () => [roll(paths.length), roll(paths.length), 1 + roll(9)]);
  const all = (file: string): SnippetSummary[] => {
    const f = paths.indexOf(file);
    return Array.from({ length: f < 0 ? 0 : sizes.get(file)! }, (_, i) => ({
      id: (f * 1000 + i).toString(16).padStart(16, '0'), kind: 'function', name: `f${i}`, qualifiedName: `f${i}`, lang: 'typescript', file, startLine: i * 10, endLine: i * 10 + ((i * 7) % 9),
      // Every fourth one is inside the one before it.
      parentId: i % 4 === 3 ? (f * 1000 + i - 1).toString(16).padStart(16, '0') : null,
    }));
  };
  const tree = new PartTree(1, { files: paths.map((path) => ({ path, snippets: sizes.get(path)!, lines: 50 })), links: paths.length ? links : [] }, {
    topLevel: (_p, file) => all(file).filter((s) => s.parentId === null),
    wholeFile: (_p, file) => all(file).map((s) => ({ ...s, code: `function ${s.name}() {}` })),
    linksWithin: () => [],
    summaries: (_p, ids) => ids.flatMap((id) => all(paths[Math.floor(parseInt(id, 16) / 1000)] ?? '').filter((s) => s.id === id)),
  }, { id: 'p', name: 'demo' });
  return { tree, paths, all };
}

describe('the parts of made-up projects', () => {
  it('keep every level small, lose nothing, and can be found again', () => {
    for (let seed = 1; seed <= 80; seed++) {
      const { tree, paths, all } = invent(seed);
      const files = new Set<string>();
      const snippets = new Set<string>();
      const seen = new Set<string>();
      const open: { part: Part | null; id: string; trail: string[] }[] = [{ part: null, id: '', trail: [] }];
      while (open.length) {
        const at = open.pop()!;
        const where = `seed ${seed}, "${at.id}"`;
        expect(seen.has(at.id), `${where} is reached twice`).toBe(false);
        seen.add(at.id);
        const l = tree.level(at.id);
        expect(l.part.id, where).toBe(at.id);
        expect(tree.nearest(at.id), where).toBe(at.id);
        expect(l.trail.map((t) => t.id), where).toEqual(at.trail);
        expect(l.children.length, where).toBeLessThanOrEqual(MAX_ON_LEVEL);
        expect(new Set(l.children.map((c) => c.id)).size, where).toBe(l.children.length);
        if (l.part.kind === 'file') files.add(l.part.id);
        if (l.part.kind === 'snippet') snippets.add(l.part.id);
        // What a card promises is what you find when you open it.
        if (at.part) expect({ files: l.part.files, snippets: l.part.snippets, holds: [...l.part.holds].sort() }, where).toEqual({ files: at.part.files, snippets: at.part.snippets, holds: [...at.part.holds].sort() });
        for (const c of l.children) {
          const holders = l.children.filter((o) => partHolds(o, c.id));
          expect(holders.map((h) => h.id), `${where} > "${c.id}"`).toEqual([c.id]);
          open.push({ part: c, id: c.id, trail: [...at.trail, at.id] });
        }
        for (const [a, b] of l.links) expect(l.children.some((c) => c.id === a) && l.children.some((c) => c.id === b) && a !== b, where).toBe(true);
      }
      expect([...files].sort(), `seed ${seed}`).toEqual(paths);
      for (const f of paths) for (const s of all(f).filter((x) => x.parentId === null)) expect(snippets.has(`${f}#${s.id}`), `seed ${seed}, ${f} ${s.name}`).toBe(true);
      // Anywhere in the project, also places no card stands for, leads somewhere that exists.
      for (const id of ['gone', `${paths[0] ?? ''}/x`, '//files', '//files/99', '//more/99', `${paths[0] ?? 'x'}//more/500`, '//more/0']) {
        const l = tree.level(id);
        expect(tree.level(l.part.id).part.id, `seed ${seed}, "${id}"`).toBe(l.part.id);
        expect(l.children.length, `seed ${seed}, "${id}"`).toBeLessThanOrEqual(MAX_ON_LEVEL);
      }
    }
  }, 60_000);
});
