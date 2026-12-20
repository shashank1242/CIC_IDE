import { create } from 'zustand';
import { Topics, type IndexStatus, type Project } from '@cic/protocol';
import { Connection, daemonSocketUrl, type ConnectionStatus } from './lib/connection';
import { hasSession } from './lib/session';
import { placeHash, readPlace, type Page } from './lib/place';
import { settle, swap } from './lib/motion';

export type { Page };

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

export type Look = 'terminals' | 'code';
const LOOK_KEY = 'cic.look';
function readLook(): Look {
  try {
    return localStorage.getItem(LOOK_KEY) === 'code' ? 'code' : 'terminals';
  } catch {
    return 'terminals';
  }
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
  /** The part of the project whose terminal is in the middle. Kept while you look at other pages. */
  part: string;
  /** The project shows as a plain list of its code instead of terminals. */
  list: boolean;
  setList(list: boolean): void;
  /** Go to a part, from anywhere. `settled`: the address was an alias of it, so don't add a step to Back. */
  goTo(part: string, settled?: boolean): void;
  /** Terminals, or the code itself, in the universe. Remembered in this browser. */
  look: Look;
  setLook(look: Look): void;
  /** Go to a snippet's own place. */
  showSnippet(id: string): void;
  setAuth(a: AppState['auth']): void;
  setPage(p: Page): void;
  setError(e: string | null): void;
  /** Resolves once the project is open (or an error is showing). */
  openProject(id: string, page?: Page): Promise<void>;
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

/** Put where we are in the address. `push`: the browser's Back button returns to where we were. */
function write(how: 'push' | 'replace') {
  const { currentProjectId, page, part } = useApp.getState();
  const hash = placeHash({ projectId: currentProjectId, page, part });
  if (location.hash === hash) return;
  history[how === 'push' ? 'pushState' : 'replaceState'](null, '', hash || location.pathname + location.search);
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
  look: readLook(),
  setLook: (look) => {
    settle();
    if (look === get().look) return;
    swap(() => set({ look }));
    try {
      localStorage.setItem(LOOK_KEY, look);
    } catch {
      /* private mode: until the page is closed */
    }
  },
  part: '',
  list: false,
  setList: (list) => {
    settle();
    if (list !== get().list) swap(() => set({ list }));
  },
  goTo: (part, settled = false) => {
    settle();
    if (part === get().part && get().page === 'universe') return get().setList(false);
    // From another page or the list, the view changes as a whole; between terminals, they travel (see flight.ts).
    const go = () => {
      set({ part, page: 'universe', list: false });
      write(settled ? 'replace' : 'push');
    };
    if (get().page !== 'universe' || get().list) swap(go);
    else go();
  },
  showSnippet: (snippetId) => {
    const projectId = get().currentProjectId;
    if (!projectId) return;
    connection.request('parts.locate', { projectId, snippetId }).then(
      ({ part }) => (part === null ? set({ error: 'That snippet is no longer in the code: it was removed or renamed.' }) : get().goTo(part)),
      (err) => set({ error: message(err) }),
    );
  },
  setAuth: (auth) => set({ auth }),
  setPage: (page) => {
    settle();
    if (page === get().page) return;
    swap(() => {
      set({ page });
      write('push');
    });
  },
  setError: (error) => set({ error }),
  async openProject(id, page = 'universe') {
    try {
      await connection.request('projects.open', { id });
      const status = await connection.request('index.status', { projectId: id });
      const at = readPlace(location.hash);
      set((s) => ({
        currentProjectId: id,
        page,
        part: at.projectId === id ? at.part : '',
        error: null,
        indexStatus: { ...s.indexStatus, [id]: status },
      }));
      write('push');
      if (at.projectId === id && at.snippetId) get().showSnippet(at.snippetId);
    } catch (err) {
      set({ error: message(err) });
    }
  },
  closeProject: () => {
    set({ currentProjectId: null, part: '' });
    write('push');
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

/** Show what the address says (a refresh, a link, or the browser's Back and Forward). */
function goToAddress() {
  settle();
  const at = readPlace(location.hash);
  const { currentProjectId, projects, openProject } = useApp.getState();
  if (!at.projectId) return useApp.setState({ currentProjectId: null, part: '' });
  if (at.projectId !== currentProjectId) {
    if (projects.some((p) => p.id === at.projectId)) void openProject(at.projectId, at.page);
    return;
  }
  const show = () => useApp.setState({ page: at.page, list: false, ...(at.page === 'universe' ? { part: at.part } : {}) });
  const { page, list } = useApp.getState();
  if (page !== at.page || list) swap(show);
  else show();
  if (at.snippetId) useApp.getState().showSnippet(at.snippetId);
}

let wired = false;

/** Wire the connection into the store (once) and connect. Call after sign-in. */
export function startConnection(): void {
  if (wired) {
    connection.start();
    return;
  }
  wired = true;
  window.addEventListener('popstate', goToAddress);
  // Browsers can keep a page you left, connection included: to teammates you would still be here, holding a keyboard.
  window.addEventListener('pagehide', () => connection.stop());
  window.addEventListener('pageshow', (e) => e.persisted && useApp.getState().auth === 'signed-in' && connection.start());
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
          // A link, or a refresh: back to where it points.
          if (!useApp.getState().currentProjectId) goToAddress();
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
