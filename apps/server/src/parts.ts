import { partFile, partHolds, partSnippet, type CodePicture, type Part, type PartLevel, type SnippetSummary, type Tie, type Careful, type Piece } from '@cic/protocol';
import { isReadme, type Ask, type Words } from './about.js';
import type { IndexStore } from './indexing/store.js';
import type { IndexWorkers } from './indexing/workers.js';

/** A level never shows more than this: few enough to take in at a glance. */
export const MAX_ON_LEVEL = 12;
const PEEK = 8;
const CODE_LINES = 7;
/** Other parts named as what this one leans on, or what leans on it. */
const TIES = 5;

/** What the background worker reads from the index: files, and how strongly they are linked. */
export interface FileMap {
  files: { path: string; snippets: number; lines: number }[];
  links: [from: number, to: number, weight: number][];
  /** Files that import from another file and use a name from it. A link by name alone, or an import alone, can be a coincidence. */
  imports: [from: number, to: number, weight: number][];
}

interface FileInfo {
  path: string;
  snippets: number;
  lines: number;
}

class Dir {
  readonly dirs = new Map<string, Dir>();
  readonly files: FileInfo[] = [];
  count = 0;
  snippets = 0;
  lines = 0;
  constructor(readonly path: string) {}
}

/** Something on a level before it becomes a Part. */
type Item = { dir: Dir } | { file: FileInfo };
const weigh = (i: Item) => ('dir' in i ? i.dir.snippets : i.file.snippets);
const pathOf = (i: Item) => ('dir' in i ? i.dir.path : i.file.path);
const base = (p: string) => p.slice(p.lastIndexOf('/') + 1);

/** A folder that only leads to one other folder is not worth a stop of its own. */
function skipThrough(d: Dir): Dir {
  let at = d;
  while (at.files.length === 0 && at.dirs.size === 1) at = [...at.dirs.values()][0]!;
  return at;
}

/** Folders that are the insides of one thing, not things of their own. */
const INSIDES = /^(src|lib|tests?|spec|main|docs?|public|assets|styles|include|internal|dist|build|out|esm|cjs)$/i;
/** A name people recognise: "core" rather than "packages/core/src". */
const nameFor = (p: string) => p.split('/').reverse().find((s) => !INSIDES.test(s)) ?? base(p);

const GROUP = /^(.*?)\/\/(files|more)(?:\/(\d+))?$/;

/** The parts of one version of a project's index. */
export class PartTree {
  private readonly root = new Dir('');
  private readonly files = new Map<string, FileInfo>();
  private readonly levels = new Map<string, PartLevel>();

  constructor(
    readonly version: number,
    private readonly map: FileMap,
    private readonly store: Pick<IndexStore, 'topLevel' | 'wholeFile' | 'linksWithin' | 'summaries'>,
    private readonly project: { id: string; name: string },
  ) {
    for (const f of map.files) {
      this.files.set(f.path, f);
      let d = this.root;
      const add = () => {
        d.count++;
        d.snippets += f.snippets;
        d.lines += f.lines;
      };
      add();
      const steps = f.path.split('/');
      for (let i = 0; i < steps.length - 1; i++) {
        const name = steps[i]!;
        let next = d.dirs.get(name);
        if (!next) d.dirs.set(name, (next = new Dir(d.path ? `${d.path}/${name}` : name)));
        d = next;
        add();
      }
      d.files.push(f);
    }
  }

  private dir(path: string): Dir | null {
    if (path === '') return this.root;
    let d: Dir | undefined = this.root;
    for (const s of path.split('/')) d = d?.dirs.get(s);
    return d ?? null;
  }

  /** This part, or the nearest one around it that still exists. */
  nearest(id: string): string {
    const snippet = partSnippet(id);
    const file = partFile(id);
    if (snippet && this.files.has(file)) return this.store.summaries(this.project.id, [snippet])[0]?.file === file ? id : file;
    if (GROUP.test(id) && (this.files.has(file) || this.dir(file))) return id;
    let p = file;
    while (p && !this.files.has(p) && !this.dir(p)) p = p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '';
    return p;
  }

