import { create } from 'zustand';
import { Topics, type IndexStatus, type Project } from '@cic/protocol';
import { Connection, daemonSocketUrl, type ConnectionStatus } from './lib/connection';
import { hasSession } from './lib/session';

export type Page = 'universe' | 'tasks' | 'reports' | 'skills' | 'settings' | 'team';

export interface CloneJob {
  jobId: string;
  url: string;
  target: string;
  phase: string;
  percent: number | null;
  state: 'running' | 'done' | 'failed';
  message?: string;
  hint?: string;
  projectId?: string;
}

interface AppState {
  auth: 'checking' | 'signed-in' | 'signed-out';
  /** Why the sign-in screen is showing, when it isn't the first visit. */
  signInNote: string | null;
  status: ConnectionStatus;
  projects: Project[];
  currentProjectId: string | null;
  page: Page;
  error: string | null;
  indexStatus: Record<string, IndexStatus>;
  clone: CloneJob | null;
  setAuth(a: AppState['auth']): void;
  setPage(p: Page): void;
  setError(e: string | null): void;
  openProject(id: string): Promise<void>;
  closeProject(): void;
  addProject(path: string): Promise<void>;
  removeProject(id: string): Promise<void>;
  setTrusted(id: string, trusted: boolean): Promise<void>;
  startClone(url: string, branch: string, submodules: boolean): Promise<void>;
  cancelClone(): Promise<void>;
  clearClone(): void;
}

export const connection = new Connection(daemonSocketUrl());

export function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export const useApp = create<AppState>((set, get) => ({
  auth: 'checking',
  signInNote: null,
  status: 'closed',
  projects: [],
  currentProjectId: null,
  page: 'universe',
  error: null,
  indexStatus: {},
  clone: null,
  setAuth: (auth) => set({ auth }),
  setPage: (page) => set({ page }),
  setError: (error) => set({ error }),
  async openProject(id) {
    try {
      await connection.request('projects.open', { id });
      const status = await connection.request('index.status', { projectId: id });
      set((s) => ({ currentProjectId: id, page: 'universe', error: null, indexStatus: { ...s.indexStatus, [id]: status } }));
      if (!location.hash.startsWith(`#/p/${id}`)) history.replaceState(null, '', `#/p/${id}`);
    } catch (err) {
      set({ error: message(err) });
    }
  },
  closeProject: () => {
    history.replaceState(null, '', location.pathname + location.search);
    set({ currentProjectId: null });
  },
  async addProject(path) {
    try {
      const project = await connection.request('projects.add', { path });
      await get().openProject(project.id);
    } catch (err) {
      set({ error: message(err) });
    }
  },
  async removeProject(id) {
    try {
      await connection.request('projects.remove', { id });
      if (get().currentProjectId === id) set({ currentProjectId: null });
    } catch (err) {
      set({ error: message(err) });
    }
  },
  async setTrusted(id, trusted) {
    try {
      await connection.request('projects.setTrusted', { id, trusted });
    } catch (err) {
      set({ error: message(err) });
    }
  },
  async startClone(url, branch, submodules) {
    try {
      const res = await connection.request('repos.clone', {
        url,
        ...(branch.trim() ? { branch: branch.trim() } : {}),
        ...(submodules ? { submodules: true } : {}),
      });
      if (res.status === 'exists') {
        if (res.projectId) await get().openProject(res.projectId);
        else await get().addProject(res.target);
        return;
      }
      set({ clone: { jobId: res.jobId, url, target: res.target, phase: 'Starting', percent: null, state: 'running' }, error: null });
    } catch (err) {
      set({ error: message(err) });
    }
  },
  async cancelClone() {
    const job = get().clone;
    if (job?.state === 'running') await connection.request('repos.cancel', { jobId: job.jobId }).catch(() => undefined);
  },
  clearClone: () => set({ clone: null }),
}));

let wired = false;

/** Wire the connection into the store (once) and connect. Call after sign-in. */
export function startConnection(): void {
  if (wired) {
    connection.start();
    return;
  }
  wired = true;
  connection.onStatus((status) => {
    useApp.setState({ status });
    if (status === 'closed') {
      // A restarted daemon has a new token, so our cookie no longer works: go back to
      // sign-in instead of retrying forever. (If the daemon is just down, this fetch fails
      // and we keep retrying.)
      void hasSession()
        .then((ok) => {
          if (ok || connection.status === 'open' || useApp.getState().auth !== 'signed-in') return;
          connection.stop();
          useApp.setState({ auth: 'signed-out', signInNote: 'Your session ended: you signed out, your access was removed, or the session expired. Sign in again (owner: the daemon link or "npm run url"; teammates: ask for a new invite).' });
        })
        .catch(() => undefined);
    }
    if (status === 'open') {
      connection
        .request('projects.list', {})
        .then((projects) => {
          useApp.setState({ projects });
          // Deep link / refresh: #/p/<projectId> reopens that project.
          const linked = /^#\/p\/([\w-]+)(\/n\/[0-9a-f]{16})?$/.exec(location.hash)?.[1];
          if (linked && !useApp.getState().currentProjectId && projects.some((p) => p.id === linked)) {
            void useApp.getState().openProject(linked);
          }
        })
        .catch((err) => useApp.setState({ error: message(err) }));
      const current = useApp.getState().currentProjectId;
      if (current) {
        connection
          .request('index.status', { projectId: current })
          .then((st) => useApp.setState((s) => ({ indexStatus: { ...s.indexStatus, [current]: st } })))
          .catch(() => undefined);
      }
    }
  });
  connection.on(Topics.projectsChanged, (data) => {
    const projects = data as Project[];
    const { currentProjectId } = useApp.getState();
    useApp.setState({
      projects,
      currentProjectId: projects.some((p) => p.id === currentProjectId) ? currentProjectId : null,
    });
  });
  connection.on(Topics.indexStatus, (data) => {
    const st = data as IndexStatus;
    useApp.setState((s) => ({ indexStatus: { ...s.indexStatus, [st.projectId]: st } }));
  });
  const sameJob = (d: { jobId: string }) => useApp.getState().clone?.jobId === d.jobId;
  connection.on(Topics.cloneProgress, (data) => {
    const d = data as { jobId: string; phase: string; percent: number | null };
    if (!sameJob(d)) return;
    useApp.setState((s) => ({ clone: s.clone && { ...s.clone, phase: d.phase, percent: d.percent } }));
  });
  connection.on(Topics.cloneDone, (data) => {
    const d = data as { jobId: string; project: Project };
    if (!sameJob(d)) return;
    useApp.setState((s) => ({ clone: s.clone && { ...s.clone, state: 'done', percent: 100, projectId: d.project.id } }));
    void useApp.getState().openProject(d.project.id).then(() => useApp.getState().clearClone());
  });
  connection.on(Topics.cloneFailed, (data) => {
    const d = data as { jobId: string; message: string; hint: string };
    if (!sameJob(d)) return;
    useApp.setState((s) => ({ clone: s.clone && { ...s.clone, state: 'failed', message: d.message, hint: d.hint } }));
  });
  connection.start();
}
