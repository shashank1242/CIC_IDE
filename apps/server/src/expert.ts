import fs from 'node:fs';
import path from 'node:path';
import { isTestPath } from '@cic/indexer';
import { clean, type Careful, type Piece } from '@cic/protocol';
import type { IndexStore } from './indexing/store.js';
import { importedIn, takes, type Imported } from './about.js';
import { MAX_FILE_BYTES } from './indexing/discover.js';

/**
 * What someone who looks after a part knows without reading all of it (after idle-c): the warnings its
 * comments give ("Never…", "Keep stable…"), and the pieces of it that the rest of the project uses most.
 * Quoted and counted, never written by CIC. Runs in the background worker, because it reads the files.
 */
export interface ExpertInput {
  dbFile: string;
  projectId: string;
  root: string;
  version: number;
  /** The files of the part. */
  files: string[];
  /** When the part is one snippet: its place. */
  snippet: { file: string; from: number; to: number } | null;
  /** Snippets on its level, to count the files that use each. */
  count: string[];
}

/** Past this many files, warnings are only looked for in those others use most. */
const MOST_FILES = 1200;
/** Users of a piece that are checked one by one for really taking its name. */
const CHECKED = 100;

interface Used {
  id: string;
  name: string;
  file: string;
  from: number;
  to: number;
  users: string[];
}

const read = new Map<string, { size: number; mtime: number; text: string; comments: Comment[] | null; imported: Imported | null }>();
function open(root: string, file: string) {
  const abs = path.join(root, file);
  let stat: fs.Stats;
  try {
    stat = fs.statSync(abs);
  } catch {
    return null;
  }
  const known = read.get(abs);
  if (known && known.size === stat.size && known.mtime === stat.mtimeMs) return known;
  if (!stat.isFile() || stat.size > MAX_FILE_BYTES) return null;
  let text: string;
  try {
    text = fs.readFileSync(abs, 'utf8');
  } catch {
    return null;
  }
  if (read.size > 5000) read.clear();
  const r = { size: stat.size, mtime: stat.mtimeMs, text, comments: null, imported: null };
  read.set(abs, r);
  return r;
}

interface Comment {
  text: string;
  from: number;
  to: number;
}
const HASH = /\.(py|rb|sh|bash|zsh|pl|r|ex|exs|jl|ps1|ya?ml|toml|cmake|nix|tf|mk)$|(^|\/)(Makefile|Dockerfile)$/i;
const DASH = /\.(sql|lua|hs|elm|ada)$/i;

