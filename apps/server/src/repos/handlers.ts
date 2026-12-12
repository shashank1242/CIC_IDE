import { Topics, type Project } from '@cic/protocol';
import { RpcError } from '../errors.js';
import type { Hub } from '../hub.js';
import type { ProjectRegistry } from '../projects/registry.js';
import type { Handlers } from '../rpc.js';
import { person } from '../team/handlers.js';
import type { TeamStore } from '../team/store.js';
import type { BranchService } from './branches.js';

type RepoHandlers = Pick<Handlers, Extract<keyof Handlers, `repo.${string}`>>;

export function createRepoHandlers({ projects, branches, hub, team }: { projects: ProjectRegistry; branches: BranchService; hub: Hub; team: TeamStore }): RepoHandlers {
  const project = (id: string): Project => {
    const p = projects.get(id);
    if (!p) throw new RpcError('not_found', `Unknown project: ${id}`);
    return p;
  };
  // The checkout is shared by everyone: say who changed it.
  const changed = (p: Project, userId: string, action: string, detail: string) => {
    team.audit(userId, action, `${p.name}: ${detail}`);
    hub.broadcast(Topics.repoChanged, { projectId: p.id, by: team.get(userId)?.name ?? null });
  };
  return {
    'repo.branches': ({ projectId }) => branches.branches(project(projectId)),
    'repo.fetch': ({ projectId }) => branches.fetch(project(projectId)),
    'repo.switch': async ({ projectId, branch }, scope) => {
      const p = project(projectId);
      const r = await branches.switch(p, branch);
      changed(p, person(scope).userId, 'repo.switch', r.current ?? branch);
      return r;
    },
    'repo.pull': async ({ projectId }, scope) => {
      const p = project(projectId);
      const r = await branches.pull(p);
      if (r.from !== r.to) changed(p, person(scope).userId, 'repo.pull', `${r.branches.current}: ${r.from} → ${r.to}`);
      return r;
    },
  };
}
