import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDb, type Db } from '../src/db.js';
import { insideProject, saveSnippet } from '../src/edit.js';
import { GraphService } from '../src/graph.js';
import { Hub } from '../src/hub.js';
import { IndexService } from '../src/indexing/service.js';
import { IndexStore } from '../src/indexing/store.js';
import { ProjectRegistry } from '../src/projects/registry.js';

let home: string;
let root: string;
let db: Db;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'cic-home-'));
  root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'cic-proj-')));
  db = openDb(home);
});
afterEach(() => {
  db.close();
  fs.rmSync(home, { recursive: true, force: true });
  fs.rmSync(root, { recursive: true, force: true });
});

async function setup(files: Record<string, string>) {
  for (const [rel, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    fs.writeFileSync(path.join(root, rel), content);
  }
  const project = new ProjectRegistry(db).add(root).project;
  const store = new IndexStore(db);
  const index = new IndexService(store, new Hub(), { warn: () => {}, error: () => {} });
  const status = await index.index(project);
  const find = (name: string) => store.search(project.id, { query: name }).items.find((s) => s.name === name)!;
  return { project, store, index, status, find };
}

describe('saveSnippet', () => {
  it('splices new code into the file and re-indexes it', async () => {
    const { project, store, index, find } = await setup({
      'a.py': 'import os\n\ndef f():\n    return 1\n\ndef g():\n    return 2\n',
    });
    const f = store.get(project.id, find('f').id)!;
    const r = saveSnippet(store, project, f.id, 'def f():\n    return g() + 41', f.code);
    expect(r.file).toBe('a.py');
    expect(fs.readFileSync(path.join(root, 'a.py'), 'utf8')).toBe('import os\n\ndef f():\n    return g() + 41\n\ndef g():\n    return 2\n');
    await index.reindexFiles(project, ['a.py']);
    const after = store.get(project.id, f.id)!;
    expect(after.code).toBe('def f():\n    return g() + 41');
    expect(after.outgoing.map((l) => l.snippet.name)).toEqual(['g']);
  });

  it('keeps CRLF line endings and a UTF-8 BOM', async () => {
    const { project, store, find } = await setup({ 'b.ts': '﻿export function a() {\r\n  return 1;\r\n}\r\n' });
    const a = store.get(project.id, find('a').id)!;
    saveSnippet(store, project, a.id, 'export function a() {\n  return 2;\n}', a.code);
    expect(fs.readFileSync(path.join(root, 'b.ts'), 'utf8')).toBe('﻿export function a() {\r\n  return 2;\r\n}\r\n');
  });

  it('refuses to overwrite a file that changed since the editor loaded the snippet', async () => {
    const { project, store, find } = await setup({ 'c.py': 'def h():\n    return 1\n' });
    const h = store.get(project.id, find('h').id)!;
    fs.writeFileSync(path.join(root, 'c.py'), 'def h():\n    return 999\n');
    expect(() => saveSnippet(store, project, h.id, 'def h():\n    return 2', h.code)).toThrow(/changed since you opened/);
    expect(fs.readFileSync(path.join(root, 'c.py'), 'utf8')).toBe('def h():\n    return 999\n');
    expect(fs.readdirSync(root).filter((f) => f.endsWith('.tmp'))).toEqual([]);
  });

  it('finds a renamed snippet again by position', async () => {
    const { project, store, index, find } = await setup({ 'd.py': 'def old():\n    pass\n' });
    const s = store.get(project.id, find('old').id)!;
    const { file, start } = saveSnippet(store, project, s.id, 'def renamed():\n    pass', s.code);
    await index.reindexFiles(project, [file]);
    expect(store.get(project.id, s.id)).toBeNull();
    const id = store.findAt(project.id, file, start)!;
    expect(store.get(project.id, id)!.name).toBe('renamed');
  });

  it('never resolves paths outside the project', () => {
    expect(() => insideProject(root, '../escape.txt')).toThrow(/escapes/);
    expect(insideProject(root, 'ok/file.ts')).toBe(path.join(root, 'ok', 'file.ts'));
  });
});

describe('GraphService', () => {
  it('builds the universe, caches by version and merges pinned positions', async () => {
    const { project, store, index, status, find } = await setup({
      'src/main.ts': "import { run } from './lib';\nexport function main() { run(); }\n",
      'src/lib.ts': 'export function run() { helper(); }\nfunction helper() {}\nexport function unused() {}\n',
    });
    const graph = new GraphService(store, index.workers);
    const g = await graph.get(project.id, status.stats!.indexedAt);
    const byName = Object.fromEntries(g.nodes.map((n) => [n.name, n]));
    expect(byName.main).toMatchObject({ entry: true, depth: 1, pinned: false });
    expect(byName.helper!.depth).toBeGreaterThan(byName.run!.depth);
    expect(byName.unused!.dark).toBe(true);
    expect(g.edges.some(([from, to, kind]) => from === byName.main!.id && to === byName.run!.id && kind === 'calls')).toBe(true);
    expect(g.galaxies.length).toBeGreaterThan(0);

    store.pin(project.id, [{ id: find('helper').id, x: 5, y: -7 }]);
    const pinned = (await graph.get(project.id, status.stats!.indexedAt)).nodes.find((n) => n.name === 'helper')!;
    expect(pinned).toMatchObject({ x: 5, y: -7, pinned: true });
    expect(store.unpin(project.id, null)).toBe(1);
    expect((await graph.get(project.id, status.stats!.indexedAt)).nodes.find((n) => n.name === 'helper')!.pinned).toBe(false);
  });
});
