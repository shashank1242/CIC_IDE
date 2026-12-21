import type { Project } from '@cic/protocol';
import { RpcError } from '../errors.js';
import type { ProjectRegistry } from '../projects/registry.js';
import type { Handlers, Scope } from '../rpc.js';
import { person } from '../team/handlers.js';
import type { AgentStore } from './store.js';
import type { Subtrees } from './subtrees.js';

export type SubtreeHandlers = Pick<Handlers, Extract<keyof Handlers, `subtrees.${string}`> | 'agent.relevant' | 'agent.subtree' | 'agent.ask' | 'agent.fetch' | 'agent.report'>;

export function createSubtreeHandlers({ projects, agents, subtrees }: { projects: ProjectRegistry; agents: AgentStore; subtrees: Subtrees }): SubtreeHandlers {
  const project = (id: string): Project => {
    const p = projects.get(id);
    if (!p) throw new RpcError('not_found', `Unknown project: ${id}`);
    return p;
  };
  /** An agent that does work: verifiers and reviewers look at one frozen copy and report on it. */
  const worker = (scope: Scope) => {
    if (scope.kind !== 'agent') throw new RpcError('forbidden', 'Agent token required');
    if (agents.requirePane(scope.paneId).role !== 'worker') throw new RpcError('forbidden', 'Verifiers and reviewers report with cic_report_submit; they take no part in subtrees.');
    return scope;
  };
  return {
    'subtrees.list': ({ projectId }) => subtrees.list(project(projectId).id),
    'subtrees.get': ({ id }) => subtrees.get(id),
    'subtrees.relevant': async ({ projectId, goal, limit }) => {
      const { all: _all, ...r } = await subtrees.relevant(project(projectId).id, '', goal, limit ?? 10);
      return r;
    },
    'subtrees.cancel': ({ id, reason }, scope) => subtrees.cancel(id, person(scope).name, reason),
    'agent.relevant': async ({ goal, limit }, scope) => {
      const { paneId, projectId } = worker(scope);
      const { all: _all, ...r } = await subtrees.relevant(projectId, agents.requirePane(paneId).part, goal, limit ?? 8);
      return r;
    },
    'agent.subtree': ({ goal, members }, scope) => subtrees.open(worker(scope).paneId, goal, members),
    'agent.ask': ({ part, question }, scope) => subtrees.ask(worker(scope).paneId, part, question),
    'agent.fetch': ({ source, why, size }, scope) => subtrees.fetched(worker(scope).paneId, source, why, size),
    'agent.report': ({ summary, askId }, scope) => subtrees.report(worker(scope).paneId, summary, askId),
  };
}
