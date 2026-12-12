import { z } from 'zod';

const Id = z.string().min(1).max(100);
export const SKILL_NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;
const SkillName = z.string().regex(SKILL_NAME, 'lowercase letters, digits and dashes (max 64)');

export const SkillScope = z.enum(['builtin', 'global', 'project']);
export type SkillScope = z.infer<typeof SkillScope>;

export const Skill = z.object({
  name: z.string(),
  description: z.string(),
  /** Markdown instructions after the frontmatter. */
  body: z.string(),
  scope: SkillScope,
  /** Other files in the skill folder (scripts, references), relative. */
  files: z.array(z.string()),
  /** A more specific scope defines the same name and wins. */
  overriddenBy: SkillScope.nullable(),
  enabled: z.boolean(),
  updatedAt: z.number(),
});
export type Skill = z.infer<typeof Skill>;

export const SkillVersion = z.object({ id: z.string(), at: z.number(), message: z.string() });
export type SkillVersion = z.infer<typeof SkillVersion>;

export const SkillMethods = {
  /** Every skill visible to a project (built-in, global, project), with enablement. */
  'skills.list': { params: z.object({ projectId: Id }).strict(), result: z.array(Skill) },
  'skills.save': {
    params: z.object({
      projectId: Id,
      scope: z.enum(['global', 'project']),
      name: SkillName,
      description: z.string().min(1).max(1024),
      body: z.string().max(200_000),
      /** When renaming: the previous name in the same scope. */
      previousName: SkillName.optional(),
    }).strict(),
    result: Skill,
  },
  'skills.delete': { params: z.object({ projectId: Id, scope: z.enum(['global', 'project']), name: SkillName }).strict(), result: z.object({ deleted: z.boolean() }) },
  'skills.setEnabled': { params: z.object({ projectId: Id, name: SkillName, enabled: z.boolean() }).strict(), result: z.object({ ok: z.boolean() }) },
  /** Versions of a global skill (the global library is a git repository). */
  'skills.history': { params: z.object({ name: SkillName }).strict(), result: z.array(SkillVersion) },
  'skills.restore': { params: z.object({ name: SkillName, versionId: z.string().regex(/^[0-9a-f]{7,64}$/) }).strict(), result: z.object({ ok: z.boolean() }) },
  /** Projects in which a skill is enabled. */
  'skills.usage': { params: z.object({ name: SkillName }).strict(), result: z.array(z.object({ projectId: z.string(), name: z.string() })) },
  /** Start a Claude pane with this skill loaded, to try it out. */
  'skills.test': { params: z.object({ projectId: Id, name: SkillName, agent: Id }).strict(), result: z.object({ paneId: z.string() }) },
} as const;

export const SkillAgentMethods = {
  'agent.skills': { params: z.object({}).strict(), result: z.array(z.object({ name: z.string(), description: z.string() })) },
  'agent.skill': { params: z.object({ name: SkillName }).strict(), result: z.object({ name: z.string(), description: z.string(), body: z.string() }) },
} as const;
