import { z } from 'zod';

/**
 * Branches of a project's own checkout: see them, fetch, fast-forward pull and
 * switch. Never merges or rebases on its own and never switches over
 * uncommitted changes.
 */

export const RepoBranches = z.object({
  isGit: z.boolean(),
  /**
   * False for untrusted local folders: their git configuration could run
   * programs, so CIC runs no git there until the project is trusted.
   */
  canRun: z.boolean(),
  /** Checked-out branch; null when detached (or not a repository). */
  current: z.string().nullable(),
  /** Short commit id of HEAD (null in an empty repository). */
  head: z.string().nullable(),
  /** Changed tracked files: switching is refused while this is not 0. */
  dirty: z.number(),
  upstream: z.string().nullable(),
  ahead: z.number(),
  behind: z.number(),
  local: z.array(z.object({ name: z.string(), upstream: z.string().nullable() })),
  /** Remote branches without a local branch of the same name. */
  remote: z.array(z.object({ name: z.string(), remote: z.string(), branch: z.string() })),
});
export type RepoBranches = z.infer<typeof RepoBranches>;

const ProjectRef = z.object({ projectId: z.string().min(1) });
/** Same rule as clone: no leading dash, no "..", a safe character set. */
const BranchName = z.string().regex(/^(?!-)(?!.*\.\.)(?!.*\/$)[A-Za-z0-9._/-]{1,200}$/, 'Invalid branch name');

export const RepoMethods = {
  'repo.branches': { params: ProjectRef.strict(), result: RepoBranches },
  /** Fetch from the remotes (uses your git credentials, like clone). */
  'repo.fetch': { params: ProjectRef.strict(), result: RepoBranches },
  /** Switch to a local branch, or a remote one ("origin/x" makes a local "x" tracking it). */
  'repo.switch': { params: ProjectRef.extend({ branch: BranchName }).strict(), result: RepoBranches },
  /** Fast-forward the current branch to its upstream; refuses if they diverged. */
  'repo.pull': {
    params: ProjectRef.strict(),
    result: z.object({ branches: RepoBranches, from: z.string().nullable(), to: z.string().nullable() }),
  },
} as const;
