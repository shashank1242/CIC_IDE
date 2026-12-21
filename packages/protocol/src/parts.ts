import { z } from 'zod';
import { SnippetSummary } from './models.js';
import { FileChange, VerificationState } from './review.js';

/**
 * The project as a handful of parts, opened level by level: the Origin (everything), then folders,
 * files and snippets. Every part is a place an agent can work from. Ids are readable and stable:
 *
 *   ''                     the Origin
 *   'apps/server'          a folder
 *   'apps/server/a.ts'     a file
 *   'apps/server/a.ts#<snippet id>'
 *   'apps//files'          the loose files of a folder, kept together when there are many
 *   'apps//more/11'        what didn't fit on a level, from the 11th on
 */
export const ORIGIN = '';

export const PartKind = z.enum(['origin', 'folder', 'file', 'group', 'snippet']);
export type PartKind = z.infer<typeof PartKind>;

export const PartId = z.string().max(2000);

export const Part = z.object({
  id: PartId,
  kind: PartKind,
  label: z.string(),
  /** Where it is, for people: the path, or the file a snippet is in. */
  path: z.string(),
  files: z.number(),
  snippets: z.number(),
  lines: z.number(),
  /** The snippet this part is (kind "snippet"). */
  snippet: SnippetSummary.nullable(),
  /** Names of what is inside, most important first. */
  inside: z.array(z.string()),
  /** The first lines of a snippet. */
  code: z.string().nullable(),
  /** Parts this one holds that its id doesn't show (groups, and methods of a class). */
  holds: z.array(z.string()),
});
export type Part = z.infer<typeof Part>;

export const PartLevel = z.object({
  /** Index version this was made from. */
  version: z.number(),
  part: Part,
  /** From the Origin down to this part's parent. */
  trail: z.array(z.object({ id: PartId, label: z.string(), kind: PartKind })),
  children: z.array(Part),
  /** How strongly the code of two children is linked: [from, to, weight]. */
  links: z.array(z.tuple([PartId, PartId, z.number()])),
});
export type PartLevel = z.infer<typeof PartLevel>;

/** What didn't fit on a level: whose it is, and from which one on. */
const PAGE = /^(.*\/\/(?:files|more))(?:\/(\d+))?$/;
/** Is `id` a later page of the list that the group `of` is a page of? */
function laterPage(of: string, id: string): boolean {
  const a = PAGE.exec(of);
  const b = a && PAGE.exec(id);
  return Boolean(a && b && a[1] === b[1] && Number(b[2] ?? 0) > Number(a[2] ?? 0));
}

/** Is `id` this part, or somewhere inside it? */
export function partHolds(part: Pick<Part, 'id' | 'kind' | 'holds'>, id: string): boolean {
  if (part.id === id || part.kind === 'origin') return true;
  const within = (root: string) => id === root || id.startsWith(`${root}/`) || id.startsWith(`${root}#`);
  if (part.kind !== 'group' && part.kind !== 'snippet' && within(part.id)) return true;
  return part.holds.some(within) || (part.kind === 'group' && laterPage(part.id, id));
}

