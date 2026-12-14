import fs from 'node:fs';
import path from 'node:path';
import type { IndexStore } from './indexing/store.js';
import { MAX_FILE_BYTES } from './indexing/discover.js';

/**
 * The code of a part seen from far away: every line of every file as how far it is indented, how long it
 * is, and how much other code relies on it. Runs in the background worker, because it reads the files.
 */
export interface PictureInput {
  dbFile: string;
  projectId: string;
  root: string;
  /** The index version this is for: what is kept from earlier pictures depends on it. */
  version: number;
  paths: string[];
}
export interface DrawnFile {
  path: string;
  lines: number;
  /** Three bytes a row: indent, length, light. base64. */
  rows: string;
}

/** Rows in one picture, shared fairly between its files: enough for a large screen, small enough to send. */
const ROWS = 60_000;
const MOST_ROWS = 900;
const LEAST_ROWS = 12;
/** Past this many columns a line is off any picture. */
const WIDEST = 255;

/** Files read before, by path, until they change on disk. */
const read = new Map<string, { size: number; mtime: number; lines: Uint8Array }>();

/** [indent, length] of every line of a file, or null when it can't be read. */
function shape(file: string): Uint8Array | null {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(file);
  } catch {
    return null;
  }
  const before = read.get(file);
  if (before && before.size === stat.size && before.mtime === stat.mtimeMs) return before.lines;
  if (!stat.isFile() || stat.size > MAX_FILE_BYTES) return null;
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  const all = text.split('\n');
  const lines = new Uint8Array(all.length * 2);
  all.forEach((l, i) => {
    let indent = 0;
    let at = 0;
    for (; at < l.length; at++) {
      if (l[at] === '\t') indent += 4;
      else if (l[at] === ' ') indent++;
      else break;
    }
    lines[i * 2] = Math.min(WIDEST, indent);
    lines[i * 2 + 1] = Math.min(WIDEST, l.trimEnd().length - at < 0 ? 0 : l.trimEnd().length - at);
  });
  if (read.size > 20_000) read.clear();
  read.set(file, { size: stat.size, mtime: stat.mtimeMs, lines });
  return lines;
}

/** Where the code that others use is, per file: [first line, last line, how bright 0..1]. */
type Lights = Map<string, [number, number, number][]>;
let lights: { key: string; map: Lights } | null = null;

function lightsOf(store: Pick<IndexStore, 'usedSnippets'>, projectId: string, version: number): Lights {
  const key = `${projectId}:${version}`;
  if (lights?.key === key) return lights.map;
  const used = store.usedSnippets(projectId);
  // Bright means used a lot for this project, whatever its size. The few most used pieces don't set the scale.
  const counts = used.map((s) => s.used).sort((a, b) => a - b);
  const most = Math.max(6, counts[Math.floor(counts.length * 0.985)] ?? 0);
  const map: Lights = new Map();
  for (const s of used) {
    const bright = Math.min(1, Math.log2(1 + s.used) / Math.log2(1 + most));
    // A class or module as long as its file is not itself what others use: its parts are.
    const spread = s.endLine - s.startLine > 300 ? 0.35 : 1;
    const l = map.get(s.file);
    const entry: [number, number, number] = [s.startLine, s.endLine, bright * spread];
    if (l) l.push(entry);
    else map.set(s.file, [entry]);
  }
  lights = { key, map };
  return map;
}

export function drawFiles(store: Pick<IndexStore, 'usedSnippets'>, { projectId, root, version, paths }: PictureInput): DrawnFile[] {
  const shining = lightsOf(store, projectId, version);
  const share = Math.max(LEAST_ROWS, Math.min(MOST_ROWS, Math.floor(ROWS / Math.max(1, paths.length))));
  const out: DrawnFile[] = [];
  for (const rel of paths) {
    const lines = shape(path.join(root, rel));
    if (!lines) continue; // gone or unreadable: the index catches up by itself
    const n = lines.length / 2;
    const light = new Uint8Array(n);
    for (const [from, to, bright] of shining.get(rel) ?? []) {
      const v = Math.round(bright * 255);
      for (let i = Math.max(0, from); i <= to && i < n; i++) if (light[i]! < v) light[i] = v;
    }
    const count = Math.min(n, share);
    const rows = Buffer.alloc(count * 3);
    for (let r = 0; r < count; r++) {
      const from = Math.floor((r * n) / count);
      const to = Math.max(from + 1, Math.floor(((r + 1) * n) / count));
      // One row can stand for several lines: it looks like the longest of them, and shines like the brightest.
      let best = from;
      let shine = 0;
      for (let i = from; i < to; i++) {
        if (lines[i * 2 + 1]! > lines[best * 2 + 1]!) best = i;
        if (light[i]! > shine) shine = light[i]!;
      }
      rows[r * 3] = lines[best * 2]!;
      rows[r * 3 + 1] = lines[best * 2 + 1]!;
      rows[r * 3 + 2] = shine;
    }
    out.push({ path: rel, lines: n, rows: rows.toString('base64') });
  }
  return out;
}
