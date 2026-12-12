import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { TextBinding, fromB64, toB64, type TextModelLike } from '../src/universe/coedit';

type Change = { rangeOffset: number; rangeLength: number; text: string };

/** A plain-string stand-in for Monaco's text model (same events: applyEdits fires change events too). */
class FakeModel implements TextModelLike {
  private listeners = new Set<(e: { changes: Change[] }) => void>();
  constructor(public value = '') {}
  getValue() {
    return this.value;
  }
  setValue(v: string) {
    const old = this.value;
    this.value = v;
    this.emit([{ rangeOffset: 0, rangeLength: old.length, text: v }]);
  }
  getPositionAt(offset: number) {
    const before = this.value.slice(0, Math.max(0, Math.min(offset, this.value.length))).split('\n');
    return { lineNumber: before.length, column: before.at(-1)!.length + 1 };
  }
  offsetAt(line: number, column: number) {
    const lines = this.value.split('\n');
    let o = 0;
    for (let i = 0; i < line - 1; i++) o += lines[i]!.length + 1;
    return o + column - 1;
  }
  applyEdits(edits: { range: { startLineNumber: number; startColumn: number; endLineNumber: number; endColumn: number }; text: string }[]) {
    const changes: Change[] = edits.map((e) => {
      const s = this.offsetAt(e.range.startLineNumber, e.range.startColumn);
      return { rangeOffset: s, rangeLength: this.offsetAt(e.range.endLineNumber, e.range.endColumn) - s, text: e.text };
    });
    this.apply(changes);
  }
  onDidChangeContent(fn: (e: { changes: Change[] }) => void) {
    this.listeners.add(fn);
    return { dispose: () => this.listeners.delete(fn) };
  }
  /** What a person typing does: one event, possibly several changes (multi-cursor), offsets before the change. */
  type(...changes: Change[]) {
    this.apply(changes);
  }
  private apply(changes: Change[]) {
    for (const c of [...changes].sort((a, b) => b.rangeOffset - a.rangeOffset)) {
      this.value = this.value.slice(0, c.rangeOffset) + c.text + this.value.slice(c.rangeOffset + c.rangeLength);
    }
    this.emit(changes);
  }
  private emit(changes: Change[]) {
    for (const fn of this.listeners) fn({ changes });
  }
}

/** Two tabs whose docs are connected like through the daemon (updates relayed when flushed). */
function pair(initial: string) {
  const server = new Y.Doc();
  server.getText('code').insert(0, initial);
  const tabs = [0, 1].map(() => {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(server), 'remote');
    const model = new FakeModel();
    const binding = new TextBinding(doc.getText('code'), model);
    const outbox: Uint8Array[] = [];
    doc.on('update', (u: Uint8Array, origin: unknown) => origin !== 'remote' && outbox.push(u));
    return { doc, model, binding, outbox };
  });
  const flush = () => {
    for (const [i, t] of tabs.entries()) {
      for (const u of t.outbox.splice(0)) {
        const wire = fromB64(toB64(u));
        Y.applyUpdate(server, wire, 'remote');
        Y.applyUpdate(tabs[1 - i]!.doc, wire, 'remote');
      }
    }
  };
  return { server, tabs, flush };
}

describe('TextBinding', () => {
  it('starts the model from the shared text', () => {
    const { tabs } = pair('def a():\n    return 1');
    expect(tabs[0]!.model.getValue()).toBe('def a():\n    return 1');
  });

  it('concurrent typing in two editors converges everywhere', () => {
    const { server, tabs, flush } = pair('line one\nline two\n');
    const [a, b] = tabs as [ReturnType<typeof pair>['tabs'][0], ReturnType<typeof pair>['tabs'][0]];
    a.model.type({ rangeOffset: 0, rangeLength: 4, text: 'LINE' });
    b.model.type({ rangeOffset: 18, rangeLength: 0, text: 'line three\n' });
    b.model.type({ rangeOffset: 9, rangeLength: 0, text: '>> ' });
    flush();
    const want = 'LINE one\n>> line two\nline three\n';
    expect(a.model.getValue()).toBe(want);
    expect(b.model.getValue()).toBe(want);
    expect(server.getText('code').toString()).toBe(want);
  });

  it('handles several changes in one event (multi-cursor) and deletions across lines', () => {
    const { tabs, flush } = pair('a1\nb2\nc3\n');
    const [a, b] = tabs as [ReturnType<typeof pair>['tabs'][0], ReturnType<typeof pair>['tabs'][0]];
    a.model.type({ rangeOffset: 0, rangeLength: 0, text: '- ' }, { rangeOffset: 3, rangeLength: 0, text: '- ' }, { rangeOffset: 6, rangeLength: 0, text: '- ' });
    flush();
    expect(b.model.getValue()).toBe('- a1\n- b2\n- c3\n');
    b.model.type({ rangeOffset: 2, rangeLength: 8, text: 'X' });
    flush();
    expect(a.model.getValue()).toBe('- X- c3\n');
    expect(a.doc.getText('code').toString()).toBe(a.model.getValue());
  });

  it('undo takes back only your own changes', async () => {
    const { tabs, flush } = pair('x = 1\n');
    const [a, b] = tabs as [ReturnType<typeof pair>['tabs'][0], ReturnType<typeof pair>['tabs'][0]];
    a.model.type({ rangeOffset: 5, rangeLength: 0, text: '0' });
    flush();
    b.model.type({ rangeOffset: 0, rangeLength: 0, text: '# from b\n' });
    flush();
    a.binding.undo.undo();
    flush();
    expect(a.model.getValue()).toBe('# from b\nx = 1\n');
    expect(b.model.getValue()).toBe('# from b\nx = 1\n');
    a.binding.undo.redo();
    flush();
    expect(b.model.getValue()).toBe('# from b\nx = 10\n');
  });

  it('base64 round-trips large binary updates', () => {
    const big = new Uint8Array(200_000).map((_, i) => (i * 7) % 256);
    expect(fromB64(toB64(big))).toEqual(big);
  });
});
