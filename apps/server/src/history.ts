import fs from 'node:fs';
import path from 'node:path';
import type { Commit, Project } from '@cic/protocol';
import { git } from './agents/git.js';

export interface PastCommit extends Commit {
  parents: string[];
  /** Files it changed, from the project's folder. None for a merge. */
  files: string[];
}

/** How far back commits are read: far enough for "what happened lately" in every part of a busy project. */
const BACK = 400;

/** What people committed, newest first. Read again only when the checkout moved. */
export class History {
  private readonly known = new Map<string, { head: string; commits: Promise<PastCommit[]> }>();

  /**
   * Git runs a project's own configuration, so an untrusted project has no history here. Nor has a folder
   * inside another repository: that history, and that configuration, belong to someone else's project.
   */
  async of(project: Project): Promise<PastCommit[]> {
    if (!project.trusted || !fs.existsSync(path.join(project.root, '.git'))) return [];
    const head = await git(project.root, ['rev-parse', '--verify', '-q', 'HEAD'], 10_000);
    if (head.code !== 0) return [];
    const k = this.known.get(project.id);
    if (k?.head === head.stdout) return k.commits;
    const commits = git(project.root, ['-c', 'core.quotepath=off', '-c', 'log.showSignature=false', 'log', `-n${BACK}`, '--relative', '--name-only', '--no-renames', '--no-ext-diff', '--format=%x1e%H%x1f%P%x1f%at%x1f%an%x1f%s'], 30_000).then((r) => (r.code === 0 ? parseLog(r.stdout) : []));
    this.known.set(project.id, { head: head.stdout, commits });
    return commits;
  }

  forget(projectId: string): void {
    this.known.delete(projectId);
  }
}

export function parseLog(out: string): PastCommit[] {
  return out.split('\x1e').slice(1).map((c) => {
    const [first = '', ...files] = c.split('\n');
    const [id = '', parents = '', at = '0', by = '', title = ''] = first.split('\x1f');
    return { id, parents: parents.split(' ').filter(Boolean), at: Number(at) * 1000, by, title, files: files.filter(Boolean) };
  });
}

/** The commits that CIC merged from an agent's branch, and which agent's. */
export function broughtIn<T extends { branch: string | null; baseRef: string | null }>(commits: PastCommit[], merged: T[]): Map<string, T> {
  const at = new Map(commits.map((c) => [c.id, c]));
  const out = new Map<string, T>();
  for (const c of commits) {
    const from = merged.find((m) => m.branch && c.parents.length === 2 && c.title === `Merge ${m.branch}`);
    for (let id = c.parents[1]; from && id && id !== from.baseRef; id = at.get(id)?.parents[0]) out.set(id, from);
  }
  return out;
}
