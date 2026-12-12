import fs from 'node:fs';
import path from 'node:path';
import ignore, { type Ignore } from 'ignore';

/** Directories never worth indexing, even without a .gitignore saying so. */
export const ALWAYS_SKIP_DIRS = new Set([
  '.git', '.hg', '.svn', 'node_modules', 'bower_components', 'jspm_packages',
  '__pycache__', '.venv', 'venv', '.tox', '.nox', '.mypy_cache', '.pytest_cache', '.ruff_cache',
  '.gradle', '.idea', '.next', '.nuxt', '.svelte-kit', '.turbo', '.parcel-cache', '.cache',
  '.terraform', '.dart_tool', '.angular', '.expo', '.vercel', '.cic',
]);

export const MAX_FILE_BYTES = 1024 * 1024;

export interface DiscoveredFile {
  /** Relative to the project root, forward slashes. */
  path: string;
  size: number;
  mtimeMs: number;
}

export interface DiscoveryResult {
  files: DiscoveredFile[];
  /** Files ignored for a reason worth showing (too large). Ignored-by-rule files are not listed. */
  skipped: { path: string; reason: string }[];
}

interface IgnoreLayer {
  /** Directory of the .gitignore, relative to root ('' for root). */
  base: string;
  ig: Ignore;
}

function readIgnore(file: string): Ignore | null {
  try {
    return ignore().add(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * Answers "is this path ignored?" with git's rules: every .gitignore applies to
 * paths below its own directory, plus .git/info/exclude at the root.
 */
export class IgnoreMatcher {
  private readonly layers = new Map<string, IgnoreLayer | null>();

  constructor(private readonly root: string) {
    const rootLayer = ignore();
    for (const f of [path.join(root, '.git', 'info', 'exclude'), path.join(root, '.gitignore')]) {
      try {
        rootLayer.add(fs.readFileSync(f, 'utf8'));
      } catch {
        // missing is fine
      }
    }
    this.layers.set('', { base: '', ig: rootLayer });
  }

  private layer(dir: string): IgnoreLayer | null {
    if (!this.layers.has(dir)) {
      const ig = readIgnore(path.join(this.root, dir, '.gitignore'));
      this.layers.set(dir, ig ? { base: dir, ig } : null);
    }
    return this.layers.get(dir) ?? null;
  }

  /** Forget a cached .gitignore (after it changes on disk). */
  invalidate(dir: string): void {
    if (dir === '') {
      const fresh = new IgnoreMatcher(this.root);
      this.layers.set('', fresh.layers.get('')!);
    } else this.layers.delete(dir);
  }

  /** `rel` is relative to root with forward slashes; directories are tested with isDir. */
  ignores(rel: string, isDir: boolean): boolean {
    const parts = rel.split('/');
    const name = parts.at(-1)!;
    if (isDir && ALWAYS_SKIP_DIRS.has(name)) return true;
    if (parts.slice(0, -1).some((p) => ALWAYS_SKIP_DIRS.has(p))) return true;
    // Check every ancestor directory's rules, root first.
    for (let i = 0; i < parts.length; i++) {
      const dir = parts.slice(0, i).join('/');
      const layer = this.layer(dir);
      if (!layer) continue;
      const sub = parts.slice(i).join('/') + (isDir ? '/' : '');
      if (layer.ig.ignores(sub)) return true;
    }
    return false;
  }
}

/** Walk a project, honouring .gitignore files. Never follows symlinks (they could leave the project). */
export async function discoverFiles(root: string, matcher = new IgnoreMatcher(root)): Promise<DiscoveryResult> {
  const files: DiscoveredFile[] = [];
  const skipped: DiscoveryResult['skipped'] = [];
  const stack: string[] = [''];
  while (stack.length) {
    const dir = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(path.join(root, dir), { withFileTypes: true });
    } catch {
      continue; // unreadable directory
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of entries) {
      const rel = dir ? `${dir}/${e.name}` : e.name;
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) {
        if (!matcher.ignores(rel, true)) stack.push(rel);
        continue;
      }
      if (!e.isFile() || matcher.ignores(rel, false)) continue;
      let st: fs.Stats;
      try {
        st = await fs.promises.stat(path.join(root, rel));
      } catch {
        continue;
      }
      if (st.size > MAX_FILE_BYTES) {
        skipped.push({ path: rel, reason: 'too_large' });
        continue;
      }
      files.push({ path: rel, size: st.size, mtimeMs: st.mtimeMs });
    }
  }
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { files, skipped };
}
