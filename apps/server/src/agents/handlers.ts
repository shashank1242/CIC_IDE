import { Topics, type Project, type SnippetSummary, type Task } from '@cic/protocol';
import { RpcError } from '../errors.js';
import type { GraphService } from '../graph.js';
import type { Hub } from '../hub.js';
import type { IndexService } from '../indexing/service.js';
import type { IndexStore } from '../indexing/store.js';
import type { ProjectRegistry } from '../projects/registry.js';
import type { Handlers, Scope } from '../rpc.js';
import type { ActivityTracker } from './activity.js';
import type { PaneManager } from './panes.js';
import { listProfiles, resolveProfile } from './profiles.js';
import type { AgentStore } from './store.js';
import type { LiveTeam } from '../team/live.js';
import { person } from '../team/handlers.js';

export interface AgentHandlerDeps {
  projects: ProjectRegistry;
  hub: Hub;
  panes: PaneManager;
  agents: AgentStore;
  index: IndexService;
  indexStore: IndexStore;
  graph: GraphService;
  activity: ActivityTracker;
  /** Presence and pane keyboard locks. */
  live: LiveTeam;
  /** Hook run after an agent completes a task (checks, verifier). */
  onTaskComplete?: (task: Task) => void;
  /** Hook run after a pane is discarded (history cleanup). */
  onDiscard?: (pane: import('@cic/protocol').Pane) => void;
}

type PaneAndAgentHandlers = Pick<
  Handlers,
  Exclude<
    Extract<keyof Handlers, `agents.${string}` | `panes.${string}` | `tasks.${string}` | `messages.${string}` | `agent.${string}`>,
    'agent.checks_run' | 'agent.verification_status' | 'agent.diff' | 'agent.report_submit' | 'agent.skills' | 'agent.skill' | 'panes.locks' | 'panes.release' | 'panes.takeover'
  >
>;

