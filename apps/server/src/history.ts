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

  /** Git runs a project's own configuration, so an untrusted project has no history here. */
  async of(project: Project): Promise<PastCommit[]> {
    if (!project.trusted) return [];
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

/**
 * Only what isn't told elsewhere: no merges, and not the commits that CIC brought in from an agent's
 * branch. Those are finished work, which the tasks already tell of.
 */
export function byPeople(commits: PastCommit[], merged: { branch: string | null; baseRef: string | null }[]): PastCommit[] {
  const at = new Map(commits.map((c) => [c.id, c]));
  const told = new Set<string>();
  for (const c of commits) {
    const from = merged.find((m) => m.branch && c.parents.length === 2 && c.title === `Merge ${m.branch}`);
    for (let id = from && c.parents[1]; id && id !== from?.baseRef; id = at.get(id)?.parents[0]) told.add(id);
  }
  return commits.filter((c) => c.parents.length < 2 && !told.has(c.id));
}
