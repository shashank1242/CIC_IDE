import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Language, Parser, Query } from 'web-tree-sitter';
import type { LanguageSpec } from './languages.js';

const GRAMMAR_DIR = fileURLToPath(new URL('../grammars/', import.meta.url));
const QUERY_DIR = fileURLToPath(new URL('../queries/', import.meta.url));

let initPromise: Promise<void> | null = null;

export function initTreeSitter(): Promise<void> {
  initPromise ??= Parser.init();
  return initPromise;
}

export interface LoadedLanguage {
  language: Language;
  parser: Parser;
  query: Query;
}

const cache = new Map<string, Promise<LoadedLanguage>>();

export function grammarPath(grammar: string): string {
  return `${GRAMMAR_DIR}${grammar}.wasm`;
}

export function hasGrammar(spec: LanguageSpec): boolean {
  return spec.grammar !== null && fs.existsSync(grammarPath(spec.grammar));
}

export function querySource(spec: LanguageSpec): string {
  return spec.queries.map((q) => fs.readFileSync(`${QUERY_DIR}${q}.scm`, 'utf8')).join('\n');
}

/** Load (once) the grammar, a parser and the compiled snippet query for a language. */
export function loadLanguage(spec: LanguageSpec): Promise<LoadedLanguage> {
  if (!spec.grammar) return Promise.reject(new Error(`${spec.id} has no grammar`));
  let p = cache.get(spec.id);
  if (!p) {
    p = (async () => {
      await initTreeSitter();
      const language = await Language.load(fs.readFileSync(grammarPath(spec.grammar!)));
      const parser = new Parser();
      parser.setLanguage(language);
      const query = new Query(language, querySource(spec));
      return { language, parser, query };
    })();
    // Don't cache failures forever (e.g. grammars fetched after startup).
    p.catch(() => cache.delete(spec.id));
    cache.set(spec.id, p);
  }
  return p;
}
