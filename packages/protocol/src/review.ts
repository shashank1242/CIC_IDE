import { z } from 'zod';

const Id = z.string().min(1).max(100);

export const CheckSpec = z.object({
  name: z.string().min(1).max(40),
  command: z.string().min(1).max(2000),
});
export type CheckSpec = z.infer<typeof CheckSpec>;

export const ChecksConfig = z.object({
  /** Where the commands came from. */
  source: z.enum(['repo', 'project', 'detected', 'none']),
  checks: z.array(CheckSpec),
  /** Command that prepares a new worktree (e.g. `npm ci`), or null for none. */
  setup: z.string().nullable(),
  timeoutSec: z.number(),
  /** Run checks automatically when an agent completes a task. */
  autoRun: z.boolean(),
  /** Agent CLI that verifies completed tasks automatically, or null for manual only. */
  autoVerifier: z.string().nullable(),
  /** A passing verifier or reviewer report opens the ship gate. When false, only a person's approval does. */
  verifierApproves: z.boolean(),
});
export type ChecksConfig = z.infer<typeof ChecksConfig>;

export const CodeLocation = z.object({ file: z.string(), line: z.number(), snippetId: z.string().nullable() });
export type CodeLocation = z.infer<typeof CodeLocation>;

export const CheckResult = z.object({
  name: z.string(),
  command: z.string(),
  exitCode: z.number().nullable(),
  timedOut: z.boolean(),
  durationMs: z.number(),
  /** Tail of combined stdout/stderr. */
  output: z.string(),
  locations: z.array(CodeLocation),
});
export type CheckResult = z.infer<typeof CheckResult>;

export const CheckRun = z.object({
  id: z.string(),
  projectId: z.string(),
  paneId: z.string().nullable(),
  taskId: z.string().nullable(),
  /** Content signature (shadow tree id) of the code the checks ran against; null when the result vouches for no particular code. */
  signature: z.string().nullable(),
  /** Why this result needs explaining (e.g. the code changed during the run). */
  note: z.string().nullable(),
  status: z.enum(['running', 'passed', 'failed', 'error']),
  startedAt: z.number(),
  finishedAt: z.number().nullable(),
  results: z.array(CheckResult),
});
export type CheckRun = z.infer<typeof CheckRun>;

export const Severity = z.enum(['blocker', 'major', 'minor', 'info']);
export type Severity = z.infer<typeof Severity>;

export const Finding = z.object({
  severity: Severity,
  message: z.string(),
  snippetId: z.string().nullable(),
  file: z.string().nullable(),
  line: z.number().nullable(),
});
export type Finding = z.infer<typeof Finding>;

export const Report = z.object({
  id: z.string(),
  projectId: z.string(),
  taskId: z.string().nullable(),
  /** The pane under review. */
  paneId: z.string().nullable(),
  /** Who wrote it: a verifier/reviewer pane id, or "checks". */
  author: z.string(),
  kind: z.enum(['verifier', 'reviewer', 'checks']),
  verdict: z.enum(['pass', 'needs_changes', 'fail']),
  summary: z.string(),
  findings: z.array(Finding),
  /** Signature of the code this verdict is about. */
  signature: z.string().nullable(),
  createdAt: z.number(),
});
export type Report = z.infer<typeof Report>;

export const Smell = z.object({
  rule: z.enum(['tests_with_code', 'deleted_assertions', 'skipped_tests', 'new_suppressions', 'lowered_thresholds', 'deleted_tests', 'checks_changed', 'sensitive_file', 'possible_secret', 'hidden_characters']),
  message: z.string(),
  file: z.string(),
  line: z.number().nullable(),
  snippetId: z.string().nullable(),
});
export type Smell = z.infer<typeof Smell>;

/** checks_altered: the checks passed, but this change also weakened the tests or changed how they run. */
export const VerificationState = z.enum(['verified', 'checks_altered', 'failed', 'checked_then_edited', 'never_checked', 'no_changes']);
export type VerificationState = z.infer<typeof VerificationState>;

export const Snapshot = z.object({
  id: z.string(),
  at: z.number(),
  message: z.string(),
  files: z.number(),
});
export type Snapshot = z.infer<typeof Snapshot>;

