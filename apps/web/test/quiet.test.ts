import { createRequire } from 'node:module';
import type { Terminal as WebTerminal } from '@xterm/xterm';
import { describe, expect, it } from 'vitest';
import { isPassingBy, swallowQueries } from '../src/agents/quiet';

// The same emulator core as in the browser, without needing one.
const { Terminal } = createRequire(import.meta.url)('@xterm/headless') as typeof import('@xterm/headless');

async function sentBy(output: string, quiet: boolean): Promise<string[]> {
  const sent: string[] = [];
  const t = new Terminal({ cols: 80, rows: 24, allowProposedApi: true });
  if (quiet) swallowQueries(t as unknown as WebTerminal);
  t.onData((d) => sent.push(d));
  await new Promise<void>((r) => t.write(output, r));
  t.dispose();
  return sent;
}

const QUESTIONS = '\x1b[c\x1b[>c\x1b[5n\x1b[6n\x1b[?6n\x1b[?2026$p\x1bP$qm\x1b\\';

describe('a browser terminal', () => {
  it('sends nothing on its own, however much a program asks', async () => {
    expect((await sentBy(QUESTIONS, false)).length).toBeGreaterThan(3); // what xterm does by itself
    expect(await sentBy(QUESTIONS, true)).toEqual([]);
  });

  it('tells passing by from using the pane', () => {
    for (const d of ['\x1b[I', '\x1b[O', '\x1b[O\x1b[O', '\x1b[<35;10;4M', '\x1b[<39;10;4M']) expect(isPassingBy(d), JSON.stringify(d)).toBe(true);
    // Letters, Escape, arrows, Ctrl+F3 (it looks like a cursor report), a click, a drag, the wheel, a paste.
    for (const d of ['a', '\r', '\x1b', '\x1b[A', '\x1bOP', '\x1b[1;5R', '\x1b[<0;1;1M', '\x1b[<0;1;1m', '\x1b[<32;1;1M', '\x1b[<64;1;1M', '\x1b[200~\x1b[O\x1b[201~']) {
      expect(isPassingBy(d), JSON.stringify(d)).toBe(false);
    }
  });
});
