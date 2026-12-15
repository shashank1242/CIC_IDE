import fs from 'node:fs';
import path from 'node:path';
import { clean, cut } from '@cic/protocol';
import type { IndexStore } from './indexing/store.js';

/**
 * What a part of the project is for, in the project's own words: its README, its package's description, or
 * the comment its code starts with. Nothing is made up, and where the project doesn't say, neither does CIC.
 * Runs in the background worker, because it reads the files.
 */
export interface AboutInput {
  dbFile: string;
  projectId: string;
  root: string;
  asks: Ask[];
}
export interface Ask {
  /** Folders: the indexed files directly in it. A file, or the file of a snippet: itself. */
  files: string[];
  /** '' for the project itself. */
  path: string;
  kind: 'folder' | 'file' | 'snippet';
  snippetId: string | null;
  /** READMEs of the folders around it, nearest first: they often list what is inside. */
  around: string[];
}
export interface Words {
  words: string;
  of: string | null;
  from: string;
}

/** Enough for the terminal in the middle; cards show the beginning. */
const MOST = 420;
const HEAD_BYTES = 32 * 1024;

/** The beginning of a file: what it is for is said there or nowhere. */
function head(root: string, rel: string): string {
  let fd: number | null = null;
  try {
    fd = fs.openSync(path.join(root, rel), 'r');
    const b = Buffer.alloc(HEAD_BYTES);
    return b.toString('utf8', 0, fs.readSync(fd, b, 0, HEAD_BYTES, 0)).replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  } catch {
    return ''; // gone or unreadable: the index catches up by itself
  } finally {
    if (fd !== null) fs.closeSync(fd);
  }
}

/** Markdown and doc-comment marks off, words untouched. */
export function plain(s: string): string {
  return clean(s)
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\](?:\([^)]*\)|\[[^\]]*\])/g, '$1')
    .replace(/\{@(?:link|linkcode|code)\s+([^}|]+)(?:\|[^}]*)?\}/g, '$1')
    .replace(/<[^>\s][^>]*>/g, '')
    .replace(/(\*\*|__)(?=\S)(.+?)\1/g, '$2')
    .replace(/(^|[\s(])[*_](?=\S)([^*_]+)[*_](?=[\s).,;:!?]|$)/g, '$1$2')
    .replace(/`+([^`]+)`+/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

const says = (s: string) => /\p{L}{2,}.*\s.*\p{L}{2,}/u.test(s);

/** What a markdown file says it is: the description at its very top, else its first paragraph of prose (no badges, lists, tables or code). */
export function firstParagraph(md: string): string | null {
  const given = /^---\n(?:(?!---\n).*\n)*?description:[ \t]*(["']?)([^\n>|].*?)\1[ \t]*\n/.exec(md)?.[2];
  if (given && says(given)) return plain(given);
  const text = md.replace(/^---\n[\s\S]*?\n---\n/, '').replace(/<!--[\s\S]*?-->/g, '').replace(/^(```|~~~)[\s\S]*?^\1.*$/gm, '');
  for (const block of text.split(/\n\s*\n/)) {
    const lines = block.split('\n').filter((l) => l.trim() && !/^\s*(#|=+\s*$|-+\s*$)/.test(l));
    // A title underlined with === or ---
    if (/^[^\n]+\n(=+|-+)\s*$/.test(block.trim()) || !lines.length) continue;
    if (/^\s*([-*+]\s|\d+[.)]\s|\||>|\[[^\]]+\]:|<\/?(table|ul|ol|details|div|img|p\s|h\d))/i.test(lines[0]!)) continue;
    const p = plain(lines.join(' '));
    if (says(p)) return p;
  }
  return null;
}

/** What a README says about a path in a list, a table or an overview of folders: "apps/server   the daemon". */
export function listedAs(md: string, rel: string): string | null {
  const name = rel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const line = new RegExp(`^[\\s>|│├└─*+-]*(?:\\./)?${name}/?(?:\\s*[|:–—#]|\\s+-\\s|\\s{2,})[\\s|:–—#-]*(.+?)[\\s|]*$`);
  for (const l of md.split('\n')) {
    if (!l.includes(rel)) continue;
    // Marks off, but not the spaces: columns are how such lists tell the name from its meaning.
    const m = line.exec(l.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/[`*]{1,2}(?=\S)|(?<=\S)[`*]{1,2}/g, ''));
    const what = m && plain(m[1]!);
    if (what && says(what)) return what;
  }
  return null;
}

const NOISE = /copyright|licen[sc]ed?\b|spdx|all rights reserved|^\s*(eslint|prettier|biome|ts-|@ts-|jshint|global |istanbul|vim:|-\*-|pylint|noqa|type:|pragma|region|endregion|<reference|cspell|!\/)/i;

