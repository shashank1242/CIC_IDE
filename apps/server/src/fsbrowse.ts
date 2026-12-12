import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { RpcError } from './errors.js';

export interface DirListing {
  path: string | null;
  parent: string | null;
  entries: { name: string; path: string; isGitRepo: boolean }[];
  home: string;
}

function roots(): DirListing['entries'] {
  if (process.platform !== 'win32') return [{ name: '/', path: '/', isGitRepo: false }];
  const out: DirListing['entries'] = [];
  for (let c = 65; c <= 90; c++) {
    const drive = `${String.fromCharCode(c)}:\\`;
    try {
      fs.accessSync(drive);
      out.push({ name: drive, path: drive, isGitRepo: false });
    } catch {
      // not mounted
    }
  }
  return out;
}

/** List sub-folders only (no files): enough to pick a project folder. */
export function listDir(input: string | null): DirListing {
  const home = os.homedir();
  if (input === null || input === '') return { path: null, parent: null, entries: roots(), home };
  if (!path.isAbsolute(input)) throw new RpcError('invalid_params', 'Path must be absolute');
  const dir = path.resolve(input);
  let dirents: fs.Dirent[];
  try {
    dirents = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    throw new RpcError('not_found', `Cannot open folder: ${dir}`);
  }
  const entries = dirents
    .filter((d) => d.isDirectory() && !d.name.startsWith('$') && d.name !== 'System Volume Information')
    .map((d) => {
      const p = path.join(dir, d.name);
      return { name: d.name, path: p, isGitRepo: fs.existsSync(path.join(p, '.git')) };
    })
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  const parentDir = path.dirname(dir);
  return { path: dir, parent: parentDir === dir ? null : parentDir, entries, home };
}

/** Files that terminal agents read as instructions; shown before trusting a repo. */
const INSTRUCTION_FILES = [
  'CLAUDE.md', 'CLAUDE.local.md', '.claude', 'AGENTS.md', 'GEMINI.md', '.gemini', '.cursorrules', '.cursor',
  '.windsurfrules', '.github/copilot-instructions.md', '.codex', '.opencode', 'opencode.json', '.mcp.json',
];

export function findInstructionFiles(root: string): string[] {
  return INSTRUCTION_FILES.filter((f) => fs.existsSync(path.join(root, f)));
}
