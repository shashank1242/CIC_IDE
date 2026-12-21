import { createRequire } from 'node:module';
import type { Terminal as HeadlessTerminal } from '@xterm/headless';
import type { Pane, PaneNotice, PaneScreen } from '@cic/protocol';
import type { PaneNotices } from './notices.js';

// @xterm/headless is CommonJS without named ESM exports.
const { Terminal } = createRequire(import.meta.url)('@xterm/headless') as typeof import('@xterm/headless');

/** What an agent's terminal is showing: its input box, a question it needs answered, or neither (loading, unknown). */
export type ScreenState = 'ready' | 'question' | 'unknown';

/** Dialogs where Enter chooses something. Pressing it for the user could install, approve or quit things. */
const QUESTION = [
  /\b(press\s+)?(enter|return)\s+to\s+(confirm|continue|select|submit|choose|accept|proceed)\b/i,
  /\besc\s+to\s+(cancel|exit|go back)\b/i,
  /[[(]y(es)?\s*\/\s*n(o)?[\])]/i,
  /^\s*[│|]?\s*[❯›>]\s*\d+[.)]\s+\S/m,
  /^\s*[│|]?\s*[❯›>]\s*(yes|no|allow|deny|accept|decline)\b[^\n]{0,60}$/im,
  /\bpress any key\b/i,
];

const READY: Record<string, { ready: RegExp; loading?: RegExp }> = {
  // The input box: a prompt line right under the box's top border.
  claude: { ready: /─{20,}\s*\n\s*[❯>](\s|$)/ },
  codex: { ready: /^\s*›(\s|$)/m, loading: /\b(model|directory):\s+loading\b/ },
};

/** Only the bottom of the screen says what the agent is waiting for; above it is conversation. */
const TAIL_LINES = 16;

export function screenState(agent: string, screen: string): ScreenState {
  const lines = screen.split('\n').map((l) => l.trimEnd());
  while (lines.length && !lines.at(-1)) lines.pop();
  const tail = lines.slice(-TAIL_LINES).join('\n');
  if (QUESTION.some((r) => r.test(tail))) return 'question';
  const p = READY[agent];
  if (!p || p.loading?.test(screen)) return 'unknown';
  return p.ready.test(tail) ? 'ready' : 'unknown';
}

/** The colours the web terminal draws with (see TerminalView), for programs that ask in order to pick a theme. */
const COLOURS: Record<number, string> = { 10: 'rgb:f3f3/f3f3/f0f0', 11: 'rgb:0a0a/0a0a/0a0a', 12: 'rgb:dada/fafa/9c9c' };

const ANSI = ['#5c6370', '#ff7f85', '#7ee0a3', '#f0c674', '#82b4ff', '#e79ac0', '#7adfe6', '#d8dce6', '#7f8799', '#ff9ea2', '#a3edbd', '#ffdf9a', '#a9ccff', '#f3b8d4', '#a2eef2', '#ffffff'];
/** One of the 256 colours terminals agree on. */
function paletteColour(n: number): string {
  if (n < 16) return ANSI[n]!;
  const hex = (v: number) => v.toString(16).padStart(2, '0');
  if (n >= 232) return `#${hex(8 + (n - 232) * 10).repeat(3)}`;
  const level = (v: number) => hex(v === 0 ? 0 : 55 + v * 40);
  const i = n - 16;
  return `#${level(Math.floor(i / 36))}${level(Math.floor(i / 6) % 6)}${level(i % 6)}`;
}

/**
 * Renders a terminal's output without a window, so CIC can read what the user would see.
 *
 * It is also the terminal as far as programs are concerned: questions they ask it ("what are you?", "where is the
 * cursor?", "is the background dark?") are answered here, through `reply`. Browsers never answer. There can be none,
 * or several, and an answer sent by one would look like a person typing.
 */
