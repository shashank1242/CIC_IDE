import { useEffect, useRef } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { Topics } from '@cic/protocol';
import { connection } from '../store';
import { RpcFailure } from '../lib/connection';
import { useTeam } from '../team/store';
import { useAgents } from './store';
import { isPassingBy, swallowQueries } from './quiet';
import { readable, show } from './readout';

const READOUT_LINES = 200;
const READOUT_MS = 1000;

/** Keys a phone's keyboard doesn't have, and agents can't do without. */
const TOUCH_KEYS = [
  { label: 'Esc', name: 'Escape', data: '\x1b' },
  { label: 'Tab', name: 'Tab', data: '\t' },
  { label: 'Ctrl C', name: 'Control C', data: '\x03' },
  { label: '↑', name: 'Up', arrow: 'A' },
  { label: '↓', name: 'Down', arrow: 'B' },
  { label: 'Enter', name: 'Enter', data: '\r' },
] as const;

/** xterm scrolls with a wheel only. A finger moves it too, as long as there is something that way; then the page moves. */
function scrollByFinger(t: Terminal, el: HTMLElement): void {
  let y = 0;
  let ours: boolean | null = null;
  el.addEventListener('touchstart', (e) => {
    y = e.touches[0]!.clientY;
    ours = null;
  }, { passive: true });
  el.addEventListener('touchmove', (e) => {
    const moved = e.touches[0]!.clientY - y;
    if (moved === 0 || e.touches.length > 1) return;
    const b = t.buffer.active;
    ours ??= moved > 0 ? b.viewportY > 0 : b.viewportY < b.baseY;
    if (!ours) return;
    e.preventDefault();
    const row = el.clientHeight / t.rows;
    const lines = Math.trunc(moved / row);
    if (!lines) return;
    t.scrollLines(-lines);
    y += lines * row;
  }, { passive: false });
}

