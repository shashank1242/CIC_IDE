import { useEffect, useMemo, useState } from 'react';
import type { IndexStatus, MethodResult, SnippetDetail, SnippetKind, SnippetSummary } from '@cic/protocol';
import { connection, message, useApp } from '../store';

const KINDS: SnippetKind[] = [
  'function', 'method', 'class', 'interface', 'type', 'enum', 'module', 'impl', 'constant', 'macro', 'rule', 'section', 'block',
];

/**
 * Interim view of the index (until the universe graph lands in M2): stats,
 * snippet search and a detail pane with code plus incoming/outgoing links.
 */
export function IndexExplorer({ projectId, onShowGraph }: { projectId: string; onShowGraph?: () => void }) {
  const status = useApp((s) => s.indexStatus[projectId]);
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState<SnippetKind | ''>('');
  const [results, setResults] = useState<MethodResult<'snippets.search'> | null>(null);
  const [selected, setSelected] = useState<SnippetDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const readyAt = status?.stats?.indexedAt ?? 0;

  useEffect(() => {
    const t = setTimeout(() => {
      connection
        .request('snippets.search', {
          projectId,
          ...(query.trim() ? { query: query.trim() } : {}),
          ...(kind ? { kind } : {}),
          limit: 200,
        })
        .then(setResults, (e) => setError(message(e)));
    }, 150);
    return () => clearTimeout(t);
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
        {onShowGraph && (
          <div className="pad-x" style={{ paddingTop: 10 }}>
            <button className="btn small" onClick={onShowGraph}>← Back to the universe</button>
          </div>
        )}
        <IndexSummary status={status} projectId={projectId} />
        <div className="explorer-search">
          <input className="input" placeholder="Search snippets, files…" value={query} onChange={(e) => setQuery(e.target.value)} />
          <select className="input" value={kind} onChange={(e) => setKind(e.target.value as SnippetKind | '')}>
            <option value="">all kinds</option>
            {KINDS.map((k) => <option key={k} value={k}>{k}</option>)}
          </select>
        </div>
        {error && <p className="error small pad">{error}</p>}
        <div className="muted small pad-x">
          {results ? `${results.total.toLocaleString()} snippet${results.total === 1 ? '' : 's'}${results.total > results.items.length ? ` (showing ${results.items.length})` : ''}` : '…'}
        </div>
        <ul className="snippet-list">
          {results?.items.map((s) => (
            <li key={s.id}>
              <SnippetRow s={s} active={selected?.id === s.id} onClick={() => select(s.id)} />
            </li>
          ))}
        </ul>
      </aside>
      <section className="explorer-main">
        {selected ? <SnippetView s={selected} onNavigate={select} /> : <EmptyDetail status={status} />}
      </section>
    </div>
  );
}

function SnippetRow({ s, active, onClick }: { s: SnippetSummary; active: boolean; onClick: () => void }) {
  return (
    <button className={`snippet-row ${active ? 'active' : ''}`} onClick={onClick}>
      <span className={`kind k-${s.kind}`}>{s.kind}</span>
      <span className="snippet-name">{s.qualifiedName.replace(/^#(block|section):/, '')}</span>
      <span className="mono muted small snippet-file">{s.file}:{s.startLine + 1}</span>
    </button>
  );
}

function IndexSummary({ status, projectId }: { status: IndexStatus | undefined; projectId: string }) {
  const stats = status?.stats;
  const skipped = useMemo(
    () => (stats ? Object.entries(stats.skipped).sort((a, b) => b[1] - a[1]) : []),
    [stats],
  );
  return (
    <div className="index-summary pad">
      {status?.state === 'indexing' && (
        <div className="small">
          {status.phase === 'parse' ? `Parsing ${status.done.toLocaleString()} / ${status.total.toLocaleString()} files` : `${status.phase ?? 'Working'}…`}
          <div className="progress"><div style={{ width: `${status.total ? (100 * status.done) / status.total : 5}%` }} /></div>
        </div>
      )}
      {status?.state === 'error' && <p className="error small">Indexing failed: {status.error}</p>}
      {stats && (
        <>
          <div className="stat-row">
            <Stat label="snippets" value={stats.snippets} />
            <Stat label="links" value={stats.edges} />
            <Stat label="files" value={stats.files} />
          </div>
          <div className="langs small">
            {stats.languages.slice(0, 12).map((l) => (
              <span key={l.lang} className="lang-chip" title={`${l.files} files`}>{l.lang} <b>{l.snippets}</b></span>
            ))}
          </div>
          {skipped.length > 0 && (
            <p className="muted small">
              Skipped: {skipped.map(([r, n]) => `${n} ${r.replace('_', ' ')}`).join(', ')}
            </p>
          )}
          <p className="muted small">
            Indexed in {(stats.durationMs / 1000).toFixed(1)}s ·{' '}
            <button className="link" onClick={() => void connection.request('index.rebuild', { projectId, full: true })}>
              rebuild
            </button>
          </p>
        </>
      )}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <div className="stat">
      <b>{value.toLocaleString()}</b>
      <span className="muted small">{label}</span>
    </div>
  );
}

function SnippetView({ s, onNavigate }: { s: SnippetDetail; onNavigate: (id: string) => void }) {
  const lines = s.code.split('\n');
  return (
    <div className="snippet-view">
      <header>
        <span className={`kind k-${s.kind}`}>{s.kind}</span>
        <h2>{s.qualifiedName.replace(/^#(block|section):/, '')}</h2>
        <span className="mono muted small">{s.file}:{s.startLine + 1}-{s.endLine + 1} · {s.lang}</span>
      </header>
      <pre className="code">
        {lines.map((l, i) => (
          <div key={i} className="code-line">
            <span className="ln">{s.startLine + i + 1}</span>
            <span>{l || ' '}</span>
          </div>
        ))}
      </pre>
      <div className="links">
        <LinkList title="Uses" links={s.outgoing} onNavigate={onNavigate} />
        <LinkList title="Used by" links={s.incoming} onNavigate={onNavigate} />
      </div>
    </div>
  );
}

function LinkList({ title, links, onNavigate }: { title: string; links: SnippetDetail['outgoing']; onNavigate: (id: string) => void }) {
  return (
    <div className="link-list">
      <h3>{title} <span className="muted">({links.length})</span></h3>
      {links.length === 0 && <p className="muted small">none</p>}
      <ul>
        {links.map((l) => (
          <li key={`${l.kind}-${l.snippet.id}`}>
            <button className="link-row" onClick={() => onNavigate(l.snippet.id)}>
              <span className="edge-kind">{l.kind}</span>
              <span>{l.snippet.qualifiedName.replace(/^#(block|section):/, '')}</span>
              <span className="mono muted small">{l.snippet.file}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function EmptyDetail({ status }: { status: IndexStatus | undefined }) {
  return (
    <div className="universe-empty">
      <div className="origin" />
      <p className="muted">
        {status?.state === 'indexing'
          ? 'Mapping your universe…'
          : 'Pick a snippet to see its code and connections.'}
      </p>
    </div>
  );
}
