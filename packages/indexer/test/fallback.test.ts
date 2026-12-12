import { describe, expect, it } from 'vitest';
import { LANGUAGES, detectLanguage, extractFile } from '../src/index.js';

const outline = (r: Awaited<ReturnType<typeof extractFile>>) =>
  r!.snippets.map((s) => `${s.kind} ${s.qualifiedName} L${s.startLine + 1}-${s.endLine + 1}`);

describe('fallback chunker', () => {
  it('splits Kotlin into classes, members and functions', async () => {
    const src = `package a.b

import x.y.Z

// A thing
class A(val n: Int) : B() {
    fun m(): Int {
        return helper(1)
    }

    fun other() = Z.make()
}

object O {
    fun o() {}
}

fun helper(x: Int) = x
`;
    const r = await extractFile('src/A.kt', src);
    expect(r?.parser).toBe('fallback');
    expect(outline(r)).toEqual([
      'block #block:imports L1-3',
      'class A L5-12',
      'method A.m L7-9',
      'method A.other L11-11',
      'class O L14-16',
      'method O.o L15-15',
      'function helper L18-18',
    ]);
    const m = r!.snippets.find((s) => s.qualifiedName === 'A.m')!;
    expect(r!.refs.filter((x) => x.snippetId === m.id).map((x) => x.name)).toEqual(['helper']);
    expect(r!.imports.map((i) => i.source)).toEqual(['x.y.Z']);
  });

  it('splits Swift with modifiers and attributes', async () => {
    const src = 'import UIKit\n\n@MainActor\npublic final class VC: UIViewController {\n    override func viewDidLoad() {\n        setup()\n    }\n}\n\nprivate func setup() {}\n';
    expect(outline(await extractFile('VC.swift', src))).toEqual([
      'block #block:imports L1-1',
      'class VC L3-8',
      'method VC.viewDidLoad L5-7',
      'function setup L10-10',
    ]);
  });

  it('chunks Markdown by heading and ignores headings in code fences', async () => {
    const src = '# Title\n\nintro\n\n## Install\n\n```sh\n# not a heading\nnpm i\n```\n\n## Usage\ntext\n';
    expect(outline(await extractFile('README.md', src))).toEqual([
      'section #section:Title L1-3',
      'section #section:Install L5-10',
      'section #section:Usage L12-13',
    ]);
  });

  it('names SQL objects', async () => {
    const src = '-- users\nCREATE TABLE users (\n  id int\n);\n\nCREATE OR REPLACE FUNCTION f() RETURNS int AS $$ SELECT 1 $$;\n';
    expect(outline(await extractFile('db/schema.sql', src))).toEqual(['type users L1-4', 'function f L6-6']);
  });

  it('never loses code: every non-blank, non-comment line is in some snippet', async () => {
    const src = 'x = 1\ny = 2\n\nfunc a() {\n  b()\n}\n\nz = 3\n';
    const r = (await extractFile('a.swift', src))!;
    const lines = src.split('\n');
    lines.forEach((line, i) => {
      if (!line.trim()) return;
      expect(r.snippets.some((s) => s.startLine <= i && i <= s.endLine), `line ${i + 1}: ${line}`).toBe(true);
    });
  });
});

describe('detectLanguage', () => {
  it('maps extensions, special file names and ambiguous headers', () => {
    expect(detectLanguage('a/b.tsx')?.id).toBe('tsx');
    expect(detectLanguage('x.mjs')?.id).toBe('javascript');
    expect(detectLanguage('Dockerfile')?.id).toBe('dockerfile');
    expect(detectLanguage('build/Dockerfile.prod')?.id).toBe('dockerfile');
    expect(detectLanguage('CMakeLists.txt')?.id).toBe('cmake');
    expect(detectLanguage('analysis.R')?.id).toBe('r');
    expect(detectLanguage('x.h', '#include <x>\nint f(void);')?.id).toBe('c');
    expect(detectLanguage('x.h', 'namespace a { class B {}; }')?.id).toBe('cpp');
    expect(detectLanguage('x.h', '@interface A : NSObject\n@end')?.id).toBe('objc');
    expect(detectLanguage('x.m', '#import "A.h"')?.id).toBe('objc');
    expect(detectLanguage('x.m', 'function y = f(x)\ny = x;')?.id).toBe('matlab');
    expect(detectLanguage('bin/run', '#!/usr/bin/env bash\necho')?.id).toBe('bash');
    expect(detectLanguage('bin/run', 'just text')).toBeNull();
    expect(detectLanguage('logo.png')).toBeNull();
    expect(detectLanguage('.gitignore')).toBeNull();
  });

  it('every language has a family and grammar-backed languages have queries', () => {
    for (const l of Object.values(LANGUAGES)) {
      expect(l.family).toBeTruthy();
      if (l.grammar) expect(l.queries.length).toBeGreaterThan(0);
    }
  });
});