/** One agent terminal: replays scrollback, streams output, forwards keystrokes and size. */
export function TerminalView({ paneId, name, active, running }: { paneId: string; name: string; active: boolean; running: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const readout = useRef<HTMLDivElement>(null);
  const term = useRef<Terminal | null>(null);
  const fit = useRef<FitAddon | null>(null);
  // Someone else holds this pane's keyboard: watch only (the server refuses input anyway).
  const lockedByOther = useTeam((s) => {
    const l = s.locks[paneId];
    return Boolean(l?.userId && l.userId !== s.me?.id);
  });
  const lockedRef = useRef(lockedByOther);
  lockedRef.current = lockedByOther;

  useEffect(() => {
    if (!host.current) return;
    const t = new Terminal({
      // Agents draw boxes: the computer's own terminal fonts have those characters in the right width.
      fontFamily: "'JetBrains Mono', 'Cascadia Mono', 'Cascadia Code', 'SF Mono', Menlo, Consolas, monospace",
      fontSize: 13,
      cursorBlink: true,
      scrollback: 10_000,
      allowProposedApi: false,
      theme: { background: '#0a0a0a', foreground: '#f3f3f0', cursor: '#dafa9c', selectionBackground: '#3d4630' },
      // Programs pick colours for their own idea of a background: keep what they print legible on this one.
      minimumContrastRatio: 4.5,
    });
    swallowQueries(t);
    // A key still held down from before (Enter on the card that led here) must not answer what the agent asks.
    const begun = new Set<string>();
    t.attachCustomKeyEventHandler((e) => {
      if (e.type === 'keyup') begun.delete(e.code);
      else if (e.type === 'keydown' && !e.repeat) begun.add(e.code);
      else if (e.repeat && !begun.has(e.code)) {
        e.preventDefault();
        return false;
      }
      return true;
    });
    const f = new FitAddon();
    t.loadAddon(f);
    t.open(host.current);
    scrollByFinger(t, host.current);
    term.current = t;
    fit.current = f;

    // The terminal draws for the eye only. A screen reader gets the same text as ordinary lines, to read when it
    // wants to: never announced, because an agent redraws its screen several times a second.
    let reading: ReturnType<typeof setTimeout> | null = null;
    const read = t.onWriteParsed(() => {
      reading ??= setTimeout(() => {
        reading = null;
        if (readout.current) show(readout.current, readable(t.buffer.active, READOUT_LINES));
      }, READOUT_MS);
    });

    // Stream offsets make attach exact: write only output past what the scrollback already covers.
    let written = -1; // stream offset written so far; -1 until the first scrollback arrives
    let attaching = false;
    let queued: { data: string; start: number }[] = [];
    const writeChunk = (c: { data: string; start: number }) => {
      const end = c.start + c.data.length;
      if (end <= written) return;
      t.write(c.start >= written ? c.data : c.data.slice(written - c.start));
      written = end;
    };
    const off = connection.on(Topics.paneOutput, (data) => {
      const d = data as { paneId: string; data: string; start: number };
      if (d.paneId !== paneId) return;
      if (attaching || written < 0) queued.push(d);
      // Some output was skipped because this browser could not keep up: start from the scrollback again.
      else if (d.start > written) attach();
      else writeChunk(d);
    });
    /** Catch up with the pane: at first, and again after the connection was lost. */
    const attach = () => {
      attaching = true;
      queued = [];
      connection
        .request('panes.attach', { paneId })
        .then(
          ({ buffer, end }) => {
            const start = end - buffer.length;
            if (written < 0 || end < written || start > written) {
              // First time, the pane started over, or we missed more than it still remembers: redraw it all.
              if (written >= 0) t.reset();
              t.write(buffer);
              written = end;
            } else writeChunk({ data: buffer, start });
          },
          () => {
            if (written < 0) written = 0;
          },
        )
        .finally(() => {
          attaching = false;
          const since = queued;
          queued = [];
          for (const q of since) {
            if (written >= 0 && q.start > written) return attach();
            writeChunk(q);
          }
        });
    };
    attach();
    const offStatus = connection.onStatus((st) => st === 'open' && attach());
    const input = t.onData((data) => {
      if (lockedRef.current || isPassingBy(data)) return;
      void connection.request('panes.input', { paneId, data }).catch((err) => {
        // Lost a race for the pane: the lock bar shows who has it.
        if (err instanceof RpcFailure && err.code === 'pane_in_use') void useTeam.getState().load().catch(() => undefined);
      });
    });
    let resizeTimer: ReturnType<typeof setTimeout> | null = null;
    const resize = t.onResize(({ cols, rows }) => {
      if (resizeTimer) clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => void connection.request('panes.resize', { paneId, cols, rows }).catch(() => undefined), 120);
    });
    const observer = new ResizeObserver(() => {
      if (host.current && host.current.offsetWidth > 0) {
        try {
          f.fit();
        } catch {
          // not laid out yet
        }
      }
    });
    observer.observe(host.current);
    return () => {
      off();
      offStatus();
      input.dispose();
      resize.dispose();
      read.dispose();
      if (reading) clearTimeout(reading);
      observer.disconnect();
      if (resizeTimer) clearTimeout(resizeTimer);
      t.dispose();
      term.current = null;
    };
  }, [paneId]);

  useEffect(() => {
    term.current?.textarea?.setAttribute('aria-label', `Terminal of ${name}. Type to its agent. Control and backquote leaves it.`);
  }, [paneId, name]);

  useEffect(() => {
    if (term.current) term.current.options.disableStdin = lockedByOther;
  }, [lockedByOther]);

  const wanted = useAgents((s) => s.focusPane === paneId);
  useEffect(() => {
    if (!active) return;
    requestAnimationFrame(() => {
      try {
        fit.current?.fit();
      } catch {
        // hidden
      }
      if (running && wanted) {
        term.current?.focus();
        useAgents.setState({ focusPane: null });
      }
    });
  }, [active, running, wanted]);

  const press = (k: (typeof TOUCH_KEYS)[number]) => {
    const t = term.current;
    if (t) t.input('arrow' in k ? `\x1b${t.modes.applicationCursorKeysMode ? 'O' : '['}${k.arrow}` : k.data);
  };
  return (
    <>
      <div className="terminal-host" ref={host} style={{ display: active ? 'block' : 'none' }} />
      <div className="sr-only" ref={readout} role="group" aria-label={`What the terminal of ${name} shows`} />
      <div className="touch-keys" role="group" aria-label="Keys for the terminal">
        {/* Pressing one must not take the keyboard away from the terminal. */}
        {TOUCH_KEYS.map((k) => <button key={k.name} type="button" className="btn small" aria-label={k.name} disabled={lockedByOther} onPointerDown={(e) => e.preventDefault()} onMouseDown={(e) => e.preventDefault()} onClick={() => press(k)}>{k.label}</button>)}
      </div>
    </>
  );
}
