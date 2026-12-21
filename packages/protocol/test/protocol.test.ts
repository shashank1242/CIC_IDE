import { describe, expect, it } from 'vitest';
import { Methods, Project, RequestMessage, ServerMessage, isMethodName } from '../src/index.js';

describe('protocol', () => {
  it('recognises only declared methods', () => {
    expect(isMethodName('projects.list')).toBe(true);
    expect(isMethodName('constructor')).toBe(false);
    expect(isMethodName('__proto__')).toBe(false);
  });

  it('validates request envelopes', () => {
    expect(RequestMessage.safeParse({ t: 'req', id: '1', method: 'x' }).success).toBe(true);
    expect(RequestMessage.safeParse({ t: 'req', id: '', method: 'x' }).success).toBe(false);
    expect(RequestMessage.safeParse({ t: 'req', id: 'x'.repeat(65), method: 'x' }).success).toBe(false);
  });

  it('parses every server message shape', () => {
    expect(ServerMessage.safeParse({ t: 'res', id: '1', ok: true, result: 1 }).success).toBe(true);
    expect(
      ServerMessage.safeParse({ t: 'res', id: '1', ok: false, error: { code: 'internal', message: 'm' } }).success,
    ).toBe(true);
    expect(ServerMessage.safeParse({ t: 'evt', topic: 'a', data: null }).success).toBe(true);
    expect(
      ServerMessage.safeParse({ t: 'res', id: '1', ok: false, error: { code: 'made_up', message: 'm' } }).success,
    ).toBe(false);
  });

  it('round-trips a project', () => {
    const p = {
      id: 'i', name: 'n', root: '/r', source: { kind: 'git', url: 'https://x/y.git' },
      trusted: false, addedAt: 1, lastOpenedAt: null, agent: null, maxAwake: 6,
    };
    expect(Project.parse(p)).toEqual(p);
    expect(Methods['projects.add'].params.safeParse({ path: '' }).success).toBe(false);
  });
});
