import { Topics } from '@cic/protocol';
import { RpcError } from '../errors.js';
import type { Hub } from '../hub.js';
import type { Handlers, Scope, UserScope } from '../rpc.js';
import type { AgentStore } from '../agents/store.js';
import type { CoeditService } from './coedit.js';
import type { LiveTeam } from './live.js';
import type { SharingService } from './sharing.js';
import type { TeamStore } from './store.js';
import type { Viewers } from './viewers.js';

type TeamHandlers = Pick<
  Handlers,
  Extract<keyof Handlers, `team.${string}` | `presence.${string}` | `sharing.${string}` | `coedit.${string}`> | 'panes.locks' | 'panes.release' | 'panes.takeover'
>;

export interface TeamHandlerDeps {
  team: TeamStore;
  live: LiveTeam;
  hub: Hub;
  sharing: SharingService;
  agents: AgentStore;
  coedit: CoeditService;
  viewers: Viewers;
}

export function person(scope: Scope): UserScope {
  if (scope.kind !== 'user') throw new RpcError('forbidden', 'People only');
  return scope;
}

export function createTeamHandlers({ team, live, hub, sharing, agents, coedit, viewers }: TeamHandlerDeps): TeamHandlers {
  const usersChanged = () => hub.broadcast(Topics.usersChanged, team.list());
  const me = (scope: Scope) => {
    const u = team.get(person(scope).userId);
    if (!u || u.disabled) throw new RpcError('forbidden', 'Your access was removed.');
    return u;
  };
  /** Co-editing is per browser tab: it needs the tab's live connection. */
  const tab = (scope: Scope) => {
    const conn = person(scope).conn;
    if (!conn) throw new RpcError('bad_request', 'Co-editing needs a live connection');
    return conn;
  };

  return {
    'team.me': (_p, scope) => me(scope),
    'team.users': () => team.list(),
    'team.updateUser': ({ userId, name, color }, scope) => {
      const caller = person(scope);
      if (caller.userId !== userId && caller.role !== 'owner') throw new RpcError('forbidden', 'You can only change your own name and colour.');
      const user = team.update(userId, { ...(name !== undefined ? { name } : {}), ...(color !== undefined ? { color } : {}) });
      live.userChanged(user);
      usersChanged();
      return user;
    },

    'presence.update': (state, scope) => {
      live.updatePresence(me(scope), state);
      return { ok: true };
    },
    'presence.list': () => live.listPresence(),

    'panes.locks': () => live.listLocks(),
    'panes.release': ({ paneId }, scope) => ({ ok: live.release(paneId, person(scope).userId) }),
    'panes.takeover': ({ paneId }, scope) => {
      const owner = me(scope);
      agents.requirePane(paneId);
      const prev = live.takeover(paneId, owner);
      viewers.typed(paneId, person(scope).conn ?? owner.id);
      team.audit(owner.id, 'pane.takeover', `${agents.pane(paneId)?.title ?? paneId}${prev ? ` (from ${prev})` : ''}`);
      return live.lockOf(paneId);
    },

    // ------------------------------------------------------------ live co-editing
    'coedit.join': ({ projectId, snippetId }, scope) => coedit.join(me(scope), tab(scope), projectId, snippetId),
    'coedit.update': ({ roomId, update }, scope) => {
      coedit.update(tab(scope), roomId, update);
      return { ok: true };
    },
    'coedit.cursor': ({ roomId, anchor, head }, scope) => {
      coedit.cursor(tab(scope), roomId, anchor, head);
      return { ok: true };
    },
    'coedit.leave': ({ roomId }, scope) => {
      coedit.leave(tab(scope), roomId);
      return { ok: true };
    },
    'coedit.save': ({ roomId }, scope) => coedit.save(me(scope), tab(scope), roomId),
    'coedit.discard': ({ roomId }, scope) => {
      coedit.discard(tab(scope), roomId);
      return { ok: true };
    },

    // ------------------------------------------------------------ owner: people
    'team.invites': () => team.invites(),
    'team.createInvite': ({ name, hours }, scope) => {
      const res = team.createInvite(person(scope).userId, name, hours ?? 24);
      team.audit(person(scope).userId, 'invite.create', `for ${name}, valid ${hours ?? 24} h`);
      return res;
    },
    'team.revokeInvite': ({ id }, scope) => {
      team.revokeInvite(id);
      team.audit(person(scope).userId, 'invite.revoke', id);
      return { ok: true };
    },
    'team.revokeUser': ({ userId }, scope) => {
      const user = team.disable(userId);
      // Their connections end now; anything they held is released.
      hub.closeUser(userId, 'Your access to this CIC was removed.');
      live.userLeft(userId);
      team.audit(person(scope).userId, 'user.revoke', user.name);
      usersChanged();
      return { ok: true };
    },
    'team.github': () => team.github(),
    'team.setGithub': (v, scope) => {
      const saved = team.setGithub(v);
      for (const u of team.removedFromGithub()) {
        hub.closeUser(u.id, 'Your GitHub account was taken off the list for this CIC.');
        live.userLeft(u.id);
      }
      usersChanged();
      team.audit(person(scope).userId, 'github.settings', `client ${saved.clientId ? 'set' : 'cleared'}; ${saved.allowed.length} allowed login(s)`);
      return saved;
    },
    'team.audit': ({ limit }) => team.auditLog(limit ?? 100),

    // ------------------------------------------------------------ owner: sharing
    'sharing.status': () => sharing.status(),
    'sharing.setOrigins': async ({ origins }, scope) => {
      const s = await sharing.setOrigins(origins);
      team.audit(person(scope).userId, 'sharing.origins', s.publicOrigins.join(', ') || '(none)');
      return s;
    },
    'sharing.tailscaleOn': async (_p, scope) => {
      const s = await sharing.tailscaleOn();
      team.audit(person(scope).userId, 'sharing.tailscale', `on: ${s.tailscale.url ?? ''}`);
      return s;
    },
    'sharing.tailscaleOff': async (_p, scope) => {
      const s = await sharing.tailscaleOff();
      team.audit(person(scope).userId, 'sharing.tailscale', 'off');
      return s;
    },
    'sharing.lanOn': async ({ address, port }, scope) => {
      const s = await sharing.lanOn(address, port);
      team.audit(person(scope).userId, 'sharing.lan', `on: ${s.lan.url ?? ''}`);
      return s;
    },
    'sharing.lanOff': async (_p, scope) => {
      const s = await sharing.lanOff();
      team.audit(person(scope).userId, 'sharing.lan', 'off');
      return s;
    },
  };
}
