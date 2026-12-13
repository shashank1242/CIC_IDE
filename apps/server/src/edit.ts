import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Project, SnippetDetail } from '@cic/protocol';
import { RpcError } from './errors.js';
import type { IndexStore } from './indexing/store.js';
import type { IndexService } from './indexing/service.js';

/** Resolve a project-relative path, refusing anything that escapes the project. */
export function insideProject(root: string, rel: string): string {
  const abs = path.resolve(root, rel);
  const base = path.resolve(root) + path.sep;
  const escapes = () => new RpcError('forbidden', 'Path escapes the project');
  if (!abs.startsWith(base)) throw escapes();
  // A linked folder inside the project can still lead out of it: follow what exists of the path.
  let existing = abs;
  while (!fs.existsSync(existing) && existing.length > base.length) existing = path.dirname(existing);
  let real: string;
  let realRoot: string;
  try {
    real = fs.realpathSync.native(existing);
    realRoot = fs.realpathSync.native(root);
  } catch {
    return abs; // the project folder itself is missing: the caller reports that
  }
  if (real !== realRoot && !real.startsWith(realRoot + path.sep)) throw escapes();
  return abs;
}

/**
 * Splice new code into a snippet's place in its file. Refuses if the file no
 * longer contains the code the editor started from (someone else changed it).
 * Writes atomically (temp file + rename) and keeps the file's BOM and the rest
 * of its bytes untouched. Returns the project-relative path written.
 */
export function saveSnippet(store: IndexStore, project: Project, id: string, code: string, expected: string): { file: string; start: number } {
  const loc = store.location(project.id, id);
  if (!loc) throw new RpcError('not_found', 'That snippet no longer exists (the file changed). Reopen it.');
  const abs = insideProject(project.root, loc.file);
  let raw: string;
  try {
    raw = fs.readFileSync(abs, 'utf8');
  } catch {
    throw new RpcError('not_found', `Cannot read ${loc.file}`);
  }
  const bom = raw.charCodeAt(0) === 0xfeff ? '﻿' : '';
  const text = bom ? raw.slice(1) : raw;
  // The index offsets refer to the BOM-less text.
  if (text.slice(loc.start, loc.end) !== expected) {
    throw new RpcError('conflict', `${loc.file} changed since you opened this snippet. Reload it and reapply your edit.`);
  }
  // Keep the file's line-ending style for the inserted code.
  const crlf = text.includes('\r\n');
  const normalized = crlf ? code.replace(/\r?\n/g, '\r\n') : code.replace(/\r\n/g, '\n');
  const next = bom + text.slice(0, loc.start) + normalized + text.slice(loc.end);
  const tmp = path.join(path.dirname(abs), `.${path.basename(abs)}.cic-${crypto.randomBytes(4).toString('hex')}.tmp`);
  try {
    const mode = fs.statSync(abs).mode;
    fs.writeFileSync(tmp, next, { mode });
    fs.renameSync(tmp, abs);
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw new RpcError('internal', `Could not write ${loc.file}: ${err instanceof Error ? err.message : String(err)}`);
  }
  return { file: loc.file, start: loc.start };
}

/**
 * Save a snippet, re-index its file and return the snippet as it is now.
 * Renaming a definition changes its id: it is followed by position.
 */
export async function saveAndReindex(
  store: IndexStore,
  index: IndexService,
  project: Project,
  id: string,
  code: string,
  expected: string,
): Promise<SnippetDetail> {
  const { file, start } = saveSnippet(store, project, id, code, expected);
  await index.reindexFiles(project, [file]);
  const detail = store.get(project.id, id) ?? store.get(project.id, store.findAt(project.id, file, start) ?? '');
  if (!detail) throw new RpcError('not_found', 'Saved, but the snippet could not be found after re-indexing');
  return detail;
}
