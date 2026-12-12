import { Topics, type Project } from '@cic/protocol';
import { RpcError } from '../errors.js';
import type { Hub } from '../hub.js';
import type { ProjectRegistry } from '../projects/registry.js';
import type { Handlers, Scope } from '../rpc.js';
import type { PaneManager } from '../agents/panes.js';
import { resolveProfile } from '../agents/profiles.js';
import type { SkillStore } from './store.js';

type SkillHandlers = Pick<Handlers, Extract<keyof Handlers, `skills.${string}`> | 'agent.skills' | 'agent.skill'>;

export function createSkillHandlers(deps: { projects: ProjectRegistry; skills: SkillStore; panes: PaneManager; hub: Hub }): SkillHandlers {
  const { projects, skills, panes, hub } = deps;
  const project = (id: string): Project => {
    const p = projects.get(id);
    if (!p) throw new RpcError('not_found', `Unknown project: ${id}`);
    return p;
  };
  const changed = (name: string) => {
    for (const p of projects.list()) panes.refreshSkills(p);
    hub.broadcast(Topics.skillsChanged, { name });
  };
  const agentProject = (scope: Scope) => {
    if (scope.kind !== 'agent') throw new RpcError('forbidden', 'Agent token required');
    return project(scope.projectId);
  };

  return {
    'skills.list': ({ projectId }) => {
      const p = project(projectId);
      return skills.list(p.id, p.root);
    },
    'skills.save': async ({ projectId, scope, name, description, body, previousName }) => {
      const p = project(projectId);
      await skills.save(scope, p.root, { name, description, body }, previousName);
      changed(name);
      const saved = skills.list(p.id, p.root).find((s) => s.name === name && s.scope === scope);
      if (!saved) throw new RpcError('internal', 'Saved, but the skill could not be read back');
      return saved;
    },
    'skills.delete': async ({ projectId, scope, name }) => {
      const p = project(projectId);
      const deleted = await skills.delete(scope, p.root, name);
      if (deleted) changed(name);
      return { deleted };
    },
    'skills.setEnabled': ({ projectId, name, enabled }) => {
      const p = project(projectId);
      skills.setEnabled(p.id, name, enabled);
      panes.refreshSkills(p);
      hub.broadcast(Topics.skillsChanged, { name });
      return { ok: true };
    },
    'skills.history': ({ name }) => skills.history(name),
    'skills.restore': async ({ name, versionId }) => {
      await skills.restore(name, versionId);
      changed(name);
      return { ok: true };
    },
    'skills.usage': ({ name }) =>
      projects
        .list()
        .filter((p) => skills.effective(p.id, p.root).some((s) => s.name === name))
        .map((p) => ({ projectId: p.id, name: p.name })),
    'skills.test': async ({ projectId, name, agent }) => {
      const p = project(projectId);
      if (agent !== 'claude' || !resolveProfile('claude')?.exe) {
        throw new RpcError('invalid_params', 'Skill testing loads the skill natively, which needs Claude Code.');
      }
      const skill = skills.resolve(p.id, p.root, name);
      if (!skill) throw new RpcError('not_found', `Unknown skill: ${name}`);
      const pane = await panes.create(p, { agent, title: `Skill test: ${name}`, extraSkills: [skill] });
      return { paneId: pane.id };
    },

    // Agents (claude, codex, ...) read skills on demand through cic-mcp.
    'agent.skills': (_p, scope) => {
      const p = agentProject(scope);
      return skills.effective(p.id, p.root).map((s) => ({ name: s.name, description: s.description }));
    },
    'agent.skill': ({ name }, scope) => {
      const p = agentProject(scope);
      const s = skills.effective(p.id, p.root).find((x) => x.name === name);
      if (!s) throw new RpcError('not_found', `No enabled skill named ${name}. Call cic_skills for the list.`);
      return { name: s.name, description: s.description, body: s.body };
    },
  };
}
