import { Topics, cut, quoted, type Pane, type Project, type SnippetSummary, type Task } from '@cic/protocol';
import type { PartsService } from '../parts.js';
import type { Briefs } from './brief.js';
import type { Notes } from './notes.js';
import type { Handoffs } from './handoffs.js';
import { RpcError } from '../errors.js';
import type { GraphService } from '../graph.js';
import type { Hub } from '../hub.js';
import type { IndexService } from '../indexing/service.js';
import type { IndexStore } from '../indexing/store.js';
import type { ProjectRegistry } from '../projects/registry.js';
import type { Handlers, Scope } from '../rpc.js';
import type { ActivityTracker } from './activity.js';
import { unmergedWork } from './git.js';
import type { PaneNotices } from './notices.js';
import type { PaneManager } from './panes.js';
import { listProfiles, resolveProfile } from './profiles.js';
import type { AgentStore } from './store.js';
import type { LiveTeam } from '../team/live.js';
import type { Viewers } from '../team/viewers.js';
import { person } from '../team/handlers.js';

/** Names one browser tab (calls without a live connection count as one tab per person). */
const tab = (me: { conn?: string; userId: string }) => me.conn ?? me.userId;

export interface AgentHandlerDeps {
  projects: ProjectRegistry;
  hub: Hub;
  panes: PaneManager;
  agents: AgentStore;
  index: IndexService;
  indexStore: IndexStore;
  graph: GraphService;
  parts: PartsService;
  briefs: Briefs;
  notes: Notes;
  handoffs: Handoffs;
  activity: ActivityTracker;
  /** Presence and pane keyboard locks. */
  live: LiveTeam;
  /** Who has which terminal on screen. */
  viewers: Viewers;
  notices: PaneNotices;
  /** Signature of the code in a pane's folder right now (what an approval is tied to). */
  signature: (pane: Pane) => Promise<string | null>;
  /** Hook run after an agent completes a task (checks, verifier). `again`: it had already said so. */
  onTaskComplete?: (task: Task, again: boolean) => void;
  /** Hook run before a pane's folder is deleted (stop what still runs there, history cleanup). */
  onDiscard?: (pane: Pane) => Promise<void> | void;
}

type PaneAndAgentHandlers = Pick<
  Handlers,
  Exclude<
    Extract<keyof Handlers, `agents.${string}` | `panes.${string}` | `tasks.${string}` | `messages.${string}` | `handoffs.${string}` | `agent.${string}` | `notes.${string}`> | 'parts.wake',
    'agent.checks_run' | 'agent.verification_status' | 'agent.relevant' | 'agent.subtree' | 'agent.ask' | 'agent.fetch' | 'agent.report' | 'agent.diff' | 'agent.report_submit' | 'agent.skills' | 'agent.skill' | 'panes.locks' | 'panes.release' | 'panes.takeover'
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

/** The text pasted into an agent when a person cancels the task it is working on. `reason`: what they said, if anything. */
export function cancelPrompt(task: Pick<Task, 'number' | 'title'>, by: string, reason: string | null): string {
  return (
    // Title, name and reason are someone's words: they must not be able to pass as a line from CIC.
    `[CIC] T-${task.number} “${quoted(task.title)}” was cancelled by ${quoted(by)}. ${reason ? `Their reason: ${quoted(reason)}` : 'They gave no reason.'}\n` +
    `Stop working on it now: don't finish it and don't call cic_task_complete for it. Leave your changes as they are.`
  );
}

/** Why an agent may no longer move a task a person ended. */
const endedMessage = (task: Task) =>
  task.status === 'cancelled' && task.cancelReason
    ? `T-${task.number} was cancelled: ${task.cancelReason}${/[.!?]$/.test(task.cancelReason) ? '' : '.'} Stop working on it.`
    : `T-${task.number} is already ${task.status}.`;