export const FileChange = z.object({
  file: z.string(),
  status: z.enum(['added', 'modified', 'deleted', 'renamed']),
  additions: z.number(),
  deletions: z.number(),
  snippetIds: z.array(z.string()),
  /** Review attention: read this carefully / read / skim. */
  attention: z.enum(['careful', 'read', 'skim']),
});
export type FileChange = z.infer<typeof FileChange>;

export const Review = z.object({
  paneId: z.string(),
  branch: z.string().nullable(),
  baseRef: z.string().nullable(),
  state: VerificationState,
  /** Signature of the code being shown; approvals are tied to it. */
  signature: z.string().nullable(),
  /** Line quoted from the check output that decided the state, if any. */
  evidence: z.string().nullable(),
  changes: z.array(FileChange),
  smells: z.array(Smell),
  lastRun: CheckRun.nullable(),
  reports: z.array(Report),
  snapshots: z.array(Snapshot),
});
export type Review = z.infer<typeof Review>;

export const FileVersions = z.object({ file: z.string(), before: z.string().nullable(), after: z.string().nullable() });
export type FileVersions = z.infer<typeof FileVersions>;

const FindingInput = z.object({
  severity: Severity,
  message: z.string().min(1).max(4000),
  snippetId: z.string().max(100).optional(),
  file: z.string().max(1000).optional(),
  line: z.number().int().min(1).optional(),
});

export const ReviewMethods = {
  'checks.config': { params: z.object({ projectId: Id }).strict(), result: ChecksConfig },
  'checks.setConfig': {
    params: z.object({
      projectId: Id,
      checks: z.array(CheckSpec).max(20),
      /** Command preparing new worktrees; null for none, left out to use the detected one. */
      setup: z.string().max(2000).nullable().optional(),
      timeoutSec: z.number().int().min(10).max(7200),
      autoRun: z.boolean(),
      autoVerifier: z.string().max(40).nullable(),
      /** Left out: stays as it is. */
      verifierApproves: z.boolean().optional(),
    }).strict(),
    result: ChecksConfig,
  },
  /** Run the project's checks in a pane's working directory (or the project folder). */
  'checks.run': { params: z.object({ projectId: Id, paneId: Id.nullable() }).strict(), result: CheckRun },
  'review.get': { params: z.object({ paneId: Id }).strict(), result: Review },
  /** Base and current text of one changed file, for the diff view. */
  'review.file': { params: z.object({ paneId: Id, file: z.string().min(1).max(1000) }).strict(), result: FileVersions },
  'reports.list': { params: z.object({ projectId: Id }).strict(), result: z.array(Report) },
  /** Start a verifier or reviewer agent for a task's pane. */
  'verify.start': {
    params: z.object({ taskId: Id, role: z.enum(['verifier', 'reviewer']), agent: Id }).strict(),
    result: z.object({ paneId: z.string() }),
  },
  'history.restore': {
    params: z.object({ paneId: Id, snapshotId: z.string().min(4).max(64), file: z.string().max(1000).nullable() }).strict(),
    result: z.object({ restored: z.number() }),
  },
} as const;

export const ReviewAgentMethods = {
  'agent.checks_run': { params: z.object({}).strict(), result: CheckRun },
  'agent.verification_status': {
    params: z.object({ paneId: Id.optional() }).strict(),
    result: z.object({ state: VerificationState, evidence: z.string().nullable(), smells: z.array(Smell) }),
  },
  /** The diff under review: the task's worker pane (or your own) against its base. */
  'agent.diff': {
    params: z.object({ taskId: Id.optional(), maxChars: z.number().int().min(1000).max(400_000).optional() }).strict(),
    result: z.object({ paneId: z.string(), branch: z.string().nullable(), diff: z.string(), truncated: z.boolean(), files: z.array(FileChange) }),
  },
  'agent.report_submit': {
    params: z.object({
      taskId: Id,
      verdict: z.enum(['pass', 'needs_changes', 'fail']),
      summary: z.string().min(1).max(8000),
      findings: z.array(FindingInput).max(200).optional(),
    }).strict(),
    result: Report,
  },
} as const;
