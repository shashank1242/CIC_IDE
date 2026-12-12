import { useEffect, useState } from 'react';
import type { Review, ShipStatus, Task } from '@cic/protocol';
import { prBody } from './prBody';
import { connection, message, useApp } from '../store';

const SLOW = 5 * 60_000;
/** A merge may install dependencies and run every check first. */
const CHECKED_MERGE = 2 * 60 * 60_000;

export function ShipPanel({ paneId, task, review, onShipped }: { paneId: string; task: Task | undefined; review: Review | null; onShipped: () => void }) {
  const [status, setStatus] = useState<ShipStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [commitMsg, setCommitMsg] = useState('');
  const [base, setBase] = useState('');
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [override, setOverride] = useState('');
  const [showOverride, setShowOverride] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const refresh = () =>
    connection.request('ship.status', { paneId }).then(
      (s) => {
        setStatus(s);
        setError(null);
        setCommitMsg((m) => m || s.message);
        setBase((b) => b || s.base || 'main');
        setTitle((t) => t || (task ? task.title : s.branch ?? ''));
      },
      (e) => setError(message(e)),
    );

  useEffect(() => {
    void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paneId, review?.state, review?.reports.length, task?.status]);
  useEffect(() => {
    setBody(prBody(task, review));
  }, [task, review]);

  async function act(name: string, fn: () => Promise<unknown>, done: (r: any) => string) {
    setBusy(name);
    setNotice(null);
    try {
      const r = await fn();
      setNotice(done(r));
      onShipped();
      await refresh();
    } catch (e) {
      useApp.getState().setError(message(e));
    } finally {
      setBusy(null);
    }
  }

  if (error) return <p className="muted small">{error}</p>;
  if (!status) return null;
  const ov = !status.gate.ok && override.trim().length >= 10 ? { override: override.trim() } : {};
  const gateBlocks = !status.gate.ok && !ov.override;

  return (
    <div className="ship">
      <div className={`gate ${status.gate.ok ? 'open' : 'closed'}`}>
        <strong>{status.gate.ok ? 'Ready to ship' : 'Ship gate closed'}</strong>
        <span className="small"> · checks: {status.gate.checks.replace(/_/g, ' ')} · {status.gate.approved ? `approved by ${status.gate.approvedBy}` : 'not approved'}</span>
        {status.gate.reasons.length > 0 && <ul className="small">{status.gate.reasons.map((r) => <li key={r}>{r}</li>)}</ul>}
        {!status.gate.ok && (
          <button className="link small" onClick={() => setShowOverride((v) => !v)}>{showOverride ? 'Cancel override' : 'Ship anyway…'}</button>
        )}
        {showOverride && (
          <input className="input small" placeholder="Why it is safe to ship without the gate (min 10 chars, recorded in the PR/commit)" value={override} onChange={(e) => setOverride(e.target.value)} />
        )}
      </div>

      <div className="ship-step">
        <h4>1. Commit {status.uncommitted > 0 ? <span className="muted">({status.uncommitted} changed file{status.uncommitted === 1 ? '' : 's'})</span> : <span className="muted">(nothing uncommitted · {status.ahead} commit{status.ahead === 1 ? '' : 's'} on branch)</span>}</h4>
        {status.uncommitted > 0 && (
          <>
            <textarea className="input mono small" rows={4} value={commitMsg} onChange={(e) => setCommitMsg(e.target.value)} />
            <button className="btn small" disabled={busy !== null || !commitMsg.trim()} onClick={() => void act('commit', () => connection.request('ship.commit', { paneId, message: commitMsg }), (r) => `Committed ${r.files} file(s) · ${String(r.commit).slice(0, 8)}`)}>
              {busy === 'commit' ? 'Committing…' : 'Commit'}
            </button>
          </>
        )}
      </div>

      <div className="ship-step">
        <h4>2. Push <span className="muted mono small">{status.branch}</span> {status.pushed && <span className="ok small">pushed</span>}</h4>
        {!status.remote && <p className="muted small">No “origin” remote: merge locally instead.</p>}
        {status.remote && (
          <button className="btn small" disabled={busy !== null || status.uncommitted > 0 || status.ahead === 0 || gateBlocks} onClick={() => void act('push', () => connection.request('ship.push', { paneId, ...ov }, SLOW), () => 'Pushed')}>
            {busy === 'push' ? 'Pushing…' : status.pushed ? 'Push again' : 'Push branch'}
          </button>
        )}
      </div>

      <div className="ship-step">
        <h4>3. Pull request {status.prUrl && <a className="small" href={status.prUrl} target="_blank" rel="noreferrer noopener">{status.prUrl}</a>}</h4>
        {!status.remote?.github ? (
          <p className="muted small">Pull requests need a github.com origin.</p>
        ) : !status.provider.ready ? (
          <p className="muted small">{status.provider.detail} (Settings → GitHub)</p>
        ) : (
          <>
            <div className="row">
              <input className="input small grow" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Title" />
              <span className="small muted">into</span>
              <input className="input small mono" style={{ width: 110 }} value={base} onChange={(e) => setBase(e.target.value)} />
            </div>
            <textarea className="input small" rows={8} value={body} onChange={(e) => setBody(e.target.value)} />
            <button
              className="btn primary small"
              disabled={busy !== null || !status.pushed || gateBlocks || !title.trim() || !base.trim()}
              onClick={() => void act('pr', () => connection.request('ship.pr', { paneId, base, title, body, ...ov }, SLOW), (r) => `Opened ${r.url}`)}
            >
              {busy === 'pr' ? 'Opening…' : `Open pull request (${status.provider.kind === 'gh' ? 'gh' : 'API'})`}
            </button>
          </>
        )}
      </div>

      <div className="ship-step">
        <h4>Or merge locally into <span className="mono">{base}</span></h4>
        <p className="hint">If {base} has moved on since this work started, CIC first runs the checks on the two together.</p>
        <button
          className="btn ghost small"
          disabled={busy !== null || status.uncommitted > 0 || status.ahead === 0 || gateBlocks}
          onClick={() => void act('merge', () => connection.request('ship.merge', { paneId, base, ...ov }, CHECKED_MERGE), (r) => `Merged · ${String(r.commit).slice(0, 8)}`)}
        >
          {busy === 'merge' ? 'Checking and merging…' : 'Merge into main checkout'}
        </button>
      </div>
      {notice && <p className="ok small">{notice}</p>}
    </div>
  );
}
