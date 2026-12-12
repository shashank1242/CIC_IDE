import { describe, expect, it } from 'vitest';
import { extractFile, type FileExtract } from '../src/index.js';

/** Compact, order-preserving view: "kind qualifiedName L<start>-<end> ^parent". */
function outline(r: FileExtract | null): string[] {
  if (!r) throw new Error('not indexed');
  const q = (id: string | null) => (id ? r.snippets.find((s) => s.id === id)?.qualifiedName : undefined);
  return r.snippets.map((s) => {
    const parent = q(s.parentId);
    return `${s.kind} ${s.qualifiedName} L${s.startLine + 1}-${s.endLine + 1}${parent ? ` ^${parent}` : ''}`;
  });
}

function refs(r: FileExtract | null, from: string): string[] {
  const s = r!.snippets.find((x) => x.qualifiedName === from)!;
  return r!.refs.filter((x) => x.snippetId === s.id).map((x) => x.name).sort();
}

function codeOf(r: FileExtract, text: string, qn: string): string {
  const s = r.snippets.find((x) => x.qualifiedName === qn)!;
  return text.slice(s.startIndex, s.endIndex);
}

describe('TypeScript', () => {
  const src = `import { readFile } from './io.js';
import type { Opts } from "./types";
/** Parses things. */
export class Parser extends Base implements IParser {
  private cache = new Map<string, Node>();
  // the main entry
  parse(src: string): Node { return helper(src) ?? this.walk(src); }
  walk = (s: string) => new Node(s);
}
export interface IParser { parse(src: string): Node }
export type Node = { kind: string };
export enum Mode { A, B }
export function helper(x: string): Node | null { const inner = () => 1; return null; }
export const run = async (o: Opts) => { await readFile(o.path); return helper('x'); };
export const LIMIT = 10;
namespace NS { export function nsFn() {} }
console.log(run({ path: 'a' }));
`;

  it('splits into snippets with containment, doc comments and leftover blocks', async () => {
    const r = await extractFile('src/parser.ts', src);
    expect(r?.lang).toBe('typescript');
    expect(r?.parser).toBe('tree-sitter');
    expect(outline(r)).toEqual([
      'block #block:imports L1-2',
      'class Parser L3-9',
      'method Parser.parse L6-7 ^Parser',
      'method Parser.walk L8-8 ^Parser',
      'interface IParser L10-10',
      'type Node L11-11',
      'enum Mode L12-12',
      'function helper L13-13',
      'function run L14-14',
      'constant LIMIT L15-15',
      'module NS L16-16',
      'function NS.nsFn L16-16 ^NS',
      "block #block:console.log(run({ path: 'a' })); L17-17",
    ]);
  });

  it('attaches references to the innermost snippet, not to definitions themselves', async () => {
    const r = await extractFile('src/parser.ts', src);
    expect(refs(r, 'Parser.parse')).toEqual(['Node', 'helper', 'walk']);
    expect(refs(r, 'run')).toEqual(['Opts', 'helper', 'readFile']);
    // nested arrow `inner` stays inside helper and is not its own snippet
    expect(r!.snippets.some((s) => s.name === 'inner')).toBe(false);
    expect(r!.imports.map((i) => i.source)).toEqual(['./io.js', './types']);
  });

  it('includes export keyword and doc comment in the snippet code', async () => {
    const r = (await extractFile('src/parser.ts', src))!;
    expect(codeOf(r, src, 'Parser').startsWith('/** Parses things. */\nexport class Parser')).toBe(true);
    expect(codeOf(r, src, 'helper').startsWith('export function helper')).toBe(true);
  });
});

describe('Python', () => {
  const src = `"""Module doc."""
import os
from .util import helper as h

LIMIT = 10

@dataclass
class Point(Base):
    """A point."""
    x: int

    def dist(self, other):
        return helper(self.x) + h(1)

    @staticmethod
    def zero():
        def inner(): return 0
        return Point(inner())

def helper(x):
    return os.path.join(x)

if __name__ == "__main__":
    print(helper(LIMIT))
`;
  it('handles decorators, methods, constants and script blocks', async () => {
    const r = await extractFile('pkg/geo.py', src);
    expect(outline(r)).toEqual([
      'block #block:imports L1-3',
      'constant LIMIT L5-5',
      'class Point L7-18',
      'method Point.dist L12-13 ^Point',
      'method Point.zero L15-18 ^Point',
      'function helper L20-21',
      'block #block:if __name__ == "__main__": L23-24',
    ]);
    expect(r!.imports.map((i) => i.source)).toEqual(['os', '.util']);
  });
});

