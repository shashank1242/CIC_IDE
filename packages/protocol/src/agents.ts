import { z } from 'zod';
import { SnippetSummary } from './models.js';

/** A terminal agent CLI CIC knows how to start. */
export const AgentProfile = z.object({
  id: z.string(),
  label: z.string(),
  /** Resolved executable, or null when not installed. */
  command: z.string().nullable(),
  /** CIC tools (MCP) are wired into this agent automatically. */
  cicTools: z.boolean(),
  /** A stopped conversation can be continued (otherwise only started fresh). */
  resume: z.boolean(),
  note: z.string().nullable(),
});
export type AgentProfile = z.infer<typeof AgentProfile>;

export const PaneStatus = z.enum(['running', 'exited']);

export const Pane = z.object({
  id: z.string(),
  projectId: z.string(),
  agent: z.string(),
  title: z.string(),
  /** Where the agent works: a git worktree of its own, or the project folder itself. */
  cwd: z.string(),
  isolated: z.boolean(),
  branch: z.string().nullable(),
  baseRef: z.string().nullable(),
  /** The task whose changes, not merged yet, this copy started from (then `baseRef` is that work). That one ships first. */
  buildsOn: z.string().nullable(),
  color: z.string(),
  status: PaneStatus,
  exitCode: z.number().nullable(),
  createdAt: z.number(),
  /** When its agent last stopped. Null while it runs, or when CIC wasn't there to see it. */
  stoppedAt: z.number().nullable(),
  /** Latest intent the agent declared with cic_intent. */
  intent: z.string().nullable(),
  /** worker: does tasks; verifier/reviewer: checks another pane's work. */
  role: z.enum(['worker', 'verifier', 'reviewer']),
  /** For verifier/reviewer panes: the task under review. */
  reviewTaskId: z.string().nullable(),
  /** User who started it (null for panes from before multiplayer). */
  startedBy: z.string().nullable(),
  /** For verifier/reviewer panes: signature of the frozen copy of the work they look at. */
  reviewSignature: z.string().nullable(),
  /** The agent CLI's own conversation id, when CIC chose it (to resume it later). */
  sessionId: z.string().nullable(),
  /** How many times the agent was started in this pane. */
  launches: z.number(),
  /** The part of the project it works from ('' is the Origin). */
  part: z.string(),
  /** It was given something to do at least once, so there is a conversation to continue. */
  spoken: z.boolean(),
});
export type Pane = z.infer<typeof Pane>;

/**
 * Things the user should know about a pane that the terminal doesn't show:
 * its worktree being set up, and text CIC is holding back for the agent.
 */
export const PaneNotice = z.object({
  paneId: z.string(),
  projectId: z.string(),
  setup: z.object({ state: z.enum(['running', 'ok', 'failed']), command: z.string(), output: z.string() }).nullable(),
  delivery: z
    .object({
      /** Messages waiting to be given to the agent. */
      count: z.number(),
      /** starting: still loading. question: the agent is asking something on screen. typing: someone is typing. unsure: CIC can't tell if it is ready. */
      reason: z.enum(['starting', 'question', 'typing', 'unsure']),
    })
    .nullable(),
});
export type PaneNotice = z.infer<typeof PaneNotice>;

export const TaskStatus = z.enum(['queued', 'working', 'verifying', 'approved', 'shipped', 'cancelled']);
export type TaskStatus = z.infer<typeof TaskStatus>;

