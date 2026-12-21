import { z } from 'zod';
import { PartId, PartKind } from './parts.js';

/**
 * A subtree is one process: an agent (its root pane) wakes only the panes a goal needs, gives each a focused letter, and
 * gets one merged result back. A member can open a subtree of its own under it (depth at most `MAX_SUBTREE_DEPTH`);
 * its result goes to that member, which reports up to its own subtree. Every message inside a subtree is a `Flow`.
 */
export const MAX_SUBTREE_DEPTH = 3;

/**
 * gathering: members are being woken and given their letters. working: all have them. reporting: all answered, the
 * merged result is on its way to the root. done: the root has it. failed: see `reason`. cancelled: a person stopped it.
 */
export const SubtreeState = z.enum(['gathering', 'working', 'reporting', 'done', 'failed', 'cancelled']);
export type SubtreeState = z.infer<typeof SubtreeState>;

/**
 * waiting: not woken yet (too many agents awake, or starting). asked: not chosen, but asked one question with cic_ask.
 * working: it has its letter. answered: it reported (or answered the question). left-out: considered and not chosen.
 */
export const MemberState = z.enum(['waiting', 'asked', 'working', 'answered', 'left-out']);
export type MemberState = z.infer<typeof MemberState>;

export const Member = z.object({
  part: PartId,
  /** The pane that works on it; null until it is woken, and for left-out parts. */
  paneId: z.string().nullable(),
  /** What it was asked to do or find out. Empty for left-out parts. */
  ask: z.string(),
  /** One line: why this pane matters to the goal (or, left out, why it was considered). */
  why: z.string(),
  state: MemberState,
});
export type Member = z.infer<typeof Member>;

export const Subtree = z.object({
  id: z.string(),
  projectId: z.string(),
  /** Short human number, e.g. 3 for "S-3". */
  number: z.number(),
  goal: z.string(),
  /** The pane that opened it and gets the merged result. */
  rootPane: z.string(),
  rootPart: PartId,
  /** The subtree whose member opened this one, or null. */
  parent: z.string().nullable(),
  /** 1 for a subtree opened from a pane, 2 for one opened by a member of that, at most MAX_SUBTREE_DEPTH. */
  depth: z.number(),
  state: SubtreeState,
  members: z.array(Member),
  /** The pane of the agent that opened it, or "user:<id>". */
  createdBy: z.string(),
  createdAt: z.number(),
  updatedAt: z.number(),
  /** Why it failed or was cancelled, in words; null otherwise. */
  reason: z.string().nullable(),
  /** The merged result the root got (members' reports, quoted). Null until it is reporting. */
  result: z.string().nullable(),
});
export type Subtree = z.infer<typeof Subtree>;

/** 'outside': information brought in from outside the project (a web page, docs). */
export const OUTSIDE = 'outside';

/**
 * ask: one pane asks another (the root giving a member its letter, or cic_ask). answer: the reply to a cic_ask.
 * context: what one member said, passed on to a member whose part depends on it. result: a member's report to the root.
 * fetch: information brought in from outside the project, at the moment it was needed (`source` says from where).
 */
export const FlowKind = z.enum(['ask', 'answer', 'context', 'result', 'fetch']);
export type FlowKind = z.infer<typeof FlowKind>;

export const Flow = z.object({
  id: z.string(),
  subtreeId: z.string(),
  from: PartId,
  /** A part, or 'outside' for a fetch. */
  to: z.union([PartId, z.literal(OUTSIDE)]),
  kind: FlowKind,
  /** One line. */
  summary: z.string(),
  /** Characters that passed. */
  size: z.number(),
  at: z.number(),
  /** For a fetch: where it came from (a URL, a document's name). Null otherwise. */
  source: z.string().nullable(),
});
export type Flow = z.infer<typeof Flow>;

/** A part that matters for a goal, with why, as `cic_relevant` ranks them. */
export const Relevant = z.object({
  part: PartId,
  kind: PartKind,
  label: z.string(),
  /** Higher matters more. Only for ordering. */
  score: z.number(),
  why: z.string(),
  /** Its agent now. */
  agent: z.enum(['asleep', 'idle', 'working']),
});
export type Relevant = z.infer<typeof Relevant>;

const Id = z.string().min(1).max(100);
const Goal = z.string().min(1).max(2000);

/** For people. Events: Topics.subtreeChanged (Subtree), Topics.subtreeFlow (Flow & { projectId }). */
export const SubtreeMethods = {
  /** The project's subtrees, open ones and the latest finished ones, oldest first. */
  'subtrees.list': { params: z.object({ projectId: Id }).strict(), result: z.array(Subtree) },
  /** One subtree with everything that passed in it, oldest first. */
  'subtrees.get': { params: z.object({ id: Id }).strict(), result: z.object({ subtree: Subtree, flows: z.array(Flow) }) },
  /** The parts that matter for a goal, ranked, with why (what cic_relevant tells agents), for people narrowing the map. */
  'subtrees.relevant': {
    params: z.object({ projectId: Id, goal: Goal, limit: z.number().int().min(1).max(30).optional() }).strict(),
    result: z.object({ goal: z.string(), parts: z.array(Relevant), notChosen: z.number() }),
  },
  /** Stop a subtree and the subtrees under it. Its members are told to stop. */
  'subtrees.cancel': { params: z.object({ id: Id, reason: z.string().max(2000).optional() }).strict(), result: Subtree },
} as const;

/** For agents (cic_relevant, cic_subtree, cic_ask, cic_fetch, cic_report). */
export const SubtreeAgentMethods = {
  'agent.relevant': {
    params: z.object({ goal: Goal, limit: z.number().int().min(1).max(30).optional() }).strict(),
    result: z.object({ goal: z.string(), parts: z.array(Relevant), notChosen: z.number() }),
  },
  'agent.subtree': {
    params: z.object({
      goal: Goal,
      members: z.array(z.object({ part: z.string().min(0).max(2000), ask: z.string().min(1).max(4000) }).strict()).min(1).max(12),
    }).strict(),
    result: Subtree,
  },
  'agent.ask': {
    params: z.object({ part: z.string().max(2000), question: z.string().min(1).max(4000) }).strict(),
    result: z.object({ subtree: z.number(), askId: z.string(), part: PartId }),
  },
  'agent.fetch': {
    params: z.object({ source: z.string().min(1).max(2000), why: z.string().min(1).max(400), size: z.number().int().min(0).max(100_000_000).optional() }).strict(),
    result: Flow,
  },
  'agent.report': {
    params: z.object({
      summary: z.string().min(1).max(8000),
      /** Answering a question from cic_ask: its id, as the question said. */
      askId: Id.optional(),
    }).strict(),
    result: z.object({ subtree: z.number(), merged: z.boolean() }),
  },
} as const;