describe('Go', () => {
  it('qualifies methods by receiver and wraps type declarations', async () => {
    const src = `package store

import (
\t"fmt"
\t"github.com/acme/app/internal/util"
)

// Store keeps things.
type Store struct{ items []Item }

type Getter interface{ Get(id string) Item }

// Get returns an item.
func (s *Store) Get(id string) Item { return util.Find(s.items, id) }

func New() *Store { fmt.Println("x"); return &Store{} }
`;
    const r = await extractFile('internal/store/store.go', src);
    expect(outline(r)).toEqual([
      'block #block:imports L1-6',
      'class Store L8-9',
      'interface Getter L11-11',
      'method Store.Get L13-14',
      'function New L16-16',
    ]);
    expect(r!.snippets.find((s) => s.name === 'Get')!.receiver).toBe('Store');
    expect(r!.imports.map((i) => i.source)).toEqual(['fmt', 'github.com/acme/app/internal/util']);
  });
});

describe('Rust', () => {
  it('nests impl methods and names trait impls', async () => {
    const src = `use crate::model::Item;

/// A store.
#[derive(Debug)]
pub struct Store { items: Vec<Item> }

impl Store {
    pub fn new() -> Self { Store { items: vec![] } }
}

impl Display for Store {
    fn fmt(&self, f: &mut Formatter) -> Result { write!(f, "s") }
}
`;
    const r = await extractFile('src/store.rs', src);
    expect(outline(r)).toEqual([
      'block #block:imports L1-1',
      'class Store L3-5',
      'impl impl Store L7-9',
      'method Store.new L8-8 ^impl Store',
      'impl impl Display for Store L11-13',
      'method Store.fmt L12-12 ^impl Display for Store',
    ]);
  });
});

describe('Java, C, C#, C++', () => {
  it('Java classes, constructors, annotations and nested types', async () => {
    const src = `package com.acme;

import com.acme.util.Helper;

/** Doc. */
@Service
public class Store extends Base {
    public Store() { Helper.make(); }
    @Override
    public Item get(String id) { return find(id); }
    interface Inner { void x(); }
}
`;
    expect(outline(await extractFile('src/main/java/com/acme/Store.java', src))).toEqual([
      'block #block:imports L1-3',
      'class Store L5-12',
      'method Store.Store L8-8 ^Store',
      'method Store.get L9-10 ^Store',
      'interface Store.Inner L11-11 ^Store',
      'method Store.Inner.x L11-11 ^Store.Inner',
    ]);
  });

  it('C functions, macros, typedefs, and no trailing-newline overrun', async () => {
    const src = `#include <stdio.h>
#include "store.h"

#define MAX(a, b) ((a) > (b) ? (a) : (b))

typedef struct node { int v; } node_t;

int *make(void) { return 0; }
`;
    expect(outline(await extractFile('src/a.c', src))).toEqual([
      'block #block:imports L1-2',
      'macro MAX L4-4',
      'type node_t L6-6',
      'function make L8-8',
    ]);
  });

  it('C# namespaces prefix names without becoming snippets', async () => {
    const src = `using System.Text;
namespace App { class A : B { public A() {} int M() { return Helper(1); } } }
`;
    expect(outline(await extractFile('A.cs', src))).toEqual([
      'block #block:imports L1-1',
      'class App.A L2-2',
      'method App.A.A L2-2 ^App.A',
      'method App.A.M L2-2 ^App.A',
    ]);
  });

  it('C++ templates fold into their definition; out-of-line methods get a receiver', async () => {
    const src = `#include "a.h"
namespace ns { class A { int m() { return 1; } }; }
int A::n() { return 2; }
template <typename T> T id(T x) { return x; }
`;
    const r = await extractFile('a.cpp', src);
    expect(outline(r)).toEqual([
      'block #block:imports L1-1',
      'class ns.A L2-2',
      'method ns.A.m L2-2 ^ns.A',
      'method A.n L3-3',
      'function id L4-4',
    ]);
    expect(codeOf(r!, src, 'id').startsWith('template <typename T>')).toBe(true);
  });
});

