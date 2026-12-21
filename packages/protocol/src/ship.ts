import { z } from 'zod';
import { VerificationState } from './review.js';

const Id = z.string().min(1).max(100);
const Branch = z.string().min(1).max(200).regex(/^(?!-)(?!.*\.\.)[A-Za-z0-9._/-]+$/, 'invalid branch name');

export const GitProvider = z.object({
  kind: z.enum(['gh', 'api']),
  /** gh: CLI found and signed in. api: a token is stored in the OS keychain. */
  ready: z.boolean(),
  detail: z.string(),
});
export type GitProvider = z.infer<typeof GitProvider>;

export const ShipGate = z.object({
  checks: VerificationState,
  /** User approved the task, or a verifier/reviewer said pass (if the project lets that count). */
  approved: z.boolean(),
  approvedBy: z.string().nullable(),
  /** An approval that would count for this exact code is still missing: there is none, or only an agent's where a person's is needed. */
  needsApproval: z.boolean(),
  ok: z.boolean(),
  reasons: z.array(z.string()),
});
export type ShipGate = z.infer<typeof ShipGate>;

export const TogetherPart = z.object({
  taskId: z.string(),
  number: z.number(),
  title: z.string(),
  paneId: z.string(),
  /** The exact code a person approves; send it back with ship.approveTogether. */
  signature: z.string().nullable(),
  approvedBy: z.string().nullable(),
  uncommitted: z.number(),
});
export type TogetherPart = z.infer<typeof TogetherPart>;

export const Together = z.object({
  /** Oldest first: the order they are merged in. The last one is this pane's own task. */
  parts: z.array(TogetherPart),
  /** Ready to merge together; the checks still run on the combination first. */
  ok: z.boolean(),
  /** Some part still needs an approval that counts: one approval covers them all. */
  needsApproval: z.boolean(),
  reasons: z.array(z.string()),
});
export type Together = z.infer<typeof Together>;

export const ShipStatus = z.object({
  paneId: z.string(),
  taskId: z.string().nullable(),
  branch: z.string().nullable(),
  /** Suggested target branch (origin's default branch, else the main checkout's branch). */
  base: z.string().nullable(),
  remote: z.object({ url: z.string(), github: z.object({ owner: z.string(), repo: z.string() }).nullable() }).nullable(),
  uncommitted: z.number(),
  /** Commits on the branch that are not in base. */
  ahead: z.number(),
  pushed: z.boolean(),
  prUrl: z.string().nullable(),
  gate: ShipGate,
  provider: GitProvider,
  /** Default commit message built from the task and its verification. */
  message: z.string(),
  /**
   * This work builds on other tasks that are not shipped yet: they can ship together, oldest first. Checks run once on
   * all of them combined, so neither needs to pass on its own. Null when it builds on nothing unshipped.
   */
  together: Together.nullable(),
});
export type ShipStatus = z.infer<typeof ShipStatus>;

const Override = z.string().min(10).max(500).optional().describe('Reason for shipping past a failed gate (recorded in the commit/PR)');

export const ShipMethods = {
  'ship.status': { params: z.object({ paneId: Id }).strict(), result: ShipStatus },
  /** Panes whose finished work still needs approving, as the code is now. */
  'ship.waiting': { params: z.object({ projectId: Id }).strict(), result: z.array(z.string()) },
  'ship.commit': {
    params: z.object({ paneId: Id, message: z.string().min(1).max(20_000) }).strict(),
    result: z.object({ commit: z.string(), files: z.number() }),
  },
  'ship.push': { params: z.object({ paneId: Id, override: Override }).strict(), result: z.object({ branch: z.string(), output: z.string() }) },
  'ship.pr': {
    params: z.object({ paneId: Id, base: Branch, title: z.string().min(1).max(250), body: z.string().max(60_000), override: Override, draft: z.boolean().optional() }).strict(),
    result: z.object({ url: z.string() }),
  },
  /** Merge the pane's branch into base in the main checkout (no push). */
  'ship.merge': { params: z.object({ paneId: Id, base: Branch, override: Override }).strict(), result: z.object({ commit: z.string() }) },
  /** One person's approval for this work and every unshipped task it builds on, each as its code is now. */
  'ship.approveTogether': {
    params: z.object({ paneId: Id, signatures: z.array(z.string().nullable()).max(20) }).strict(),
    result: z.object({ approved: z.array(z.string()) }),
  },
  /** Merge this work and what it builds on into base, oldest first, after the checks pass on all of them combined. No override. */
  'ship.mergeTogether': { params: z.object({ paneId: Id, base: Branch }).strict(), result: z.object({ commit: z.string(), shipped: z.array(z.string()) }) },
  'git.provider': { params: z.object({}).strict(), result: GitProvider },
  'git.setProvider': { params: z.object({ kind: z.enum(['gh', 'api']) }).strict(), result: GitProvider },
  /** Store a GitHub token in the OS keychain (never returned or written to disk). */
  'git.setToken': { params: z.object({ token: z.string().min(20).max(400) }).strict(), result: GitProvider },
  'git.deleteToken': { params: z.object({}).strict(), result: GitProvider },
} as const;

/**
 * What an agent wrote about the state of its work when it finished, which goes stale: whether the checks passed, what
 * is committed, pushed, merged or approved. CIC says those things itself, as they are when the commit is made.
 */
const STALE = [
  /\b(checks?|tests?|ci|build|lint|typecheck|type check)\b[^.\n]{0,40}\b(red|green|pass(es|ed|ing)?|fail(s|ed|ing)?|broken|ok)\b/i,
  /\b(red|green|passing|failing|broken)\b[^.\n]{0,20}\b(checks?|tests?|ci|build)\b/i,
  /\b(not (yet )?committed|uncommitted|committed (as|in|to|on)|nothing (is )?committed|not (yet )?(pushed|merged|shipped)|(pushed|merged) (to|into|as))\b/i,
  /\b(ready (to|for) (ship|merge|review|commit)|(awaiting|needs|waiting for|pending) (a )?(review|approval|verification)|(verified|approved) by)\b/i,
  /^\W*(status|state|next steps?)\s*:/i,
];

/** The agent's summary, without what no longer holds by the time it is committed. */
export function agentWords(summary: string | null): string {
  const kept = (summary ?? '').split(/\r?\n/).filter((l) => !STALE.some((r) => r.test(l)));
  return kept.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}
