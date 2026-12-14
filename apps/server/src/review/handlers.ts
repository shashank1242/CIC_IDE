import type { Project } from '@cic/protocol';
import { RpcError } from '../errors.js';
import type { ProjectRegistry } from '../projects/registry.js';
import type { Handlers, Scope } from '../rpc.js';
import type { AgentStore } from '../agents/store.js';
import { resolveProfile } from '../agents/profiles.js';
import type { ReviewService } from './service.js';

type ReviewHandlers = Pick<
  Handlers,
  | 'checks.config' | 'checks.setConfig' | 'checks.run' | 'review.proofs' | 'review.get' | 'review.file' | 'reports.list' | 'verify.start' | 'history.restore'
  | 'agent.checks_run' | 'agent.verification_status' | 'agent.diff' | 'agent.report_submit'
>;

export function createReviewHandlers(deps: { projects: ProjectRegistry; agents: AgentStore; review: ReviewService }): ReviewHandlers {
  const { projects, agents, review } = deps;
  const project = (id: string): Project => {
    const p = projects.get(id);
    if (!p) throw new RpcError('not_found', `Unknown project: ${id}`);
    return p;
  };
  const caller = (scope: Scope) => {
    if (scope.kind !== 'agent') throw new RpcError('forbidden', 'Agent token required');
    return agents.requirePane(scope.paneId);
  };

  return {
    'checks.config': ({ projectId }) => {
      const p = project(projectId);
      return review.settings.get(p.id, p.root);
    },
    'checks.setConfig': ({ projectId, checks, setup, timeoutSec, autoRun, autoVerifier, verifierApproves }) => {
      const p = project(projectId);
      if (autoVerifier && !resolveProfile(autoVerifier)?.def.cicTools) {
        throw new RpcError('invalid_params', 'The automatic verifier must be an agent with CIC tools (claude or codex).');
      }
      review.settings.set(p.id, { checks, ...(setup === undefined ? {} : { setup: setup?.trim() || null }), timeoutSec, autoRun, autoVerifier, verifierApproves: verifierApproves ?? review.settings.get(p.id, p.root).verifierApproves });
      return review.settings.get(p.id, p.root);
    },
    'checks.run': ({ projectId, paneId }) => {
      const p = project(projectId);
      const pane = paneId ? agents.requirePane(paneId) : null;
      if (pane && pane.projectId !== p.id) throw new RpcError('invalid_params', 'That pane belongs to another project');
      // Returns as soon as the run is recorded; progress and the result arrive as check.run events.
      return review.startChecks(p, pane ? review.subjectPane(pane) : null, null).then(({ run }) => ({ ...run, results: [...run.results] }));
    },
    'review.proofs': ({ projectId }) => review.proofs(project(projectId).id),
    'review.get': ({ paneId }) => review.review(agents.requirePane(paneId)),
    'review.file': ({ paneId, file }) => review.fileVersions(agents.requirePane(paneId), file),
    'reports.list': ({ projectId }) => review.listReports(project(projectId).id),
    'verify.start': async ({ taskId, role, agent }) => {
      const profile = resolveProfile(agent)?.def;
      if (!profile?.cicTools) throw new RpcError('invalid_params', 'Verifiers and reviewers need an agent with CIC tools (claude or codex).');
      const pane = await review.startReviewer(taskId, role, agent);
      return { paneId: pane.id };
    },
    'history.restore': async ({ paneId, snapshotId, file }) => ({ restored: await review.restore(agents.requirePane(paneId), snapshotId, file) }),

    // ---------------------------------------------------------------- agent tools
    'agent.checks_run': (_p, scope) => {
      const me = caller(scope);
      return review.runChecks(project(me.projectId), review.codePane(me), me.reviewTaskId ?? agents.activeTask(me.id)?.id ?? null);
    },
    'agent.verification_status': async ({ paneId }, scope) => {
      const me = caller(scope);
      const target = paneId ? agents.requirePane(paneId) : review.codePane(me);
      if (target.projectId !== me.projectId) throw new RpcError('not_found', 'Unknown pane');
      const { state, evidence, smells } = await review.status(target);
      return { state, evidence, smells };
    },
    'agent.diff': async ({ taskId, maxChars }, scope) => {
      const me = caller(scope);
      let target = review.codePane(me);
      if (taskId && taskId !== me.reviewTaskId) {
        const task = agents.requireTask(taskId, me.projectId);
        if (!task.paneId) throw new RpcError('invalid_params', 'That task has no agent pane');
        target = agents.requirePane(task.paneId);
      }
      const d = await review.diff(target, maxChars ?? 120_000);
      const subject = review.subjectPane(target);
      return { paneId: subject.id, branch: subject.branch, ...d };
    },
    'agent.report_submit': (input, scope) => {
      const me = caller(scope);
      if (me.role === 'worker') throw new RpcError('forbidden', 'Only verifier or reviewer panes submit reports.');
      return review.submitReport(me, input);
    },
  };
}
