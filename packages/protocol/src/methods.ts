import { z } from 'zod';
import { AgentMethods, PaneMethods } from './agents.js';
import { ReviewAgentMethods, ReviewMethods } from './review.js';
import { SkillAgentMethods, SkillMethods } from './skills.js';
import { ShipMethods } from './ship.js';
import { TeamMethods, TeamOwnerMethods } from './team.js';
import { CoeditMethods } from './coedit.js';
import { RepoMethods } from './repo.js';
import { PartAgentMethods, PartMethods } from './parts.js';
import { NoteAgentMethods, NoteMethods } from './notes.js';
import { SubtreeAgentMethods, SubtreeMethods } from './subtrees.js';
import { IndexStatus, Project, SnippetDetail, SnippetKind, SnippetSummary, SystemInfo } from './models.js';

const ProjectRef = z.object({ projectId: z.string().min(1) });

/**
 * Every request the browser can make over the WebSocket, with its params and
 * result schema. The server validates params against these; the client uses
 * the inferred types. Add new methods here first.
 */
export const Methods = {
  'system.info': {
    params: z.object({}).strict(),
    result: SystemInfo,
  },
  'projects.list': {
    params: z.object({}).strict(),
    result: z.array(Project),
  },
  'projects.add': {
    params: z.object({ path: z.string().min(1) }).strict(),
    result: Project,
  },
  'projects.remove': {
    params: z.object({ id: z.string().min(1) }).strict(),
    result: z.object({ removed: z.boolean() }),
  },
  /** What removing a project would stop or take with it, for everyone: to ask before doing it. */
  'projects.removal': {
    params: z.object({ id: z.string().min(1) }).strict(),
    result: z.object({
      /** Agents awake in it now, by name. */
      awake: z.array(z.string()),
      /** Tasks not shipped or cancelled. */
      openTasks: z.number(),
      /** Other people in it now. */
      people: z.array(z.string()),
    }),
  },
  'projects.open': {
    params: z.object({ id: z.string().min(1) }).strict(),
    result: Project,
  },
  'projects.setTrusted': {
    params: z.object({ id: z.string().min(1), trusted: z.boolean() }).strict(),
    result: Project,
  },
  /** What trusting a project would expose: agent instruction files inside it. */
  'projects.trustInfo': {
    params: z.object({ id: z.string().min(1) }).strict(),
    result: z.object({ instructionFiles: z.array(z.string()), hasGit: z.boolean() }),
  },
  'repos.preview': {
    params: z.object({ url: z.string().min(1).max(2000) }).strict(),
    result: z.object({
      cloneUrl: z.string(),
      host: z.string(),
      name: z.string(),
      branch: z.string().nullable(),
      target: z.string(),
      exists: z.boolean(),
    }),
  },
  'repos.clone': {
    params: z.object({
      url: z.string().min(1).max(2000),
      branch: z.string().max(200).optional(),
      submodules: z.boolean().optional(),
    }).strict(),
    result: z.discriminatedUnion('status', [
      z.object({ status: z.literal('started'), jobId: z.string(), target: z.string() }),
      z.object({ status: z.literal('exists'), target: z.string(), projectId: z.string().nullable() }),
    ]),
  },
  'repos.cancel': {
    params: z.object({ jobId: z.string().min(1) }).strict(),
    result: z.object({ cancelled: z.boolean() }),
  },
  /** Server-side folder browser (the browser cannot hand us real paths). null path = roots. */
  'fs.listDir': {
    params: z.object({ path: z.string().max(4000).nullable() }).strict(),
    result: z.object({
      path: z.string().nullable(),
      parent: z.string().nullable(),
      entries: z.array(z.object({ name: z.string(), path: z.string(), isGitRepo: z.boolean() })),
      home: z.string(),
    }),
  },
  'index.status': {
    params: ProjectRef.strict(),
    result: IndexStatus,
  },
  'index.rebuild': {
    params: ProjectRef.extend({ full: z.boolean().optional() }).strict(),
    result: IndexStatus,
  },
  'snippets.search': {
    params: ProjectRef.extend({
      query: z.string().max(200).optional(),
      kind: SnippetKind.optional(),
      file: z.string().max(1000).optional(),
      limit: z.number().int().min(1).max(500).optional(),
      offset: z.number().int().min(0).optional(),
    }).strict(),
    result: z.object({ total: z.number(), items: z.array(SnippetSummary) }),
  },
  'snippets.get': {
    params: ProjectRef.extend({ id: z.string().min(1) }).strict(),
    result: SnippetDetail,
  },
  /** Names and places of snippets known by id. Ids no longer in the index are left out. */
  'snippets.summaries': {
    params: ProjectRef.extend({ ids: z.array(z.string().min(1)).max(500) }).strict(),
    result: z.array(SnippetSummary),
  },
  /** Replace a snippet's code in its file. `expected` is the code the editor started from. */
  'snippets.save': {
    params: ProjectRef.extend({ id: z.string().min(1), code: z.string().max(2_000_000), expected: z.string().max(2_000_000) }).strict(),
    result: SnippetDetail,
  },
  ...PaneMethods,
  ...AgentMethods,
  ...ReviewMethods,
  ...ReviewAgentMethods,
  ...SkillMethods,
  ...SkillAgentMethods,
  ...ShipMethods,
  ...TeamMethods,
  ...TeamOwnerMethods,
  ...CoeditMethods,
  ...RepoMethods,
  ...PartMethods,
  ...PartAgentMethods,
  ...NoteMethods,
  ...NoteAgentMethods,
  ...SubtreeMethods,
  ...SubtreeAgentMethods,
} as const;

export type MethodName = keyof typeof Methods;
export type MethodParams<M extends MethodName> = z.input<(typeof Methods)[M]['params']>;
export type MethodResult<M extends MethodName> = z.infer<(typeof Methods)[M]['result']>;

/** Methods an agent token may call; everything else needs the user's session. */
export function isAgentMethod(name: string): boolean {
  return name.startsWith('agent.');
}

export function isMethodName(name: string): name is MethodName {
  return Object.prototype.hasOwnProperty.call(Methods, name);
}
