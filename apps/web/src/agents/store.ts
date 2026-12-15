import { create } from 'zustand';
import { Topics, type AgentMessage, type AgentProfile, type CheckRun, type Handoff, type Note, type Pane, type PaneActivity, type PaneNotice, type PaneScreen, type Report, type Task } from '@cic/protocol';
import { connection, message, useApp } from '../store';
import { RpcFailure } from '../lib/connection';
import { cancelParams } from './cancel';

interface AgentsState {
  projectId: string | null;
  /** Everything below has arrived for this project: what comes after is news. */
  loaded: boolean;
  profiles: AgentProfile[];
  panes: Pane[];
  tasks: Task[];
  activity: Record<string, PaneActivity>;
  /** Worktree setup and held-back text, per pane. */
  notices: Record<string, PaneNotice>;
  /** What each running terminal shows, for the cards. */
  screens: Record<string, PaneScreen>;
  handoffs: Handoff[];
  /** What agents and people wrote down about parts. */
  notes: Note[];
  messages: AgentMessage[];
  reports: Report[];
  /** Latest check run per pane (or "project" for runs in the project folder). */
  runs: Record<string, CheckRun>;
  /** Bumped when a pane's code changes (new snapshot), so open reviews refresh. */
  snapshotTick: Record<string, number>;
  activePane: string | null;
  /** Put the cursor in this pane once it shows. Only set when the person chose it, so a page load never grabs the keyboard. */
  focusPane: string | null;
  /** The pane whose work the Reports page shows. */
  reviewing: string | null;
  /** `keep`: refresh what is shown instead of starting empty (after the connection was lost). */
  load(projectId: string, keep?: boolean): Promise<void>;
  /** Go to an agent's terminal, wherever it is. */
  show(id: string): void;
  openReview(paneId: string): void;
  createPane(opts: { agent: string; part: string; title?: string; isolate?: boolean }): Promise<Pane | null>;
  /** Start a part's agent, or continue where it stopped. */
  wake(part: string): Promise<void>;
  /** Have the agent that stopped in the middle of a task go on with it. */
  pickUp(taskId: string): Promise<void>;
  /** Hand work or knowledge to a part. `from` null: it comes from you. */
  handOff(h: { from: string | null; to: string; work: string; note?: string; snippetIds?: string[]; ask?: boolean; taskId?: string }): Promise<Handoff | null>;
  handoffAct(what: 'handoffs.now' | 'handoffs.cancel', id: string): Promise<void>;
  closePane(id: string): Promise<void>;
  /** Resolves to a warning when discarding would lose work (nothing deleted yet): ask, then call with force. */
  discardPane(id: string, force?: boolean): Promise<string | null>;
  /** Start a stopped agent again: continue its conversation, or a fresh one. */
  resumePane(id: string, fresh: boolean): Promise<void>;
  createTask(opts: { title: string; body?: string; snippetIds?: string[] }): Promise<Task | null>;
  /** `signature`: when approving from a review, the code that was on screen. */
  setTaskStatus(id: string, status: Task['status'], signature?: string | null): Promise<void>;
  /** `reason`: why, as typed (blank: none). The server tells the task's running agent. Resolves to the cancelled task, or null when it failed. */
  cancelTask(id: string, reason: string): Promise<Task | null>;
}

const fail = (err: unknown) => {
  useApp.getState().setError(message(err));
  return null;
};

function upsert<T extends { id: string }>(list: T[], item: T): T[] {
  const i = list.findIndex((x) => x.id === item.id);
  if (i === -1) return [...list, item];
  const next = list.slice();
  next[i] = item;
  return next;
}