describe('other grammars', () => {
  it('Ruby modules, classes and singleton methods', async () => {
    const src = "require 'json'\nmodule Shop\n  class Cart < Base\n    def add(i)\n      helper(i)\n    end\n    def self.build\n      new\n    end\n  end\nend\n";
    expect(outline(await extractFile('lib/shop.rb', src))).toEqual([
      'block #block:imports L1-1',
      'module Shop L2-11',
      'class Shop.Cart L3-10 ^Shop',
      'method Shop.Cart.add L4-6 ^Shop.Cart',
      'method Shop.Cart.build L7-9 ^Shop.Cart',
    ]);
  });

  it('Haskell merges a signature with its equations', async () => {
    const src = 'module Main where\nimport Data.List (sort)\nhelper :: Int -> Int\nhelper 0 = 0\nhelper x = x + 1\nmain = print (helper 1)\n';
    expect(outline(await extractFile('Main.hs', src))).toEqual([
      'block #block:imports L1-2',
      'function helper L3-5',
      'function main L6-6',
    ]);
  });

  it('Elixir merges multi-clause functions inside a module', async () => {
    const src = 'defmodule A.B do\n  def f(0), do: 0\n  def f(n), do: n\n  defp g(x), do: x\nend\n';
    expect(outline(await extractFile('lib/a.ex', src))).toEqual([
      'module A.B L1-5',
      'function A.B.f L2-3 ^A.B',
      'function A.B.g L4-4 ^A.B',
    ]);
  });

  it('JSON top-level keys become snippets', async () => {
    const src = '{\n  "name": "x",\n  "scripts": {\n    "test": "vitest"\n  }\n}\n';
    expect(outline(await extractFile('package.json', src))).toEqual([
      'constant name L2-2',
      'constant scripts L3-5',
    ]);
  });
});

describe('robustness', () => {
  it('uses UTF-16 offsets that slice the original string exactly', async () => {
    const src = 'const s = "héllo 🌍 ünïcode";\nexport function greet(): string { return "👋 " + s; }\n';
    const r = (await extractFile('u.ts', src))!;
    expect(codeOf(r, src, 'greet')).toBe('export function greet(): string { return "👋 " + s; }');
  });

  it('falls back to the chunker when most of the file is unparseable', async () => {
    const src = 'def ok():\n    return 1\n' + ')))))(((((\n'.repeat(50);
    const r = await extractFile('broken.py', src);
    expect(r?.parser).toBe('fallback');
  });

  it('returns null for files that are not code', async () => {
    expect(await extractFile('image.png', '')).toBeNull();
    expect(await extractFile('LICENSE', 'MIT')).toBeNull();
  });

  it('gives snippets ids that survive body edits', async () => {
    const a = (await extractFile('m.py', 'def f():\n    return 1\n'))!;
    const b = (await extractFile('m.py', '# hi\n\ndef f():\n    x = 2\n    return x\n'))!;
    expect(a.snippets[0]!.id).toBe(b.snippets.find((s) => s.name === 'f')!.id);
    const other = (await extractFile('n.py', 'def f():\n    return 1\n'))!;
    expect(other.snippets[0]!.id).not.toBe(a.snippets[0]!.id);
  });

  it('disambiguates duplicate names', async () => {
    const r = (await extractFile('o.java', 'class A { void m(int x) {} void m(String s) {} }'))!;
    expect(r.snippets.map((s) => s.qualifiedName)).toEqual(['A', 'A.m', 'A.m#2']);
    expect(new Set(r.snippets.map((s) => s.id)).size).toBe(3);
  });
});

describe('local definitions', () => {
  it('keeps named functions inside anonymous callbacks as part of the surrounding code', async () => {
    const src = "describe('x', () => {\n  const has = (a: number) => a > 0;\n  function local() { return 1; }\n  it('works', () => { has(local()); });\n});\nexport function real() { return 2; }\n";
    const r = await extractFile('x.test.ts', src);
    expect(r!.snippets.map((s) => `${s.kind} ${s.qualifiedName}`)).toEqual([
      "block #block:describe('x', () => {",
      'function real',
    ]);
  });

  it('still extracts Ruby methods inside classes but not inside RSpec blocks', async () => {
    const src = "class A\n  def m; end\nend\ndescribe A do\n  def helper; end\nend\n";
    const r = await extractFile('a_spec.rb', src);
    expect(r!.snippets.map((s) => s.qualifiedName)).toEqual(['A', 'A.m', '#block:describe A do']);
  });
});