/** The snippet id in a snippet part's id, or null. */
export const partSnippet = (id: string): string | null => /#([0-9a-f]{16})$/.exec(id)?.[1] ?? null;
/** The file a part is in (snippets) or is. */
export const partFile = (id: string): string => id.replace(/#[0-9a-f]{16}$/, '').replace(/\/\/.*$/, '');

/** One agent's knowledge (and usually some work) on its way from one part to another. */
export const Handoff = z.object({
  id: z.string(),
  projectId: z.string(),
  /** work: do this. context: just know this. result: what came of work handed over earlier. */
  kind: z.enum(['work', 'context', 'result']),
  /** null: from a person. */
  fromPart: PartId.nullable(),
  fromPane: z.string().nullable(),
  toPart: PartId,
  toPane: z.string().nullable(),
  title: z.string(),
  /** What the sender knows that the receiver needs. */
  context: z.string(),
  snippetIds: z.array(z.string()),
  taskId: z.string().nullable(),
  /** The task whose unmerged changes the receiver starts from. */
  buildsOn: z.string().nullable(),
  /** "user:<id>", or the pane of the agent that started it. */
  by: z.string(),
  /** writing: the sender is putting the context into words. queued: see reason. sending: the receiver is starting or busy on screen. */
  state: z.enum(['writing', 'queued', 'sending', 'delivered', 'cancelled', 'failed']),
  /** limit: too many agents awake. busy: the receiver is on another task. asleep: shown when it wakes. Otherwise what went wrong. */
  reason: z.string().nullable(),
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type Handoff = z.infer<typeof Handoff>;

/** What an agent's terminal shows right now, small enough to draw on a card. */
export const PaneScreen = z.object({
  paneId: z.string(),
  projectId: z.string(),
  /** asking: it needs an answer. working: it is printing. ready: waiting for you. */
  state: z.enum(['asking', 'working', 'ready', 'starting']),
  /**
   * It has a task to work on but isn't moving: it printed nothing and nobody typed to it for a while (quiet), or it
   * shows a usage or rate limit (limit). Since when. Its work clock is stopped meanwhile.
   */
  stalled: z.object({ since: z.number(), why: z.enum(['quiet', 'limit']) }).nullable().default(null),
  /** Lines from the bottom of the screen, as [text, colour] runs. */
  lines: z.array(z.array(z.tuple([z.string(), z.string().nullable()]))),
});
export type PaneScreen = z.infer<typeof PaneScreen>;

/** The code of a part as it looks from far away. */
export const CodePicture = z.object({
  /** Index version this was made from. */
  version: z.number(),
  files: z.array(z.object({
    path: z.string(),
    /** Which child of the part's level it is in (index into `children`), or -1. */
    child: z.number(),
    lines: z.number(),
    /** Three bytes a row, base64: indent, length, and how much other code uses it. A row can stand for several lines. */
    rows: z.string(),
  })),
});
export type CodePicture = z.infer<typeof CodePicture>;

/** Something a person committed. */
export const Commit = z.object({ id: z.string(), at: z.number(), by: z.string(), title: z.string() });
export type Commit = z.infer<typeof Commit>;

/** What a part is, in the project's own words, and when people last changed it. */
export const About = z.object({
  part: PartId,
  /** From its README, its package's description, or the comment it starts with. Null when the project doesn't say. */
  words: z.string().nullable(),
  /** The definition inside it that the words are about, when they are not about all of it. */
  of: z.string().nullable(),
  /** The file the words are in. */
  from: z.string().nullable(),
  /** Commits that touched it, newest first. Work that CIC merged is not repeated here: tasks tell of it. */
  commits: z.array(Commit),
});
export type About = z.infer<typeof About>;

/** A warning the code gives in a comment ("Never…", "Keep stable…"), quoted, and where it is. */
export const Careful = z.object({ text: z.string(), name: z.string().nullable(), file: z.string(), from: z.number(), to: z.number() });
export type Careful = z.infer<typeof Careful>;
/** A piece of the part that much of the project uses: how many files really take it. */
export const Piece = z.object({
  id: PartId, name: z.string(), file: z.string(), from: z.number(), to: z.number(), users: z.number(),
  /** There were more users than were checked one by one. */
  more: z.boolean(),
  /** The first sentence of its comment. */
  says: z.string().nullable(),
});
export type Piece = z.infer<typeof Piece>;

/** Another part, as seen from this one. */
export const Tie = z.object({ id: PartId, label: z.string() });
export type Tie = z.infer<typeof Tie>;
export const PartAbout = z.object({
  here: About,
  children: z.array(About),
  /** What its code leans on, and what leans on it, strongest first. */
  uses: z.array(Tie),
  usedBy: z.array(Tie),
  /** What its comments warn about, and what the rest of the project uses most of it (after idle-c). */
  careful: z.array(Careful),
  pieces: z.array(Piece),
  /** For the snippets on its level: how many other files use each (outermost ones only). */
  usedIn: z.record(z.string(), z.number()),
});
export type PartAbout = z.infer<typeof PartAbout>;

/** How far an agent's unmerged change has come, on exactly the code it is now. */
export const Proof = z.object({
  paneId: z.string(),
  state: VerificationState,
  files: z.array(z.object({
    file: z.string(),
    status: FileChange.shape.status,
    /** Changed lines in the agent's copy, as ranges with both ends included, counted from 0. Empty for a new file. */
    lines: z.array(z.tuple([z.number(), z.number()])),
  })),
});
export type Proof = z.infer<typeof Proof>;

const Id = z.string().min(1).max(100);
const SnippetIds = z.array(Id).max(500);

export const PartMethods = {
  /** One part and what is directly inside it. A part that is gone answers with its nearest parent. */
  'parts.level': { params: z.object({ projectId: Id, part: PartId }).strict(), result: PartLevel },
  /** What the code of a part looks like. */
  'parts.picture': { params: z.object({ projectId: Id, part: PartId }).strict(), result: CodePicture },
  /** What a part and the parts in it are for, what they are tied to, and their last commits. */
  'parts.about': { params: z.object({ projectId: Id, part: PartId }).strict(), result: PartAbout },
  /** Which snippets of a file each agent changed in its own copy, by their exact code (after idle-a): snippet id to panes. */
  'parts.edited': { params: z.object({ projectId: Id, file: PartId }).strict(), result: z.record(z.string(), z.array(z.string())) },
  /** The unmerged changes of a project's agents, and whether the checks passed on them. */
  'review.proofs': { params: z.object({ projectId: Id }).strict(), result: z.array(Proof) },
  /** Folders and files by name. */
  'parts.find': {
    params: z.object({ projectId: Id, query: z.string().max(200), limit: z.number().int().min(1).max(100).optional() }).strict(),
    result: z.array(z.object({ id: PartId, kind: PartKind, label: z.string(), snippets: z.number() })),
  },
  /** The part of a snippet, or null when it is gone. */
  'parts.locate': { params: z.object({ projectId: Id, snippetId: Id }).strict(), result: z.object({ part: PartId.nullable() }) },
  /** Start the project's agent in a part, or continue where the part's last agent stopped. */
  'parts.wake': {
    params: z.object({ projectId: Id, part: PartId, cols: z.number().int().min(20).max(500).optional(), rows: z.number().int().min(5).max(200).optional() }).strict(),
    result: z.object({ paneId: z.string() }),
  },
  /** Which agent every part uses, and how many may be awake at once. */
  'projects.setAgents': {
    params: z.object({ id: Id, agent: z.string().min(1).max(40).optional(), maxAwake: z.number().int().min(1).max(20).optional() }).strict(),
    result: z.object({ ok: z.boolean() }),
  },
  'panes.screens': { params: z.object({ projectId: Id }).strict(), result: z.array(PaneScreen) },
  'handoffs.list': { params: z.object({ projectId: Id }).strict(), result: z.array(Handoff) },
  'handoffs.send': {
    params: z.object({
      projectId: Id,
      /** null: you are the one telling it. */
      fromPart: PartId.nullable(),
      toPart: PartId,
      /** What to do. Empty: only share what the sender knows. */
      work: z.string().max(200),
      note: z.string().max(20_000),
      snippetIds: SnippetIds.optional(),
      /** Ask the sending agent to add what it knows, before anything is sent. */
      ask: z.boolean().optional(),
      /** Hand over this task from the board instead of making a new one. */
      taskId: Id.optional(),
    }).strict(),
    result: Handoff,
  },
  /** Stop waiting (for the sender's words, a free place, or the receiver's current task) and send it. */
  'handoffs.now': { params: z.object({ id: Id }).strict(), result: Handoff },
  'handoffs.cancel': { params: z.object({ id: Id }).strict(), result: Handoff },
} as const;

/** For agents. */
export const PartAgentMethods = {
  'agent.parts': {
    params: z.object({ part: PartId.optional() }).strict(),
    result: z.object({
      part: z.string(),
      yours: z.string(),
      /** What the part asked about is for, what is open there and what was done lately, in words. */
      standing: z.string(),
      parts: z.array(z.object({ id: PartId, kind: PartKind, label: z.string(), about: z.string().nullable(), files: z.number(), snippets: z.number(), inside: z.array(z.string()), agent: z.enum(['asleep', 'idle', 'working']) })),
    }),
  },
  'agent.handoff': {
    params: z.object({
      to: PartId,
      title: z.string().min(1).max(200).optional(),
      context: z.string().min(1).max(20_000),
      /** false: only share this, don't ask for work. */
      work: z.boolean().optional(),
      snippetIds: SnippetIds.optional(),
      /** A task ("T-5") whose changes the work needs although they aren't merged yet. */
      startFrom: Id.optional(),
      /** Answering CIC's request to write down the context of a handoff a person started. */
      handoffId: Id.optional(),
    }).strict(),
    result: Handoff,
  },
  /** Bring another task's changes, as they are now, into the agent's own copy. */
  'agent.build_on': {
    params: z.object({ task: Id }).strict(),
    /** clash: files where both changed the same lines, which now hold conflict markers. */
    result: z.object({ number: z.number(), title: z.string(), merged: z.boolean(), clash: z.array(z.string()) }),
  },
} as const;