  // ---------------------------------------------------------------- what is on a level

  /** A folder's contents, opened up where that says more: plain containers are replaced by what they hold. */
  private itemsOf(d: Dir): { items: Item[]; loose: FileInfo[] } {
    const dirs = [...d.dirs.values()].map(skipThrough);
    for (;;) {
      // "apps" that only holds server and web tells you nothing: show server and web.
      const open = dirs
        .filter((x) => x.files.length === 0 && x.dirs.size > 1 && ![...x.dirs.keys()].some((n) => INSIDES.test(n)) && dirs.length - 1 + x.dirs.size + (d.files.length ? 1 : 0) <= MAX_ON_LEVEL)
        .sort((a, b) => b.snippets - a.snippets)[0];
      if (!open) break;
      dirs.splice(dirs.indexOf(open), 1, ...[...open.dirs.values()].map(skipThrough));
    }
    const items: Item[] = dirs.map((dir) => ({ dir }));
    const fit = items.length + d.files.length <= MAX_ON_LEVEL;
    // At the Origin, stray files (configuration, the README) share one place next to the real parts.
    const together = d.files.length > 1 && items.length > 0 && (!fit || (d === this.root && items.length >= 2));
    if (together) return { items, loose: d.files };
    return { items: [...items, ...d.files.map((file) => ({ file }))], loose: [] };
  }

  private itemPart(i: Item, from: string): Part {
    if ('file' in i) return this.filePart(i.file);
    const d = i.dir;
    const below = from ? d.path.slice(from.length + 1) : d.path;
    const inside = this.itemsOf(d);
    const names = [...inside.items].sort((a, b) => weigh(b) - weigh(a)).map((x) => ('dir' in x ? `${base(pathOf(x))}/` : base(pathOf(x))));
    return {
      id: d.path, kind: 'folder',
      label: nameFor(below),
      path: d.path, files: d.count, snippets: d.snippets, lines: d.lines, snippet: null,
      inside: [...names, ...inside.loose.map((f) => base(f.path))].slice(0, PEEK), code: null, holds: [],
    };
  }

  private filePart(f: FileInfo): Part {
    const top = this.store.topLevel(this.project.id, f.path);
    const size = (s: SnippetSummary) => s.endLine - s.startLine;
    return {
      id: f.path, kind: 'file', label: base(f.path), path: f.path, files: 1, snippets: f.snippets, lines: f.lines, snippet: null,
      inside: [...top].sort((a, b) => size(b) - size(a)).slice(0, PEEK).map((s) => nameOf(s)), code: null, holds: [],
    };
  }

  private group(id: string, label: string, path: string, items: Item[]): Part {
    const sum = (f: (i: Item) => number) => items.reduce((n, i) => n + f(i), 0);
    return {
      id, kind: 'group', label, path, snippet: null, code: null,
      files: sum((i) => ('dir' in i ? i.dir.count : 1)),
      snippets: sum(weigh),
      lines: sum((i) => ('dir' in i ? i.dir.lines : i.file.lines)),
      inside: [...items].sort((a, b) => weigh(b) - weigh(a)).slice(0, PEEK).map((i) => base(pathOf(i))),
      holds: items.map(pathOf),
    };
  }

  private snippetPart(s: SnippetSummary & { code: string }, nested: Nested): Part {
    const mine = descendants(s.id, nested);
    return {
      id: `${s.file}#${s.id}`, kind: 'snippet', label: nameOf(s), path: s.file, files: 1, snippets: 1 + mine.length, lines: s.endLine - s.startLine + 1,
      snippet: { id: s.id, kind: s.kind, name: s.name, qualifiedName: s.qualifiedName, lang: s.lang, file: s.file, startLine: s.startLine, endLine: s.endLine, parentId: s.parentId },
      inside: mine.filter((x) => x.parentId === s.id).slice(0, PEEK).map(nameOf),
      code: s.code.split('\n', CODE_LINES).map((l) => l.slice(0, 120)).join('\n'),
      holds: mine.map((x) => `${x.file}#${x.id}`),
    };
  }

