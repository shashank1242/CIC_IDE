import { useEffect, useState } from 'react';
import type { IndexStatus, MethodResult, SnippetDetail, SnippetKind } from '@cic/protocol';
import { connection, message, useApp } from '../store';
import { displayName } from '../lib/universe';
import { Icon } from '../ui/Icon';
import { LinkList, neighbours } from './LinkList';
import { loadMonaco, monacoLanguage } from './monaco';

const KINDS: SnippetKind[] = [
  'function', 'method', 'class', 'interface', 'type', 'enum', 'module', 'impl', 'constant', 'macro', 'rule', 'section', 'block',
];

/** The code as a list: search and filter on the left, the snippet with its links on the right. */
export function IndexExplorer({ projectId, onTerminals }: { projectId: string; onTerminals: () => void }) {
  const status = useApp((s) => s.indexStatus[projectId]);
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState<SnippetKind | ''>('');
  const [results, setResults] = useState<MethodResult<'snippets.search'> | null>(null);
  const [selected, setSelected] = useState<SnippetDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const readyAt = status?.stats?.indexedAt ?? 0;

  useEffect(() => {
    let cancelled = false;
    const t = setTimeout(() => {
      connection
        .request('snippets.search', {
          projectId,
          ...(query.trim() ? { query: query.trim() } : {}),
          ...(kind ? { kind } : {}),
          limit: 200,
        })
        .then((r) => !cancelled && (setResults(r), setError(null)), (e) => !cancelled && setError(message(e)));
    }, 150);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [projectId, query, kind, readyAt]);

  const select = (id: string) => {
    connection.request('snippets.get', { projectId, id }).then(setSelected, (e) => setError(message(e)));
  };

  // Refresh the open snippet when the index changes underneath it.
  useEffect(() => {
    if (selected) select(selected.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readyAt]);

  return (
    <div className="explorer">
      <aside className="explorer-side">
        <div className="explorer-top">
          <div className="row"><button className="btn small" onClick={onTerminals}><Icon name="back" size={14} /> Back to the map</button></div>
          <div className="explorer-search">
            <input className="input" type="search" placeholder="Search snippets and files" aria-label="Search snippets and files" value={query} onChange={(e) => setQuery(e.target.value)} />
            <select className="input" aria-label="Kind of snippet" value={kind} onChange={(e) => setKind(e.target.value as SnippetKind | '')}>
              <option value="">All kinds</option>
              {KINDS.map((k) => <option key={k} value={k}>{k}</option>)}
            </select>
          </div>
          <span className="meta" role="status">
            {results ? `${results.total.toLocaleString()} snippet${results.total === 1 ? '' : 's'}${results.total > results.items.length ? `, showing the first ${results.items.length}` : ''}` : 'Searching…'}
          </span>
          {error && <p className="error small">{error}</p>}
        </div>
        <ul className="snippet-list">
          {results?.items.map((s) => (
            <li key={s.id}>
              <button className="snippet-row" aria-current={selected?.id === s.id} onClick={() => select(s.id)}>
                <span className={`kind k-${s.kind}`}>{s.kind}</span>
                <span className="clip">{displayName(s)}</span>
                <span className="path-end meta"><bdi>{s.file}:{s.startLine + 1}</bdi></span>
              </button>
            </li>
          ))}
          {results?.total === 0 && <li className="empty"><p>Nothing matches. Try part of a name, or another kind.</p></li>}
        </ul>
        <IndexFacts status={status} projectId={projectId} />
      </aside>
      <section className="explorer-main" aria-label="Snippet">
        {selected ? (
          <SnippetView s={selected} onNavigate={select} />
        ) : (
          <div className="empty"><h2>Read code by snippet</h2><p>Pick one from the list to see its code, what it uses and what uses it.</p></div>
        )}
      </section>
    </div>
  );
}

function IndexFacts({ status, projectId }: { status: IndexStatus | undefined; projectId: string }) {
  const stats = status?.stats;
  if (status?.state === 'indexing') {
    return (
      <div className="index-facts meta">
        {status.phase === 'parse' ? `Reading files: ${status.done.toLocaleString()} of ${status.total.toLocaleString()}` : 'Mapping the code…'}
        <div className="progress"><div style={{ width: `${status.total ? (100 * status.done) / status.total : 5}%` }} /></div>
      </div>
    );
  }
  if (!stats) return status?.state === 'error' ? <p className="index-facts error small">Couldn't read the code: {status.error}</p> : null;
  const skipped = Object.entries(stats.skipped).sort((a, b) => b[1] - a[1]);
  return (
    // Folded: it is about CIC's reading of the code, not the code, and on a phone it took half the list's room.
    <details className="index-facts meta">
      <summary>{stats.files.toLocaleString()} files read in {(stats.durationMs / 1000).toFixed(1)} s</summary>
      <span>{stats.files.toLocaleString()} files, {stats.edges.toLocaleString()} links. {stats.languages.slice(0, 4).map((l) => l.lang).join(', ')}{stats.languages.length > 4 ? ` and ${stats.languages.length - 4} more languages` : ''}.</span>
      {skipped.length > 0 && <span>Skipped: {skipped.map(([r, n]) => `${n} ${r.replace('_', ' ')}`).join(', ')}.</span>}
      <span>Read in {(stats.durationMs / 1000).toFixed(1)} s. <button className="link" onClick={() => void connection.request('index.rebuild', { projectId, full: true }).catch((e) => useApp.getState().setError(message(e)))}>Read everything again</button></span>
    </details>
  );
}

function SnippetView({ s, onNavigate }: { s: SnippetDetail; onNavigate: (id: string) => void }) {
  const [html, setHtml] = useState<{ code: string; html: string } | null>(null);
  useEffect(() => {
    let cancelled = false;
    // Monaco escapes the code itself; this only adds colour.
    void loadMonaco()
      .then((m) => m.editor.colorize(s.code, monacoLanguage(s.lang), {}))
      .then((h) => !cancelled && setHtml({ code: s.code, html: h }), () => undefined);
    return () => {
      cancelled = true;
    };
  }, [s.code, s.lang]);
  return (
    <div className="snippet-view">
      <header>
        <h2>{displayName(s)}</h2>
        <span className={`kind k-${s.kind}`}>{s.kind}</span>
        <span className="meta mono">{s.file}:{s.startLine + 1}–{s.endLine + 1}</span>
        <span className="grow" />
        <button className="btn small" onClick={() => useApp.getState().showSnippet(s.id)}><Icon name="terminal" size={14} /> Go to its terminal</button>
      </header>
      <div className="code">
        <div className="ln" aria-hidden="true">{s.code.split('\n').map((_, i) => s.startLine + i + 1).join('\n')}</div>
        {html?.code === s.code ? <div dangerouslySetInnerHTML={{ __html: html.html }} /> : <div>{s.code}</div>}
      </div>
      <div className="links">
        <section><h3>Used by <span className="muted">{neighbours(s.incoming)}</span></h3><LinkList links={s.incoming} empty="Nothing in this project uses it." onNavigate={onNavigate} /></section>
        <section><h3>Uses <span className="muted">{neighbours(s.outgoing)}</span></h3><LinkList links={s.outgoing} empty="It uses nothing else in this project." onNavigate={onNavigate} /></section>
      </div>
    </div>
  );
}
