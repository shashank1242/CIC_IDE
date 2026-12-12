import type { Handlers } from '../rpc.js';
import { person } from '../team/handlers.js';
import type { ShipService } from './service.js';

type ShipHandlers = Pick<Handlers, Extract<keyof Handlers, `ship.${string}` | `git.${string}`>>;

export function createShipHandlers(ship: ShipService): ShipHandlers {
  return {
    'ship.status': ({ paneId }) => ship.status(paneId),
    'ship.commit': ({ paneId, message }) => ship.commit(paneId, message),
    'ship.push': ({ paneId, override }) => ship.push(paneId, override),
    'ship.pr': ({ paneId, ...opts }, scope) => ship.pr(paneId, { ...opts, by: person(scope).name }),
    'ship.merge': ({ paneId, base, override }, scope) => ship.merge(paneId, base, override, person(scope).name),
    'git.provider': () => ship.provider(),
    'git.setProvider': ({ kind }) => ship.setProvider(kind),
    'git.setToken': ({ token }) => ship.setToken(token),
    'git.deleteToken': () => ship.deleteToken(),
  };
}