  /** At most `room`: the biggest from `offset` on, and one part for the rest. */
  private page<T>(all: T[], offset: number, size: (x: T) => number, order: (a: T, b: T) => number, room = MAX_ON_LEVEL): { shown: T[]; rest: T[] } {
    const ranked = all.map((x, i) => ({ x, i })).sort((a, b) => size(b.x) - size(a.x) || a.i - b.i).map((r) => r.x).slice(offset);
    const n = ranked.length > room ? room - 1 : ranked.length;
    return { shown: ranked.slice(0, n).sort(order), rest: ranked.slice(n) };
  }

  // ---------------------------------------------------------------- levels

  level(wanted: string): PartLevel {
    const id = this.nearest(wanted);
    let l = this.levels.get(id);
    if (!l) {
      l = this.build(id);
      if (this.levels.size > 300) this.levels.clear();
      this.levels.set(id, l);
    }
    return l;
  }

  private build(id: string): PartLevel {
    const { part, children } = this.open(id);
    return { version: this.version, part, trail: this.trail(id), children, links: this.links(children) };
  }

  /** A part and its children, without trail or links. */
  private open(id: string): { part: Part; children: Part[] } {
    const snippet = partSnippet(id);
    const file = partFile(id);
    const g = GROUP.exec(id);
    if (snippet || this.files.has(file)) return this.openFile(id, this.files.get(file)!, snippet, g ? Number(g[3] ?? 0) : 0);
    const d = this.dir(file) ?? this.root;
    const { items, loose } = this.itemsOf(d);
    const alphabetical = (a: Item, b: Item) => (pathOf(a) < pathOf(b) ? -1 : 1);
    if (g?.[2] === 'files') {
      const all: Item[] = (loose.length ? loose : d.files).map((f) => ({ file: f }));
      const offset = Number(g[3] ?? 0);
      const { shown, rest } = this.page(all, offset, weigh, alphabetical);
      return {
        part: this.group(id, offset ? `${all.length - offset} more files` : `${all.length} files`, d.path, [...shown, ...rest]),
        children: [...shown.map((i) => this.itemPart(i, d.path)), ...(rest.length ? [this.group(`${d.path}//files/${offset + shown.length}`, `${rest.length} more`, d.path, rest)] : [])],
      };
    }
    const offset = g?.[2] === 'more' ? Number(g[3] ?? 0) : 0;
    // The loose files take a place too.
    const { shown, rest } = this.page(items, offset, weigh, alphabetical, MAX_ON_LEVEL - (loose.length && !offset ? 1 : 0));
    const self: Part = offset
      ? this.group(id, `${items.length - offset} more`, d.path, [...shown, ...rest])
      : d === this.root
        ? {
            id: '', kind: 'origin', label: 'Origin', path: this.project.name, files: d.count, snippets: d.snippets, lines: d.lines, snippet: null,
            inside: shown.map((i) => base(pathOf(i))).slice(0, PEEK), code: null, holds: [],
          }
        : this.itemPart({ dir: d }, d.path.includes('/') ? d.path.slice(0, d.path.lastIndexOf('/')) : '');
    return {
      part: self,
      children: apart([
        ...shown.map((i) => this.itemPart(i, d.path)),
        ...(loose.length && !offset ? [this.group(`${d.path}//files`, `${loose.length} files`, d.path, loose.map((f) => ({ file: f })))] : []),
        ...(rest.length ? [this.group(`${d.path}//more/${offset + shown.length}`, `${rest.length} more`, d.path, rest)] : []),
      ], d.path),
    };
  }

