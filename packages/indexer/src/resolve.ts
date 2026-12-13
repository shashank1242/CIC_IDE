import { isTestPath } from './ids.js';
import { LANGUAGES } from './languages.js';
import type { Edge, EdgeKind, ExtractedSnippet, FileExtract } from './model.js';

const SOURCE_ROOTS = new Set(['src', 'lib', 'app', 'pkg', 'internal', 'include', 'source', 'sources']);
const EXTENSIONS_BY_FAMILY: Record<string, string[]> = {
  ecmascript: ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts', '.vue', '.svelte'],
  python: ['.py', '.pyi'],
  c: ['.h', '.hpp', '.hh', '.c', '.cc', '.cpp', '.m', '.mm'],
  style: ['.css', '.scss', '.sass', '.less'],
};
/** Families whose module paths use dots as separators (a.b.c). */
const DOTTED_FAMILIES = new Set(['python', 'jvm', 'dotnet', 'haskell', 'elixir', 'lua', 'julia', 'ocaml']);
/** Where monorepos keep their packages: `@scope/name` is usually the folder `packages/name`. */
const PACKAGE_ROOTS = new Set(['packages', 'apps', 'libs', 'modules', 'plugins']);
/** Files that mostly pass on what other files define. */
const BARREL = /(^|\/)(index|__init__|mod)\.[^/]+$/;
/** Names so generic that a global (non-local, non-imported) match is noise. */
const MAX_GLOBAL_CANDIDATES = 3;
const MAX_TIER_CANDIDATES = 5;

interface Located {
  snippet: ExtractedSnippet;
  file: FileExtract;
  family: string;
  dir: string;
}

const dirOf = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
const stripExt = (p: string) => {
  const base = p.lastIndexOf('/') + 1;
  const dot = p.lastIndexOf('.');
  return dot > base ? p.slice(0, dot) : p;
};

function normalize(parts: string[]): string | null {
  const out: string[] = [];
  for (const part of parts) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (out.length === 0) return null; // escapes the project
      out.pop();
    } else out.push(part);
  }
  return out.join('/');
}

export class ImportResolver {
  private readonly files: Set<string>;
  private readonly byNoExt = new Map<string, string[]>();
  private readonly byDir = new Map<string, string[]>();
  /** last segment -> candidate keys ("f:" file-without-ext or "d:" dir) */
  private readonly byLast = new Map<string, string[]>();

  constructor(paths: string[]) {
    this.files = new Set(paths);
    for (const p of paths) {
      const noExt = stripExt(p);
      push(this.byNoExt, noExt, p);
      push(this.byDir, dirOf(p), p);
    }
    for (const key of this.byNoExt.keys()) push(this.byLast, key.slice(key.lastIndexOf('/') + 1), `f:${key}`);
    for (const p of paths) push(this.byLast, p.slice(p.lastIndexOf('/') + 1), `p:${p}`);
    for (const key of this.byDir.keys()) if (key) push(this.byLast, key.slice(key.lastIndexOf('/') + 1), `d:${key}`);
  }