export class Screen {
  private readonly term: HeadlessTerminal;
  constructor(cols: number, rows: number, reply: (data: string) => void = () => undefined) {
    // Never 0: without any, xterm loses a row when a terminal becomes narrower and lower at once, and the next line
    // feed throws, in a timer nobody can catch. That stopped all of CIC, and every agent with it.
    this.term = new Terminal({ cols, rows, scrollback: 100, allowProposedApi: true });
    this.term.onData(reply);
    for (const [code, colour] of Object.entries(COLOURS)) {
      this.term.parser.registerOscHandler(Number(code), (data) => {
        if (data !== '?') return false;
        reply(`\x1b]${code};${colour}\x1b\\`);
        return true;
      });
    }
  }
  /** `done`: once it has been drawn. */
  write(data: string, done?: () => void): void {
    this.term.write(data, done);
  }
  resize(cols: number, rows: number): void {
    this.term.resize(cols, rows);
  }
  get size(): { cols: number; rows: number } {
    return { cols: this.term.cols, rows: this.term.rows };
  }
  /** The last lines with something on them, in their colours: a small picture of the terminal. */
  picture(max: number, width = 110): PaneScreen['lines'] {
    const b = this.term.buffer.active;
    const cell = b.getNullCell();
    const out: PaneScreen['lines'] = [];
    for (let y = this.term.rows - 1; y >= 0 && out.length < max; y--) {
      const line = b.getLine(b.viewportY + y);
      const runs: PaneScreen['lines'][number] = [];
      for (let x = 0; line && x < Math.min(line.length, width); x++) {
        const c = line.getCell(x, cell);
        if (!c || c.getWidth() === 0) continue;
        const colour = c.isDim() ? 'dim' : c.isFgRGB() ? `#${c.getFgColor().toString(16).padStart(6, '0')}` : c.isFgPalette() ? paletteColour(c.getFgColor()) : null;
        const last = runs.at(-1);
        // One place on the screen can hold any number of accents.
        const ch = c.getChars().slice(0, 8) || ' ';
        if (last && (last[1] === colour || ch === ' ')) last[0] += ch;
        else runs.push([ch, colour]);
      }
      const last = runs.at(-1);
      if (last) last[0] = last[0].trimEnd();
      const empty = runs.every(([t]) => !t.trim());
      // Nothing below the last text, and never two empty lines in a row.
      if (empty && (out.length === 0 || out[0]!.length === 0)) continue;
      out.unshift(empty ? [] : runs);
    }
    while (out.length && out[0]!.length === 0) out.shift();
    return out;
  }
  text(): string {
    const b = this.term.buffer.active;
    const out: string[] = [];
    for (let i = 0; i < this.term.rows; i++) out.push(b.getLine(b.viewportY + i)?.translateToString(true).slice(0, 4000) ?? '');
    return out.join('\n');
  }
  dispose(): void {
    this.term.dispose();
  }
}

/**
 * Text as an agent may receive it. It can come from other agents or a repository, so
 * nothing in it may act as a key press, and nothing may be there that people can't see.
 */
export function plainText(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '')
    .replace(/[\u061c\u200b\u200e\u200f\u2060\u202a-\u202e\u2066-\u2069\ufeff]|[\u{e0000}-\u{e01ef}]/gu, '');
}

/**
 * What a person's keys do to an agent's input box: true, they leave words in it that were not sent yet;
 * false, it is empty afterwards; null, can't say (moving around, deleting).
 */
export function leavesWords(keys: string): boolean | null {
  // Enter inside a paste is part of the text.
  if (keys.startsWith('\x1b[200~')) return true;
  const rest = keys.slice(keys.lastIndexOf('\r') + 1);
  if (/^[^\x00-\x1f\x7f]/.test(rest)) return true;
  // Enter; Ctrl+C, Ctrl+U and Esc, which clear it.
  return rest !== keys || /^[\x03\x15\x1b]$/.test(keys) ? false : null;
}

/** The live terminal a delivery types into. */
export interface DeliveryTarget {
  pane: Pane;
  startedAt: number;
  lastOutputAt: number;
  screen: Screen;
  /** A person has its keyboard. */
  held: boolean;
  /** Type text; false when the pane can't take input any more. */
  write(data: string): boolean;
}

interface Item {
  text: string;
  /** Asked right before typing: it can wait for minutes, and by then nobody may want it any more. */
  wanted: () => boolean;
  done: (delivered: boolean) => void;
}
interface Queue {
  items: Item[];
  timer: NodeJS.Timeout;
  since: number;
  /** When the screen was first seen ready without interruption. */
  readyAt: number | null;
  force: boolean;
  busy: boolean;
}

export interface DeliveryOptions {
  pollMs: number;
  /** The screen must look ready this long: CLIs draw their input box before a start-up dialog. */
  settleMs: number;
  /** After someone types in the pane, leave it alone for this long. */
  typingMs: number;
  /** For agents whose ready screen CIC doesn't know: no output for this long, and at least `minAgeMs` old. */
  quietMs: number;
  minAgeMs: number;
  /** When to admit CIC can't tell whether the agent is ready. */
  unsureMs: number;
}
const DEFAULTS: DeliveryOptions = { pollMs: 250, settleMs: 1500, typingMs: 2000, quietMs: 2500, minAgeMs: 5000, unsureMs: 20_000 };

/**
 * Gives CIC's own text (tasks, review instructions, feedback) to agents: pasted into the
 * terminal and sent with Enter, but only while the agent's input box is on screen. While the
 * agent is asking something, the text is held back and the user is told why.
 */
export class Deliveries {
  private readonly queues = new Map<string, Queue>();
  private readonly typedAt = new Map<string, number>();
  /** Panes whose input box holds words a person typed and hasn't sent. */
  private readonly unsent = new Set<string>();
  private readonly opt: DeliveryOptions;

