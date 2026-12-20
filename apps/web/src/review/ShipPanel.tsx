import { useEffect, useState } from 'react';
import type { Review, ShipStatus, Task } from '@cic/protocol';
import { prBody } from './prBody';
import { connection, message, useApp } from '../store';
import { Icon } from '../ui/Icon';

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
  }, [paneId, review?.state, review?.reports.length, task?.status, task?.approvedSignature]);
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
      <div className={`gate ${status.gate.ok ? 'open' : ''}`}>
        <span className={`state ${status.gate.ok ? 'ok' : 'warn'}`}><Icon name={status.gate.ok ? 'check' : 'lock'} />{status.gate.ok ? 'Ready to ship' : 'Not ready to ship'}</span>
        {status.gate.ok && status.gate.approved && <span className="small">Approved by {status.gate.approvedBy}, and the checks passed on this code.</span>}
        {status.gate.reasons.length > 0 && <ul>{status.gate.reasons.map((r) => <li key={r}>{r}</li>)}</ul>}
        {!status.gate.ok && (
          <button className="btn ghost small" aria-expanded={showOverride} onClick={() => { setShowOverride((v) => !v); setOverride(''); }}>{showOverride ? 'Cancel' : 'Ship anyway…'}</button>
        )}
        {showOverride && !status.gate.ok && (
          <label className="field">
            <span className="label">Why is it safe to ship without this? (at least 10 characters, recorded in the commit or pull request)</span>
            <input className="input" autoFocus value={override} onChange={(e) => setOverride(e.target.value)} />
          </label>
        )}
      </div>

      {status.together && (
        <div className="ship-step together">
          <h4>Ship together <span className="muted">{status.together.parts.map((p) => `T-${p.number}`).join(', then ')}</span></h4>
          <p className="hint">
            This work builds on tasks that are not shipped yet, so it may not pass its checks without them. Shipped together, the checks run once on all of them combined, one approval covers them all, and they are merged into {base} in this order.
          </p>
          {status.together.parts.length > 0 && (
            <ol className="small">
              {status.together.parts.map((p) => (
                <li key={p.taskId}>T-{p.number} {p.title}{p.approvedBy ? <span className="muted"> · approved by {p.approvedBy}</span> : null}{p.uncommitted > 0 ? <span className="muted"> · {p.uncommitted} uncommitted file{p.uncommitted === 1 ? '' : 's'}</span> : null}</li>
              ))}
            </ol>
          )}
          {status.together.reasons.length > 0 && <ul>{status.together.reasons.map((r) => <li key={r}>{r}</li>)}</ul>}
          <div className="row">
            {status.together.needsApproval && status.together.parts.length > 0 && (
              <button
                className="btn small"
                disabled={busy !== null}
                onClick={() => void act('approve-together', () => connection.request('ship.approveTogether', { paneId, signatures: status.together!.parts.map((p) => p.signature) }), (r) => `Approved ${r.approved.length} tasks together`)}
              >
                {busy === 'approve-together' ? 'Approving…' : `Approve all ${status.together.parts.length}`}
              </button>
            )}
            <button
              className="btn primary small"
              disabled={busy !== null || !status.together.ok}
              onClick={() => void act('merge-together', () => connection.request('ship.mergeTogether', { paneId, base }, CHECKED_MERGE), (r) => `Checked together and merged ${r.shipped.length} tasks as ${String(r.commit).slice(0, 8)}`)}
            >
              {busy === 'merge-together' ? 'Checking and merging…' : `Check and merge all into ${base}`}
            </button>
          </div>
        </div>
      )}

      <div className="ship-step">
        <h4>1. Commit <span className="muted">{status.uncommitted > 0 ? `${status.uncommitted} changed file${status.uncommitted === 1 ? '' : 's'}` : status.ahead > 0 ? `done, ${status.ahead} commit${status.ahead === 1 ? '' : 's'}` : 'nothing to commit'}</span></h4>
        {status.uncommitted > 0 && (
          <>
            <textarea className="input mono" rows={4} aria-label="Commit message" value={commitMsg} onChange={(e) => setCommitMsg(e.target.value)} />
            <button className="btn small" disabled={busy !== null || !commitMsg.trim()} onClick={() => void act('commit', () => connection.request('ship.commit', { paneId, message: commitMsg }), (r) => `Committed ${r.files} file${r.files === 1 ? '' : 's'} as ${String(r.commit).slice(0, 8)}`)}>
              {busy === 'commit' ? 'Committing…' : 'Commit'}
            </button>
          </>
        )}
      </div>

      <div className="ship-step">
        <h4>2. Push <span className="muted mono">{status.branch}</span> {status.pushed && <span className="tag ok">pushed</span>}</h4>
        {!status.remote ? (
          <p className="hint">This project has no “origin” to push to. Merge it into your own checkout below instead.</p>
        ) : (
          <button className="btn small" disabled={busy !== null || status.uncommitted > 0 || status.ahead === 0 || gateBlocks} onClick={() => void act('push', () => connection.request('ship.push', { paneId, ...ov }, SLOW), () => 'Pushed')}>
            {busy === 'push' ? 'Pushing…' : status.pushed ? 'Push again' : 'Push branch'}
          </button>
        )}
      </div>

      <div className="ship-step">
        <h4>3. Pull request {status.prUrl && <a className="small" href={status.prUrl} target="_blank" rel="noreferrer noopener">{status.prUrl}</a>}</h4>
        {!status.remote?.github ? (
          <p className="hint">Pull requests need an “origin” on github.com.</p>
        ) : !status.provider.ready ? (
          <p className="hint">{status.provider.detail} You can change this in Settings, under GitHub.</p>
        ) : (
          <>
            <div className="row">
              <label className="field grow"><span className="label">Title</span><input className="input" value={title} onChange={(e) => setTitle(e.target.value)} /></label>
              <label className="field" style={{ width: 130 }}><span className="label">Into branch</span><input className="input mono" value={base} onChange={(e) => setBase(e.target.value)} /></label>
            </div>
            <label className="field"><span className="label">Description</span><textarea className="input" rows={8} value={body} onChange={(e) => setBody(e.target.value)} /></label>
            <button
              className="btn primary small"
              disabled={busy !== null || !status.pushed || gateBlocks || !title.trim() || !base.trim()}
              onClick={() => void act('pr', () => connection.request('ship.pr', { paneId, base, title, body, ...ov }, SLOW), (r) => `Opened ${r.url}`)}
            >
              {busy === 'pr' ? 'Opening…' : 'Open pull request'}
            </button>
          </>
        )}
      </div>

      <div className="ship-step">
        <h4>Or merge into your own checkout <span className="muted mono">{base}</span></h4>
        <p className="hint">If {base} has moved on since this work started, CIC first runs the checks on the two together.</p>
        <button
          className="btn small"
          disabled={busy !== null || status.uncommitted > 0 || status.ahead === 0 || gateBlocks}
          onClick={() => void act('merge', () => connection.request('ship.merge', { paneId, base, ...ov }, CHECKED_MERGE), (r) => `Merged as ${String(r.commit).slice(0, 8)}`)}
        >
          {busy === 'merge' ? 'Checking and merging…' : `Merge into ${base}`}
        </button>
      </div>
      {notice && <div className="ship-step"><span className="state ok" role="status"><Icon name="check" />{notice}</span></div>}
    </div>
  );
}