  resolve(from: string, source: string, family: string): string[] {
    const src = source.trim();
    if (!src) return [];
    const fromDir = dirOf(from);

    // Relative paths: ./x, ../x, x/y.h relative to the importer
    if (src.startsWith('./') || src.startsWith('../') || (family === 'c' && !src.startsWith('<'))) {
      const joined = normalize([...fromDir.split('/'), ...src.split('/')]);
      const hit = joined !== null ? this.tryPath(joined, family) : [];
      if (hit.length || src.startsWith('.')) return hit;
    }
    // Python relative: from .mod / from ..pkg.mod
    if (family === 'python' && src.startsWith('.')) {
      const dots = /^\.+/.exec(src)![0].length;
      const up = fromDir.split('/').filter(Boolean);
      for (let i = 1; i < dots; i++) up.pop();
      const rest = src.slice(dots).split('.').filter(Boolean);
      const joined = normalize([...up, ...rest]);
      return joined !== null ? this.tryPath(joined, family) : [];
    }

    // Module paths: a.b.c, a::b, github.com/x/y/pkg, @/x, ~/x
    let mod = src.replace(/^(@|~)\//, '').replace(/^(crate|self|super)(::|\.|\/)/, '').replace(/\\/g, '/');
    mod = mod.replace(/::/g, '/');
    if (DOTTED_FAMILIES.has(family)) mod = mod.replace(/\./g, '/');
    mod = mod.replace(/\/\*$/, '').replace(/[{].*$/, '').replace(/\/+$/, '');
    const segs = mod.split('/').filter(Boolean);
    if (segs.length === 0) return [];
    // Rust `use a::b::Item` names an item inside module a::b: try the module paths.
    if (family === 'rust') {
      for (let n = segs.length; n >= 1; n--) {
        const hit = this.tryPath(segs.slice(0, n).join('/'), family);
        if (hit.length) return hit;
        const inSrc = this.tryPath(['src', ...segs.slice(0, n)].join('/'), family);
        if (inSrc.length) return inSrc;
      }
    }
    const direct = this.tryPath(segs.join('/'), family);
    if (direct.length) return direct;
    if (family === 'ecmascript' && segs.length >= 2 && segs[0]!.startsWith('@')) return this.workspacePackage(segs[1]!, segs.slice(2), family);

    // Suffix matching against files and directories, shortest import tail first.
    for (let take = segs.length; take >= 1; take--) {
      const tail = segs.slice(segs.length - take);
      const last = tail.at(-1)!;
      const hits: string[] = [];
      for (const cand of this.byLast.get(last) ?? []) {
        const key = cand.slice(2);
        const keySegs = key.split('/');
        if (keySegs.length < take) continue;
        if (keySegs.slice(keySegs.length - take).join('/') !== tail.join('/')) continue;
        const fullImport = take === segs.length;
        const parent = keySegs.slice(0, keySegs.length - take);
        const plausible =
          take >= 2 ||
          (fullImport && (parent.length === 0 || parent.join('/') === fromDir || SOURCE_ROOTS.has(parent.at(-1)!)));
        // A longer import whose tail is a whole project path (Go module paths).
        const wholeKey = take === keySegs.length && take >= 2;
        if (!plausible && !wholeKey) continue;
        if (cand.startsWith('f:')) hits.push(...(this.byNoExt.get(key) ?? []));
        else if (cand.startsWith('p:')) hits.push(key);
        else hits.push(...(this.byDir.get(key) ?? []));
      }
      if (hits.length) return [...new Set(hits)].filter((h) => h !== from).slice(0, 50);
      if (take <= 2 && segs.length > 2) break; // don't match only the last segment of a long path
    }
    return [];
  }

  /** `@scope/name` or `@scope/name/sub/path` inside this repository. */
  private workspacePackage(name: string, rest: string[], family: string): string[] {
    for (const cand of this.byLast.get(name) ?? []) {
      const key = cand.slice(2);
      const parent = key.split('/').at(-2);
      if (!cand.startsWith('d:') || !parent || !PACKAGE_ROOTS.has(parent)) continue;
      for (const base of [`${key}/src`, key]) {
        const hit = this.tryPath([base, ...(rest.length ? rest : ['index'])].join('/'), family);
        if (hit.length) return hit;
      }
    }
    return [];
  }

  private tryPath(p: string, family: string): string[] {
    if (this.files.has(p)) return [p];
    const exts = EXTENSIONS_BY_FAMILY[family];
    const hasExt = stripExt(p) !== p;
    // An explicit extension is exact, except ESM's "./x.js" meaning x.ts.
    if (!hasExt || family === 'ecmascript') {
      const noExt = hasExt ? stripExt(p) : p;
      const sameNoExt = this.byNoExt.get(noExt) ?? [];
      const filtered = exts ? sameNoExt.filter((f) => exts.some((e) => f.endsWith(e))) : sameNoExt;
      if (filtered.length) return filtered;
    }
    for (const index of ['index', '__init__', 'mod', 'main']) {
      const hits = this.byNoExt.get(`${p}/${index}`);
      if (hits?.length) return hits;
    }
    return [];
  }
}

function push<K, V>(m: Map<K, V[]>, k: K, v: V) {
  const arr = m.get(k);
  if (arr) arr.push(v);
  else m.set(k, [v]);
}

export interface ResolveResult {
  edges: Edge[];
  /** file -> files it imports (resolved within the project) */
  fileImports: Map<string, string[]>;
}

/** Link snippets across the whole project. */
export function resolveProject(files: FileExtract[]): ResolveResult {
  const byId = new Map<string, Located>();
  const defsByName = new Map<string, Located[]>();
  const headOfFile = new Map<string, string>();
  for (const file of files) {
    const family = LANGUAGES[file.lang]?.family ?? file.lang;
    const dir = dirOf(file.path);
    for (const s of file.snippets) {
      const loc = { snippet: s, file, family, dir };
      byId.set(s.id, loc);
      if (s.kind !== 'block' && s.kind !== 'section' && s.kind !== 'impl') push(defsByName, s.name, loc);
      if (!s.parentId && !headOfFile.has(file.path)) headOfFile.set(file.path, s.id);
    }
  }

  const edges = new Map<string, Edge>();
  const addEdge = (from: string, to: string, kind: EdgeKind, weight: number) => {
    if (from === to) return;
    const key = `${from}\0${to}\0${kind}`;
    const e = edges.get(key);
    if (e) e.weight += weight;
    else edges.set(key, { from, to, kind, weight });
  };

  const ancestors = (id: string): Set<string> => {
    const out = new Set<string>();
    for (let p = byId.get(id)?.snippet.parentId; p; p = byId.get(p)?.snippet.parentId) out.add(p);
    return out;
  };

  // contains: parent -> child, and out-of-line receivers -> methods
  for (const file of files) {
    for (const s of file.snippets) {
      if (s.parentId) addEdge(s.parentId, s.id, 'contains', 1);
      else if (s.receiver) {
        const me = byId.get(s.id)!;
        const owners = (defsByName.get(s.receiver) ?? []).filter(
          (d) => d.family === me.family && ['class', 'interface', 'type', 'enum'].includes(d.snippet.kind),
        );
        const pick =
          owners.filter((d) => d.file === file).length > 0
            ? owners.filter((d) => d.file === file)
            : owners.filter((d) => d.dir === me.dir).length > 0
              ? owners.filter((d) => d.dir === me.dir)
              : owners.length <= MAX_GLOBAL_CANDIDATES
                ? owners
                : [];
        for (const o of pick) addEdge(o.snippet.id, s.id, 'contains', 1);
      }
    }
  }

  // file imports
  const resolver = new ImportResolver(files.map((f) => f.path));
  const fileImports = new Map<string, string[]>();
  for (const file of files) {
    const family = LANGUAGES[file.lang]?.family ?? file.lang;
    const targets = new Set<string>();
    for (const imp of file.imports) {
      for (const t of resolver.resolve(file.path, imp.source, family)) {
        if (t === file.path) continue;
        targets.add(t);
        const head = headOfFile.get(t);
        if (head) addEdge(imp.snippetId, head, 'imports', 1);
      }
    }
    fileImports.set(file.path, [...targets]);
  }

  /** The files a file imports, and what those pass on when all they do is re-export. */
  const importedFiles = (path: string): Set<string> => {
    const out = new Set(fileImports.get(path) ?? []);
    for (const f of out) if (BARREL.test(f)) for (const next of fileImports.get(f) ?? []) if (next !== path) out.add(next);
    return out;
  };

  // references
  for (const file of files) {
    const direct = new Set(fileImports.get(file.path) ?? []);
    const imported = importedFiles(file.path);
    const fromTest = isTestPath(file.path);
    for (const ref of file.refs) {
      const me = byId.get(ref.snippetId);
      if (!me) continue;
      const all = (defsByName.get(ref.name) ?? []).filter((d) => d.family === me.family && d.snippet.id !== me.snippet.id);
      if (all.length === 0) continue;
      const skip = ancestors(me.snippet.id);
      const cands = all.filter((d) => !skip.has(d.snippet.id));
      // obj.name() reaches methods nearby, or anything in an imported module (pkg.Func(),
      // module.func()); never a plain top-level function nearby (arr.push() is not push()).
      const isMember = (d: Located) => d.snippet.parentId !== null || d.snippet.receiver !== null;
      const nearby = (d: Located) => (ref.kind !== 'member' || isMember(d));
      const defined = (d: Located) => ref.kind !== 'value' || !isMember(d);
      const inFiles = (paths: Set<string>) => cands.filter((d) => paths.has(d.file.path) && defined(d));
      const tiers = ref.imported
        ? [inFiles(direct), inFiles(imported)]
        : ref.kind === 'value'
          ? [cands.filter((d) => d.file === file && defined(d))]
          : [cands.filter((d) => d.file === file && nearby(d)), inFiles(direct), inFiles(imported), cands.filter((d) => d.dir === me.dir && nearby(d))];
      // obj.name() never resolves project-wide: `get`, `push`, `run` match far too much.
      const globalOk = !ref.imported && ref.kind !== 'member' && ref.kind !== 'value' && cands.length <= MAX_GLOBAL_CANDIDATES;
      let chosen = tiers.find((t) => t.length > 0) ?? (globalOk ? cands : []);
      if (chosen.length > MAX_TIER_CANDIDATES) chosen = [];
      for (const target of chosen) {
        const kind: EdgeKind =
          fromTest && !isTestPath(target.file.path) ? 'tests' : ref.kind === 'type' || ref.kind === 'value' ? 'references' : 'calls';
        addEdge(me.snippet.id, target.snippet.id, kind, ref.count);
      }
    }
  }

  return { edges: [...edges.values()], fileImports };
}