  constructor(
    private readonly target: (paneId: string) => DeliveryTarget | null,
    private readonly notices: PaneNotices,
    options: Partial<DeliveryOptions> = {},
  ) {
    this.opt = { ...DEFAULTS, ...options };
  }

  /** Resolves true once typed and sent, false if the agent stopped first or it is not wanted any more. */
  send(paneId: string, text: string, wanted: () => boolean = () => true): Promise<boolean> {
    if (!this.target(paneId)) return Promise.resolve(false);
    return new Promise((done) => {
      const item = { text: plainText(text), wanted, done };
      const q = this.queues.get(paneId);
      if (q) q.items.push(item);
      else {
        this.queues.set(paneId, {
          items: [item], since: Date.now(), readyAt: null, force: false, busy: false,
          timer: setInterval(() => void this.tick(paneId), this.opt.pollMs),
        });
      }
      void this.tick(paneId);
    });
  }

  /** The user says the agent is ready: send the next message now. */
  now(paneId: string): boolean {
    const q = this.queues.get(paneId);
    if (!q) return false;
    q.force = true;
    void this.tick(paneId);
    return true;
  }

  /** Someone typed in this pane. `words`: see leavesWords. */
  typed(paneId: string, words: boolean | null): void {
    this.typedAt.set(paneId, Date.now());
    if (words) this.unsent.add(paneId);
    else if (words === false) this.unsent.delete(paneId);
  }

  /** The pane stopped: nothing waiting for it will arrive. */
  drop(paneId: string): void {
    const q = this.queues.get(paneId);
    this.typedAt.delete(paneId);
    this.unsent.delete(paneId);
    if (!q) return;
    this.finish(paneId, q, null);
    for (const i of q.items) i.done(false);
  }

  close(): void {
    for (const id of [...this.queues.keys()]) this.drop(id);
  }

  private finish(paneId: string, q: Queue, pane: Pane | null) {
    clearInterval(q.timer);
    this.queues.delete(paneId);
    const n = pane ?? this.notices.get(paneId);
    if (n) this.notices.update({ id: paneId, projectId: n.projectId }, { delivery: null });
  }

  /** Why the text can't be typed right now, or null when it can. */
  private blocked(q: Queue, t: DeliveryTarget): NonNullable<PaneNotice['delivery']>['reason'] | null {
    const now = Date.now();
    const state = screenState(t.pane.agent, t.screen.text());
    if (q.force) return null;
    if (state === 'question') return 'question';
    if (now - (this.typedAt.get(t.pane.id) ?? 0) < this.opt.typingMs) return 'typing';
    // Someone stopped to think in the middle of a sentence: ours would end up inside theirs, and Enter would send both.
    if (t.held && this.unsent.has(t.pane.id)) return 'typing';
    const known = t.pane.agent in READY;
    if (known ? state === 'ready' : now - t.lastOutputAt >= this.opt.quietMs && now - t.startedAt >= this.opt.minAgeMs) return null;
    return now - Math.max(q.since, t.startedAt) > this.opt.unsureMs ? 'unsure' : 'starting';
  }

  private async tick(paneId: string): Promise<void> {
    const q = this.queues.get(paneId);
    if (!q || q.busy) return;
    const t = this.target(paneId);
    if (!t) return this.drop(paneId);
    while (q.items.length && !q.items[0]!.wanted()) q.items.shift()!.done(false);
    if (!q.items.length) return this.finish(paneId, q, t.pane);
    const reason = this.blocked(q, t);
    if (reason) q.readyAt = null;
    else q.readyAt ??= Date.now();
    if (reason || (!q.force && Date.now() - q.readyAt! < this.opt.settleMs)) {
      this.notices.update(t.pane, { delivery: { count: q.items.length, reason: reason ?? 'starting' } });
      return;
    }
    q.busy = true;
    const item = q.items[0]!;
    const forced = q.force;
    // One bracketed paste, so newlines in the text don't submit it early.
    if (!t.write(`\x1b[200~${item.text}\x1b[201~`)) return this.drop(paneId);
    await new Promise((r) => setTimeout(r, 200));
    // A question may have appeared in between: then Enter would answer it.
    while (!forced && !q.force && this.target(paneId) && screenState(t.pane.agent, t.screen.text()) === 'question') {
      this.notices.update(t.pane, { delivery: { count: q.items.length, reason: 'question' } });
      await new Promise((r) => setTimeout(r, this.opt.pollMs));
    }
    if (this.queues.get(paneId) !== q) return; // dropped meanwhile
    t.write('\r');
    q.items.shift();
    item.done(true);
    q.busy = false;
    q.force = false;
    q.readyAt = null;
    q.since = Date.now();
    if (q.items.length === 0) this.finish(paneId, q, t.pane);
  }
}
