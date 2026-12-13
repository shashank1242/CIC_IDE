import type { Node, QueryCapture } from 'web-tree-sitter';
import { UniqueNames, snippetId } from './ids.js';
import type { LanguageSpec } from './languages.js';
import {
  CONTAINER_KINDS,
  MEMBER_KINDS,
  type ExtractedImport,
  type ExtractedRef,
  type ExtractedSnippet,
  type FileExtract,
  type SnippetKind,
} from './model.js';
import { loadLanguage } from './treesitter.js';

/** Above this share of unparseable text, the fallback chunker does a better job. */
export const MAX_ERROR_RATIO = 0.3;

type DefKind = SnippetKind | 'scope';

// When two patterns capture the same node, the lower number wins.
const KIND_PRIORITY: Record<DefKind, number> = {
  method: 0, function: 1, class: 2, interface: 3, impl: 4, enum: 5, module: 6,
  type: 7, macro: 8, constant: 9, rule: 10, section: 11, block: 12, scope: 13,
};

/** Parents whose last child is the definition (decorators, template params come first). */
const LEADING_WRAPPERS = new Set(['export_statement', 'decorated_definition', 'template_declaration', 'ambient_declaration']);
/** Parents that wrap exactly one definition. */
const SINGLE_WRAPPERS = new Set(['type_declaration', 'variable_declaration', 'declaration']);
/** Siblings directly above a definition that belong to it. */
const PRELUDE = /comment|attribute|decorator|annotation|pragma/;
/** Top-level nodes that are never worth a block on their own. */
const TRIVIAL = /^(comment|line_comment|block_comment|doc_comment|php_tag|text|package_clause|package_declaration|package_header|hash_bang_line|shebang|empty_statement)$/;
const IMPORTISH = /import|include|^use_|using|require|package|open_module|namespace_use|preproc_include|^header$|^namespace_definition$/;

/** Comments, tags and docstrings: never worth a block of their own. */
function isTrivial(n: Node): boolean {
  if (TRIVIAL.test(n.type)) return true;
  // Python/Julia docstrings: a statement that is just a string literal
  if (n.type === 'expression_statement' && n.namedChildCount === 1 && /string/.test(n.namedChild(0)?.type ?? '')) return true;
  // `export {}` only marks a file as a module
  if (n.type === 'export_statement' && /^export\s*\{\s*\}\s*;?$/.test(n.text)) return true;
  return false;
}

/** End of a node, ignoring the trailing newline some grammars include (e.g. #define). */
function trimmedEnd(n: Node, text: string): { index: number; line: number } {
  let index = n.endIndex;
  while (index > n.startIndex && (text[index - 1] === '\n' || text[index - 1] === '\r')) index--;
  let line = n.endPosition.row;
  if (index < n.endIndex && n.endPosition.column === 0 && line > n.startPosition.row) line--;
  return { index, line };
}
/** Anonymous functions/closures: named definitions inside them are local, not snippets. */
const ANONYMOUS_FN = /^(arrow_function|function_expression|function|generator_function|lambda|lambda_expression|closure_expression|anonymous_function|func_literal|block|do_block|block_argument|anonymous_function_creation_expression|lambda_literal|annotated_lambda|function_literal)$/;

/** Languages where same-named neighbours are clauses of one definition. */
const MERGE_CLAUSES = new Set(['haskell', 'elixir']);
const MAX_BLOCK_LINES = 120;

interface RawDef {
  node: Node;
  key: string;
  kind: DefKind;
  name: string;
  nameStart: number;
  receiver: string | null;
  trait: string | null;
}

interface Def extends RawDef {
  rawParent: Def | null;
  /** Range including wrappers and leading comments. */
  start: number;
  end: number;
  startLine: number;
  endLine: number;
  status: 'snippet' | 'scope' | 'dropped' | 'alias';
  aliasOf: Def | null;
  snippetParent: Def | null;
  finalKind: SnippetKind;
  qualifiedName: string;
  id: string;
}

const nodeKey = (n: Node) => `${n.startIndex}:${n.endIndex}:${n.type}`;
const cleanName = (s: string) => s.replace(/\s+/g, ' ').trim().slice(0, 120);