export const useAgents = create<AgentsState>((set, get) => ({
  projectId: null,
  loaded: false,
  profiles: [],
  panes: [],
  tasks: [],
  activity: {},
  notices: {},
  screens: {},
  handoffs: [],
  notes: [],
  messages: [],
  reports: [],
  runs: {},
  snapshotTick: {},
  activePane: null,
  focusPane: null,
  reviewing: null,
  async load(projectId, keep = false) {
    if (!keep) set({ projectId, loaded: false, panes: [], tasks: [], activity: {}, notices: {}, screens: {}, handoffs: [], notes: [], messages: [], reports: [], runs: {}, snapshotTick: {}, activePane: null, reviewing: null });
    // Each answer is put in place as it arrives: kept until the last one is there, it would undo what happened in between.
    const put = (patch: Partial<AgentsState>) => get().projectId === projectId && set(patch);
    try {
      await Promise.all([
        connection.request('agents.profiles', {}).then((profiles) => put({ profiles })),
        connection.request('panes.list', { projectId }).then((panes) => put({ panes })),
        connection.request('tasks.list', { projectId }).then((tasks) => put({ tasks })),
        connection.request('panes.activity', { projectId }).then((l) => put({ activity: Object.fromEntries(l.map((a) => [a.paneId, a])) })),
        connection.request('messages.list', { projectId }).then((messages) => put({ messages })),
        connection.request('reports.list', { projectId }).then((reports) => put({ reports })),
        connection.request('panes.notices', { projectId }).then((l) => put({ notices: Object.fromEntries(l.map((n) => [n.paneId, n])) })),
        connection.request('panes.screens', { projectId }).then((l) => put({ screens: Object.fromEntries(l.map((x) => [x.paneId, x])) })),
        connection.request('handoffs.list', { projectId }).then((handoffs) => put({ handoffs })),
      ]);
      put({ loaded: true });
    } catch (err) {
      fail(err);
    }
  },
  show: (id) => {
    const pane = get().panes.find((p) => p.id === id);
    if (!pane) return;
    set({ activePane: id, focusPane: id });
    // Its terminal, not the code it works on.
    if (useApp.getState().look === 'code') useApp.getState().setLook('terminals');
    useApp.getState().goTo(pane.part);
  },
  openReview: (reviewing) => {
    set({ reviewing });
    useApp.getState().setPage('reports');
  },
  async createPane(opts) {
    const projectId = get().projectId;
    if (!projectId) return null;
    try {
      const pane = await connection.request('panes.create', { projectId, ...opts }, 180_000);
      // Another project is open by now: it has no business there.
      if (get().projectId !== projectId) return pane;
      set((s) => ({ panes: upsert(s.panes, pane), activePane: pane.id, focusPane: pane.id }));
      return pane;
    } catch (err) {
      return fail(err);
    }
  },
  async wake(part) {
    const projectId = get().projectId;
    if (!projectId) return;
    try {
      const { paneId } = await connection.request('parts.wake', { projectId, part }, 180_000);
      // Starting takes a while. Whoever went elsewhere meanwhile keeps the keyboard where they are.
      if (get().projectId === projectId && useApp.getState().part === part) set({ activePane: paneId, focusPane: paneId });
    } catch (err) {
      fail(err);
    }
  },
  async pickUp(taskId) {
    await connection.request('tasks.pickUp', { id: taskId }, 180_000).catch(fail);
  },
  async handOff({ from, to, work, note = '', snippetIds, ask, taskId }) {
    const projectId = get().projectId;
    if (!projectId) return null;
    try {
      const h = await connection.request('handoffs.send', { projectId, fromPart: from, toPart: to, work, note, ...(snippetIds?.length ? { snippetIds } : {}), ...(ask ? { ask } : {}), ...(taskId ? { taskId } : {}) });
      if (get().projectId === projectId) set((s) => ({ handoffs: s.handoffs.some((x) => x.id === h.id) ? s.handoffs : [...s.handoffs, h] }));
      return h;
    } catch (err) {
      return fail(err);
    }
  },
  async handoffAct(what, id) {
    try {
      const h = await connection.request(what, { id }, 180_000);
      set((s) => ({ handoffs: upsert(s.handoffs, h) }));
    } catch (err) {
      fail(err);
    }
  },
  async closePane(id) {
    await connection.request('panes.close', { paneId: id }).catch(fail);
  },
  async discardPane(id, force = false) {
    try {
      await connection.request('panes.discard', { paneId: id, ...(force ? { force } : {}) }, 120_000);
      set((s) => {
        const panes = s.panes.filter((p) => p.id !== id);
        const { [id]: _gone, ...activity } = s.activity;
        return { panes, activity, activePane: s.activePane === id ? null : s.activePane };
      });
    } catch (err) {
      if (!force && err instanceof RpcFailure && err.code === 'conflict') return err.message;
      fail(err);
    }
    return null;
  },
  async resumePane(id, fresh) {
    try {
      const pane = await connection.request('panes.resume', { paneId: id, ...(fresh ? { fresh } : {}) });
      set((s) => ({ panes: upsert(s.panes, pane), activePane: pane.id, focusPane: pane.id }));
    } catch (err) {
      fail(err);
    }
  },
  async createTask(opts) {
    const projectId = get().projectId;
    if (!projectId) return null;
    try {
      const task = await connection.request('tasks.create', { projectId, ...opts });
      set((s) => ({ tasks: upsert(s.tasks, task) }));
      return task;
    } catch (err) {
      return fail(err);
    }
  },
  async setTaskStatus(id, status, signature) {
    try {
      const task = await connection.request('tasks.update', { id, status, ...(signature ? { signature } : {}) });
      set((s) => ({ tasks: upsert(s.tasks, task) }));
    } catch (err) {
      fail(err);
    }
  },
  async cancelTask(id, reason) {
    try {
      const task = await connection.request('tasks.update', cancelParams(id, reason));
      set((s) => ({ tasks: upsert(s.tasks, task) }));
      return task;
    } catch (err) {
      return fail(err);
    }
  },
}));

