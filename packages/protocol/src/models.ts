import { z } from 'zod';

/** Where a project's code came from. */
export const ProjectSource = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('local') }),
  z.object({ kind: z.literal('git'), url: z.string() }),
]);
export type ProjectSource = z.infer<typeof ProjectSource>;

/**
 * A project known to the daemon. Projects start untrusted: nothing inside them
 * is ever executed (checks, agents, scripts) until the user trusts them.
 */
export const Project = z.object({
  id: z.string(),
  name: z.string(),
  root: z.string(),
  source: ProjectSource,
  trusted: z.boolean(),
  addedAt: z.number(),
  lastOpenedAt: z.number().nullable(),
  /** The agent every part of this project uses (null: the first one installed). */
  agent: z.string().nullable(),
  /** How many agents may be awake at once before handoffs wait. */
  maxAwake: z.number(),
});
export type Project = z.infer<typeof Project>;

export const SnippetKind = z.enum([
  'function', 'method', 'class', 'interface', 'type', 'enum', 'module',
  'impl', 'constant', 'macro', 'rule', 'section', 'block',
]);
export type SnippetKind = z.infer<typeof SnippetKind>;

export const EdgeKind = z.enum(['calls', 'references', 'imports', 'tests', 'contains']);
export type EdgeKind = z.infer<typeof EdgeKind>;

export const SnippetSummary = z.object({
  id: z.string(),
  kind: SnippetKind,
  name: z.string(),
  qualifiedName: z.string(),
  lang: z.string(),
  file: z.string(),
  startLine: z.number(),
  endLine: z.number(),
  parentId: z.string().nullable(),
});
export type SnippetSummary = z.infer<typeof SnippetSummary>;

export const SnippetLink = z.object({
  kind: EdgeKind,
  weight: z.number(),
  snippet: SnippetSummary,
});
export type SnippetLink = z.infer<typeof SnippetLink>;

export const SnippetDetail = SnippetSummary.extend({
  code: z.string(),
  outgoing: z.array(SnippetLink),
  incoming: z.array(SnippetLink),
});
export type SnippetDetail = z.infer<typeof SnippetDetail>;

export const IndexStats = z.object({
  files: z.number(),
  snippets: z.number(),
  edges: z.number(),
  /** reason -> file count (binary, too_large, unsupported, …) */
  skipped: z.record(z.string(), z.number()),
  languages: z.array(z.object({ lang: z.string(), files: z.number(), snippets: z.number() })),
  durationMs: z.number(),
  indexedAt: z.number(),
});
export type IndexStats = z.infer<typeof IndexStats>;

export const IndexStatus = z.object({
  projectId: z.string(),
  state: z.enum(['idle', 'indexing', 'ready', 'error']),
  phase: z.enum(['discover', 'parse', 'link']).nullable(),
  done: z.number(),
  total: z.number(),
  error: z.string().nullable(),
  stats: IndexStats.nullable(),
});
export type IndexStatus = z.infer<typeof IndexStatus>;

export const SystemInfo = z.object({
  version: z.string(),
  node: z.string(),
  platform: z.string(),
  pid: z.number(),
  startedAt: z.number(),
  cicHome: z.string(),
});
export type SystemInfo = z.infer<typeof SystemInfo>;