/** The comment (or docstring) some code starts with, and where the code after it begins. */
export function openingComment(code: string): { words: string | null; end: number } {
  let at = 0;
  for (;;) {
    const rest = code.slice(at);
    const m =
      /^\s*(?:#![^\n]*\n\s*|<\?php\s+|@?['"]use \w+['"];?\s*)*(?:\/\*+!?([\s\S]*?)\*\/|<!--([\s\S]*?)-->|"""([\s\S]*?)"""|'''([\s\S]*?)'''|((?:[ \t]*\/\/[^\n]*(?:\n|$))+)|((?:[ \t]*#(?!!|\[|include|define|if|pragma|import)[^\n]*(?:\n|$))+)|((?:[ \t]*--(?!>)[^\n]*(?:\n|$))+))/.exec(rest);
    if (!m) return { words: null, end: at };
    at += m[0].length;
    const body = (m.slice(1).find((x) => x !== undefined) ?? '').split('\n').map((l) => l.replace(/^\s*(?:\*(?!\*)|\/\/[/!]?|#+|--+)?\s?/, '').trimEnd());
    const lines: string[] = [];
    for (const l of body) {
      if (/^\s*@(?!file(overview)?\b|description\b|summary\b)/.test(l)) break; // parameters, return values
      if (!l.trim() && lines.length) break;
      if (l.trim()) lines.push(l.replace(/^\s*@(file(overview)?|description|summary)\b:?\s*/, ''));
    }
    const words = plain(lines.join(' ')).replace(/^[-=*#~\s]+|[-=*#~\s]+$/g, '');
    if (says(words) && !NOISE.test(lines.join(' '))) return { words, end: at };
  }
}

/** Does this comment belong to the whole file? Not when it stands right on top of a definition. */
function fileComment(code: string): string | null {
  const { words, end } = openingComment(code);
  if (!words) return null;
  const next = code[end - 1] === '\n' ? code.slice(end) : code.slice(end).replace(/^[^\S\n]*\n/, '');
  return /^[^\S\n]*(\n|$)|^\s*(import|from|use|using|require|package|#include|const .* = require|["']use )\b/.test(next) ? words : null;
}

/** The comment of a definition: above it, or inside it where a language keeps it there. */
export function definitionComment(code: string): string | null {
  const { words } = openingComment(code);
  if (words) return words;
  const inside = /^[^\n]*(?:\n[^\n]*){0,6}?:\s*\n\s*(?:"""|''')/.exec(code);
  return inside ? openingComment(code.slice(inside[0].length - 3)).words : null;
}

const README = /^readme(\.(md|markdown|rst|txt))?$/i;
/** Files whose opening comment is, by their language's custom, about the folder they are in. */
const FRONT = /^(__init__\.py|mod\.rs|lib\.rs|doc\.go|package-info\.java)$/;
const base = (p: string) => p.slice(p.lastIndexOf('/') + 1);
export const isReadme = (p: string) => README.test(base(p));

function described(text: string, file: string): string | null {
  if (/\.json$/.test(file)) {
    try {
      const d = (JSON.parse(text) as { description?: unknown }).description;
      return typeof d === 'string' && says(d) ? plain(d) : null;
    } catch {
      return null;
    }
  }
  const m = /^\s*description\s*=\s*(["'])(.+?)\1\s*$/m.exec(text);
  return m && says(m[2]!) ? plain(m[2]!) : null;
}
const MANIFEST = /^(package\.json|composer\.json|Cargo\.toml|pyproject\.toml)$/;

export function wordsFor(ask: Ask, root: string, store: Pick<IndexStore, 'wholeFile'>, projectId: string): Words | null {
  const found = (words: string | null, from: string, of: string | null = null): Words | null => (words ? { words: cut(words, MOST), of, from } : null);
  if (ask.kind === 'folder') {
    const readme = ask.files.find(isReadme) ?? ask.files.find((f) => base(f) === 'SKILL.md');
    const own = readme && found(firstParagraph(head(root, readme)), readme);
    if (own) return own;
    for (const f of ask.files) if (MANIFEST.test(base(f))) {
      const d = found(described(head(root, f), base(f)), f);
      if (d) return d;
    }
    for (const r of ask.around) {
      const dir = r.includes('/') ? r.slice(0, r.lastIndexOf('/') + 1) : '';
      const d = found(listedAs(head(root, r), ask.path.slice(dir.length)), r);
      if (d) return d;
    }
    for (const f of ask.files) if (FRONT.test(base(f))) {
      const d = found(fileComment(head(root, f)), f);
      if (d) return d;
    }
    return null;
  }
  const file = ask.files[0]!;
  if (ask.kind === 'snippet') return found(definitionComment(store.wholeFile(projectId, file).find((s) => s.id === ask.snippetId)?.code ?? ''), file);
  const text = head(root, file);
  if (/\.(md|markdown)$/i.test(file)) return found(firstParagraph(text), file);
  const whole = MANIFEST.test(base(file)) ? described(text, base(file)) : /\.json$/i.test(file) ? null : fileComment(text);
  if (whole) return found(whole, file);
  if (/\.(json|ya?ml|toml|lock|txt|html?)$/i.test(file)) return null;
  // The file itself doesn't say. When one definition is most of what there is, its comment does.
  const top = store.wholeFile(projectId, file).filter((s) => s.parentId === null);
  const size = (s: (typeof top)[number]) => s.endLine - s.startLine + 1;
  const main = top.sort((a, b) => size(b) - size(a))[0];
  return main?.name && size(main) * 3 >= top.reduce((n, s) => n + size(s), 0) ? found(definitionComment(main.code), file, main.name) : null;
}

export const aboutAll = (store: Pick<IndexStore, 'wholeFile'>, { projectId, root, asks }: AboutInput): (Words | null)[] => asks.map((a) => wordsFor(a, root, store, projectId));

// ---------------------------------------------------------------- what a snippet really uses (after idle-c's rule)

/** What a file takes from others: names, and other files under a name of their own (`import * as x`). */
export interface Imported {
  names: Set<string>;
  spaces: string[];
}
export function importedIn(text: string): Imported {
  const names = new Set<string>();
  const add = (list: string) => list.match(/[\w$]+/g)?.forEach((n) => names.add(n));
  for (const m of text.matchAll(/\bimport\s+([^'"();]*?)\sfrom\s*['"]/g)) add(m[1]!);
  for (const m of text.matchAll(/\{([^{}]*)\}\s*=\s*(?:await\s+import|require)\s*\(/g)) add(m[1]!);
  for (const m of text.matchAll(/^\s*from\s+\S+\s+import\s+(\([^)]*\)|[^\n]*)/gm)) add(m[1]!);
  const spaces = [
    ...text.matchAll(/\*\s+as\s+([\w$]+)/g), ...text.matchAll(/\b(?:const|let|var)\s+([\w$]+)\s*=\s*(?:await\s+import|require)\s*\(/g),
    ...text.matchAll(/^\s*import\s+(?:[\w.]+\s+as\s+)?(\w+)\s*$/gm),
  ].map((m) => m[1]!);
  return { names, spaces };
}
const escape = (s: string) => s.replace(/[$.*+?^{}()|[\]\\]/g, '\\$&');
/** Does this text take the name from another file? `list.push()` is no use of a function called push. */
export const takes = (text: string, { names, spaces }: Imported, name: string) =>
  names.has(name) || spaces.some((s) => new RegExp(`(?<![\\w$.])${escape(s)}\\.${escape(name)}(?![\\w$])`).test(text));

/** Files that mostly pass on what other files define. */
const PASSES_ON = /(^|\/)(index|__init__|mod)\.[^/]+$/;
/** In these languages a file has to import what it uses from another file; elsewhere an import of the file is all there is to go by. */
const MUST_NAME = /\.([cm]?[jt]sx?|vue|svelte|py)$/;

export interface TiesInput {
  dbFile: string;
  projectId: string;
  root: string;
  snippetId: string;
}
type Tie = { id: string; label: string };

/**
 * What one snippet uses and what uses it, told as a fact: the index matches calls by name, so a link only
 * counts when the one file imports the other (directly or through an index file) and takes that very name.
 */
export function snippetTies(store: Pick<IndexStore, 'get' | 'importsOf'>, { projectId, root, snippetId }: TiesInput): { uses: Tie[]; usedBy: Tie[] } {
  const me = store.get(projectId, snippetId);
  if (!me) return { uses: [], usedBy: [] };
  const texts = new Map<string, { text: string; imported: Imported }>();
  const read = (file: string) => {
    let t = texts.get(file);
    if (!t) {
      let text = '';
      try {
        text = fs.readFileSync(path.join(root, file), 'utf8');
      } catch {
        // gone: nothing to go by
      }
      texts.set(file, (t = { text, imported: importedIn(text) }));
    }
    return t;
  };
  const reach = (file: string) => {
    const all = new Set(store.importsOf(projectId, file));
    for (const t of [...all]) if (PASSES_ON.test(t)) for (const next of store.importsOf(projectId, t)) all.add(next);
    return all;
  };
  const real = (user: string, owner: string, name: string) => {
    if (!name || !reach(user).has(owner)) return false;
    if (!MUST_NAME.test(user)) return true;
    const t = read(user);
    return takes(t.text, t.imported, name);
  };
  const ties = (links: typeof me.outgoing, out: boolean) => {
    const sum = new Map<string, { tie: Tie; n: number }>();
    for (const l of links) {
      const s = l.snippet;
      if (l.kind === 'contains' || l.kind === 'imports' || s.file === me.file) continue;
      if (!(out ? real(me.file, s.file, s.name) : real(s.file, me.file, me.name))) continue;
      const x = sum.get(s.id);
      if (x) x.n += l.weight;
      else sum.set(s.id, { tie: { id: `${s.file}#${s.id}`, label: s.name || base(s.file) }, n: l.weight });
    }
    return [...sum.values()].sort((a, b) => b.n - a.n).slice(0, 5).map((x) => x.tie);
  };
  return { uses: ties(me.outgoing, true), usedBy: ties(me.incoming, false) };
}
