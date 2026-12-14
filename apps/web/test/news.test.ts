import { describe, expect, it } from 'vitest';
import { News, sentence, type Moment } from '../src/agents/news';

const quiet: Moment = { agents: [], handoffs: [], runs: [], tasks: [], reports: [], here: null };
const server = (state: Moment['agents'][number]['state']): Moment['agents'] => [{ id: 'p', where: 'server', state }];
const names = (p: string | null) => (p === null ? 'you' : p || 'Origin');
/** Feeds looks, one a second, and collects what would be said. */
const listen = (...moments: Partial<Moment>[]) => {
  const n = new News(names);
  return moments.flatMap((m) => n.next({ ...quiet, ...m }));
};

describe('what is said out loud', () => {
  it('is nothing about agents that only work', () => {
    expect(listen({}, { agents: server('starting') }, { agents: server('working') }, { agents: server('ready') }, { agents: server('working') })).toEqual([]);
  });

  it('is an agent that needs you, once, and not a flicker', () => {
    const asks = { agents: server('asking') };
    expect(listen({}, asks, { agents: server('working') })).toEqual([]);
    expect(listen({}, asks, asks, asks, asks)).toEqual(['server needs you: it is asking something.']);
    expect(listen({}, asks, asks, { agents: server('working') }, asks, asks)).toHaveLength(2);
  });

  it('is not what was already so when the page opened', () => {
    const asks = { agents: server('asking'), runs: [{ id: 'r', paneId: null, status: 'failed' as const }] };
    expect(listen(asks, asks, asks)).toEqual([]);
  });

  it('is a handoff leaving, arriving and failing', () => {
    const h = (state: Moment['handoffs'][number]['state'], reason: string | null = null) => ({ handoffs: [{ id: 'h', kind: 'work' as const, title: 'Add a check', fromPart: '', toPart: 'server', state, reason }] });
    expect(listen({}, h('queued'), h('sending'), h('delivered'), h('delivered'))).toEqual(['On its way from Origin to server: Add a check.', 'server has it: Add a check.']);
    expect(listen({}, h('queued'), h('failed', 'The agent stopped.')).at(-1)).toBe('What was handed to server did not arrive: Add a check. The agent stopped.');
  });

  it('is checks that finish and work that is ready', () => {
    const run = (status: 'running' | 'passed') => ({ agents: server('working'), runs: [{ id: 'r', paneId: 'p', status }] });
    expect(listen({}, run('running'), run('passed'), run('passed'))).toEqual(['Checks passed in server.']);
    const task = (status: 'working' | 'verifying') => ({ tasks: [{ id: 't', number: 3, title: 'Add a check', status }] });
    expect(listen(task('working'), task('verifying'))).toEqual(['T-3 is ready to review: Add a check.']);
  });

  it('is the agent in front of you finishing, but not your own typing', () => {
    const at = (state: 'working' | 'ready', typing = false) => ({ agents: server(state), here: { id: 'p', typing } });
    const works = [at('working'), at('working'), at('working'), at('working')];
    const rests = [at('ready'), at('ready'), at('ready'), at('ready'), at('ready')];
    expect(listen({ here: { id: 'p', typing: false } }, ...works, ...rests)).toEqual(['server has finished and waits for you.']);
    expect(listen({ here: { id: 'p', typing: false } }, ...works.map(() => at('working', true)), ...rests)).toEqual([]);
  });

  it('stays short when much happens at once', () => {
    expect(sentence(['a.', 'b.', 'c.', 'd.', 'e.', 'f.'])).toBe('a. b. c. d. And 2 more changes.');
  });
});