  private openFile(id: string, f: FileInfo, snippetId: string | null, offset: number): { part: Part; children: Part[] } {
    const all = this.store.wholeFile(this.project.id, f.path);
    const nested = nest(all);
    const me = snippetId ? all.find((s) => s.id === snippetId) : null;
    const members = nested.get(me ? me.id : null) ?? [];
    const size = (s: SnippetSummary) => s.endLine - s.startLine + 1;
    const { shown, rest } = this.page(members, offset, size, (a, b) => a.startLine - b.startLine);
    const self = me ? this.snippetPart(me, nested) : this.filePart(f);
    const more = (from: number, list: typeof rest): Part => ({
      ...self, id: `${f.path}//more/${from}`, kind: 'group', label: `${list.length} more`, snippet: null, code: null,
      snippets: list.length, lines: list.reduce((n, s) => n + size(s), 0), inside: list.slice(0, PEEK).map(nameOf),
      holds: list.flatMap((s) => [s, ...descendants(s.id, nested)]).map((s) => `${s.file}#${s.id}`),
    });
    return {
      part: offset ? more(offset, [...shown, ...rest]) : self,
      // A class with very many methods shows its largest; the rest are in its code.
      children: [...shown.map((s) => this.snippetPart(s, nested)), ...(rest.length && !me ? [more(offset + shown.length, rest)] : [])],
    };
  }

  /** The way down from the Origin. */
  private trail(id: string): PartLevel['trail'] {
    const out: PartLevel['trail'] = [];
    let at = '';
    for (let i = 0; i < 60 && at !== id; i++) {
      const { part, children } = this.open(at);
      out.push({ id: part.id, label: part.label, kind: part.kind });
      const next = children.find((c) => partHolds(c, id));
      if (!next || next.id === at) break;
      at = next.id;
    }
    return out;
  }

  private links(children: Part[]): PartLevel['links'] {
    if (children.length < 2) return [];
    const sum = new Map<string, [string, string, number]>();
    const add = (a: string | undefined, b: string | undefined, w: number) => {
      if (a === undefined || b === undefined || a === b) return;
      const key = `${a}\n${b}`;
      const l = sum.get(key);
      if (l) l[2] += w;
      else sum.set(key, [a, b, w]);
    };
    const inFile = children.find((c) => c.snippet)?.path;
    if (inFile !== undefined) {
      const owner = new Map<string, string>();
      for (const c of children) for (const x of [c.id, ...c.holds]) owner.set(partSnippet(x) ?? '', c.id);
      for (const l of this.store.linksWithin(this.project.id, inFile)) add(owner.get(l.from), owner.get(l.to), l.weight);
    } else {
      const place = new Map<string, string>();
      for (const c of children) for (const x of c.kind === 'group' ? c.holds : [c.id]) place.set(x, c.id);
      // Up from each file to the child it is in: asking every child about every file takes too long on a large project.
      const owner = this.map.files.map((f) => {
        for (let at = f.path; ; at = at.slice(0, at.lastIndexOf('/'))) {
          const c = place.get(at);
          if (c !== undefined || !at.includes('/')) return c;
        }
      });
      for (const [a, b, w] of this.map.links) add(owner[a], owner[b], w);
    }
    return [...sum.values()];
  }

  /** Every file in a part, and which of its children holds it (-1: none, when the part is a file itself). */
  filesIn(id: string): { path: string; child: number }[] {
    const { part, children } = this.level(id);
    const own = part.kind === 'snippet' ? partFile(part.id) : null;
    const out: { path: string; child: number }[] = [];
    const place = new Map<string, number>();
    children.forEach((c, i) => {
      for (const x of c.kind === 'group' ? c.holds : [c.id]) place.set(x, i);
    });
    for (const f of this.map.files) {
      if (own !== null ? f.path !== own : !partHolds(part, f.path) && f.path !== partFile(part.id)) continue;
      let child = -1;
      for (let at = f.path; ; at = at.slice(0, at.lastIndexOf('/'))) {
        child = place.get(at) ?? -1;
        if (child >= 0 || !at.includes('/')) break;
      }
      out.push({ path: f.path, child });
    }
    return out;
  }

  // ---------------------------------------------------------------- what a part is, and what it is tied to

