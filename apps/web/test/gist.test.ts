import { describe, expect, it } from 'vitest';
import type { PaneScreen } from '@cic/protocol';

// The module also holds hooks that open a connection when loaded; the function itself needs no browser.
Object.assign(globalThis, {
  location: { protocol: 'http:', host: 'localhost', hash: '', pathname: '/', search: '' },
  window: globalThis,
  innerWidth: 1000,
  localStorage: { getItem: () => null, setItem: () => undefined },
});
const { gist } = await import('../src/universe/level');

const screen = (state: PaneScreen['state'], text: string): PaneScreen => ({ paneId: 'p', projectId: 'x', state, lines: text.split('\n').map((l) => (l ? [[l, null] as [string, null]] : [])) });
const said = (s: PaneScreen, max = 6) => gist(s, max).map((l) => l.map(([t]) => t).join(''));

describe('what a card shows of a terminal', () => {
  const rule = '─'.repeat(60);
  it('is what the agent said, not its input box', () => {
    const s = screen('ready', `✻ Claude Code\n\n● Edit  app.ts\n  Tests pass now.\n\n${rule}\n❯ Try "fix lint errors"\n${rule}\n  ? for shortcuts`);
    expect(said(s)).toEqual(['✻ Claude Code', '● Edit  app.ts', 'Tests pass now.']);
    expect(said(s, 1)).toEqual(['Tests pass now.']);
  });

  it('keeps every choice when the agent is asking something', () => {
    const s = screen('asking', `Do you want to proceed?\n❯ 1. Yes\n  2. No\n\n Esc to cancel`);
    expect(said(s)).toEqual(['Do you want to proceed?', '❯ 1. Yes', '2. No', 'Esc to cancel']);
  });
});
