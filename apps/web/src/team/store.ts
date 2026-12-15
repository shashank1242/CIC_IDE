import { create } from 'zustand';
import { Topics, type PaneLock, type Presence, type PresenceState, type User } from '@cic/protocol';
import { connection, useApp } from '../store';
import { useAgents } from '../agents/store';

interface TeamState {
  me: User | null;
  users: User[];
  /** Everyone online and where they are (includes me). */
  presence: Presence[];
  /** paneId -> who holds its keyboard */
  locks: Record<string, PaneLock>;
  /** What I'm looking at in the universe (set by the universe view / inspector). */
  mySnippet: string | null;
  myEditing: string | null;
  load(): Promise<void>;
  setMySnippet(id: string | null): void;
  setMyEditing(id: string | null): void;
}

export const useTeam = create<TeamState>((set) => ({
  me: null,
  users: [],
  presence: [],
  locks: {},
  mySnippet: null,
  myEditing: null,
  async load() {
    const [me, users, presence, locks] = await Promise.all([
      connection.request('team.me', {}),
      connection.request('team.users', {}),
      connection.request('presence.list', {}),
      connection.request('panes.locks', {}),
    ]);
    set({ me, users, presence, locks: Object.fromEntries(locks.map((l) => [l.paneId, l])) });
  },
  setMySnippet: (mySnippet) => set({ mySnippet }),
  setMyEditing: (myEditing) => set({ myEditing }),
}));

export const isOwner = () => useTeam.getState().me?.role === 'owner';

/** Teammates (not me) currently online. */
export function others(presence: Presence[], me: User | null): Presence[] {
  return presence.filter((p) => p.userId !== me?.id);
}

/** A name for whoever created a task: a person ("user:<id>") or an agent pane. */
export function creatorName(createdBy: string, users: User[]): string | null {
  if (!createdBy.startsWith('user:')) return null;
  return users.find((u) => u.id === createdBy.slice(5))?.name ?? 'someone';
}

function currentPresence(): PresenceState {
  const app = useApp.getState();
  const t = useTeam.getState();
  const inProject = Boolean(app.currentProjectId);
  return {
    projectId: app.currentProjectId,
    page: inProject ? app.page : 'start',
    part: inProject && app.page === 'universe' ? app.part : null,
    snippetId: inProject ? t.mySnippet : null,
    editingSnippetId: inProject ? t.myEditing : null,
    // The terminal in view. Moving to another pane lets go of one you were typing in.
    paneId: inProject && app.page === 'universe' && !app.list ? useAgents.getState().activePane : null,
    look: inProject && app.page === 'universe' ? app.look : null,
  };
}

let wired = false;
let timer: ReturnType<typeof setTimeout> | null = null;
let lastSent = '';

function publish(force = false) {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    timer = null;
    if (connection.status !== 'open') return;
    const state = currentPresence();
    const key = JSON.stringify(state);
    if (!force && key === lastSent) return;
    lastSent = key;
    void connection.request('presence.update', state).catch(() => undefined);
  }, 150);
}

/** Keep team state in sync and publish my presence. Call once after sign-in. */
export function wireTeam(): void {
  if (wired) return;
  wired = true;
  connection.onStatus((s) => {
    if (s !== 'open') return;
    void useTeam.getState().load().catch(() => undefined);
    lastSent = '';
    publish(true);
  });
  if (connection.status === 'open') {
    void useTeam.getState().load().catch(() => undefined);
    publish(true);
  }
  connection.on(Topics.usersChanged, (data) => {
    const users = data as User[];
    const me = useTeam.getState().me;
    useTeam.setState({ users, me: me ? (users.find((u) => u.id === me.id) ?? me) : me });
  });
  connection.on(Topics.presence, (data) => useTeam.setState({ presence: data as Presence[] }));
  connection.on(Topics.paneLock, (data) => {
    const l = data as PaneLock;
    useTeam.setState((s) => ({ locks: { ...s.locks, [l.paneId]: l } }));
  });
  // Publish when anything that makes up my presence changes.
  useApp.subscribe((s, prev) => {
    if (s.currentProjectId !== prev.currentProjectId || s.page !== prev.page || s.part !== prev.part || s.list !== prev.list || s.look !== prev.look) publish();
  });
  useAgents.subscribe((s, prev) => {
    if (s.activePane !== prev.activePane) publish();
  });
  useTeam.subscribe((s, prev) => {
    if (s.mySnippet !== prev.mySnippet || s.myEditing !== prev.myEditing) publish();
  });
}
