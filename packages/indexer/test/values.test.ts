import { describe, expect, it } from 'vitest';
import { extractFile } from '../src/extract.js';
import { resolveProject } from '../src/resolve.js';

/** Who uses what, as "user -> used", in a little project. */
async function links(files: Record<string, string>): Promise<string[]> {
  const extracts = [];
  for (const [path, text] of Object.entries(files)) extracts.push((await extractFile(path, text))!);
  const name = new Map(extracts.flatMap((e) => e.snippets.map((s) => [s.id, s.qualifiedName] as const)));
  return resolveProject(extracts).edges.filter((e) => e.kind !== 'contains' && e.kind !== 'imports').map((e) => `${name.get(e.from)} -> ${name.get(e.to)}`).sort();
}

describe('names used as values', () => {
  it('links constants and functions that are passed around, in the same file and through imports', async () => {
    const got = await links({
      'src/config.ts': 'export const LIMIT = 5;\nexport const UNUSED = 1;\nexport function onSave() {}\nexport class Store {}\n',
      'src/app.ts':
        "import { LIMIT as MAX, onSave, Store } from './config';\nconst RETRIES = 3;\nfunction tick() {}\n" +
        'export function start(bus: any) {\n  bus.on("save", onSave);\n  setInterval(tick, MAX * RETRIES);\n  return { tick, kind: Store.name };\n}\n',
    });
    expect(got).toEqual(['start -> LIMIT', 'start -> RETRIES', 'start -> Store', 'start -> onSave', 'start -> tick']);
  });

  it('is not fooled by local variables, parameters, properties or unrelated files', async () => {
    const got = await links({
      'src/names.ts': 'export const size = 1;\nexport const label = 2;\nexport const other = 3;\n',
      'src/use.ts':
        "import { size, label } from './names';\nconst width = 1;\n" +
        'export function a(size: number) { return size; }\n' +
        'export function b() { const label = 1; const { width } = window as any; return [label, width]; }\n' +
        'export function c(o: any) { return o.size + o.width + other; }\ndeclare const other: number;\n',
      'src/near.ts': 'export function d() { return size; }\ndeclare const size: number;\n',
    });
    expect(got.filter((l) => /-> (size|label|other)$/.test(l) && !l.startsWith('#'))).toEqual([]);
    expect(got).not.toContain('b -> width');
    expect(got).not.toContain('c -> width');
  });

  it('counts a call once, not again as a value', async () => {
    const [e] = [await extractFile('a.ts', 'export function f() {}\nexport function g() { f(); f(); }\n')];
    expect(e!.refs.filter((r) => r.name === 'f')).toEqual([expect.objectContaining({ kind: 'call', count: 2 })]);
  });

  it('works for JavaScript and Python too', async () => {
    expect(await links({ 'a.js': 'const LIMIT = 1;\nfunction cb() {}\nmodule.exports.run = function () { return [LIMIT].map(cb); };\n' })).toEqual(['run -> LIMIT', 'run -> cb']);
    expect(
      await links({
        'conf.py': 'TIMEOUT = 5\ndef handler():\n    pass\n',
        'main.py': 'from conf import TIMEOUT, handler as h\n\nLOCAL = 1\n\ndef run(bus, size):\n    bus.add(h, timeout=TIMEOUT)\n    return size + LOCAL\n\ndef other(TIMEOUT):\n    x.LOCAL = TIMEOUT\n',
      }),
    ).toEqual(['run -> LOCAL', 'run -> TIMEOUT', 'run -> handler']);
  });

  it('follows imports through monorepo packages and files that re-export', async () => {
    const files = {
      'packages/core/package.json': '{ "name": "@acme/core" }',
      'packages/core/src/index.ts': "export * from './limits.js';\nexport * from './sub/index.js';\n",
      'packages/core/src/limits.ts': 'export const LIMIT = 1;\n',
      'packages/core/src/sub/index.ts': "export { deep } from './deep.js';\n",
      'packages/core/src/sub/deep.ts': 'export const deep = 1;\n',
      'apps/web/src/a.ts': "import { LIMIT, deep } from '@acme/core';\nexport function use() { return LIMIT + deep; }\n",
      'apps/web/src/b.ts': "import { LIMIT } from '@other/lib';\nexport function not() { return LIMIT; }\n",
    };
    expect((await links(files)).filter((l) => !l.startsWith('#'))).toEqual(['use -> LIMIT', 'use -> deep']);
  });
});
