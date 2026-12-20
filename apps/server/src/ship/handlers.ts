import type { Handlers } from '../rpc.js';
import { person } from '../team/handlers.js';
import type { Scope } from '../rpc.js';
import type { By, ShipService } from './service.js';

type ShipHandlers = Pick<Handlers, Extract<keyof Handlers, `ship.${string}` | `git.${string}`>>;

export function createShipHandlers(ship: ShipService, audit: (userId: string, action: string, detail: string) => void): ShipHandlers {
  const by = (scope: Scope): By => {
    const { userId, name } = person(scope);
    return { userId, name };
  };
  return {
    'ship.status': ({ paneId }) => ship.status(paneId),
    'ship.waiting': ({ projectId }) => ship.waiting(projectId),
    'ship.commit': ({ paneId, message }) => ship.commit(paneId, message),
    'ship.push': ({ paneId, override }, scope) => ship.push(paneId, override, by(scope)),
    'ship.pr': ({ paneId, ...opts }, scope) => ship.pr(paneId, { ...opts, by: by(scope) }),
    'ship.merge': ({ paneId, base, override }, scope) => ship.merge(paneId, base, override, by(scope)),
    'ship.approveTogether': ({ paneId, signatures }, scope) => ship.approveTogether(paneId, signatures, by(scope)),
    'ship.mergeTogether': ({ paneId, base }, scope) => ship.mergeTogether(paneId, base, by(scope)),
    'git.provider': () => ship.provider(),
    'git.setProvider': ({ kind }) => ship.setProvider(kind),
    'git.setToken': ({ token }, scope) => {
      audit(person(scope).userId, 'github.token', 'stored');
      return ship.setToken(token);
    },
    'git.deleteToken': (_p, scope) => {
      audit(person(scope).userId, 'github.token', 'removed');
      return ship.deleteToken();
    },
  };
}
