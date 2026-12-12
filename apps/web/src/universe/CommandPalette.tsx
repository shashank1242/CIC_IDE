import { useEffect, useMemo, useRef, useState } from 'react';
import type { GraphNode } from '@cic/protocol';
import { fuzzyScore } from './model';

const MAX_RESULTS = 40;

/** Ctrl+K: fuzzy-find any snippet in the universe and fly to it. */
export function CommandPalette({ nodes, onPick, onClose }: {
  nodes: GraphNode[];
  onPick: (id: string) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const list = useRef<HTMLUListElement>(null);

  const results = useMemo(() => {
    const q = query.trim();
    if (!q) return nodes.filter((n) => n.entry).slice(0, MAX_RESULTS);
    const scored: { n: GraphNode; s: number }[] = [];
    for (const n of nodes) {
      const name = n.qualifiedName.replace(/^#(block|section):/, '');
      const s = Math.max(fuzzyScore(q, n.name) + 50, fuzzyScore(q, name), fuzzyScore(q, n.file) - 200);
      if (s > 0) scored.push({ n, s });
    }
    scored.sort((a, b) => b.s - a.s);
    return scored.slice(0, MAX_RESULTS).map((x) => x.n);
  }, [nodes, query]);

  useEffect(() => setActive(0), [query]);
  useEffect(() => {
    list.current?.children[active]?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  function onKey(e: React.KeyboardEvent) {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((a) => Math.min(results.length - 1, a + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((a) => Math.max(0, a - 1));
    } else if (e.key === 'Enter') {
      const r = results[active];
      if (r) onPick(r.id);
    } else if (e.key === 'Escape') {
      onClose();
    }
  }

  return (
    <div className="modal-backdrop palette-backdrop" onClick={onClose}>
      <div className="modal palette" role="dialog" aria-label="Go to snippet" onClick={(e) => e.stopPropagation()}>
        <input
          className="input palette-input"
          autoFocus
          placeholder="Go to snippet, class, file…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={onKey}
        />
        <ul className="palette-list" ref={list}>
          {results.map((n, i) => (
            <li key={n.id}>
              <button className={`palette-row ${i === active ? 'active' : ''}`} onMouseEnter={() => setActive(i)} onClick={() => onPick(n.id)}>
                <span className={`kind k-${n.kind}`}>{n.kind}</span>
                <span className="snippet-name">{n.qualifiedName.replace(/^#(block|section):/, '')}</span>
                <span className="mono muted small snippet-file">{n.file}:{n.startLine + 1}</span>
              </button>
            </li>
          ))}
          {results.length === 0 && <li className="muted pad small">No matches</li>}
        </ul>
        <div className="palette-foot muted small">
          {query ? `${results.length}${results.length === MAX_RESULTS ? '+' : ''} matches` : 'Entry points'} · ↑↓ to move · Enter to fly there · Esc to close
        </div>
      </div>
    </div>
  );
}
