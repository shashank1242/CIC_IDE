import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { MethodResult, SnippetSummary } from '@cic/protocol';
import { connection, useApp } from '../store';
import { useAgents } from '../agents/store';
import { displayName } from '../lib/universe';
import { KIND_ICON } from '../universe/PartCard';
import { fuzzyScore } from '../lib/fuzzy';
import { Dialog } from '../ui/Dialog';
import { Icon } from '../ui/Icon';
import { PAGES } from './Shell';

const MAX_SNIPPETS = 40;
const MAX_PARTS = 8;

type Found = { query: string; parts: MethodResult<'parts.find'>; snippets: SnippetSummary[] };

interface Row {
  key: string;
  group: string;
  icon: ReactNode;
  name: ReactNode;
  detail: string;
  run: () => void;
}

/** Ctrl+K: jump to any part of the project, snippet, agent or page. */
export function CommandPalette({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const [hits, setHits] = useState<Found>({ query: '', parts: [], snippets: [] });
  const panes = useAgents((s) => s.panes);
  const list = useRef<HTMLUListElement>(null);

  const q = query.trim();
  useEffect(() => {
    let cancelled = false;
    if (!q) {
      setHits({ query: '', parts: [], snippets: [] });
      return;
    }
    const t = setTimeout(() => {
      Promise.all([connection.request('parts.find', { projectId, query: q, limit: MAX_PARTS }), connection.request('snippets.search', { projectId, query: q, limit: MAX_SNIPPETS })]).then(
        ([parts, { items }]) => !cancelled && setHits({ query: q, parts, snippets: items }),
        () => !cancelled && setHits({ query: q, parts: [], snippets: [] }),
      );
    }, 90);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [projectId, q]);

  const rows: Row[] = [];
  const places: Row[] = [
    ...panes.map((p) => ({
      key: p.id, group: 'Agents', icon: <span className="swatch" style={{ background: p.color }} />, name: p.title, detail: p.status === 'running' ? (p.part || 'Origin') : 'asleep',
      run: () => {
        useAgents.getState().show(p.id);
      },
    })),
    ...PAGES.map((p) => ({ key: p.id, group: 'Pages', icon: <Icon name={p.icon} />, name: p.label, detail: '', run: () => useApp.getState().setPage(p.id) })),
  ].filter((r) => !q || fuzzyScore(q, r.name) > 0);
  const found: Row[] = hits.snippets.map((n) => ({
    key: n.id, group: 'Snippets', icon: <span className={`kind k-${n.kind}`}>{n.kind}</span>, name: displayName(n), detail: `${n.file}:${n.startLine + 1}`,
    run: () => useApp.getState().showSnippet(n.id),
  }));
  const parts: Row[] = hits.parts.map((p) => ({
    key: p.id, group: 'Terminals', icon: <Icon name={KIND_ICON[p.kind]} />, name: p.label, detail: `${p.snippets.toLocaleString()} snippets`, run: () => useApp.getState().goTo(p.id),
  }));
  if (!q) parts.push({ key: 'origin', group: 'Terminals', icon: <Icon name="home" />, name: 'Origin', detail: 'The main agent', run: () => useApp.getState().goTo('') });
  // An exact page or agent name wins; otherwise the project comes first while typing.
  const exact = places.filter((r) => String(r.name).toLowerCase() === q.toLowerCase());
  rows.push(...(q ? [...exact, ...parts, ...found, ...places.filter((r) => !exact.includes(r))] : [...parts, ...places]));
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
          aria-label="Go to a folder, file, snippet, agent or page"
          placeholder="Folder, file, snippet, agent or page"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              if (rows.length) setActive((at + (e.key === 'ArrowDown' ? 1 : rows.length - 1)) % rows.length);
            } else if (e.key === 'Enter') {
              // Focus moves on while the key is still down: it must not also press what it lands on.
              e.preventDefault();
              pick(rows[at]);
            }
          }}
        />
      </div>
      <p className="sr-only" role="status">{!q ? '' : hits.query !== q ? '' : rows.length === 0 ? 'Nothing matches' : `${rows.length} result${rows.length === 1 ? '' : 's'}`}</p>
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
        {rows.length === 0 && <li className="empty" role="presentation"><p>{hits.query === q ? `Nothing matches “${q}”. Try part of a name or a file.` : 'Searching…'}</p></li>}
      </ul>
      <div className="palette-foot meta">
        <span><span className="kbd">↑</span> <span className="kbd">↓</span> move</span>
        <span><span className="kbd">Enter</span> open</span>
        <span><span className="kbd">Esc</span> close</span>
      </div>
    </Dialog>
  );
}
