import { describe, expect, it, vi } from 'vitest';
import { RpcError } from '../src/errors.js';
import { dispatch, type Handlers } from '../src/rpc.js';

const handlers = {
  'system.info': () => ({ version: '1', node: 'v', platform: 'p', pid: 1, startedAt: 0, cicHome: '/h' }),
  'projects.list': () => [],
  'projects.add': ({ path }: { path: string }) => {
    if (path === '/boom') throw new Error('secret internal detail');
    throw new RpcError('not_found', `Folder does not exist: ${path}`);
  },
  'projects.remove': () => ({ removed: true }),
  'projects.open': () => {
    throw new RpcError('not_found', 'Unknown project: x');
  },
} as unknown as Handlers;

const log = { error: vi.fn() };
const OWNER = { kind: 'user', userId: 'u1', role: 'owner', name: 'Ann' } as const;
const MEMBER = { kind: 'user', userId: 'u2', role: 'member', name: 'Bob' } as const;
const send = (o: unknown) => dispatch(JSON.stringify(o), handlers, log, OWNER);

describe('dispatch', () => {
  it('returns results for valid requests', async () => {
    expect(await send({ t: 'req', id: '1', method: 'projects.list', params: {} })).toEqual({
      t: 'res', id: '1', ok: true, result: [],
    });
    // params may be omitted for parameterless methods
    expect(await send({ t: 'req', id: '2', method: 'projects.list' })).toMatchObject({ ok: true });
  });

  it('rejects malformed input without throwing', async () => {
    expect(await dispatch('{not json', handlers, log, OWNER)).toMatchObject({ ok: false, error: { code: 'bad_request' } });
    expect(await send({ t: 'nope', id: '3' })).toMatchObject({ id: '3', ok: false, error: { code: 'bad_request' } });
    expect(await send({ t: 'req', id: '4', method: 'rm.rf' })).toMatchObject({ ok: false, error: { code: 'unknown_method' } });
    // prototype keys must not be treated as methods
    expect(await send({ t: 'req', id: '5', method: 'toString' })).toMatchObject({ ok: false, error: { code: 'unknown_method' } });
  });

  it('validates params strictly', async () => {
    expect(await send({ t: 'req', id: '6', method: 'projects.add', params: {} })).toMatchObject({
      ok: false, error: { code: 'invalid_params' },
    });
    expect(await send({ t: 'req', id: '7', method: 'projects.list', params: { extra: 1 } })).toMatchObject({
      ok: false, error: { code: 'invalid_params' },
    });
  });

  it('passes RpcError messages through but hides internal errors', async () => {
    expect(await send({ t: 'req', id: '8', method: 'projects.add', params: { path: '/x' } })).toEqual({
      t: 'res', id: '8', ok: false, error: { code: 'not_found', message: 'Folder does not exist: /x' },
    });
    const res = await send({ t: 'req', id: '9', method: 'projects.add', params: { path: '/boom' } });
    expect(res).toMatchObject({ ok: false, error: { code: 'internal' } });
    expect(JSON.stringify(res)).not.toContain('secret internal detail');
    expect(log.error).toHaveBeenCalled();
  });

  it('keeps owner-only methods away from members', async () => {
    const req = JSON.stringify({ t: 'req', id: '9', method: 'projects.setTrusted', params: { id: 'p', trusted: true } });
    expect(await dispatch(req, handlers, log, MEMBER)).toMatchObject({ ok: false, error: { code: 'forbidden', message: expect.stringMatching(/owner/) } });
    const invite = JSON.stringify({ t: 'req', id: '10', method: 'team.createInvite', params: { name: 'Eve' } });
    expect(await dispatch(invite, handlers, log, MEMBER)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    // members can still use everything else
    expect(await dispatch(JSON.stringify({ t: 'req', id: '11', method: 'projects.list' }), handlers, log, MEMBER)).toMatchObject({ ok: true });
  });
});
