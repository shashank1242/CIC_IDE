import fs from 'node:fs';
import path from 'node:path';
import { detectLanguage, extractFile, type FileExtract } from '@cic/indexer';
import { classify } from './classify.js';
import { MAX_FILE_BYTES } from './discover.js';

export interface PrepareInput {
  root: string;
  /** Project-relative path, forward slashes. */
  rel: string;
  /** Content hash from the last pass, if any. */
  prevHash: string | null;
  force: boolean;
}

/** What one file means for the index; the caller applies it to the database. */
export type Prepared =
  | { op: 'gone' }
  /** Same content as before: only size/mtime moved. */
  | { op: 'touch' }
  | { op: 'skip'; reason: string; hash: string | null }
  | { op: 'index'; hash: string; extract: FileExtract; text: string };

/** Read, classify and extract one file. Pure apart from reading it, so it can run in a worker. */
export async function prepareFile({ root, rel, prevHash, force }: PrepareInput): Promise<Prepared> {
  let buf: Buffer;
  try {
    buf = await fs.promises.readFile(path.join(root, rel));
  } catch {
    return { op: 'gone' };
  }
  if (buf.length > MAX_FILE_BYTES) return { op: 'skip', reason: 'too_large', hash: null };
  const c = classify(rel, buf);
  if (!c.ok) return { op: 'skip', reason: c.reason, hash: null };
  if (!force && prevHash === c.hash) return { op: 'touch' };
  const spec = detectLanguage(rel, c.text.slice(0, 2048));
  if (!spec) return { op: 'skip', reason: 'unsupported', hash: c.hash };
  try {
    const extract = await extractFile(rel, c.text, spec);
    return extract ? { op: 'index', hash: c.hash, extract, text: c.text } : { op: 'skip', reason: 'unsupported', hash: c.hash };
  } catch {
    return { op: 'skip', reason: 'parse_error', hash: c.hash };
  }
}