  /** Where the words about a part could be. Null for what is only together because there was no room. */
  ask(p: Part): Ask | null {
    if (p.kind === 'group') return null;
    const whole = p.kind === 'origin' ? '' : partFile(p.id);
    const steps = whole.split('/').slice(0, -1);
    const around = [...steps.keys(), steps.length].reverse().flatMap((n) => this.dir(steps.slice(0, n).join('/'))?.files.filter((f) => isReadme(f.path)).map((f) => f.path) ?? []);
    if (p.kind === 'snippet' || p.kind === 'file') return { kind: p.kind, path: whole, files: [whole], snippetId: partSnippet(p.id), around: [] };
    return { kind: 'folder', path: whole, files: this.dir(whole)?.files.map((f) => f.path) ?? [], snippetId: null, around: whole ? around : [] };
  }

  /** For each part, the things that touched a file of it: the first `most`, without those to `skip`. */
  touching<T extends { files: string[] }>(parts: Part[], things: T[], most: number, skip: (part: Part, thing: T) => boolean): T[][] {
    const place = new Map<string, number[]>();
    parts.forEach((p, i) => {
      for (const x of p.kind === 'group' ? p.holds : [p.kind === 'snippet' ? '#' : p.id]) place.set(x, [...(place.get(x) ?? []), i]);
    });
    const out: T[][] = parts.map(() => []);
    let full = 0;
    // Newest first: once every part has its share, older ones change nothing.
    for (const t of things) {
      if (full === parts.length) break;
      const hit = new Set<number>();
      for (const f of t.files) for (let at = f; ; at = at.includes('/') ? at.slice(0, at.lastIndexOf('/')) : '') {
        for (const i of place.get(at) ?? []) hit.add(i);
        if (!at) break;
      }
      for (const i of hit) if (out[i]!.length < most && !skip(parts[i]!, t) && out[i]!.push(t) === most) full++;
    }
    return out;
  }

  private readonly tied = new Map<string, { uses: Tie[]; usedBy: Tie[] }>();

  /**
   * What a part's code leans on and what leans on it, strongest first. The other end is named as you
   * would meet it going down from the Origin: "protocol" from far away, "hub.ts" from next door. This is
   * told as a fact, so only imports count.
   */
  ties(wanted: string): { uses: Tie[]; usedBy: Tie[] } {
    const id = this.nearest(wanted);
    const known = this.tied.get(id);
    if (known) return known;
    const mine = new Set(this.filesIn(id).map((f) => f.path));
    const levels = this.trail(id).map((t) => {
      const place = new Map<string, Part>();
      for (const c of this.level(t.id).children) for (const x of c.kind === 'group' ? c.holds : [c.id]) place.set(x, c);
      return place;
    });
    const named = new Map<string, Tie>();
    const name = (file: string): Tie => {
      for (const place of levels) {
        let c: Part | undefined;
        for (let at = file; !c; at = at.slice(0, at.lastIndexOf('/'))) {
          c = place.get(at);
          if (!at.includes('/')) break;
        }
        if (!c || partHolds(c, id)) continue;
        if (c.kind !== 'group') return { id: c.id, label: c.label };
        break;
      }
      return { id: file, label: base(file) };
    };
    const sums = [new Map<string, { tie: Tie; n: number }>(), new Map<string, { tie: Tie; n: number }>()] as const;
    const files = this.map.files;
    for (const [a, b, w] of mine.size < files.length ? this.map.imports : []) {
      const from = files[a]!.path;
      const to = files[b]!.path;
      const out = mine.has(from);
      if (out === mine.has(to)) continue;
      const other = out ? to : from;
      let tie = named.get(other);
      if (!tie) named.set(other, (tie = name(other)));
      const sum = sums[out ? 0 : 1];
      const s = sum.get(tie.id);
      if (s) s.n += w;
      else sum.set(tie.id, { tie, n: w });
    }
    const [uses, usedBy] = sums.map((m) => [...m.values()].sort((x, y) => y.n - x.n).slice(0, TIES).map((x) => x.tie)) as [Tie[], Tie[]];
    if (this.tied.size > 300) this.tied.clear();
    this.tied.set(id, { uses, usedBy });
    return { uses, usedBy };
  }

