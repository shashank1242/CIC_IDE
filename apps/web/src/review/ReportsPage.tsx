import { useEffect, useMemo, useState } from 'react';
import type { CheckRun, Finding, Pane, Review, Task, VerificationState } from '@cic/protocol';
import { connection, message, useApp } from '../store';
import { useAgents } from '../agents/store';
import { DiffView } from './DiffView';
import { ShipPanel } from './ShipPanel';

const STATE_LABEL: Record<VerificationState, { text: string; cls: string; hint: string }> = {
  verified: { text: 'Verified', cls: 'ok', hint: 'Checks passed on exactly this code' },
  checks_altered: { text: 'Passed, but checks changed', cls: 'warn', hint: 'The checks passed, but this change also altered the tests or how they run. A person has to approve it.' },
  failed: { text: 'Checks failed', cls: 'bad', hint: 'The latest checks on this code failed' },
  checked_then_edited: { text: 'Edited after checks', cls: 'warn', hint: 'Checks ran, then the code changed again: re-run them' },
  never_checked: { text: 'Never checked', cls: 'warn', hint: 'No checks have run on this code' },
  no_changes: { text: 'No changes', cls: 'muted', hint: 'Nothing changed yet' },
};

const SEVERITY_ORDER = { blocker: 0, major: 1, minor: 2, info: 3 } as const;

/** Reports: per-task review of agent work (diff, smells, checks, verifier/reviewer findings, history). */
export function ReportsPage({ projectId, onOpenSnippet }: { projectId: string; onOpenSnippet: (id: string) => void }) {
  const tasks = useAgents((s) => s.tasks);
  const panes = useAgents((s) => s.panes);
  const reports = useAgents((s) => s.reports);
  const workers = useMemo(() => panes.filter((p) => p.role === 'worker'), [panes]);
  const [paneId, setPaneId] = useState<string | null>(null);

  useEffect(() => {
    if (!paneId && workers.length) setPaneId(workers.at(-1)!.id);
  }, [workers, paneId]);

  return (
    <div className="reports">
      <aside className="reports-side">
        <h2>Work to review</h2>
        {workers.length === 0 && <p className="muted small">Agent panes appear here once they start working.</p>}
        <ul>
          {workers.map((p) => {
            const t = tasks.filter((x) => x.paneId === p.id).at(-1);
            const r = reports.filter((x) => x.paneId === p.id);
            return (
              <li key={p.id}>
                <button className={`review-item ${p.id === paneId ? 'on' : ''}`} onClick={() => setPaneId(p.id)}>
                  <span className="pane-chip"><i style={{ background: p.color }} />{p.title}</span>
                  <span className="muted small">{t ? `T-${t.number} ${t.title} · ${t.status}` : 'no task'}</span>
                  {r.length > 0 && <span className="small">{r.length} report{r.length === 1 ? '' : 's'} · latest: {r[0]!.verdict.replace('_', ' ')}</span>}
                </button>
              </li>
            );
          })}
        </ul>
        <ProjectChecks projectId={projectId} />
      </aside>
      <section className="reports-main">
        {paneId ? <ReviewPanel key={paneId} paneId={paneId} onOpenSnippet={onOpenSnippet} /> : <div className="center muted">Pick an agent&apos;s work to review.</div>}
      </section>
    </div>
  );
}

function ProjectChecks({ projectId }: { projectId: string }) {
  const run = useAgents((s) => s.runs.project);
  const trusted = useApp((s) => s.projects.find((p) => p.id === projectId)?.trusted ?? false);
  return (
    <div className="project-checks">
      <h3>Main checkout</h3>
      <button
        className="btn small"
        disabled={!trusted || run?.status === 'running'}
        onClick={() => void connection.request('checks.run', { projectId, paneId: null }).catch((e) => useApp.getState().setError(message(e)))}
      >
        {run?.status === 'running' ? 'Running…' : 'Run checks'}
      </button>
      {run && <RunSummary run={run} />}
    </div>
  );
}

