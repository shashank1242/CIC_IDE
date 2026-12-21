import { describe, expect, it } from 'vitest';
import type { Proof } from '@cic/protocol';

// The module also holds hooks that open a connection when loaded; the functions need no browser.
Object.assign(globalThis, {
  location: { protocol: 'http:', host: 'localhost', hash: '', pathname: '/', search: '' },
  window: globalThis,
  innerWidth: 1000,
  localStorage: { getItem: () => null, setItem: () => undefined },
});
const { placeWork, snippetAt, toneOf } = await import('../src/universe/picture');

const proof = (paneId: string, state: Proof['state'], files: [string, Proof['files'][number]['status'], [number, number][]][]): Proof => ({ paneId, state, files: files.map(([file, status, lines]) => ({ file, status, lines })) });

describe("agents' changes on the picture", () => {
  it('calls a change proven only when the checks passed on exactly that code', () => {
    expect(toneOf('verified', false)).toBe('proven');
    expect(toneOf('verified', true)).toBe('proven');
    for (const s of ['checks_altered', 'checked_then_edited', 'never_checked'] as const) {
      expect(toneOf(s, false)).toBe('open');
      expect(toneOf(s, true)).toBe('live');
    }
    expect(toneOf('failed', false)).toBe('broken');
    expect(toneOf('failed', true)).toBe('live');
    expect(toneOf('no_changes', true)).toBeNull();
  });

  it('shows the more urgent of two changes to the same file, and counts new files', () => {
    const w = placeWork([proof('a', 'verified', [['x.ts', 'modified', [[3, 5]]], ['new.ts', 'added', []]]), proof('b', 'failed', [['x.ts', 'modified', [[4, 4]]]]), proof('c', 'never_checked', [['new.ts', 'added', []]])], new Set());
    expect(w.files.get('x.ts')).toBe('broken');
    expect(w.lines.get('x.ts')!.map((l) => l.tone)).toEqual(['proven', 'broken']);
    expect(w.fresh).toEqual(['new.ts']);
  });

  it('finds the innermost snippet at a line', () => {
    const s = (name: string, startLine: number, endLine: number) => ({ id: name, name, qualifiedName: name, kind: 'function' as const, lang: 'ts', file: 'x.ts', startLine, endLine, parentId: null });
    const all = [s('Class', 0, 50), s('method', 10, 20), s('other', 60, 70)];
    expect(snippetAt(all, 12)!.name).toBe('method');
    expect(snippetAt(all, 30)!.name).toBe('Class');
    expect(snippetAt(all, 55)).toBeNull();
  });
});
