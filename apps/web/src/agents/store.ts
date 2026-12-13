import { create } from 'zustand';
import { Topics, type AgentMessage, type AgentProfile, type CheckRun, type Pane, type PaneActivity, type PaneNotice, type Report, type Task } from '@cic/protocol';
import { connection, message, useApp } from '../store';
import { RpcFailure } from '../lib/connection';

interface AgentsState {
  projectId: string | null;
  profiles: AgentProfile[];
  panes: Pane[];
  tasks: Task[];
  activity: Record<string, PaneActivity>;
  /** Worktree setup and held-back text, per pane. */
  notices: Record<string, PaneNotice>;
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
  setActive(id: string | null): void;
  openReview(paneId: string): void;
  createPane(opts: { agent: string; title?: string; isolate?: boolean; cols?: number; rows?: number }): Promise<Pane | null>;
  closePane(id: string): Promise<void>;
  /** Resolves to a warning when discarding would lose work (nothing deleted yet): ask, then call with force. */
  discardPane(id: string, force?: boolean): Promise<string | null>;
  /** Start a stopped agent again: continue its conversation, or a fresh one. */
  resumePane(id: string, fresh: boolean): Promise<void>;
  createTask(opts: { title: string; body?: string; snippetIds?: string[]; paneId?: string }): Promise<Task | null>;
  assignTask(id: string, paneId: string): Promise<void>;
  /** `signature`: when approving from a review, the code that was on screen. */
  setTaskStatus(id: string, status: Task['status'], signature?: string | null): Promise<void>;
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
  profiles: [],
  panes: [],
  tasks: [],
  activity: {},
  notices: {},
  messages: [],
  reports: [],
  runs: {},
  snapshotTick: {},
  activePane: null,
  focusPane: null,
  reviewing: null,
  async load(projectId, keep = false) {
    if (!keep) set({ projectId, panes: [], tasks: [], activity: {}, notices: {}, messages: [], reports: [], runs: {}, snapshotTick: {}, activePane: null, reviewing: null });
    try {
      const [profiles, panes, tasks, activity, messages, reports, notices] = await Promise.all([
        connection.request('agents.profiles', {}),
        connection.request('panes.list', { projectId }),
        connection.request('tasks.list', { projectId }),
        connection.request('panes.activity', { projectId }),
        connection.request('messages.list', { projectId }),
        connection.request('reports.list', { projectId }),
        connection.request('panes.notices', { projectId }),
      ]);
      if (get().projectId !== projectId) return;
      const running = panes.filter((p) => p.status === 'running');
      const active = keep ? get().activePane : null;
      set({
        profiles,
        panes,
        tasks,
        messages,
        reports,
        activity: Object.fromEntries(activity.map((a) => [a.paneId, a])),
        notices: Object.fromEntries(notices.map((n) => [n.paneId, n])),
        activePane: panes.some((p) => p.id === active) ? active : ((running.at(-1) ?? panes.at(-1))?.id ?? null),
      });
    } catch (err) {
      fail(err);
    }
  },
  setActive: (id) => set({ activePane: id, focusPane: id }),
  openReview: (reviewing) => {
    set({ reviewing });
    useApp.getState().setPage('reports');
  },
  async createPane(opts) {
    const projectId = get().projectId;
    if (!projectId) return null;
    try {
      const pane = await connection.request('panes.create', { projectId, ...opts }, 180_000);
      set((s) => ({ panes: upsert(s.panes, pane), activePane: pane.id, focusPane: pane.id }));
      return pane;
    } catch (err) {
      return fail(err);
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
        return { panes, activity, activePane: s.activePane === id ? (panes.at(-1)?.id ?? null) : s.activePane };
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
  async assignTask(id, paneId) {
    try {
      const task = await connection.request('tasks.assign', { id, paneId });
      set((s) => ({ tasks: upsert(s.tasks, task), activePane: paneId }));
    } catch (err) {
      fail(err);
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
}));

let wired = false;
/** Keep the agents store in sync with server events. Call once after connecting. */
export function wireAgentEvents(): void {
  if (wired) return;
  wired = true;
  // Whatever happened while we were away was not sent again: fetch it.
  let dropped = false;
  connection.onStatus((st) => {
    if (st === 'closed') dropped = true;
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
        return { panes, activePane: s.activePane === pane.id ? (panes.at(-1)?.id ?? null) : s.activePane };
      });
      return;
    }
    useAgents.setState((s) => ({ panes: upsert(s.panes, pane) }));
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

/** MIME type for dragging snippets onto agent panes. */
export const SNIPPET_DRAG_TYPE = 'application/x-cic-snippets';

export interface DraggedSnippets {
  ids: string[];
  labels: string[];
}

export function setSnippetDrag(e: React.DragEvent, data: DraggedSnippets): void {
  e.dataTransfer.setData(SNIPPET_DRAG_TYPE, JSON.stringify(data));
  e.dataTransfer.setData('text/plain', data.labels.join(', '));
  e.dataTransfer.effectAllowed = 'copy';
}

export function readSnippetDrag(e: React.DragEvent): DraggedSnippets | null {
  const raw = e.dataTransfer.getData(SNIPPET_DRAG_TYPE);
  if (!raw) return null;
  try {
    const d = JSON.parse(raw) as DraggedSnippets;
    return Array.isArray(d.ids) ? d : null;
  } catch {
    return null;
  }
}
