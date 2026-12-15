import { describe, expect, it } from 'vitest';
import type { Part, Strand } from '@cic/protocol';

// The module also holds hooks that open a connection when loaded; the functions themselves need no browser.
Object.assign(globalThis, {
  location: { protocol: 'http:', host: 'localhost', hash: '', pathname: '/', search: '' },
  window: globalThis,
  innerWidth: 1000,
  localStorage: { getItem: () => null, setItem: () => undefined },
});
const { headline, wordsOf } = await import('../src/universe/strands');

const strand = (stand: Strand['stand']) => ({ stand }) as Strand;
const part = (p: Partial<Part>): Part => ({ id: 'x', kind: 'folder', label: 'x', path: 'x', files: 1, snippets: 1, lines: 1, snippet: null, inside: [], code: null, holds: [], ...p });

describe('the project in one sentence', () => {
  it('counts what waits for a person first, then what is unfinished, then what nobody started', () => {
    expect(headline(['changes', 'review', 'stopped', 'working', 'stopped', 'waiting'].map((s) => strand(s as Strand['stand'])))).toEqual({ you: 2, rest: ['3 unfinished', '1 not started'] });
    expect(headline([strand('waiting')])).toEqual({ you: 0, rest: ['1 not started'] });
    expect(headline([])).toEqual({ you: 0, rest: [] });
  });
});

describe('what a part is for', () => {
  it("is the project's own words, else what is in it, and never the keys of a settings file", () => {
    expect(wordsOf(part({}), { part: 'x', words: 'The daemon.', of: null, from: 'README.md', commits: [] })).toBe('The daemon.');
    expect(wordsOf(part({}), { part: 'x', words: 'Moves work.', of: 'Handoffs', from: 'a.ts', commits: [] })).toBe('Handoffs: Moves work.');
    expect(wordsOf(part({ inside: ['src/', 'imports', 'a.ts', '<!doctype html>'] }), undefined)).toBe('src, a.ts');
    expect(wordsOf(part({ kind: 'file', path: 'package.json', inside: ['name', 'scripts'] }), undefined)).toBe('');
  });
});
