import { describe, expect, it } from 'vitest';
import { ImportResolver, extractFile, resolveProject, type FileExtract } from '../src/index.js';

describe('ImportResolver', () => {
  const r = new ImportResolver([
    'src/app.ts', 'src/util/index.ts', 'src/util/math.ts', 'src/types.d.ts',
    'pkg/__init__.py', 'pkg/sub/thing.py', 'pkg/geo.py', 'tools/helper.py',
    'internal/util/find.go', 'internal/util/sort.go', 'cmd/main.go',
    'src/main/java/com/acme/util/Helper.java',
    'include/store.h', 'src/store.c',
    'src/model.rs', 'src/net/mod.rs',
    'lib/shop/cart.rb',
  ]);

  it('resolves relative ECMAScript imports with extension swapping and index files', () => {
    expect(r.resolve('src/app.ts', './util', 'ecmascript')).toEqual(['src/util/index.ts']);
    expect(r.resolve('src/app.ts', './util/math.js', 'ecmascript')).toEqual(['src/util/math.ts']);
    expect(r.resolve('src/util/math.ts', '../app', 'ecmascript')).toEqual(['src/app.ts']);
    expect(r.resolve('src/app.ts', './missing', 'ecmascript')).toEqual([]);
    expect(r.resolve('src/app.ts', '../../../etc/passwd', 'ecmascript')).toEqual([]);
    expect(r.resolve('src/app.ts', 'react', 'ecmascript')).toEqual([]);
  });

  it('resolves Python absolute and relative imports', () => {
    expect(r.resolve('pkg/geo.py', '.sub.thing', 'python')).toEqual(['pkg/sub/thing.py']);
    expect(r.resolve('pkg/sub/thing.py', '..geo', 'python')).toEqual(['pkg/geo.py']);
    expect(r.resolve('tools/helper.py', 'pkg.sub.thing', 'python')).toEqual(['pkg/sub/thing.py']);
    expect(r.resolve('tools/helper.py', 'pkg', 'python')).toEqual(['pkg/__init__.py']);
    expect(r.resolve('tools/helper.py', 'os', 'python')).toEqual([]);
  });

  it('resolves Go package paths to every file in the package directory', () => {
    expect(r.resolve('cmd/main.go', 'github.com/acme/app/internal/util', 'go').sort()).toEqual([
      'internal/util/find.go', 'internal/util/sort.go',
    ]);
    expect(r.resolve('cmd/main.go', 'fmt', 'go')).toEqual([]);
  });

  it('resolves JVM, C, Rust and Ruby paths', () => {
    expect(r.resolve('X.java', 'com.acme.util.Helper', 'jvm')).toEqual(['src/main/java/com/acme/util/Helper.java']);
    expect(r.resolve('X.java', 'java.util.List', 'jvm')).toEqual([]);
    expect(r.resolve('src/store.c', 'store.h', 'c')).toEqual(['include/store.h']);
    expect(r.resolve('src/store.c', 'stdio.h', 'c')).toEqual([]);
    expect(r.resolve('src/lib.rs', 'crate::model::Item', 'rust')).toEqual(['src/model.rs']);
    expect(r.resolve('src/lib.rs', 'net', 'rust')).toEqual(['src/net/mod.rs']);
    expect(r.resolve('app.rb', 'lib/shop/cart', 'ruby')).toEqual(['lib/shop/cart.rb']);
  });
});

async function project(files: Record<string, string>): Promise<FileExtract[]> {
  const out: FileExtract[] = [];
  for (const [path, text] of Object.entries(files)) {
    const r = await extractFile(path, text);
    if (r) out.push(r);
  }
  return out;
}

function named(files: FileExtract[], path: string, qn: string): string {
  const f = files.find((x) => x.path === path)!;
  return f.snippets.find((s) => s.qualifiedName === qn)!.id;
}