function errorRatio(root: Node, total: number): number {
  if (!root.hasError || total === 0) return 0;
  const spans = root
    .descendantsOfType('ERROR')
    .filter((n): n is Node => n !== null)
    .map((n) => [n.startIndex, n.endIndex] as const)
    .sort((a, b) => a[0] - b[0]);
  let covered = 0;
  let curStart = -1;
  let curEnd = -1;
  for (const [s, e] of spans) {
    if (s > curEnd) {
      covered += curEnd - curStart;
      curStart = s;
      curEnd = e;
    } else if (e > curEnd) curEnd = e;
  }
  covered += curEnd - curStart;
  return covered / total;
}

function stripQuotes(s: string): string {
  return s.trim().replace(/^[`"'<]+|[`"'>]+$/g, '').trim();
}

function importSourceFromStatement(text: string): string {
  const first = text
    .replace(/^\s*(import|using|use|open|include|require|from)\b\s*/, '')
    .split(/\s+/)[0] ?? '';
  return first.replace(/[:;,{(]+$/, '');
}

/** Grow a definition's range over its wrappers and the comments/attributes right above it. */
function extendRange(node: Node): { start: Node; end: Node } {
  let top = node;
  for (;;) {
    const parent = top.parent;
    if (!parent) break;
    const meaningful = parent.namedChildren.filter(
      (c): c is Node => c !== null && !PRELUDE.test(c.type),
    );
    const last = meaningful.at(-1);
    const isLast = last !== undefined && last.startIndex === top.startIndex && last.endIndex === top.endIndex;
    if (LEADING_WRAPPERS.has(parent.type) && isLast) top = parent;
    else if (SINGLE_WRAPPERS.has(parent.type) && meaningful.length === 1) top = parent;
    else break;
  }
  let first = top;
  for (;;) {
    const prev = first.previousNamedSibling;
    if (!prev || !PRELUDE.test(prev.type)) break;
    if (prev.endPosition.row < first.startPosition.row - 1) break; // blank line between
    const before = prev.previousSibling;
    if (before && before.endPosition.row === prev.startPosition.row && !PRELUDE.test(before.type)) break; // trailing comment
    first = prev;
  }
  return { start: first, end: top };
}

export async function extractWithTreeSitter(
  spec: LanguageSpec,
  path: string,
  text: string,
): Promise<FileExtract | null> {
  const { parser, query } = await loadLanguage(spec);
  const tree = parser.parse(text);
  if (!tree) return null;
  try {
    const root = tree.rootNode;
    if (errorRatio(root, text.length) > MAX_ERROR_RATIO) return null;

    // ---- 1. collect captures
    const raw = new Map<string, RawDef>();
    const nameNodes = new Set<string>();
    const refs: { name: string; kind: ExtractedRef['kind']; index: number }[] = [];
    const imports: { source: string; index: number }[] = [];
    // Names used as values: most identifiers in a file, so decide late and cheaply which ones matter.
    const values: { name: string; index: number }[] = [];
    const locals: { name: string; index: number }[] = [];
    /** Positions that are declarations or labels, not uses. */
    const notValues = new Set<number>();
    /** Name in this file -> name where it is defined. */
    const importedNames = new Map<string, string>();

    for (const match of query.matches(root)) {
      let def: QueryCapture | undefined;
      let name: QueryCapture | undefined;
      let receiver: QueryCapture | undefined;
      let trait: QueryCapture | undefined;
      let importNode: QueryCapture | undefined;
      let importSrc: QueryCapture | undefined;
      let importName: string | undefined;
      let importAlias: string | undefined;
      for (const c of match.captures) {
        if (c.name.startsWith('def.') || c.name === 'scope') def = c;
        else if (c.name === 'name') name = c;
        else if (c.name === 'receiver') receiver = c;
        else if (c.name === 'trait') trait = c;
        else if (c.name === 'import') importNode = c;
        else if (c.name === 'import.source') importSrc = c;
        else if (c.name === 'ref.call' || c.name === 'ref.member' || c.name === 'ref.type') {
          refs.push({ name: c.node.text, kind: c.name.slice(4) as ExtractedRef['kind'], index: c.node.startIndex });
          notValues.add(c.node.startIndex);
        } else if (c.name === 'ref.value') values.push({ name: c.node.text, index: c.node.startIndex });
        else if (c.name === 'local') {
          locals.push({ name: c.node.text, index: c.node.startIndex });
          notValues.add(c.node.startIndex);
        } else if (c.name === 'skip') notValues.add(c.node.startIndex);
        else if (c.name === 'import.name' || c.name === 'import.alias') {
          if (c.name === 'import.name') importName = c.node.text;
          else importAlias = c.node.text;
          notValues.add(c.node.startIndex);
        }
      }
      if (importName) importedNames.set(importAlias ?? importName, importName);
      if (def && name) {
        const kind = (def.name === 'scope' ? 'scope' : def.name.slice(4)) as DefKind;
        if (!(kind in KIND_PRIORITY)) continue;
        const key = nodeKey(def.node);
        const candidate: RawDef = {
          node: def.node,
          key,
          kind,
          name: cleanName(name.node.text),
          nameStart: name.node.startIndex,
          receiver: receiver ? cleanName(receiver.node.text) : null,
          trait: trait ? cleanName(trait.node.text) : null,
        };
        nameNodes.add(`${name.node.startIndex}:${name.node.endIndex}`);
        const existing = raw.get(key);
        if (!existing || KIND_PRIORITY[kind] < KIND_PRIORITY[existing.kind]) {
          if (existing && !candidate.receiver) candidate.receiver = existing.receiver;
          if (existing && !candidate.trait) candidate.trait = existing.trait;
          raw.set(key, candidate);
        } else if (existing.kind === kind) {
          existing.receiver ??= candidate.receiver;
          existing.trait ??= candidate.trait;
        }
      }
      if (importNode) {
        const source = importSrc ? stripQuotes(importSrc.node.text) : importSourceFromStatement(importNode.node.text);
        if (source) imports.push({ source, index: importNode.node.startIndex });
      }
    }

    // ---- 2. nest definitions by containment
    const defs: Def[] = [...raw.values()]
      .filter((d) => d.name.length > 0)
      .sort((a, b) => a.node.startIndex - b.node.startIndex || b.node.endIndex - a.node.endIndex)
      .map((d) => {
        const { start, end } = extendRange(d.node);
        const tail = trimmedEnd(end, text);
        return {
          ...d,
          rawParent: null,
          start: start.startIndex,
          end: tail.index,
          startLine: start.startPosition.row,
          endLine: tail.line,
          status: 'dropped' as const,
          aliasOf: null,
          snippetParent: null,
          finalKind: 'block' as SnippetKind,
          qualifiedName: '',
          id: '',
        };
      });
    const stack: Def[] = [];
    for (const d of defs) {
      while (stack.length && !(stack.at(-1)!.node.startIndex <= d.node.startIndex && d.node.endIndex <= stack.at(-1)!.node.endIndex)) {
        stack.pop();
      }
      d.rawParent = stack.at(-1) ?? null;
      stack.push(d);
    }

    // ---- 3. decide what becomes a snippet
    const resolve = (d: Def | null): Def | null => (d && d.status === 'alias' ? resolve(d.aliasOf) : d);
    const scopeNames = (d: Def | null): string[] => {
      const out: string[] = [];
      for (let p = d; p; p = p.rawParent) if (p.status === 'scope') out.unshift(p.name);
      return out;
    };
    // A named function inside an anonymous callback (it(() => { const f = () => … })) is local code.
    const inAnonymous = (d: Def): boolean => {
      const stop = d.rawParent?.node;
      for (let n = d.node.parent; n && !(stop && n.startIndex === stop.startIndex && n.endIndex === stop.endIndex && n.type === stop.type); n = n.parent) {
        // block / do_block are anonymous closures only in Ruby (Elixir module bodies are do_blocks).
        if (ANONYMOUS_FN.test(n.type) && (!/^(block|do_block|block_argument)$/.test(n.type) || spec.id === 'ruby')) return true;
      }
      return false;
    };
    for (const d of defs) {
      if (inAnonymous(d)) continue; // stays dropped
      const p = resolve(d.rawParent);
      if (p && p.status === 'snippet' && p.name === d.name && (p.kind === d.kind || d.kind === 'class' || d.kind === 'function')) {
        d.status = 'alias'; // e.g. decorated_definition wrapping the real definition
        d.aliasOf = p;
        continue;
      }
      // Nearest ancestor that is a snippet or dropped (scopes are transparent).
      let anc = p;
      while (anc && anc.status === 'scope') anc = resolve(anc.rawParent);
      if (anc && anc.status === 'dropped') continue;
      if (d.kind === 'scope') {
        if (!anc) d.status = 'scope';
        continue;
      }
      if (!anc) {
        d.status = 'snippet';
        d.snippetParent = null;
      } else if (CONTAINER_KINDS.has(anc.kind as SnippetKind) && MEMBER_KINDS.has(d.kind as SnippetKind)) {
        d.status = 'snippet';
        d.snippetParent = anc;
      }
    }

    // ---- 4. merge clause-per-definition languages (Haskell equations, Elixir clauses)
    let snippets = defs.filter((d) => d.status === 'snippet');
    if (MERGE_CLAUSES.has(spec.id)) {
      const merged: Def[] = [];
      for (const d of snippets) {
        const prev = merged.at(-1);
        if (prev && prev.snippetParent === d.snippetParent && prev.name === d.name && prev.kind === d.kind && d.start >= prev.end) {
          prev.end = Math.max(prev.end, d.end);
          prev.endLine = Math.max(prev.endLine, d.endLine);
          d.status = 'alias';
          d.aliasOf = prev;
          continue;
        }
        merged.push(d);
      }
      snippets = merged;
      for (const d of snippets) d.snippetParent = resolve(d.snippetParent);
    }

    // ---- 5. names, kinds and ids
    const unique = new UniqueNames();
    for (const d of snippets) {
      let kind = d.kind as SnippetKind;
      const parentKind = d.snippetParent?.finalKind;
      if (kind === 'function' && parentKind && parentKind !== 'module') kind = 'method';
      if (kind === 'method' && !d.snippetParent && !d.receiver) kind = 'function';
      d.finalKind = kind;
      const display = kind === 'impl' ? (d.trait ? `impl ${d.trait} for ${d.name}` : `impl ${d.name}`) : d.name;
      const prefix = d.snippetParent
        ? [d.snippetParent.qualifiedName.replace(/^impl (.+ for )?/, '').replace(/#\d+$/, '')]
        : scopeNames(d.rawParent);
      if (!d.snippetParent && d.receiver) prefix.push(d.receiver);
      d.qualifiedName = unique.take([...prefix, display].filter(Boolean).join('.'));
      d.id = snippetId(spec.id, path, d.qualifiedName);
      d.name = display;
    }

    // ---- 6. leftover top-level code becomes blocks
    const covered = snippets
      .filter((d) => !d.snippetParent)
      .map((d) => [d.start, d.end] as const)
      .sort((a, b) => a[0] - b[0]);
    const overlaps = (n: Node) => covered.some(([s, e]) => n.startIndex < e && s < n.endIndex);
    const inside = (n: Node) => covered.some(([s, e]) => s <= n.startIndex && n.endIndex <= e);
    const residual: Node[] = [];
    const walk = (node: Node) => {
      for (const c of node.namedChildren) {
        if (!c) continue;
        // The name of a namespace/module we descended into is not code of its own.
        if (nameNodes.has(`${c.startIndex}:${c.endIndex}`)) continue;
        if (!overlaps(c)) residual.push(c);
        else if (!inside(c)) walk(c);
      }
    };
    walk(root);

    const blocks: { nodes: Node[] }[] = [];
    let current: Node[] = [];
    const flush = () => {
      if (current.length && current.some((n) => !isTrivial(n))) blocks.push({ nodes: current });
      current = [];
    };
    for (const n of residual) {
      const prev = current.at(-1);
      const blocked = prev && covered.some(([s]) => s >= prev.endIndex && s < n.startIndex);
      const tooLong = current.length > 0 && n.endPosition.row - current[0]!.startPosition.row > MAX_BLOCK_LINES;
      if (blocked || tooLong) flush();
      current.push(n);
    }
    flush();

    const all: ExtractedSnippet[] = snippets.map((d) => ({
      id: d.id,
      kind: d.finalKind,
      name: d.name,
      qualifiedName: d.qualifiedName,
      parentId: d.snippetParent?.id ?? null,
      receiver: d.snippetParent ? null : d.receiver,
      startLine: d.startLine,
      endLine: d.endLine,
      startIndex: d.start,
      endIndex: d.end,
    }));
    const importStarts = new Set(imports.map((i) => i.index));
    for (const b of blocks) {
      const meaningful = b.nodes.filter((n) => !isTrivial(n));
      const first = b.nodes[0]!;
      const last = b.nodes.at(-1)!;
      const tail = trimmedEnd(last, text);
      const isImports = meaningful.every(
        (n) => IMPORTISH.test(n.type) || [...importStarts].some((i) => i >= n.startIndex && i < n.endIndex),
      );
      const firstLine = (meaningful[0]?.text ?? first.text).split('\n')[0]!.trim().slice(0, 60);
      const name = isImports ? 'imports' : firstLine || 'block';
      const qualifiedName = unique.take(`#block:${name}`);
      all.push({
        id: snippetId(spec.id, path, qualifiedName),
        kind: 'block',
        name,
        qualifiedName,
        parentId: null,
        receiver: null,
        startLine: first.startPosition.row,
        endLine: tail.line,
        startIndex: first.startIndex,
        endIndex: tail.index,
      });
    }
    all.sort((a, b) => a.startIndex - b.startIndex || b.endIndex - a.endIndex);

    // ---- 7. attribute references and imports to the innermost snippet
    const innermost = (index: number): ExtractedSnippet | null => {
      let best: ExtractedSnippet | null = null;
      for (const s of all) {
        if (s.startIndex <= index && index < s.endIndex) {
          if (!best || s.endIndex - s.startIndex < best.endIndex - best.startIndex) best = s;
        }
      }
      return best;
    };
    const refMap = new Map<string, ExtractedRef>();
    const addRef = (owner: ExtractedSnippet, name: string, kind: ExtractedRef['kind'], imported: boolean) => {
      const key = `${owner.id}\0${name}\0${kind}\0${imported}`;
      const existing = refMap.get(key);
      if (existing) existing.count += 1;
      else refMap.set(key, { snippetId: owner.id, name, kind, count: 1, ...(imported ? { imported: true as const } : {}) });
    };
    const declared = new Map<string, Set<string>>();
    for (const l of locals) {
      const owner = innermost(l.index);
      if (!owner) continue;
      if (!declared.has(owner.id)) declared.set(owner.id, new Set());
      declared.get(owner.id)!.add(l.name);
    }
    for (const r of refs) {
      if (nameNodes.has(`${r.index}:${r.index + r.name.length}`)) continue; // a definition's own name
      const owner = innermost(r.index);
      if (!owner) continue;
      // `import { a as b }`: b() is a call of a, over there.
      const original = r.kind === 'member' || declared.get(owner.id)?.has(r.name) ? undefined : importedNames.get(r.name);
      if (original !== undefined && original !== r.name) addRef(owner, original, r.kind, true);
      else addRef(owner, r.name, r.kind, false);
    }
    const topLevel = new Set(all.filter((s) => !s.parentId && !s.receiver && s.kind !== 'block' && s.kind !== 'section').map((s) => s.name));
    for (const v of values) {
      const original = importedNames.get(v.name);
      if ((original === undefined && !topLevel.has(v.name)) || notValues.has(v.index) || nameNodes.has(`${v.index}:${v.index + v.name.length}`)) continue;
      const owner = innermost(v.index);
      if (!owner || declared.get(owner.id)?.has(v.name)) continue;
      addRef(owner, original ?? v.name, 'value', original !== undefined);
    }
    const outImports: ExtractedImport[] = [];
    const seenImports = new Set<string>();
    for (const i of imports) {
      const owner = innermost(i.index);
      if (!owner) continue;
      const key = `${owner.id}\0${i.source}`;
      if (seenImports.has(key)) continue;
      seenImports.add(key);
      outImports.push({ snippetId: owner.id, source: i.source });
    }

    return {
      path,
      lang: spec.id,
      parser: 'tree-sitter',
      snippets: all,
      refs: [...refMap.values()],
      imports: outImports,
    };
  } finally {
    tree.delete();
  }
}
