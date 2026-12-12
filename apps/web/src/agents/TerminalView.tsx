import { useEffect, useRef } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { Topics } from '@cic/protocol';
import { connection } from '../store';
import { RpcFailure } from '../lib/connection';
import { useTeam } from '../team/store';

/** One agent terminal: replays scrollback, streams output, forwards keystrokes and size. */
export function TerminalView({ paneId, active, running }: { paneId: string; active: boolean; running: boolean }) {
  const host = useRef<HTMLDivElement>(null);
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
      fontFamily: "'JetBrains Mono', 'Cascadia Code', Consolas, monospace",
      fontSize: 12.5,
      cursorBlink: true,
      scrollback: 10_000,
      allowProposedApi: false,
      theme: { background: '#0a0c14', foreground: '#d8dcea', cursor: '#7aa2ff', selectionBackground: '#2a3460' },
    });
    const f = new FitAddon();
    t.loadAddon(f);
    t.open(host.current);
    term.current = t;
    fit.current = f;

    // Stream offsets make attach exact: write only output past what the scrollback already covers.
    let written = -1; // stream offset written so far; -1 until scrollback arrives
    const queued: { data: string; start: number }[] = [];
    const writeChunk = (c: { data: string; start: number }) => {
      const end = c.start + c.data.length;
      if (end <= written) return;
      t.write(c.start >= written ? c.data : c.data.slice(written - c.start));
      written = end;
    };
    const off = connection.on(Topics.paneOutput, (data) => {
      const d = data as { paneId: string; data: string; start: number };
      if (d.paneId !== paneId) return;
      if (written >= 0) writeChunk(d);
      else queued.push(d);
    });
    connection.request('panes.attach', { paneId }).then(
      ({ buffer, end }) => {
        t.write(buffer);
        written = end;
        for (const q of queued) writeChunk(q);
      },
      () => {
        written = 0;
        for (const q of queued) writeChunk(q);
      },
    );
    const input = t.onData((data) => {
      if (lockedRef.current) return;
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
      input.dispose();
      resize.dispose();
      observer.disconnect();
      if (resizeTimer) clearTimeout(resizeTimer);
      t.dispose();
      term.current = null;
    };
  }, [paneId]);

  useEffect(() => {
    if (term.current) term.current.options.disableStdin = lockedByOther;
  }, [lockedByOther]);

  useEffect(() => {
    if (!active) return;
    requestAnimationFrame(() => {
      try {
        fit.current?.fit();
      } catch {
        // hidden
      }
      if (running) term.current?.focus();
    });
  }, [active, running]);

  return <div className="terminal-host" ref={host} style={{ display: active ? 'block' : 'none' }} />;
}