describe('resolveProject', () => {
  it('links calls across imported files, prefers local definitions, and marks tests', async () => {
    const files = await project({
      'src/math.ts': 'export function add(a: number, b: number) { return a + b; }\nexport function log(x: unknown) {}\n',
      'src/calc.ts': "import { add } from './math';\nexport class Calc {\n  sum(xs: number[]) { return xs.reduce((a, b) => add(a, b), 0); }\n  total(xs: number[]) { log(xs); return this.sum(xs); }\n}\nfunction log(x: unknown) {}\n",
      'test/calc.test.ts': "import { Calc } from '../src/calc';\nit('sums', () => { new Calc().sum([1]); });\n",
      'other/math.py': 'def add(a, b):\n    return a + b\n',
    });
    const { edges, fileImports } = resolveProject(files);
    const has = (from: string, to: string, kind: string) => edges.some((e) => e.from === from && e.to === to && e.kind === kind);

    const sum = named(files, 'src/calc.ts', 'Calc.sum');
    const total = named(files, 'src/calc.ts', 'Calc.total');
    const tsAdd = named(files, 'src/math.ts', 'add');
    const pyAdd = named(files, 'other/math.py', 'add');
    const localLog = named(files, 'src/calc.ts', 'log');
    const mathLog = named(files, 'src/math.ts', 'log');
    const calc = named(files, 'src/calc.ts', 'Calc');

    expect(has(sum, tsAdd, 'calls')).toBe(true); // through the import
    expect(has(sum, pyAdd, 'calls')).toBe(false); // other language family
    expect(has(total, localLog, 'calls')).toBe(true); // same file wins
    expect(has(total, mathLog, 'calls')).toBe(false);
    expect(has(total, sum, 'calls')).toBe(true);
    expect(has(calc, sum, 'contains')).toBe(true);
    const testBlock = files.find((f) => f.path === 'test/calc.test.ts')!.snippets.find((s) => s.kind === 'block')!;
    expect(edges.some((e) => e.from === testBlock.id && e.to === sum && e.kind === 'tests')).toBe(true);
    expect(fileImports.get('src/calc.ts')).toEqual(['src/math.ts']);
  });

  it('links Go receivers to their type across files of a package', async () => {
    const files = await project({
      'store/types.go': 'package store\n\ntype Store struct{}\n',
      'store/get.go': 'package store\n\nfunc (s *Store) Get() int { return helper() }\n\nfunc helper() int { return 1 }\n',
    });
    const { edges } = resolveProject(files);
    const store = named(files, 'store/types.go', 'Store');
    const get = named(files, 'store/get.go', 'Store.Get');
    expect(edges.some((e) => e.from === store && e.to === get && e.kind === 'contains')).toBe(true);
  });

  it('drops ambiguous global matches instead of guessing', async () => {
    const files = await project({
      'a/x.py': 'def run():\n    pass\n',
      'b/x.py': 'def run():\n    pass\n',
      'c/x.py': 'def run():\n    pass\n',
      'd/x.py': 'def run():\n    pass\n',
      'e/main.py': 'def go():\n    run()\n',
    });
    const { edges } = resolveProject(files);
    const go = named(files, 'e/main.py', 'go');
    expect(edges.filter((e) => e.from === go)).toEqual([]);
  });
});

describe('member calls', () => {
  it('links obj.name() only to local or imported definitions, never by a project-wide name match', async () => {
    const files = await project({
      'src/store.ts': 'export class Store {\n  get(id: string) { return id; }\n}\n',
      'src/uses-store.ts': "import { Store } from './store';\nexport function load(s: Store) { return s.get('x'); }\n",
      'lib/other.ts': 'export function lookup(m: Map<string, number>) { return m.get("k"); }\n',
    });
    const { edges } = resolveProject(files);
    const storeGet = named(files, 'src/store.ts', 'Store.get');
    const load = named(files, 'src/uses-store.ts', 'load');
    const lookup = named(files, 'lib/other.ts', 'lookup');
    expect(edges.some((e) => e.from === load && e.to === storeGet && e.kind === 'calls')).toBe(true);
    expect(edges.some((e) => e.from === lookup && e.to === storeGet)).toBe(false);
  });
});

describe('member calls vs. nearby functions', () => {
  it('does not link arr.push() to a top-level push() in a sibling file, but does link pkg.Func()', async () => {
    const files = await project({
      'src/a.ts': 'export function build(xs: number[]) { xs.push(1); }\n',
      'src/b.ts': 'export function push(m: unknown) {}\n',
      'src/c.py': 'import util\n\ndef run():\n    util.helper()\n',
      'src/util.py': 'def helper():\n    pass\n',
    });
    const { edges } = resolveProject(files);
    const build = named(files, 'src/a.ts', 'build');
    expect(edges.filter((e) => e.from === build)).toEqual([]);
    const run = named(files, 'src/c.py', 'run');
    const helper = named(files, 'src/util.py', 'helper');
    expect(edges.some((e) => e.from === run && e.to === helper && e.kind === 'calls')).toBe(true);
  });
});
