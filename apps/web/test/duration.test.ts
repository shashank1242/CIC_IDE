import { describe, expect, it } from 'vitest';
import { workedFor } from '../src/agents/duration';

const MIN = 60_000;

describe('workedFor', () => {
  it('says nothing for a task nobody worked on yet', () => {
    expect(workedFor({ workedMs: 0, workingSince: null }, 0)).toBeNull();
  });

  it('reads like a person would say it', () => {
    const at = (m: number) => workedFor({ workedMs: m * MIN, workingSince: null }, 0);
    expect(at(0.5)).toBe('under 1 min');
    expect(at(12)).toBe('12 min');
    expect(at(60)).toBe('1 h');
    expect(at(65.9)).toBe('1 h 5 min');
    expect(at(27 * 60 + 3)).toBe('27 h 3 min');
  });

  it('counts up while an agent is at it, and never down', () => {
    expect(workedFor({ workedMs: 12 * MIN, workingSince: 1000 }, 1000 + 53 * MIN)).toBe('1 h 5 min');
    expect(workedFor({ workedMs: 0, workingSince: 1000 }, 1000)).toBe('under 1 min');
    expect(workedFor({ workedMs: 3 * MIN, workingSince: 5000 }, 1000)).toBe('3 min');
  });
});
