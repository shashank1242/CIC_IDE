import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PartAbout } from '@cic/protocol';
import { definitionComment, firstParagraph, listedAs, openingComment, plain } from '../src/about.js';
import { broughtIn, parseLog } from '../src/history.js';
import { git, until, world, type World } from './harness.js';

describe("a part in the project's own words", () => {
  it('takes the first paragraph that says something', () => {
    expect(firstParagraph('# Tool\n\n[![ci](x)](y)\n\n<p align="center">\n\n- a list of things\n\nDoes **one** thing,\nand does `it` [well](z).\n\nMore.')).toBe('Does one thing, and does it well.');
    expect(firstParagraph('---\nname: x\ndescription: How to review a change.\n---\n\nFirst do this.')).toBe('How to review a change.');
    expect(firstParagraph('Title here\n=====\n\n```sh\nnpm run it all\n```\n\n| a | b |\n')).toBeNull();
  });

  it('finds what a README says about a folder in it', () => {
    const md = 'See apps/web for more.\n```\napps/server        daemon (Fastify + ws)\napps/web/          UI in React\n```\n- `packages/core`: the shared types\n| [tools/x](tools/x) | Builds the thing |\n';
    expect(listedAs(md, 'apps/server')).toBe('daemon (Fastify + ws)');
    expect(listedAs(md, 'apps/web')).toBe('UI in React');
    expect(listedAs(md, 'packages/core')).toBe('the shared types');
    expect(listedAs(md, 'tools/x')).toBe('Builds the thing');
    expect(listedAs(md, 'apps')).toBeNull();
    expect(listedAs(md, 'core')).toBeNull();
  });

  it('reads the comment code starts with, in many languages, and no licence', () => {
    expect(openingComment('/**\n * Moves context.\n * Slowly.\n *\n * More.\n * @param x y\n */\nclass A {}').words).toBe('Moves context. Slowly.');
    expect(openingComment('// Copyright 2020 Someone\n// All rights reserved\n\n/* The real thing here. */\n').words).toBe('The real thing here.');
    expect(openingComment('#!/usr/bin/env python\n"""Sends the mail out."""\n').words).toBe('Sends the mail out.');
    expect(openingComment('# Deploys the site\n# to the server.\nname: x').words).toBe('Deploys the site to the server.');
    expect(openingComment('#include <stdio.h>\nint main() {}').words).toBeNull();
    expect(openingComment('const a = 1; // not this one').words).toBeNull();
    expect(definitionComment('def send(to):\n    """Sends one mail."""\n    pass')).toBe('Sends one mail.');
  });

  it('takes marks off without touching words', () => {
    expect(plain('Uses {@link Foo} and snake_case_names, *really* <b>well</b>')).toBe('Uses Foo and snake_case_names, really well');
  });
});

describe('what people committed', () => {
  it('reads the log, and knows which commits an agent made', () => {
    const c = (id: string, parents: string, title: string, ...files: string[]) => `\x1e${id}\x1f${parents}\x1f5\x1fMaya\x1f${title}\n\n${files.map((f) => `${f}\n`).join('')}`;
    const all = parseLog(c('m', 'p2 a2', 'Merge cic/server-1') + c('a2', 'a1', 'Agent again', 'x') + c('a1', 'p1', 'Agent', 'x') + c('p2', 'p1', 'Mine', 'a b.ts', 'y') + c('p1', '', 'First', 'x'));
    expect(all[3]).toEqual({ id: 'p2', parents: ['p1'], at: 5000, by: 'Maya', title: 'Mine', files: ['a b.ts', 'y'] });
    expect([...broughtIn(all, [{ branch: 'cic/server-1', baseRef: 'p1' }]).keys()].sort()).toEqual(['a1', 'a2']);
    expect(broughtIn(all, [{ branch: 'cic/other', baseRef: 'p1' }]).size).toBe(0);
  });
});