  // ---------------------------------------------------------------- finding

  find(query: string, limit: number): { id: string; kind: Part['kind']; label: string; snippets: number }[] {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const found: { id: string; kind: Part['kind']; label: string; snippets: number; rank: number }[] = [];
    const consider = (path: string, kind: 'folder' | 'file', snippets: number) => {
      const at = path.toLowerCase().indexOf(q);
      if (at < 0) return;
      const name = base(path).toLowerCase();
      const rank = name === q ? 0 : name.startsWith(q) ? 1 : name.includes(q) ? 2 : 3;
      found.push({ id: path, kind, label: path, snippets, rank: rank * 2 + (kind === 'file' ? 1 : 0) });
    };
    const walk = (d: Dir) => {
      if (d.path) consider(d.path, 'folder', d.snippets);
      for (const c of d.dirs.values()) walk(c);
    };
    walk(this.root);
    for (const f of this.files.values()) consider(f.path, 'file', f.snippets);
    return found.sort((a, b) => a.rank - b.rank || b.snippets - a.snippets).slice(0, limit).map(({ rank: _rank, ...p }) => p);
  }

  /** The part someone means by a path or a name, or null when it is nothing or more than one thing. */
  named(text: string): string | null {
    const t = text.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
    if (t === '' || /^origin$/i.test(t)) return '';
    if (this.nearest(t) === t) return t;
    const ends = [...this.allDirs(), ...this.files.keys()].filter((p) => p === t || p.endsWith(`/${t}`));
    return ends.length === 1 ? ends[0]! : null;
  }

  private allDirs(d = this.root, out: string[] = []): string[] {
    for (const c of d.dirs.values()) {
      out.push(c.path);
      this.allDirs(c, out);
    }
    return out;
  }
}