export const Task = z.object({
  id: z.string(),
  /** Short human number, e.g. 12 for "T-12". */
  number: z.number(),
  projectId: z.string(),
  title: z.string(),
  body: z.string(),
  snippetIds: z.array(z.string()),
  paneId: z.string().nullable(),
  status: TaskStatus,
  intent: z.string().nullable(),
  summary: z.string().nullable(),
  /** Pull request opened for this task, if any. */
  prUrl: z.string().nullable(),
  /** Name of the person who approved it (null until approved). */
  approvedBy: z.string().nullable(),
  /** Signature of the exact code that was approved; the approval covers nothing else. */
  approvedSignature: z.string().nullable(),
  /** How long agents have worked on it, not counting the time since `workingSince`. */
  workedMs: z.number(),
  /** Since when its clock runs; null while no agent is at it. */
  workingSince: z.number().nullable(),
  /** Why a person cancelled it, if they said. Null for any other status. */
  cancelReason: z.string().nullable(),
  createdBy: z.string(),
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type Task = z.infer<typeof Task>;

/** What a pane is touching right now (for the ownership glow). */
export const PaneActivity = z.object({
  paneId: z.string(),
  projectId: z.string(),
  /** Snippets whose lines changed in the pane's worktree. */
  touched: z.array(z.string()),
  /** Snippets the agent claimed with cic_claim. */
  claimed: z.array(z.string()),
  changedFiles: z.array(z.string()),
});
export type PaneActivity = z.infer<typeof PaneActivity>;

export const AgentMessage = z.object({
  id: z.string(),
  from: z.string(),
  to: z.string().nullable(),
  text: z.string(),
  createdAt: z.number(),
});
export type AgentMessage = z.infer<typeof AgentMessage>;

const Id = z.string().min(1).max(100);
const SnippetIds = z.array(Id).max(500);

/** Methods the browser uses to manage panes and tasks. */
export const PaneMethods = {
  'agents.profiles': { params: z.object({}).strict(), result: z.array(AgentProfile) },
  'panes.list': { params: z.object({ projectId: Id }).strict(), result: z.array(Pane) },
  'panes.create': {
    params: z.object({
      projectId: Id,
      agent: Id,
      title: z.string().max(80).optional(),
      /** The part of the project it works from (default: the Origin). */
      part: z.string().max(2000).optional(),
      /** Work in a separate git worktree (default when the project is a git repo). */
      isolate: z.boolean().optional(),
      cols: z.number().int().min(20).max(500).optional(),
      rows: z.number().int().min(5).max(200).optional(),
    }).strict(),
    result: Pane,
  },
  /** Scrollback so far, to draw a pane after (re)connecting. */
  /** `end` is the stream offset just after `buffer`; output events carry their `start` offset. */
  'panes.attach': { params: z.object({ paneId: Id }).strict(), result: z.object({ pane: Pane, buffer: z.string(), end: z.number(), cols: z.number(), rows: z.number() }) },
  /** This tab no longer shows the pane: its size stops counting, and its keyboard is let go. */
  'panes.detach': { params: z.object({ paneId: Id }).strict(), result: z.object({ ok: z.boolean() }) },
  'panes.input': { params: z.object({ paneId: Id, data: z.string().max(65536) }).strict(), result: z.object({ ok: z.boolean() }) },
  /** How much room this tab has for the pane. ok: false when someone else's window decides its size (see Topics.paneSize). */
  'panes.resize': {
    params: z.object({ paneId: Id, cols: z.number().int().min(20).max(500), rows: z.number().int().min(5).max(200) }).strict(),
    result: z.object({ ok: z.boolean() }),
  },
  /** Stop the agent. Its worktree and branch are kept until discarded. */
  'panes.close': { params: z.object({ paneId: Id }).strict(), result: z.object({ ok: z.boolean() }) },
  /** Start a stopped pane's agent again in the same folder: continue its conversation, or begin a new one (`fresh`). */
  'panes.resume': {
    params: z.object({
      paneId: Id,
      fresh: z.boolean().optional(),
      cols: z.number().int().min(20).max(500).optional(),
      rows: z.number().int().min(5).max(200).optional(),
    }).strict(),
    result: Pane,
  },
  /**
   * Remove a stopped pane, deleting its worktree and branch. Refused with `conflict` when
   * that would lose work that isn't merged, unless `force` is set.
   */
  'panes.discard': { params: z.object({ paneId: Id, force: z.boolean().optional() }).strict(), result: z.object({ ok: z.boolean() }) },
  'panes.notices': { params: z.object({ projectId: Id }).strict(), result: z.array(PaneNotice) },
  /** Type held-back text into the agent now, although CIC isn't sure it is ready. */
  'panes.deliverNow': { params: z.object({ paneId: Id }).strict(), result: z.object({ ok: z.boolean() }) },
  'panes.activity': { params: z.object({ projectId: Id }).strict(), result: z.array(PaneActivity) },
  'tasks.list': { params: z.object({ projectId: Id }).strict(), result: z.array(Task) },
  'tasks.create': {
    params: z.object({
      projectId: Id,
      title: z.string().min(1).max(200),
      body: z.string().max(20_000).optional(),
      snippetIds: SnippetIds.optional(),
      /** Hand it to this pane right away (pastes the task into the agent). */
      paneId: Id.optional(),
    }).strict(),
    result: Task,
  },
  'tasks.update': {
    params: z.object({
      id: Id,
      title: z.string().min(1).max(200).optional(),
      body: z.string().max(20_000).optional(),
      status: TaskStatus.optional(),
      /** When approving: the Review.signature you looked at. Refused if the code changed since. */
      signature: z.string().max(100).nullable().optional(),
      /** When cancelling (status 'cancelled' only): why. Kept with the task and told to its agent if it is running. */
      reason: z.string().max(2000).optional(),
    }).strict(),
    result: Task,
  },
  /** Give a task to a pane: the task text is pasted into the agent's terminal. */
  'tasks.assign': { params: z.object({ id: Id, paneId: Id }).strict(), result: Task },
  /** Wake the agent that stopped in the middle of a task (or that a reviewer wants changes from) and tell it where things stand. */
  'tasks.pickUp': { params: z.object({ id: Id }).strict(), result: z.object({ paneId: z.string() }) },
  'messages.list': { params: z.object({ projectId: Id }).strict(), result: z.array(AgentMessage) },
} as const;

/**
 * Methods available to agents (through the cic-mcp server). The project and
 * pane come from the agent's token, never from parameters.
 */
export const AgentMethods = {
  'agent.overview': {
    params: z.object({}).strict(),
    result: z.object({
      project: z.string(),
      workingDirectory: z.string(),
      isolated: z.boolean(),
      branch: z.string().nullable(),
      snippets: z.number(),
      links: z.number(),
      languages: z.array(z.object({ lang: z.string(), files: z.number(), snippets: z.number() })),
      /** Groups of code that belong together by their links. */
      clusters: z.array(z.object({ label: z.string(), area: z.string(), size: z.number() })),
      entryPoints: z.array(SnippetSummary),
      task: Task.nullable(),
      /** Dependency install in this worktree: running, ok, failed, or null when there is none. */
      setup: z.enum(['running', 'ok', 'failed']).nullable(),
      /** The part of the project this agent looks after ('' is everything). */
      part: z.string(),
      /** What that part is for, what is open there and what was done lately, in words. */
      standing: z.string(),
    }),
  },
  'agent.search': {
    params: z.object({ query: z.string().min(1).max(200), limit: z.number().int().min(1).max(100).optional() }).strict(),
    result: z.array(SnippetSummary),
  },
  'agent.snippet': {
    params: z.object({ id: Id }).strict(),
    result: z.object({ snippet: SnippetSummary, code: z.string(), uses: z.array(z.string()), usedBy: z.array(z.string()) }),
  },
  'agent.neighbors': {
    params: z.object({ id: Id }).strict(),
    result: z.object({
      uses: z.array(z.object({ kind: z.string(), snippet: SnippetSummary })),
      usedBy: z.array(z.object({ kind: z.string(), snippet: SnippetSummary })),
    }),
  },
  'agent.path': {
    params: z.object({ from: Id, to: Id }).strict(),
    result: z.object({ path: z.array(SnippetSummary).nullable() }),
  },
  'agent.impact': {
    params: z.object({ id: Id, depth: z.number().int().min(1).max(5).optional() }).strict(),
    result: z.object({ affected: z.array(SnippetSummary), tests: z.array(SnippetSummary) }),
  },
  'agent.intent': {
    params: z.object({ text: z.string().min(1).max(2000), snippetIds: SnippetIds.optional() }).strict(),
    result: z.object({ ok: z.boolean() }),
  },
  'agent.tasks': { params: z.object({}).strict(), result: z.array(Task) },
  'agent.task_create': {
    params: z.object({ title: z.string().min(1).max(200), body: z.string().max(20_000).optional(), snippetIds: SnippetIds.optional() }).strict(),
    result: Task,
  },
  'agent.task_update': {
    params: z.object({ id: Id, status: z.enum(['working', 'queued', 'cancelled']).optional(), note: z.string().max(4000).optional() }).strict(),
    result: Task,
  },
  'agent.task_complete': {
    params: z.object({ id: Id, summary: z.string().min(1).max(8000) }).strict(),
    result: Task,
  },
  'agent.claim': {
    params: z.object({ snippetIds: SnippetIds.min(1) }).strict(),
    result: z.object({ claimed: z.number(), contention: z.array(z.object({ snippetId: Id, paneId: Id, agent: z.string() })) }),
  },
  'agent.release': {
    params: z.object({ snippetIds: SnippetIds.nullable() }).strict(),
    result: z.object({ released: z.number() }),
  },
  'agent.message': {
    params: z.object({ to: Id.nullable(), text: z.string().min(1).max(8000) }).strict(),
    result: AgentMessage,
  },
  'agent.messages': { params: z.object({}).strict(), result: z.array(AgentMessage) },
  'agent.agents': {
    params: z.object({}).strict(),
    result: z.array(z.object({ paneId: Id, agent: z.string(), title: z.string(), part: z.string(), status: z.string(), task: z.string().nullable(), intent: z.string().nullable() })),
  },
} as const;
