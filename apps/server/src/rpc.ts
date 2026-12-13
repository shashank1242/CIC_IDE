import { z } from 'zod';
import {
  Methods,
  RequestMessage,
  isAgentMethod,
  isMethodName,
  isOwnerOnly,
  type Role,
  type MethodName,
  type MethodResult,
  type ServerMessage,
} from '@cic/protocol';
import { RpcError } from './errors.js';

/** A person: the owner (holds the daemon token) or a member (invite / GitHub). */
/** `conn` names one browser tab's connection (absent for HTTP calls). */
export type UserScope = { kind: 'user'; userId: string; role: Role; name: string; conn?: string; sessionId?: string };
/** Who is calling: a person's browser session, or one agent pane (scoped to its project). */
export type Scope = UserScope | { kind: 'agent'; paneId: string; projectId: string };

export type Handlers = {
  [M in MethodName]: (
    params: z.infer<(typeof Methods)[M]['params']>,
    scope: Scope,
  ) => MethodResult<M> | Promise<MethodResult<M>>;
};

export type Logger = { error: (obj: unknown, msg?: string) => void };

/**
 * Turn one raw WebSocket frame into exactly one response message.
 * Never throws: every failure becomes an error response.
 */
export async function dispatch(
  raw: string,
  handlers: Handlers,
  log: Logger,
  scope: Scope,
): Promise<ServerMessage> {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return { t: 'res', id: '?', ok: false, error: { code: 'bad_request', message: 'Malformed JSON' } };
  }
  const req = RequestMessage.safeParse(json);
  if (!req.success) {
    const id = typeof (json as { id?: unknown })?.id === 'string' ? (json as { id: string }).id : '?';
    return { t: 'res', id, ok: false, error: { code: 'bad_request', message: 'Malformed request envelope' } };
  }
  const { id, method } = req.data;
  if (!isMethodName(method)) {
    return { t: 'res', id, ok: false, error: { code: 'unknown_method', message: `Unknown method: ${method}` } };
  }
  // Agent tokens may only call agent.* methods; agent.* needs an agent token.
  if ((scope.kind === 'agent') !== isAgentMethod(method)) {
    return { t: 'res', id, ok: false, error: { code: 'forbidden', message: `Not allowed: ${method}` } };
  }
  if (isOwnerOnly(method) && !(scope.kind === 'user' && scope.role === 'owner')) {
    return { t: 'res', id, ok: false, error: { code: 'forbidden', message: 'Only the owner of this CIC can do that.' } };
  }
  const parsed = Methods[method].params.safeParse(req.data.params ?? {});
  if (!parsed.success) {
    return {
      t: 'res',
      id,
      ok: false,
      error: { code: 'invalid_params', message: z.prettifyError(parsed.error) },
    };
  }
  try {
    const handler = handlers[method] as (p: unknown, s: Scope) => unknown;
    const result = await handler(parsed.data, scope);
    return { t: 'res', id, ok: true, result };
  } catch (err) {
    if (err instanceof RpcError) {
      return { t: 'res', id, ok: false, error: { code: err.code, message: err.message } };
    }
    log.error({ err, method }, 'rpc handler failed');
    return { t: 'res', id, ok: false, error: { code: 'internal', message: 'Internal error (see daemon log)' } };
  }
}