export function createAgentHandlers(deps: AgentHandlerDeps): PaneAndAgentHandlers {
  const { projects, hub, panes, agents, indexStore, graph, activity, live, viewers, parts, briefs, notes, handoffs } = deps;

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
  /** An agent may move its own task, or pick up one nobody has. */
  const mayMove = (task: Task, paneId: string) => {
    if (agents.requirePane(paneId).role !== 'worker') throw new RpcError('forbidden', 'Verifiers and reviewers report with cic_report_submit; the task belongs to the agent doing it.');
    if (task.paneId && task.paneId !== paneId) throw new RpcError('forbidden', `T-${task.number} belongs to another agent. Message it with cic_message, or add a note.`);
  };
  /** Tasks given to an agent here whose text has not reached it yet: `${taskId} ${paneId}`. */
  const onTheWay = new Set<string>();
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
    // On another task: its folder stays as it is.
    const current = agents.activeTask(paneId) ? Promise.resolve(false) : panes.catchUp(project(task.projectId), paneId).catch(() => false);
    const updated = agents.updateTask(task.id, { paneId, status: 'working' });
    panes.told(paneId);
    const itsOwn = () => {
      const now = agents.task(task.id);
      return now?.paneId === paneId && now.status === 'working';
    };
    const key = `${task.id} ${paneId}`;
    onTheWay.add(key);
    void current.then(() => panes.deliver(paneId, taskPrompt(updated, indexStore.summaries(task.projectId, task.snippetIds), profile.cicTools), itsOwn)).then((delivered) => {
      // The agent stopped before it ever saw the task: put it back on the board.
      if (!delivered && !panes.closing && itsOwn()) taskChanged(agents.updateTask(task.id, { status: 'queued', paneId: null }));
    }).finally(() => onTheWay.delete(key));
    return taskChanged(updated);
  };
  /** A person cancels a task: keep why, and tell its agent right away if it is running, so it stops. */
  const cancel = (task: Task, patch: Parameters<AgentStore['updateTask']>[1], reason: string | undefined, by: string): Task => {
    const cancelReason = reason?.trim() || null;
    const done = taskChanged(agents.updateTask(task.id, { ...patch, cancelReason }));
    // Cancelled again: only what they said changes. Its agent was told the first time.
    if (task.status === 'cancelled') return done;
    const pane = task.paneId ? agents.pane(task.paneId) : null;
    // Never paste into a plain shell: it would run the text as commands. A sleeping agent finds out when it next reports.
    if (!pane || !panes.isLive(pane.id) || (resolveProfile(pane.agent)?.def.binary ?? null) === null) return done;
    // The task's own text never reaches it now (it is only sent while the task is still wanted): nothing to stop.
    if (onTheWay.has(`${task.id} ${pane.id}`) || handoffs.sending(task.id, pane.id)) return done;
    const text = cancelPrompt(done, by, cancelReason);
    const wanted = () => agents.task(task.id)?.status === 'cancelled';
    // If someone is typing in that pane, the message waits until they leave it.
    live.whenFree(pane.id, () => void panes.deliver(pane.id, text, wanted));
    return done;
  };

  return {
    // ------------------------------------------------------------ user: panes
    'agents.profiles': () => listProfiles(),
    'panes.list': ({ projectId }) => agents.listPanes(project(projectId).id),
    'panes.create': async ({ projectId, ...opts }, scope) => panes.create(project(projectId), { ...opts, startedBy: person(scope).userId }),
    'panes.attach': ({ paneId }) => panes.attach(paneId),
    'panes.detach': ({ paneId }, scope) => {
      const me = person(scope);
      viewers.left(tab(me), paneId);
      // They may still be typing there in another tab.
      if (!viewers.watches(me.userId, paneId)) live.release(paneId, me.userId);
      return { ok: true };
    },
    'panes.input': ({ paneId, data }, scope) => {
      const me = person(scope);
      if (!panes.isLive(paneId)) return { ok: false }; // it just stopped: there is no keyboard to take
      live.input(paneId, { id: me.userId, name: me.name }); // throws pane_in_use when someone else has it
      viewers.typed(paneId, tab(me));
      return { ok: panes.type(paneId, data) };
    },
    'panes.resize': ({ paneId, cols, rows }, scope) => {
      const me = person(scope);
      return { ok: panes.isLive(paneId) && viewers.room(paneId, { conn: tab(me), userId: me.userId, cols, rows }) };
    },
    'panes.close': ({ paneId }, scope) => {
      const me = person(scope);
      const holder = live.heldByOther(paneId, me.userId);
      // It would take the terminal away in the middle of their sentence.
      if (holder && panes.isLive(paneId)) {
        throw new RpcError('pane_in_use', `${holder.userName} is typing in this terminal. ${me.role === 'owner' ? 'Take over its keyboard first, or wait until they leave it.' : 'Wait until they leave it, then put it to sleep.'}`);
      }
      const ok = panes.close(paneId);
      live.forgetPane(paneId);
      return { ok };
    },
    'panes.resume': ({ paneId, ...opts }) => panes.resume(project(agents.requirePane(paneId).projectId), paneId, opts),
    'panes.screens': ({ projectId }) => panes.screens(project(projectId).id),
    'parts.wake': async ({ projectId, part, cols, rows }, scope) => ({ paneId: (await handoffs.wake(project(projectId), part, person(scope).userId, { cols, rows })).id }),
    'handoffs.list': ({ projectId }) => handoffs.list(project(projectId).id),
    'handoffs.send': ({ projectId, fromPart, toPart, work, note, snippetIds, ask, taskId }, scope) => {
      const by = person(scope).userId;
      if (taskId) {
        const t = agents.requireTask(taskId, project(projectId).id);
        return handoffs.send({ projectId, kind: 'work', fromPart: null, toPart, title: t.title, context: t.body, snippetIds: t.snippetIds, by: `user:${by}`, taskId });
      }
      if (!work.trim() && !note.trim() && !ask) throw new RpcError('invalid_params', 'Say what to do, or what to share.');
      return handoffs.send({
        projectId, kind: work.trim() ? 'work' : 'context', fromPart, toPart, title: work.trim(), context: note.trim(),
        snippetIds: snippetIds ?? [], by: `user:${by}`, ...(ask ? { ask } : {}),
      });
    },
    'handoffs.now': ({ id }) => handoffs.now(id),
    'handoffs.cancel': ({ id }) => handoffs.cancel(id),
    'panes.notices': ({ projectId }) => deps.notices.list(project(projectId).id),
    'panes.deliverNow': ({ paneId }) => ({ ok: panes.deliverNow(agents.requirePane(paneId).id) }),
    'panes.discard': async ({ paneId, force }) => {
      const pane = agents.requirePane(paneId);
      const p = project(pane.projectId);
      if (panes.isLive(paneId)) throw new RpcError('conflict', 'Stop the agent before discarding its pane.');
      // A verifier's copy holds nothing of its own; a worker's may be the only copy of its work.
      if (pane.isolated && pane.role === 'worker' && !force) {
        const { files, commits } = await unmergedWork(p.root, pane.cwd);
        if (files + commits > 0) {
          const n = (k: number, what: string) => `${k} ${what}${k === 1 ? '' : 's'}`;
          const lost = [files && n(files, 'changed file'), commits && n(commits, 'commit')].filter(Boolean).join(' and ');
          throw new RpcError('conflict', `“${pane.title}” has work that is not merged or pushed: ${lost}. Discarding deletes it for good.`);
        }
      }
      live.forgetPane(paneId);
      handoffs.paneDeleted(pane);
      await deps.onDiscard?.(pane);
      await panes.discard(p, paneId);
      activity.forget(paneId);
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
    'tasks.update': async ({ id, signature, reason, ...patch }, scope) => {
      if (reason !== undefined && patch.status !== 'cancelled') throw new RpcError('invalid_params', 'A reason can only be given when cancelling a task.');
      if (patch.status === 'cancelled') return cancel(agents.requireTask(id), patch, reason, person(scope).name);
      if (patch.status !== 'approved') return taskChanged(agents.updateTask(id, patch));
      const task = agents.requireTask(id);
      const pane = task.paneId ? agents.pane(task.paneId) : null;
      const current = pane ? await deps.signature(pane) : null;
      if (signature && signature !== current) {
        throw new RpcError('conflict', 'The code changed since you opened this review. Look at the changes again, then approve.');
      }
      return taskChanged(agents.updateTask(id, { ...patch, approvedBy: person(scope).name, approvedSignature: current }));
    },
    'tasks.assign': ({ id, paneId }, scope) => assign(agents.requireTask(id), paneId, person(scope).userId),
    'notes.list': ({ projectId }) => notes.list(project(projectId).id),
    'notes.save': ({ projectId, id, part, text }, scope) => ({ id: notes.save(project(projectId).id, `user:${person(scope).userId}`, { id, part, text }) }),
    'notes.remove': ({ projectId, id }) => ({ removed: notes.remove(project(projectId).id, id) }),
    'agent.note': ({ text }, scope) => {
      const { paneId, projectId } = agentScope(scope);
      const { part } = agents.requirePane(paneId);
      return { id: notes.add({ projectId, part, text, by: paneId }), part };
    },
    'tasks.pickUp': async ({ id }) => ({ paneId: (await handoffs.pickUp(id)).id }),
    'messages.list': ({ projectId }) => agents.listMessages(project(projectId).id),

    // ------------------------------------------------------------ agent tools
    'agent.overview': async (_p, scope) => {
      const { paneId, projectId } = agentScope(scope);
      const p = project(projectId);
      const pane = agents.requirePane(paneId);
      const status = deps.index.status(p);
      const [shape, standing] = await Promise.all([graph.overview(projectId, version(p)), briefs.tell(p, pane.part, agents.activeTask(paneId)?.id)]);
      return {
        project: p.name,
        workingDirectory: pane.cwd,
        isolated: pane.isolated,
        branch: pane.branch,
        snippets: status.stats?.snippets ?? 0,
        links: status.stats?.edges ?? 0,
        languages: status.stats?.languages ?? [],
        clusters: shape.clusters,
        entryPoints: indexStore.summaries(projectId, shape.entryPoints),
        task: agents.activeTask(paneId),
        setup: deps.notices.get(paneId)?.setup?.state ?? null,
        part: pane.part,
        standing,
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
      const { paneId, projectId } = agentScope(scope);
      const task = agents.requireTask(id, projectId);
      // Anyone may leave a note; only the agent doing a task moves it, and never out of a person's decision.
      if (status) {
        mayMove(task, paneId);
        if (task.status === 'cancelled' && task.cancelReason) throw new RpcError('forbidden', endedMessage(task));
        if (task.status === 'shipped' || task.status === 'cancelled' || (task.status === 'approved' && status !== 'working')) {
          throw new RpcError('forbidden', `T-${task.number} is ${task.status}: only a person can change that. Add a note instead.`);
        }
      }
      const body = note ? `${task.body}${task.body ? '\n\n' : ''}[note] ${note}` : task.body;
      return taskChanged(agents.updateTask(id, { ...(status ? { status } : {}), ...(status === 'working' ? { paneId } : {}), body }));
    },
    'agent.task_complete': ({ id, summary }, scope) => {
      const { paneId, projectId } = agentScope(scope);
      const task = agents.requireTask(id, projectId);
      mayMove(task, paneId);
      if (task.status === 'shipped' || task.status === 'cancelled') throw new RpcError('forbidden', endedMessage(task));
      const done = taskChanged(agents.updateTask(id, { status: 'verifying', summary, paneId }));
      // What it says when it is done is what the next agent here should know.
      notes.finished(done, agents.requirePane(paneId).part);
      deps.onTaskComplete?.(done, task.status === 'verifying');
      return done;
    },
    'agent.claim': ({ snippetIds }, scope) => {
      const { paneId, projectId } = agentScope(scope);
      agents.claim(projectId, paneId, snippetIds);
      // Counts the ones it already had (cic_intent claims too): "0 claimed" would read as a refusal.
      const held = new Set(agents.claimsOf(paneId));
      const claimed = new Set(snippetIds.filter((id) => held.has(id))).size;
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
    'agent.parts': async ({ part }, scope) => {
      const { paneId, projectId } = agentScope(scope);
      const p = project(projectId);
      const tree = await parts.tree(p);
      const yours = agents.requirePane(paneId).part;
      const level = tree.level(part === undefined ? '' : (tree.named(part) ?? part));
      const [words, standing] = await Promise.all([parts.wordsOn(p, tree, level), briefs.tell(p, level.part.id)]);
      return {
        part: level.part.id,
        yours,
        standing,
        parts: level.children.map((c, i) => {
          const a = handoffs.agentOf(projectId, c.id);
          const about = words[i + 1];
          return { id: c.id, kind: c.kind, label: c.label, about: about ? `${about.of ? `${about.of}: ` : ''}${cut(about.words, 140)}` : null, files: c.files, snippets: c.snippets, inside: c.inside, agent: !a ? ('asleep' as const) : agents.activeTask(a.id) ? ('working' as const) : ('idle' as const) };
        }),
      };
    },
    'agent.build_on': async ({ task }, scope) => {
      const { paneId } = agentScope(scope);
      if (agents.requirePane(paneId).role !== 'worker') throw new RpcError('forbidden', 'Verifiers and reviewers look at one frozen copy of the code.');
      return handoffs.buildOn(paneId, task);
    },
    'agent.handoff': async ({ to, title, context, work, snippetIds, handoffId, startFrom }, scope) => {
      const { paneId, projectId } = agentScope(scope);
      const pane = agents.requirePane(paneId);
      if (pane.role !== 'worker') throw new RpcError('forbidden', 'Verifiers and reviewers report with cic_report_submit; they do not hand work on.');
      if (handoffId) return handoffs.wrote(handoffId, paneId, projectId, context);
      const target = (await parts.tree(project(projectId))).named(to);
      if (target === null) throw new RpcError('not_found', `No single part called "${to}". Use an id from cic_parts.`);
      const asked = work !== false;
      if (asked && !title) throw new RpcError('invalid_params', 'Say in one line what should be done (title), or pass work=false to only share context.');
      return handoffs.send({ projectId, kind: asked ? 'work' : 'context', fromPart: pane.part, fromPane: paneId, toPart: target, title: title ?? '', context, snippetIds: snippetIds ?? [], by: paneId, ...(startFrom ? { startFrom } : {}) });
    },
    'agent.agents': (_p, scope) => {
      const { paneId, projectId } = agentScope(scope);
      return agents
        .listPanes(projectId)
        .filter((p) => p.id !== paneId && p.status === 'running')
        .map((p) => {
          const t = agents.activeTask(p.id);
          return { paneId: p.id, agent: p.agent, title: p.title, part: p.part, status: p.status, task: t ? `T-${t.number} ${t.title}` : null, intent: p.intent };
        });
    },
  };
}