const nameOf = (s: Pick<SnippetSummary, 'name' | 'qualifiedName'>) => s.name || s.qualifiedName.replace(/^#(block|section):/, '');

/** Two neighbours with the same name are told apart by their path. */
function apart(parts: Part[], from: string): Part[] {
  const count = new Map<string, number>();
  for (const p of parts) count.set(p.label, (count.get(p.label) ?? 0) + 1);
  return parts.map((p) => (count.get(p.label)! > 1 && p.kind !== 'group' ? { ...p, label: from ? p.path.slice(from.length + 1) : p.path } : p));
}

/** Snippets by what they are inside of. */
type Nested = Map<string | null, (SnippetSummary & { code: string })[]>;

function nest(all: (SnippetSummary & { code: string })[]): Nested {
  const m: Nested = new Map();
  for (const s of all) {
    const l = m.get(s.parentId);
    if (l) l.push(s);
    else m.set(s.parentId, [s]);
  }
  return m;
}

function descendants(id: string, nested: Nested): SnippetSummary[] {
  const out: SnippetSummary[] = [];
  const open = [id];
  while (open.length) {
    for (const s of nested.get(open.pop()!) ?? []) {
      out.push(s);
      open.push(s.id);
    }
  }
  return out;
}

/** The part tree of each project, remade when its index changes. */
export class PartsService {
  private readonly trees = new Map<string, { version: number; tree: Promise<PartTree> }>();

  constructor(
    private readonly store: IndexStore,
    private readonly workers: IndexWorkers,
    private readonly version: (projectId: string) => number,
  ) {}

  tree(project: { id: string; name: string }): Promise<PartTree> {
    const version = this.version(project.id);
    const cached = this.trees.get(project.id);
    if (cached?.version === version) return cached.tree;
    const entry = {
      version,
      tree: this.workers.run('files', { dbFile: this.store.file(), projectId: project.id }).then((m) => new PartTree(version, m, this.store, project)),
    };
    entry.tree.catch(() => {
      if (this.trees.get(project.id) === entry) this.trees.delete(project.id);
    });
    this.trees.set(project.id, entry);
    return entry.tree;
  }

  private readonly pictures = new Map<string, Promise<CodePicture>>();

  /** What the code of a part looks like. The last few are kept, for going back and forth. */
  async picture(project: { id: string; name: string; root: string }, part: string): Promise<CodePicture> {
    const tree = await this.tree(project);
    const files = tree.filesIn(part);
    const key = `${project.id}:${tree.version}:${tree.level(part).part.id}`;
    let p = this.pictures.get(key);
    if (!p) {
      const child = new Map(files.map((f) => [f.path, f.child]));
      p = this.workers
        .run('picture', { dbFile: this.store.file(), projectId: project.id, root: project.root, version: tree.version, paths: files.map((f) => f.path) })
        .then((drawn) => ({ version: tree.version, files: drawn.map((f) => ({ ...f, child: child.get(f.path)! })) }));
      p.catch(() => this.pictures.delete(key));
    }
    this.pictures.delete(key);
    this.pictures.set(key, p);
    if (this.pictures.size > 24) this.pictures.delete(this.pictures.keys().next().value!);
    return p;
  }

  /** What the part's comments warn about, and what of it the project uses most. Reads the files: in the background. */
  expert(project: { id: string; root: string }, tree: PartTree, part: Part, children: Part[] = []): Promise<{ careful: Careful[]; pieces: Piece[]; usedIn: Record<string, number> }> {
    const key = `${project.id}:${tree.version}:${part.id}`;
    let p = this.experts.get(key);
    if (!p) {
      const s = part.snippet;
      p = this.workers.run('expert', {
        dbFile: this.store.file(), projectId: project.id, root: project.root, version: tree.version,
        files: s ? [s.file] : tree.filesIn(part.id).map((f) => f.path), snippet: s ? { file: s.file, from: s.startLine, to: s.endLine } : null,
        count: children.flatMap((c) => (c.snippet ? [c.snippet.id] : [])),
      });
      p.catch(() => this.experts.delete(key));
      if (this.experts.size > 100) this.experts.clear();
      this.experts.set(key, p);
    }
    return p;
  }

  private readonly experts = new Map<string, Promise<{ careful: Careful[]; pieces: Piece[]; usedIn: Record<string, number> }>>();

  /** What a snippet really uses, and what really uses it. Reads the files: in the background. */
  snippetTies(project: { id: string; root: string }, snippetId: string): Promise<{ uses: Tie[]; usedBy: Tie[] }> {
    return this.workers.run('ties', { dbFile: this.store.file(), projectId: project.id, root: project.root, snippetId });
  }

  private readonly words = new Map<string, Promise<(Words | null)[]>>();

  /** What a part and the parts in it are for, in the project's own words: the part itself first. */
  wordsOn(project: { id: string; root: string }, tree: PartTree, level: PartLevel): Promise<(Words | null)[]> {
    const key = `${project.id}:${tree.version}:${level.part.id}`;
    let p = this.words.get(key);
    if (!p) {
      const asks = [level.part, ...level.children].map((x) => tree.ask(x));
      p = this.workers
        .run('about', { dbFile: this.store.file(), projectId: project.id, root: project.root, asks: asks.filter((a) => a !== null) })
        .then((said) => asks.map((a) => (a ? said.shift()! : null)));
      p.catch(() => this.words.delete(key));
      if (this.words.size > 300) this.words.clear();
      this.words.set(key, p);
    }
    return p;
  }

  forget(projectId: string): void {
    this.trees.delete(projectId);
    for (const k of this.words.keys()) if (k.startsWith(`${projectId}:`)) this.words.delete(k);
    for (const k of this.experts.keys()) if (k.startsWith(`${projectId}:`)) this.experts.delete(k);
    for (const k of this.pictures.keys()) if (k.startsWith(`${projectId}:`)) this.pictures.delete(k);
  }
}