function ReviewPanel({ paneId, onOpenSnippet }: { paneId: string; onOpenSnippet: (id: string) => void }) {
  const pane = useAgents((s) => s.panes.find((p) => p.id === paneId)) as Pane | undefined;
  const task = useAgents((s) => s.tasks.filter((t) => t.paneId === paneId).at(-1)) as Task | undefined;
  const profiles = useAgents((s) => s.profiles);
  const runTick = useAgents((s) => s.runs[paneId]);
  const snapTick = useAgents((s) => s.snapshotTick[paneId] ?? 0);
  const reportCount = useAgents((s) => s.reports.filter((r) => r.paneId === paneId).length);
  const [review, setReview] = useState<Review | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [file, setFile] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const verifiers = profiles.filter((p) => p.cicTools && p.command);

  useEffect(() => {
    let cancelled = false;
    connection.request('review.get', { paneId }).then(
      (r) => {
        if (cancelled) return;
        setReview(r);
        setError(null);
        setVersion((v) => v + 1);
        setFile((f) => (f && r.changes.some((c) => c.file === f) ? f : (r.changes[0]?.file ?? null)));
      },
      (e) => !cancelled && setError(message(e)),
    );
    return () => {
      cancelled = true;
    };
  }, [paneId, runTick?.status, runTick?.id, snapTick, reportCount]);

  if (!pane) return null;
  const state = review ? STATE_LABEL[review.state] : null;
  const run: CheckRun | null = runTick ?? review?.lastRun ?? null;

  return (
    <div className="review">
      <header className="review-head">
        <div>
          <h2>{pane.title} {task && <span className="muted">· T-{task.number} {task.title}</span>}</h2>
          <div className="mono muted small">{pane.branch ? `⎇ ${pane.branch}` : 'shared project folder'}</div>
          {task?.status === 'approved' && review && task.approvedSignature !== review.signature && (
            <p className="error small">The code changed after {task.approvedBy ?? 'someone'} approved it, so that approval no longer counts.</p>
          )}
        </div>
        {state && (
          <span className={`state-badge ${state.cls}`} title={state.hint}>{state.text}</span>
        )}
      </header>
      {review?.evidence && <p className="evidence mono small">&gt; {review.evidence}</p>}
      {error && <p className="error small">{error}</p>}

      <div className="review-actions">
        <button
          className="btn small"
          disabled={run?.status === 'running'}
          onClick={() => void connection.request('checks.run', { projectId: pane.projectId, paneId }).catch((e) => useApp.getState().setError(message(e)))}
        >
          {run?.status === 'running' ? 'Checks running…' : 'Run checks'}
        </button>
        {task && verifiers.map((v) => (
          <span key={v.id} className="row">
            <button className="btn small" onClick={() => void startReviewer(task.id, 'verifier', v.id)}>Verify with {v.label}</button>
            <button className="btn ghost small" onClick={() => void startReviewer(task.id, 'reviewer', v.id)}>Review with {v.label}</button>
          </span>
        ))}
        {task && review && (task.status === 'verifying' || (task.status === 'approved' && task.approvedSignature !== review.signature)) && (
          <button
            className="btn primary small"
            title="Approves exactly the code shown here. If it changes, it needs approving again."
            onClick={() => void useAgents.getState().setTaskStatus(task.id, 'approved', review.signature)}
          >
            {task.status === 'approved' ? 'Approve the new version' : 'Approve'}
          </button>
        )}
      </div>

      {review && review.smells.length > 0 && (
        <section className="review-section">
          <h3>Smells <span className="muted">({review.smells.length})</span></h3>
          <ul className="smells">
            {review.smells.map((s, i) => (
              <li key={i} className="small">
                <span className="tag warn">{s.rule.replace(/_/g, ' ')}</span> {s.message} <span className="mono muted">{s.file}{s.line ? `:${s.line}` : ''}</span>
                {s.snippetId && <button className="link" onClick={() => onOpenSnippet(s.snippetId!)}>show</button>}
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className="review-body">
        <section className="review-files">
          <h3>Changes <span className="muted">({review?.changes.length ?? 0})</span></h3>
          {review?.changes.length === 0 && <p className="muted small">No changes yet.</p>}
          <ul>
            {review?.changes.map((c) => (
              <li key={c.file}>
                <button className={`file-row ${file === c.file ? 'on' : ''}`} onClick={() => setFile(c.file)}>
                  <span className={`attention ${c.attention}`} title={`attention: ${c.attention}`} />
                  <span className="mono small file-name">{c.file}</span>
                  <span className="small"><span className="ok">+{c.additions}</span> <span className="bad">-{c.deletions}</span></span>
                </button>
              </li>
            ))}
          </ul>
          <p className="hint">● careful &nbsp; ● read &nbsp; ● skim: based on how much depends on the changed snippets and on smells.</p>
        </section>
        <section className="review-diff">{file ? <DiffView paneId={paneId} file={file} version={version} /> : <div className="center muted small">Select a file</div>}</section>
      </div>

      {run && (
        <section className="review-section">
          <h3>Checks</h3>
          <RunSummary run={run} onOpenSnippet={onOpenSnippet} />
        </section>
      )}

      {review && review.reports.length > 0 && (
        <section className="review-section">
          <h3>Agent reports</h3>
          {review.reports.map((r) => (
            <article key={r.id} className={`report verdict-${r.verdict}`}>
              <div className="row small"><span className={`tag ${r.verdict === 'pass' ? 'ok' : 'bad'}`}>{r.kind}: {r.verdict.replace('_', ' ')}</span><span className="muted">{new Date(r.createdAt).toLocaleString()}</span></div>
              <p className="small">{r.summary}</p>
              <Findings findings={r.findings} onOpenSnippet={onOpenSnippet} />
            </article>
          ))}
        </section>
      )}

      {pane.isolated && pane.role === 'worker' && (
        <section className="review-section">
          <h3>Ship</h3>
          <ShipPanel paneId={paneId} task={task} review={review} onShipped={() => setVersion((v) => v + 1)} />
        </section>
      )}

      {review && review.snapshots.length > 0 && (
        <section className="review-section">
          <h3>History <span className="muted">({review.snapshots.length} snapshots)</span></h3>
          <ol className="timeline">
            {review.snapshots.map((s) => (
              <li key={s.id} className="small">
                <span className="mono muted">{new Date(s.at).toLocaleTimeString()}</span> {s.message} <span className="muted">· {s.files} files</span>
                {file && (
                  <button className="link" onClick={() => void restore(paneId, s.id, file)}>restore {file.split('/').pop()}</button>
                )}
                <RestoreAll onConfirm={() => restore(paneId, s.id, null)} />
              </li>
            ))}
          </ol>
        </section>
      )}
    </div>
  );
}

async function startReviewer(taskId: string, role: 'verifier' | 'reviewer', agent: string) {
  try {
    const { paneId } = await connection.request('verify.start', { taskId, role, agent });
    useAgents.getState().setActive(paneId);
  } catch (e) {
    useApp.getState().setError(message(e));
  }
}

function RestoreAll({ onConfirm }: { onConfirm: () => Promise<void> }) {
  const [asking, setAsking] = useState(false);
  if (!asking) return <button className="link" onClick={() => setAsking(true)}>restore all…</button>;
  return (
    <span className="confirm-inline">
      Replace every file with this version? The current state is saved in the history first.{' '}
      <button className="btn small" onClick={() => { setAsking(false); void onConfirm(); }}>Restore all</button>{' '}
      <button className="btn ghost small" onClick={() => setAsking(false)}>Cancel</button>
    </span>
  );
}

async function restore(paneId: string, snapshotId: string, file: string | null) {
  try {
    await connection.request('history.restore', { paneId, snapshotId, file });
  } catch (e) {
    useApp.getState().setError(message(e));
  }
}

function RunSummary({ run, onOpenSnippet }: { run: CheckRun; onOpenSnippet?: (id: string) => void }) {
  return (
    <div className="run">
      <div className="small">
        <span className={`tag ${run.status === 'passed' ? 'ok' : run.status === 'running' ? 'muted' : 'bad'}`}>{run.status}</span>{' '}
        <span className="muted">{new Date(run.startedAt).toLocaleTimeString()}</span>
      </div>
      {run.note && <p className="small run-note">{run.note}</p>}
      {run.results.map((r) => (
        <details key={r.name} className="check-result" open={r.exitCode !== 0 && run.status !== 'running'}>
          <summary className="small">
            <span className={r.exitCode === 0 ? 'ok' : 'bad'}>{r.timedOut ? 'timed out' : r.exitCode === 0 ? '✓' : `✗ exit ${r.exitCode}`}</span> {r.name}{' '}
            <span className="mono muted">{r.command}</span> <span className="muted">{(r.durationMs / 1000).toFixed(1)}s</span>
          </summary>
          {r.locations.length > 0 && onOpenSnippet && (
            <div className="chips">
              {r.locations.map((l) => (
                <button key={`${l.file}:${l.line}`} className="chip link-chip" disabled={!l.snippetId} onClick={() => l.snippetId && onOpenSnippet(l.snippetId)}>
                  {l.file}:{l.line}
                </button>
              ))}
            </div>
          )}
          <pre className="check-output">{r.output.slice(-6000)}</pre>
        </details>
      ))}
    </div>
  );
}

function Findings({ findings, onOpenSnippet }: { findings: Finding[]; onOpenSnippet: (id: string) => void }) {
  if (findings.length === 0) return null;
  const sorted = [...findings].sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]);
  return (
    <ul className="findings">
      {sorted.map((f, i) => (
        <li key={i} className="small">
          <span className={`tag sev-${f.severity}`}>{f.severity}</span> {f.message}{' '}
          {(f.file || f.snippetId) && (
            <button className="link" disabled={!f.snippetId} onClick={() => f.snippetId && onOpenSnippet(f.snippetId)}>
              {f.file ? `${f.file}${f.line ? `:${f.line}` : ''}` : 'show'}
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}