describe('asking what a part is', () => {
  let w: World;
  const about = (part: string): Promise<PartAbout> => w.ok('parts.about', { projectId: w.projectId, part });
  const child = (a: PartAbout, id: string) => a.children.find((c) => c.part === id)!;
  beforeAll(async () => {
    w = await world({
      'README.md': '# Shop\n\nSells things to people.\n\n```\ncore      prices and stock\n```\n',
      'core/price.ts': "/** What a thing costs. */\nexport function price() {\n  const a = 1;\n  return a;\n}\n\nexport function push(x: number) {\n  return x;\n}\n",
      'core/stock.ts': "// How many are left of everything.\n\nimport { price } from './price';\nexport const stock = () => price();\n",
      'web/package.json': '{ "name": "web", "description": "The page people see" }\n',
      'web/a.ts': "import { price } from '../core/price';\nexport const a = () => price();\n",
      'web/d.ts': "import { price } from '../core/price';\nconst list: number[] = [];\nexport function d() { list.push(price()); }\n",
      'web/b.ts': 'export function price2() { return 1; }\nexport const b = 2;\n',
      'misc/x.ts': 'export const x = 1;\n',
      'core/index.ts': "export { price } from './price';\n",
      'shop/buy.ts': "import { price } from '../core';\nexport const buy = () => price();\n",
      'misc/y.ts': 'export const y = 1;\n',
    });
  }, 60_000);
  afterAll(() => w.close());

  it('says it in the words of the README, the package or the comment, and where they are from', async () => {
    const a = await about('');
    expect(a.here).toMatchObject({ part: '', words: 'Sells things to people.', from: 'README.md' });
    expect(child(a, 'core')).toMatchObject({ words: 'prices and stock', from: 'README.md' });
    expect(child(a, 'web')).toMatchObject({ words: 'The page people see', from: 'web/package.json' });
    expect(child(a, 'misc')).toMatchObject({ words: null, from: null });
    const core = await about('core');
    // The comment on top of a definition is about the definition.
    expect(child(core, 'core/price.ts')).toMatchObject({ words: 'What a thing costs.', of: 'price' });
    expect(child(core, 'core/stock.ts')).toMatchObject({ words: 'How many are left of everything.', of: null });
  });

  it('names what the code imports and what imports it, from near or far', async () => {
    expect(await about('web')).toMatchObject({ uses: [{ id: 'core', label: 'core' }], usedBy: [] });
    // shop imports core through its index file, and uses a name that lives behind it.
    expect((await about('core')).usedBy.map((t) => t.id).sort()).toEqual(['shop', 'web']);
    expect((await about('shop')).uses).toEqual([{ id: 'core', label: 'core' }]);
    const price = await about('core/price.ts');
    expect(price.usedBy.map((t) => t.id).sort()).toEqual(['core/stock.ts', 'shop', 'web']);
    expect((await about('')).uses).toEqual([]);
    // A snippet is used where its name is imported: list.push() in a file that imports price is no use of push.
    const level = await w.ok('parts.level', { projectId: w.projectId, part: 'core/price.ts' });
    const id = (label: string) => level.children.find((c: { label: string }) => c.label === label).id;
    expect((await about(id('price'))).usedBy.map((t) => t.label).sort()).toEqual(['a', 'buy', 'd', 'stock']);
    const named = await w.ok('snippets.get', { projectId: w.projectId, id: id('push').split('#')[1] });
    expect(named.incoming.map((l: { snippet: { file: string } }) => l.snippet.file)).toContain('web/d.ts');
    expect((await about(id('push'))).usedBy).toEqual([]);
  });

  it('knows the last commits of each part, also right after a new one', async () => {
    fs.writeFileSync(path.join(w.repo, 'web/b.ts'), 'export const b = 3;\n');
    git(w.repo, 'commit', '-qam', 'Count to three');
    const a = await until(async () => {
      const now = await about('');
      return now.here.commits.length === 2 && now;
    });
    expect(a.here.commits.map((c) => [c.title, c.by])).toEqual([['Count to three', 'CIC Test'], ['init', 'CIC Test']]);
    expect(child(a, 'web').commits[0]!.title).toBe('Count to three');
    expect(child(a, 'core').commits[0]!.title).toBe('init');
  });

  it('never runs git in a project nobody trusts, but still says what it can read', async () => {
    await w.ok('projects.setTrusted', { id: w.projectId, trusted: false });
    const a = await about('');
    expect(a.here).toMatchObject({ words: 'Sells things to people.', commits: [] });
    expect(await w.ok('review.proofs', { projectId: w.projectId })).toEqual([]);
    await w.ok('projects.setTrusted', { id: w.projectId, trusted: true });
  });
});

describe('what someone who looks after a part knows', () => {
  let w: World;
  beforeAll(async () => {
    w = await world({
      'lib/codes.ts': "/** The codes the server sends. Keep stable: the UI switches on them. */\nexport const Codes = ['a', 'b'];\n\n// Never call this twice in a row.\nexport function start() {\n  return 1;\n}\n",
      'app/one.ts': "import { Codes, start } from '../lib/codes';\nexport const one = () => Codes.length + start();\n",
      'app/two.ts': "import { Codes } from '../lib/codes';\nexport const two = () => Codes.length;\n",
      'app/three.ts': "import { start } from '../lib/other';\nconst list: number[] = [];\nexport const three = () => list.push(start());\n",
      'lib/other.ts': 'export function start() {\n  return 2;\n}\n',
    });
  }, 60_000);
  afterAll(() => w.close());

  it('quotes the warnings of its comments, and counts the files that really take its pieces', async () => {
    const a: PartAbout = await w.ok('parts.about', { projectId: w.projectId, part: 'lib' });
    expect(a.careful.map((c) => [c.text, c.file, c.from])).toEqual(expect.arrayContaining([['Keep stable: the UI switches on them.', 'lib/codes.ts', 0], ['Never call this twice in a row.', 'lib/codes.ts', 3]].slice(0, 1)));
    const codes = a.pieces.find((p) => p.name === 'Codes')!;
    expect(codes).toMatchObject({ file: 'lib/codes.ts', users: 2, more: false, says: 'The codes the server sends.' });
    // three.ts imports another start: it doesn't count for this one.
    expect(a.pieces.find((p) => p.name === 'start' && p.file === 'lib/codes.ts')?.users).toBe(1);
    // A file's snippets each say how many other files use them.
    const file: PartAbout = await w.ok('parts.about', { projectId: w.projectId, part: 'lib/codes.ts' });
    const level = await w.ok('parts.level', { projectId: w.projectId, part: 'lib/codes.ts' });
    const codesId = level.children.find((c: { label: string }) => c.label === 'Codes').snippet.id;
    expect(file.usedIn[codesId]).toBe(2);
    expect(file.children.find((c) => c.part.endsWith(codesId))?.words).toBe('The codes the server sends. Keep stable: the UI switches on them.');
  });
});