let wired = false;
/** Keep the agents store in sync with server events. Call once after connecting. */
export function wireAgentEvents(): void {
  if (wired) return;
  wired = true;
  // Whatever happened while we were away was not sent again: fetch it.
  let dropped = false;
  connection.onStatus((st) => {
    if (st === 'closed') {
      dropped = true;
      // What was handed over until we are back is not news then.
      useAgents.setState({ loaded: false });
    }
    const projectId = useAgents.getState().projectId;
    if (st !== 'open' || !dropped || !projectId) return;
    dropped = false;
    void useAgents.getState().load(projectId, true);
  });
  connection.on(Topics.paneChanged, (data) => {
    const pane = data as Pane & { discarded?: boolean };
    if (pane.projectId !== useAgents.getState().projectId) return;
    if (pane.discarded) {
      useAgents.setState((s) => {
        const panes = s.panes.filter((p) => p.id !== pane.id);
        return { panes, activePane: s.activePane === pane.id ? null : s.activePane };
      });
      return;
    }
    useAgents.setState((s) => ({ panes: upsert(s.panes, pane) }));
  });
  connection.on(Topics.paneScreen, (data) => {
    const screen = data as PaneScreen;
    if (screen.projectId !== useAgents.getState().projectId) return;
    useAgents.setState((s) => ({ screens: { ...s.screens, [screen.paneId]: screen } }));
  });
  connection.on(Topics.handoff, (data) => {
    const h = data as Handoff;
    if (h.projectId !== useAgents.getState().projectId) return;
    useAgents.setState((s) => ({ handoffs: upsert(s.handoffs, h).slice(-100) }));
  });
  connection.on(Topics.notesChanged, (data) => {
    const projectId = (data as { projectId: string }).projectId;
    if (projectId !== useAgents.getState().projectId) return;
    void connection.request('notes.list', { projectId }).then((notes) => useAgents.getState().projectId === projectId && useAgents.setState({ notes }), () => undefined);
  });
  connection.on(Topics.taskChanged, (data) => {
    const task = data as Task;
    if (task.projectId !== useAgents.getState().projectId) return;
    useAgents.setState((s) => ({ tasks: upsert(s.tasks, task) }));
  });
  connection.on(Topics.paneActivity, (data) => {
    const a = data as PaneActivity;
    if (a.projectId !== useAgents.getState().projectId) return;
    useAgents.setState((s) => ({ activity: { ...s.activity, [a.paneId]: a } }));
  });
  connection.on(Topics.paneNotice, (data) => {
    const n = data as PaneNotice;
    if (n.projectId !== useAgents.getState().projectId) return;
    useAgents.setState((s) => ({ notices: { ...s.notices, [n.paneId]: n } }));
  });
  connection.on(Topics.checkRun, (data) => {
    const run = data as CheckRun;
    if (run.projectId !== useAgents.getState().projectId) return;
    useAgents.setState((s) => ({ runs: { ...s.runs, [run.paneId ?? 'project']: run } }));
  });
  connection.on(Topics.report, (data) => {
    const r = data as Report;
    if (r.projectId !== useAgents.getState().projectId) return;
    useAgents.setState((s) => ({ reports: [r, ...s.reports.filter((x) => x.id !== r.id)] }));
  });
  connection.on(Topics.paneSnapshot, (data) => {
    const d = data as { paneId: string; projectId: string };
    if (d.projectId !== useAgents.getState().projectId) return;
    useAgents.setState((s) => ({ snapshotTick: { ...s.snapshotTick, [d.paneId]: (s.snapshotTick[d.paneId] ?? 0) + 1 } }));
  });
  connection.on(Topics.agentMessage, (data) => {
    const m = data as AgentMessage & { projectId: string };
    if (m.projectId !== useAgents.getState().projectId) return;
    useAgents.setState((s) => ({ messages: [...s.messages, m].slice(-200) }));
  });
}