/** The text pasted into an agent when it gets a task. */
export function taskPrompt(task: Task, snippets: SnippetSummary[], cicTools = true): string {
  const scope = snippets.length
    ? `\nSnippets in scope:\n${snippets.map((s) => `- ${s.qualifiedName.replace(/^#(block|section):/, '')} (${s.file}:${s.startLine + 1}-${s.endLine + 1}) id=${s.id}`).join('\n')}`
    : '';
  return (
    `[CIC task T-${task.number}] ${task.title}\n` +
    (task.body ? `${task.body}\n` : '') +
    scope +
    (cicTools
      ? `\n\nUse the cic tools for context (cic_snippet, cic_neighbors, cic_impact). Call cic_intent before editing, ` +
        `cic_claim for snippets you change, and cic_task_complete with task id ${task.id} when done.`
      : '')
  );
}

export function createAgentHandlers(deps: AgentHandlerDeps): PaneAndAgentHandlers {
  const { projects, hub, panes, agents, indexStore, graph, activity, live } = deps;

  const project = (id: string): Project => {
    const p = projects.get(id);
    if (!p) throw new RpcError('not_found', `Unknown project: ${id}`);
    return p;
  };
  const agentScope = (scope: Scope) => {
    if (scope.kind !== 'agent') throw new RpcError('forbidden', 'Agent token required');
    return scope;
  };
  const version = (p: Project) => deps.index.status(p).stats?.indexedAt ?? 0;
  const taskChanged = (t: Task) => {
    hub.broadcast(Topics.taskChanged, t);
    return t;
  };
  const assign = (task: Task, paneId: string, by: string | null): Task => {
    const pane = agents.requirePane(paneId);
    // Pasting a task into a pane someone else is typing in would mix into their input.
    const holder = live.heldByOther(paneId, by);
    if (holder) throw new RpcError('pane_in_use', `${holder.userName} is using that pane right now. Give the task to another agent, or wait until they leave it.`);
    if (pane.projectId !== task.projectId) throw new RpcError('invalid_params', 'That pane belongs to another project');
    if (!panes.isLive(paneId)) throw new RpcError('conflict', 'That agent is not running');
    const profile = resolveProfile(pane.agent)?.def;
    // A plain shell would execute the pasted task text as commands: never send tasks there.
    if (!profile || profile.binary === null) {
      throw new RpcError('invalid_params', 'Tasks go to agent panes. This pane is a plain terminal, which would run the text as commands.');
    }
    const updated = agents.updateTask(task.id, { paneId, status: 'working' });
    panes.paste(paneId, taskPrompt(updated, indexStore.summaries(task.projectId, task.snippetIds), profile.cicTools));
    return taskChanged(updated);
  };

  return {
    // ------------------------------------------------------------ user: panes
    'agents.profiles': () => listProfiles(),
    'panes.list': ({ projectId }) => agents.listPanes(project(projectId).id),
    'panes.create': async ({ projectId, ...opts }, scope) => panes.create(project(projectId), { ...opts, startedBy: person(scope).userId }),
    'panes.attach': ({ paneId }) => panes.attach(paneId),
    'panes.input': ({ paneId, data }, scope) => {
      const me = person(scope);
      live.input(paneId, { id: me.userId, name: me.name }); // throws pane_in_use when someone else has it
      return { ok: panes.write(paneId, data) };
    },
    // Every viewer's terminal reports its size; only the person in control (or anyone, when free) sets it.
    'panes.resize': ({ paneId, cols, rows }, scope) =>
      live.mayResize(paneId, person(scope).userId) ? { ok: panes.resize(paneId, cols, rows) } : { ok: false },
    'panes.close': ({ paneId }) => {
      live.forgetPane(paneId);
      return { ok: panes.close(paneId) };
    },
    'panes.discard': async ({ paneId }) => {
      const pane = agents.requirePane(paneId);
      live.forgetPane(paneId);
      await panes.discard(project(pane.projectId), paneId);
      activity.forget(paneId);
      deps.onDiscard?.(pane);
      hub.broadcast(Topics.paneChanged, { ...pane, status: 'exited', discarded: true });
      return { ok: true };
    },
    'panes.activity': ({ projectId }) => activity.activity(project(projectId).id),

    // ------------------------------------------------------------ user: tasks
    'tasks.list': ({ projectId }) => agents.listTasks(project(projectId).id),
    'tasks.create': ({ projectId, title, body, snippetIds, paneId }, scope) => {
      project(projectId);
      const by = person(scope).userId;
      // Check the pane before creating, so a refused hand-off leaves no orphan task.
      if (paneId) {
        const holder = live.heldByOther(paneId, by);
        if (holder) throw new RpcError('pane_in_use', `${holder.userName} is using that pane right now. Give the task to another agent, or wait until they leave it.`);
      }
      const task = taskChanged(agents.createTask({ projectId, title, body: body ?? '', snippetIds: snippetIds ?? [], createdBy: `user:${by}` }));
      return paneId ? assign(task, paneId, by) : task;
    },
    'tasks.update': ({ id, ...patch }, scope) =>
      taskChanged(agents.updateTask(id, patch.status === 'approved' ? { ...patch, approvedBy: person(scope).name } : patch)),
    'tasks.assign': ({ id, paneId }, scope) => assign(agents.requireTask(id), paneId, person(scope).userId),
    'messages.list': ({ projectId }) => agents.listMessages(project(projectId).id),

    // ------------------------------------------------------------ agent tools
    'agent.overview': (_p, scope) => {
      const { paneId, projectId } = agentScope(scope);
      const p = project(projectId);
      const pane = agents.requirePane(paneId);
      const status = deps.index.status(p);
      const u = graph.get(projectId, version(p));
      const entries = u.nodes
        .filter((n) => n.entry && n.kind !== 'block')
        .sort((a, b) => b.degOut - a.degOut)
        .slice(0, 25)
        .map((n) => n.id);
      return {
        project: p.name,
        workingDirectory: pane.cwd,
        isolated: pane.isolated,
        branch: pane.branch,
        snippets: status.stats?.snippets ?? 0,
        links: status.stats?.edges ?? 0,
        languages: status.stats?.languages ?? [],
        galaxies: u.galaxies.slice(0, 15).map((g) => ({ label: g.label, area: g.area, size: g.size })),
        entryPoints: indexStore.summaries(projectId, entries),
        task: agents.activeTask(paneId),
      };
    },
    'agent.search': ({ query, limit }, scope) => indexStore.search(agentScope(scope).projectId, { query, limit: limit ?? 20 }).items,
    'agent.snippet': ({ id }, scope) => {
      const d = indexStore.get(agentScope(scope).projectId, id);
      if (!d) throw new RpcError('not_found', `Unknown snippet: ${id}`);
      const { code, outgoing, incoming, ...snippet } = d;
      const name = (l: (typeof outgoing)[number]) => `${l.snippet.qualifiedName} (${l.snippet.id})`;
      return { snippet, code, uses: outgoing.map(name), usedBy: incoming.map(name) };
    },
    'agent.neighbors': ({ id }, scope) => {
      const d = indexStore.get(agentScope(scope).projectId, id);
      if (!d) throw new RpcError('not_found', `Unknown snippet: ${id}`);
      return {
        uses: d.outgoing.map((l) => ({ kind: l.kind, snippet: l.snippet })),
        usedBy: d.incoming.map((l) => ({ kind: l.kind, snippet: l.snippet })),
      };
    },
    'agent.path': ({ from, to }, scope) => {
      const { projectId } = agentScope(scope);
      const ids = graph.linkIndex(projectId, version(project(projectId))).path(from, to);
      return { path: ids ? indexStore.summaries(projectId, ids) : null };
    },
    'agent.impact': ({ id, depth }, scope) => {
      const { projectId } = agentScope(scope);
      const r = graph.linkIndex(projectId, version(project(projectId))).impact(id, depth ?? 3);
      return { affected: indexStore.summaries(projectId, r.affected.slice(0, 300)), tests: indexStore.summaries(projectId, r.tests.slice(0, 200)) };
    },
    'agent.intent': ({ text, snippetIds }, scope) => {
      const { paneId, projectId } = agentScope(scope);
      hub.broadcast(Topics.paneChanged, agents.setPaneIntent(paneId, text));
      const task = agents.activeTask(paneId);
      if (task) taskChanged(agents.updateTask(task.id, { intent: text, status: 'working' }));
      if (snippetIds?.length) {
        agents.claim(projectId, paneId, snippetIds);
        void activity.refresh(paneId);
      }
      return { ok: true };
    },
    'agent.tasks': (_p, scope) => agents.listTasks(agentScope(scope).projectId),
    'agent.task_create': ({ title, body, snippetIds }, scope) => {
      const { paneId, projectId } = agentScope(scope);
      return taskChanged(agents.createTask({ projectId, title, body: body ?? '', snippetIds: snippetIds ?? [], createdBy: paneId }));
    },
    'agent.task_update': ({ id, status, note }, scope) => {
      const { projectId } = agentScope(scope);
      const task = agents.requireTask(id, projectId);
      const body = note ? `${task.body}${task.body ? '\n\n' : ''}[note] ${note}` : task.body;
      return taskChanged(agents.updateTask(id, { ...(status ? { status } : {}), body }));
    },
    'agent.task_complete': ({ id, summary }, scope) => {
      const { paneId, projectId } = agentScope(scope);
      agents.requireTask(id, projectId);
      const me = agents.requirePane(paneId);
      // Verifier/reviewer panes report with cic_report_submit; completion belongs to the worker.
      const done = taskChanged(agents.updateTask(id, { status: 'verifying', summary, ...(me.role === 'worker' ? { paneId } : {}) }));
      deps.onTaskComplete?.(done);
      return done;
    },
    'agent.claim': ({ snippetIds }, scope) => {
      const { paneId, projectId } = agentScope(scope);
      const claimed = agents.claim(projectId, paneId, snippetIds);
      const contention = agents.contention(projectId, paneId, snippetIds).map((c) => ({
        ...c,
        agent: agents.pane(c.paneId)?.title ?? 'unknown',
      }));
      void activity.refresh(paneId);
      return { claimed, contention };
    },
    'agent.release': ({ snippetIds }, scope) => {
      const { paneId } = agentScope(scope);
      const released = agents.release(paneId, snippetIds);
      void activity.refresh(paneId);
      return { released };
    },
    'agent.message': ({ to, text }, scope) => {
      const { paneId, projectId } = agentScope(scope);
      if (to) {
        const target = agents.pane(to);
        if (!target || target.projectId !== projectId) throw new RpcError('not_found', `No agent pane ${to} in this project`);
      }
      const m = agents.addMessage(projectId, paneId, to, text);
      hub.broadcast(Topics.agentMessage, { ...m, projectId });
      return m;
    },
    'agent.messages': (_p, scope) => {
      const { paneId, projectId } = agentScope(scope);
      return agents.takeUnread(projectId, paneId);
    },
    'agent.agents': (_p, scope) => {
      const { paneId, projectId } = agentScope(scope);
      return agents
        .listPanes(projectId)
        .filter((p) => p.id !== paneId && p.status === 'running')
        .map((p) => {
          const t = agents.activeTask(p.id);
          return { paneId: p.id, agent: p.agent, title: p.title, status: p.status, task: t ? `T-${t.number} ${t.title}` : null, intent: p.intent };
        });
    },
  };
}
