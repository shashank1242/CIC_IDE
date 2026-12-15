import type { Presence, User } from '@cic/protocol';
import { useApp } from '../store';
import { useAgents } from '../agents/store';
import { useTeam } from './store';
import { PAGE_IDS } from '../lib/place';

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join('') || '?';

const PAGE_NAMES: Record<string, string> = { universe: 'Universe', tasks: 'Tasks', reports: 'Reports', skills: 'Skills', settings: 'Settings', team: 'Team', start: 'start screen' };

function where(p: Presence): string {
  const projects = useApp.getState().projects;
  const project = p.projectId ? projects.find((x) => x.id === p.projectId)?.name : null;
  const parts = [project, p.page ? PAGE_NAMES[p.page] ?? p.page : null].filter(Boolean);
  if (p.part) parts.push(p.part.replace(/#.*$/, ''));
  if (p.editingSnippetId) parts.push('editing a snippet');
  return parts.join(' · ') || 'online';
}

/** Go to where a teammate is: their project, page and selected snippet. */
export async function follow(p: Presence): Promise<void> {
  const app = useApp.getState();
  const page = PAGE_IDS.find((x) => x === p.page);
  if (p.projectId && p.projectId !== app.currentProjectId) await app.openProject(p.projectId, page);
  if (p.projectId && page) app.setPage(page);
  if (p.part !== null && p.page === 'universe') {
    // A place can have several terminals: the one they are looking at.
    if (p.paneId) useAgents.setState({ activePane: p.paneId });
    // And see it the way they do: as terminals, or as the code.
    if (p.look) app.setLook(p.look);
    app.goTo(p.part);
  }
}

export function Avatar({ user, presence, me }: { user: Pick<User, 'name' | 'color'>; presence?: Presence; me?: boolean }) {
  return (
    <button
      className={`avatar ${me ? 'me' : ''}`}
      style={{ background: user.color }}
      title={me ? `${user.name} (you)` : `${user.name}: ${presence ? where(presence) : 'online'}. Click to follow.`}
      onClick={me || !presence ? undefined : () => void follow(presence)}
      aria-label={me ? `${user.name} (you)` : `Follow ${user.name}`}
    >
      {initials(user.name)}
    </button>
  );
}

/** Who's online, in their colours. Hidden when you're alone. */
export function PresenceBar() {
  const me = useTeam((s) => s.me);
  const presence = useTeam((s) => s.presence);
  const users = useTeam((s) => s.users);
  if (!me) return null;
  const others = presence.filter((p) => p.userId !== me.id);
  if (others.length === 0 && users.filter((u) => !u.disabled).length <= 1) return null;
  return (
    <div className="presence" aria-label="Who's online">
      {others.map((p) => (
        <Avatar key={p.userId} user={{ name: p.name, color: p.color }} presence={p} />
      ))}
      <Avatar user={me} me />
    </div>
  );
}
