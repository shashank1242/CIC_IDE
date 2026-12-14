import { createRequire } from 'node:module';
import { afterEach, describe, expect, it } from 'vitest';
import type { PartLevel } from '@cic/protocol';

const kept = new Map<string, string>();
Object.assign(globalThis, {
  location: { protocol: 'http:', host: 'localhost', hash: '', pathname: '/', search: '' },
  window: globalThis,
  localStorage: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) },
});
const { contrast, legible } = await import('../src/lib/colour');
const { setLetters, shortcut } = await import('../src/lib/keys');
const { readable } = await import('../src/agents/readout');
const { linkedTo, surroundings } = await import('../src/universe/level');
const { Terminal } = createRequire(new URL('../../server/package.json', import.meta.url))('@xterm/headless') as typeof import('@xterm/headless');

describe('colours from a terminal on a card', () => {
  it('can always be read, and keep their own when they already could', () => {
    for (const c of ['#000000', '#0000ee', '#5c6370', '#800080', '#303030', '#ff7f85', '#ffffff']) expect(contrast(legible(c), '#161616'), c).toBeGreaterThanOrEqual(4.5);
    expect(legible('#7ee0a3')).toBe('#7ee0a3');
    expect(legible('rgb(1,2,3)')).toBe('rgb(1,2,3)');
  });
});

describe('single keys as shortcuts', () => {
  const press = (key: string, mods: { ctrl?: boolean; alt?: boolean; gr?: boolean } = {}) => shortcut({ key, ctrlKey: Boolean(mods.ctrl), altKey: Boolean(mods.alt), metaKey: false, getModifierState: () => Boolean(mods.gr) });
  afterEach(() => setLetters(true));

  it('leave keys with Ctrl and Alt alone, except brackets that need AltGr', () => {
    expect(press('H')).toBe('h');
    expect(press('h', { ctrl: true })).toBeNull();
    expect(press('[', { ctrl: true, alt: true, gr: true })).toBe('[');
    expect(press('q', { ctrl: true, alt: true, gr: true })).toBeNull();
  });

  it('can be switched off, and arrows, Enter and Esc still work', () => {
    setLetters(false);
    for (const k of ['n', 'h', 'z', '[', ']']) expect(press(k), k).toBeNull();
    for (const k of ['ArrowLeft', 'Enter', 'Escape']) expect(press(k), k).toBe(k);
  });
});

describe('a terminal as text', () => {
  it('has whole lines, and no frames', async () => {
    const t = new Terminal({ cols: 20, rows: 12, allowProposedApi: true });
    await new Promise<void>((done) => t.write(`\r\n\r\nThis sentence is longer than one row.\r\n\r\n\r\n╭──────────╮\r\n│ ❯ hello  │\r\n╰──────────╯\r\n\r\n`, done));
    expect(readable(t.buffer.active as never, 200)).toEqual(['This sentence is longer than one row.', '', '  ❯ hello']);
    t.dispose();
  });
});

describe('where you are, in words', () => {
  const part = (id: string, label: string) => ({ id, label }) as PartLevel['part'];
  const level = { part: part('a', 'server'), trail: [{ id: '', label: 'Origin' }], children: ['one', 'two', 'three', 'four', 'five', 'six'].map((l) => part(`a/${l}`, l)), links: [['a/one', 'a/two', 1], ['a/three', 'a/one', 5]] } as unknown as PartLevel;
  it('says what is around you, and what is linked', () => {
    expect(surroundings(level, [{ id: 'z' }, { id: 'a' }])).toBe('2 of 2 in Origin. Around it: one, two, three, four and 2 more.');
    expect(linkedTo(level, 'a/one')).toEqual(['three', 'two']);
    expect(linkedTo(level, 'a/six')).toEqual([]);
  });
});