/** The comments of a file, with the lines they are on. Line by line: text inside strings can look like one. */
export function commentsIn(file: string, text: string): Comment[] {
  const hash = HASH.test(file);
  const dash = DASH.test(file);
  const out: Comment[] = [];
  const lines = text.split('\n');
  let run: { from: number; said: string[] } | null = null;
  const end = (to: number) => {
    if (run) out.push({ text: tidy(run.said.join('\n')), from: run.from, to });
    run = null;
  };
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!.trim();
    const block = /^\/\*+!?/.exec(l) ?? (hash ? /^[rub]*("""|''')/i.exec(l) : null);
    if (block) {
      end(i - 1);
      const close = block[1] ?? '*/';
      const from = i;
      const said: string[] = [];
      let rest = l.slice(block[0].length);
      for (;;) {
        const at = rest.indexOf(close);
        said.push((at < 0 ? rest : rest.slice(0, at)).replace(close === '*/' ? /^\s*\*(?!\/) ?/ : /$^/, ''));
        if (at >= 0 || i + 1 >= lines.length) break;
        rest = lines[++i]!;
      }
      out.push({ text: tidy(said.join('\n')), from, to: i });
      continue;
    }
    const m = /^(?:\/\/[/!]?)\s?(.*)$/.exec(l) ?? (hash ? /^#(?!!)+\s?(.*)$/.exec(l) : null) ?? (dash ? /^--\s?(.*)$/.exec(l) : null);
    if (m) (run ??= { from: i, said: [] }).said.push(m[1]!);
    else end(i - 1);
  }
  end(lines.length - 1);
  return out;
}

/** What a comment says, without markup for tools. */
function tidy(text: string): string {
  return clean(text)
    .replace(/^\s*@(?:file|fileoverview|module|packageDocumentation|brief|summary|description)\b[ \t]*/gm, '')
    .replace(/(?:^|\n)\s*(?:@\w+|:(?:param|return|raises|type|rtype)\b|(?:Args|Returns|Raises|Parameters|Examples?):\s*(?:\n|$))[\s\S]*$/, '')
    .replace(/\{@\w+\s+([^}|]+)(?:\|[^}]*)?\}/g, '$1')
    .replace(/<\/?[a-z][^>\n]*>/gi, '')
    .replace(/^[ \t=*#~/-]{3,}|[ \t=*#~/-]{3,}$/gm, '')
    .trim();
}

const SHORT = /(?:\b(?:e\.g|i\.e|etc|vs|cf|approx|no|fig|mr|ms|dr)|\b[A-Z])\.$/i;
/** A text's sentences, in order. Line breaks end one only where a new paragraph or list item starts. */
export function sentences(text: string): string[] {
  const out: string[] = [];
  for (const para of text.split(/\n\s*\n|\n(?=\s*(?:[-*•]|\d+[.)])\s)/)) {
    const flat = para.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '').replace(/\s+/g, ' ').trim();
    let from = 0;
    for (const m of flat.matchAll(/[.!?]["”’)\]]?(?= )/g)) {
      const end = m.index + m[0].length;
      if (SHORT.test(flat.slice(from, end)) || !/^ ["“‘(`]?[\p{Lu}\p{N}`]/u.test(flat.slice(end))) continue;
      out.push(flat.slice(from, end));
      from = end + 1;
    }
    if (flat.slice(from)) out.push(flat.slice(from));
  }
  return out;
}

const NOT_WORDS = /copyright|licen[cs]e|SPDX|all rights reserved|generated by|do not edit|eslint|prettier|biome|@ts-|istanbul|webpack|pragma|shellcheck|coding[:=]|^[\W\d]*$|[;{}]\s*$|^\s*(import|export|const|return)\b/i;
const worded = (text: string) => text.length >= 12 && /\p{L}{2,}\s+\p{L}{2,}/u.test(text) && !NOT_WORDS.test(text.slice(0, 400));
/** Sentences that tell the next person what to do or not to do: how they begin says so. */
const WARNS = /^(never (?!\w*[^s\W]s\b)|do not|don['’]t|only (call|use|run|change|add)|always|keep (this|these|it|them|in sync|stable)|bump|must|careful|be careful|beware|warning|caution|important|make sure|remember to|add new|order matters)\b/i;

/** Files that mostly pass on what other files define. */
const PASSES_ON = /(^|\/)(index|__init__|mod)\.[^/]+$/;
/** In these languages a file has to import what it uses from its neighbours; in others the folder is enough. */
const MUST_IMPORT = /\.([cm]?[jt]sx?|vue|svelte|py)$/;
const dirOf = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');

/** What files really use from each other: two files can share a name by coincidence, so the one must import the other. */
export function realUsers(list: Used[], imports: [string, string][]): Used[] {
  const direct = new Map<string, Set<string>>();
  for (const [f, t] of imports) direct.set(f, (direct.get(f) ?? new Set()).add(t));
  const reach = new Map<string, Set<string>>();
  const reached = (f: string) => {
    let all = reach.get(f);
    if (!all) {
      all = new Set(direct.get(f));
      for (const t of all) if (PASSES_ON.test(t)) for (const next of direct.get(t) ?? []) all.add(next);
      reach.set(f, all);
    }
    return all;
  };
  return list
    .filter((u) => !isTestPath(u.file))
    .map((u) => ({ ...u, users: u.users.filter((f) => !isTestPath(f) && (reached(f).has(u.file) || (dirOf(f) === dirOf(u.file) && !MUST_IMPORT.test(f)))) }))
    .filter((u) => u.users.length > 0);
}

let usage: { key: string; list: Used[] } | null = null;
function usageOf(store: Pick<IndexStore, 'users' | 'imports'>, projectId: string, version: number): Used[] {
  const key = `${projectId}:${version}`;
  if (usage?.key !== key) usage = { key, list: realUsers(store.users(projectId), store.imports(projectId)) };
  return usage.list;
}

function warnings(root: string, files: string[], used: Used[]): Careful[] {
  const weight = new Map<string, number>();
  for (const u of used) weight.set(u.file, Math.max(weight.get(u.file) ?? 0, u.users.length));
  const found: { text: string; file: string; from: number; to: number; weight: number; name: string | null }[] = [];
  const ranked = files.filter((f) => !isTestPath(f) && !/\.(md|mdx|markdown|rst|txt|json|lock|svg|html?)$/i.test(f)).sort((a, b) => (weight.get(b) ?? 0) - (weight.get(a) ?? 0)).slice(0, MOST_FILES);
  for (const file of ranked) {
    const r = open(root, file);
    if (!r || !/never|don|only|always|keep|bump|must|careful|beware|warning|caution|important|sure|remember|add new|order/i.test(r.text)) continue;
    for (const c of (r.comments ??= commentsIn(file, r.text))) {
      if (!worded(c.text)) continue;
      const text = sentences(c.text).find((s) => WARNS.test(s) && s.length >= 24 && s.length <= 240 && !s.endsWith('?'));
      if (!text) continue;
      const about = used.filter((u) => u.file === file && u.from <= c.to + 1 && u.to >= c.from).sort((a, b) => a.to - a.from - (b.to - b.from))[0];
      found.push({ text, file, from: c.from, to: about && about.from === c.from ? about.to : c.to, weight: (about?.users.length ?? 0) * 3 + (weight.get(file) ?? 0), name: about?.name ?? null });
    }
  }
  const seen = new Set<string>();
  return found
    .sort((a, b) => b.weight - a.weight || (a.file < b.file ? -1 : 1) || a.from - b.from)
    .filter((f) => !seen.has(f.file) && !seen.has(f.text) && seen.add(f.file).add(f.text))
    .slice(0, 3)
    .map((f) => ({ text: f.text, name: f.name, file: f.file, from: f.from, to: f.to }));
}

/** Its comment, when the definition has one: what it is, in its author's words. */
function says(root: string, u: Used): string | null {
  const r = open(root, u.file);
  const c = r && (r.comments ??= commentsIn(u.file, r.text)).find((x) => x.to >= u.from - 1 && x.from <= u.from + 1);
  return c && worded(c.text) ? (sentences(c.text)[0] ?? null) : null;
}

export function expertOn(store: Pick<IndexStore, 'users' | 'imports'>, { projectId, root, version, files, snippet, count }: ExpertInput): { careful: Careful[]; pieces: Piece[]; usedIn: Record<string, number> } {
  const within = new Set(files);
  const used = usageOf(store, projectId, version).filter((u) => within.has(u.file) && (!snippet || (u.file === snippet.file && u.from >= snippet.from && u.to <= snippet.to)));
  const taking = (f: string, name: string) => {
    if (!MUST_IMPORT.test(f)) return true;
    const r = open(root, f);
    return Boolean(r && takes(r.text, (r.imported ??= importedIn(r.text)), name));
  };
  const outside = (u: Used) => u.users.filter((f) => !within.has(f)).length;
  const rank = (a: Used, b: Used) => outside(b) * 4 + b.users.length - (outside(a) * 4 + a.users.length) || a.from - b.from;
  const seen = new Set<string>();
  const pieces = snippet ? [] : [...used]
    .sort(rank)
    // The links are by name. For the few that will be shown, look whether the files really take that name.
    .slice(0, 24)
    .map((u) => {
      const checked = u.users.slice(0, CHECKED).filter((f) => taking(f, u.name));
      return { ...u, users: checked, more: u.users.length > CHECKED };
    })
    .filter((u) => u.users.length > 0)
    .sort(rank)
    // A type and a value of the same name are one thing to whoever uses them.
    .filter((u) => !seen.has(`${u.file} ${u.name}`) && seen.add(`${u.file} ${u.name}`))
    .slice(0, 4)
    .map((u): Piece => ({ id: `${u.file}#${u.id}`, name: u.name, file: u.file, from: u.from, to: u.to, users: u.users.length, more: u.more, says: says(root, u) }));
  // How many other files import each snippet of a file's level and seem to use it.
  const asked = new Set(count);
  const usedIn: Record<string, number> = {};
  for (const u of usageOf(store, projectId, version)) if (asked.has(u.id)) usedIn[u.id] = u.users.length;
  return { careful: warnings(root, files, snippet ? [] : used), pieces, usedIn };
}
