import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { GraphNode } from '@cic/protocol';
import { useApp } from '../store';
import { useAgents } from '../agents/store';
import { displayName, loadUniverse } from '../lib/universe';
import { fuzzyScore } from '../lib/fuzzy';
import { Dialog } from '../ui/Dialog';
import { Icon } from '../ui/Icon';
import { PAGES } from './Shell';

const MAX_SNIPPETS = 40;

interface Row {
  key: string;
  group: string;
  icon: ReactNode;
  name: ReactNode;
  detail: string;
  run: () => void;
}

/** Ctrl+K: jump to any snippet, page or agent. */
export function CommandPalette({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const [nodes, setNodes] = useState<GraphNode[] | null>(null);
  const panes = useAgents((s) => s.panes);
  const list = useRef<HTMLUListElement>(null);

  useEffect(() => {
    let cancelled = false;
    loadUniverse(projectId).then((g) => !cancelled && setNodes(g.nodes), () => !cancelled && setNodes([]));
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  const q = query.trim();
  const snippets = useMemo(() => {
    if (!nodes) return [];
    if (!q) return nodes.filter((n) => n.entry).slice(0, 8);
    const scored: { n: GraphNode; s: number }[] = [];
    for (const n of nodes) {
      const s = Math.max(fuzzyScore(q, n.name) + 50, fuzzyScore(q, displayName(n)), fuzzyScore(q, n.file) - 200);
      if (s > 0) scored.push({ n, s });
    }
    scored.sort((a, b) => b.s - a.s);
    return scored.slice(0, MAX_SNIPPETS).map((x) => x.n);
  }, [nodes, q]);

  const rows: Row[] = [];
  const places: Row[] = [
    ...panes.map((p) => ({
      key: p.id, group: 'Agents', icon: <span className="swatch" style={{ background: p.color }} />, name: p.title, detail: p.status === 'running' ? 'Show its terminal' : 'Stopped',
      run: () => {
        useApp.getState().setDock(true);
        useAgents.getState().setActive(p.id);
      },
    })),
    ...PAGES.map((p) => ({ key: p.id, group: 'Pages', icon: <Icon name={p.icon} />, name: p.label, detail: '', run: () => useApp.getState().setPage(p.id) })),
  ].filter((r) => !q || fuzzyScore(q, r.name) > 0);
  const found: Row[] = snippets.map((n) => ({
    key: n.id, group: q ? 'Snippets' : 'Where the code starts', icon: <span className={`kind k-${n.kind}`}>{n.kind}</span>, name: displayName(n), detail: `${n.file}:${n.startLine + 1}`,
    run: () => useApp.getState().showSnippet(n.id),
  }));
  // An exact page or agent name wins; otherwise code comes first while typing.
  const exact = places.filter((r) => String(r.name).toLowerCase() === q.toLowerCase());
  rows.push(...(q ? [...exact, ...found, ...places.filter((r) => !exact.includes(r))] : [...places, ...found]));
  const at = Math.min(active, Math.max(0, rows.length - 1));

  useEffect(() => setActive(0), [q]);
  useEffect(() => {
    list.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' });
  }, [at]);

  function pick(r: Row | undefined) {
    if (!r) return;
    onClose();
    r.run();
  }

  return (
    <Dialog title="Go to" className="palette" onClose={onClose} bare>
      <div className="palette-field">
        <Icon name="search" />
        <input
          className="palette-input"
          data-autofocus
          role="combobox"
          aria-expanded="true"
          aria-controls="palette-list"
          aria-activedescendant={rows[at] ? `go-${at}` : undefined}
          aria-label="Go to a snippet, file, page or agent"
          placeholder="Snippet, file, page or agent"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              if (rows.length) setActive((at + (e.key === 'ArrowDown' ? 1 : rows.length - 1)) % rows.length);
            } else if (e.key === 'Enter') pick(rows[at]);
          }}
        />
      </div>
      <ul className="palette-list" id="palette-list" role="listbox" aria-label="Results" ref={list}>
        {rows.map((r, i) => (
          <li key={`${r.group}:${r.key}`} role="presentation">
            {rows[i - 1]?.group !== r.group && <div className="palette-group" role="presentation">{r.group}</div>}
            <div id={`go-${i}`} role="option" aria-selected={i === at} className="palette-row" onMouseMove={() => i !== at && setActive(i)} onClick={() => pick(r)}>
              {r.icon}
              <span className="clip">{r.name}</span>
              <span className="path-end meta"><bdi>{r.detail}</bdi></span>
            </div>
          </li>
        ))}
        {rows.length === 0 && <li className="empty"><p>{nodes ? `Nothing matches “${q}”. Try part of a name or a file.` : 'Loading the map…'}</p></li>}
      </ul>
      <div className="palette-foot meta">
        <span><span className="kbd">↑</span> <span className="kbd">↓</span> move</span>
        <span><span className="kbd">Enter</span> open</span>
        <span><span className="kbd">Esc</span> close</span>
      </div>
    </Dialog>
  );
}
