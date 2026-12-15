import { describe, expect, it } from 'vitest';
import type { Pane } from '@cic/protocol';
import { cancelOutcome, cancelParams } from '../src/agents/cancel';

describe('cancelParams', () => {
  it('sends the reason, trimmed', () => {
    expect(cancelParams('t1', '  Not needed any more \n')).toEqual({ id: 't1', status: 'cancelled', reason: 'Not needed any more' });
  });

  it('leaves the reason out when nothing was typed', () => {
    for (const blank of ['', '   ', '\n\t ']) {
      const params = cancelParams('t1', blank);
      expect(params).toEqual({ id: 't1', status: 'cancelled' });
      expect('reason' in params).toBe(false);
    }
  });
});

describe('cancelOutcome', () => {
  const pane = (id: string, status: Pane['status']) => ({ id, status });
  const panes = [pane('a', 'running'), pane('b', 'exited')];

  it('says the agent is told when its terminal is running', () => {
    expect(cancelOutcome({ paneId: 'a' }, panes)).toBe('Its agent is told right away, with your reason, and stops.');
  });

  it('says nobody is working on it when its agent stopped, is gone, or there never was one', () => {
    const nobody = 'No agent is working on it right now.';
    expect(cancelOutcome({ paneId: 'b' }, panes)).toBe(nobody);
    expect(cancelOutcome({ paneId: 'gone' }, panes)).toBe(nobody);
    expect(cancelOutcome({ paneId: null }, panes)).toBe(nobody);
  });
});
