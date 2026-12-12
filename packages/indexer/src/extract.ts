import { extractWithFallback } from './extract-fallback.js';
import { extractWithTreeSitter } from './extract-ts.js';
import { detectLanguage, type LanguageSpec } from './languages.js';
import type { FileExtract } from './model.js';
import { hasGrammar } from './treesitter.js';

/**
 * Split one file into snippets. Returns null when the file isn't a language we
 * index. Never throws on bad input: a file the grammar can't handle falls back
 * to the line-based chunker.
 */
export async function extractFile(path: string, text: string, spec?: LanguageSpec | null): Promise<FileExtract | null> {
  const lang = spec ?? detectLanguage(path, text.slice(0, 2048));
  if (!lang) return null;
  if (hasGrammar(lang)) {
    try {
      const result = await extractWithTreeSitter(lang, path, text);
      if (result) return result;
    } catch {
      // Grammar or query failure: fall through to the chunker.
    }
  }
  return extractWithFallback(lang, path, text);
}
