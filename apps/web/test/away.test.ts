import { describe, expect, it } from 'vitest';
import { arrive, isNews, look } from '../src/lib/away';
import { moment } from '../src/lib/clock';

const MIN = 60_000;
describe('coming back', () => {
  it('is nothing special the first time: nothing is news, nobody was away', () => {
    const v = arrive(null, 1000);
    expect(v).toEqual({ last: 1000, since: 1000, left: null, seen: {} });
    expect(isNews(v, 'a', 900)).toBe(false);
    expect(isNews(v, 'a', 1100)).toBe(true);
  });
  it('starts a new visit after being away, not after a short pause', () => {
    const v = arrive(null, 0);
    const stayed = arrive(v, 10 * MIN);
    expect(stayed).toMatchObject({ since: 0, left: null, last: 10 * MIN });
    const back = arrive(stayed, 60 * MIN);
    expect(back).toMatchObject({ since: 10 * MIN, left: 10 * MIN, last: 60 * MIN });
    expect(isNews(back, 'a', 30 * MIN)).toBe(true);
    expect(isNews(back, 'a', 5 * MIN)).toBe(false);
    // Still the same visit a little later.
    expect(arrive(back, 70 * MIN).left).toBe(10 * MIN);
  });
  it('makes a part old news once you looked at it, and only that part', () => {
    const v = look(arrive(arrive(null, 0), 60 * MIN), 'a', 61 * MIN);
    expect(isNews(v, 'a', 30 * MIN)).toBe(false);
    expect(isNews(v, 'a', 62 * MIN)).toBe(true);
    expect(isNews(v, 'b', 30 * MIN)).toBe(true);
  });
  it('does not remember every part forever', () => {
    let v = arrive(null, 0);
    for (let i = 0; i < 300; i++) v = look(v, `p${i}`, i);
    expect(Object.keys(v.seen)).toHaveLength(200);
    expect(v.seen.p299).toBe(299);
  });
  it('names the moment you left', () => {
    const now = new Date(2026, 5, 10, 14, 0).getTime();
    expect(moment(new Date(2026, 5, 10, 9, 5).getTime(), now)).toMatch(/^today at /);
    expect(moment(new Date(2026, 5, 9, 23, 0).getTime(), now)).toMatch(/^yesterday at /);
    expect(moment(new Date(2026, 5, 6, 9, 0).getTime(), now)).toMatch(/^Saturday at /);
    expect(moment(new Date(2026, 4, 6, 9, 0).getTime(), now)).toMatch(/6/);
  });
});
