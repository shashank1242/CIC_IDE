import { useEffect, useMemo, useRef, useState } from 'react';
import type { CheckRun, Finding, Pane, Review, VerificationState } from '@cic/protocol';
import { connection, message, useApp } from '../store';
import { useAgents } from '../agents/store';
import { TASK_RING } from '../agents/TaskBoard';
import { Icon, Ring, type RingState } from '../ui/Icon';
import { Menu } from '../ui/Menu';
import { DiffView } from './DiffView';
import { ShipPanel } from './ShipPanel';
import { taskOf, waitingFirst } from './waiting';

const STATE_LABEL: Record<VerificationState, { text: string; cls: string; ring: RingState; hint: string }> = {
  verified: { text: 'Checks passed', cls: 'ok', ring: 'full', hint: 'On exactly this code.' },
  checks_altered: { text: 'Passed, but the checks changed', cls: 'warn', ring: 'stale', hint: 'This change also altered the tests or how they run, so a person has to approve it.' },
  failed: { text: 'Checks failed', cls: 'bad', ring: 'failed', hint: 'The latest run on this code failed.' },
  checked_then_edited: { text: 'Edited after the checks', cls: 'warn', ring: 'stale', hint: 'The code changed since the last run. Run the checks again.' },
  never_checked: { text: 'Never checked', cls: 'warn', ring: 'empty', hint: 'No checks have run on this code.' },
  no_changes: { text: 'No changes', cls: 'muted', ring: 'off', hint: 'Nothing differs from where the work started.' },
};

const ATTENTION: Record<string, string> = { careful: 'Read carefully', read: 'Read', skim: 'Skim' };

const SEVERITY_ORDER = { blocker: 0, major: 1, minor: 2, info: 3 } as const;

/** Reports: what each agent changed, whether it is proven, and shipping it. */
export function ReportsPage({ projectId }: { projectId: string }) {
  const tasks = useAgents((s) => s.tasks);
  const panes = useAgents((s) => s.panes);
  const reports = useAgents((s) => s.reports);
  const workers = useMemo(() => panes.filter((p) => p.role === 'worker').reverse(), [panes]);
  const reviewing = useAgents((s) => s.reviewing);
  const waiting = useWaiting(projectId);
  // What was asked for, else work waiting for a review, else the newest.
  const paneId = (workers.find((p) => p.id === reviewing) ?? workers.find((p) => taskOf(tasks, p.id)?.status === 'verifying') ?? workers[0])?.id ?? null;
  // Keep showing the same work when another task changes state underneath.
  useEffect(() => {
    if (paneId && paneId !== reviewing) useAgents.setState({ reviewing: paneId });
  }, [paneId, reviewing]);

  if (workers.length === 0) {
    return (
      <div className="empty">
        <h1>Nothing to review yet</h1>
        <p>When an agent changes code, its work lands here: what changed, what to look at closely, and whether the checks passed on exactly that code.</p>
        <p>Nothing ships until you approve it.</p>
        <button className="btn" onClick={() => useApp.getState().goTo('')}>Go to the Origin</button>
      </div>
    );
  }
  return (
    <div className="reports">
      <aside className="reports-side">
        <h2>Work to review</h2>
        {/* Its line is there from the start, so that the list below doesn't move down when the answer comes. */}
        <p className="waiting-count">{waiting === null ? '\u00a0' : waiting.length > 0 ? `${waiting.length} waiting for your approval` : 'Nothing is waiting for your approval'}</p>
        <ul>
          {waitingFirst(workers, waiting ?? []).map((p) => {
            const t = taskOf(tasks, p.id);
            const latest = reports.find((x) => x.paneId === p.id);
            return (
              <li key={p.id}>
                <button className="review-item" aria-current={p.id === paneId} onClick={() => useAgents.setState({ reviewing: p.id })}>
                  <Ring state={t ? TASK_RING[t.status] : 'off'} size={14} />
                  <span className="clip">{p.title}</span>
                  <span className="meta">{t ? <>T-{t.number} {t.title}</> : 'No task'}</span>
                  {latest && <span className="meta">{latest.kind}: {latest.verdict.replace(/_/g, ' ')}</span>}
                  {waiting?.includes(p.id) && <span className="tag warn">Waiting for your approval</span>}
                </button>
              </li>
            );
          })}
        </ul>
        <ProjectChecks projectId={projectId} />
      </aside>
      <section className="reports-main">{paneId && <ReviewPanel key={paneId} paneId={paneId} />}</section>
    </div>
  );
}

/** Panes whose finished work needs approving. Null while that isn't known. */
function useWaiting(projectId: string): string[] | null {
  const tasks = useAgents((s) => s.tasks);
  const reports = useAgents((s) => s.reports);
  const runs = useAgents((s) => s.runs);
  const snapshotTick = useAgents((s) => s.snapshotTick);
  const [waiting, setWaiting] = useState<string[] | null>(null);
  const asked = useRef(false);
  useEffect(() => {
    let cancelled = false;
    // Agents save often: ask once things are quiet for a moment. The first time, at once.
    const t = setTimeout(() => {
      asked.current = true;
      connection.request('ship.waiting', { projectId }, 60_000).then((w) => !cancelled && setWaiting(w), () => !cancelled && setWaiting(null));
    }, asked.current ? 300 : 0);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [projectId, tasks, reports, runs, snapshotTick]);
  return waiting;
}

function runChecks(projectId: string, paneId: string | null) {
  void connection.request('checks.run', { projectId, paneId }).catch((e) => useApp.getState().setError(message(e)));
}

function ProjectChecks({ projectId }: { projectId: string }) {
  const run = useAgents((s) => s.runs.project);
  const trusted = useApp((s) => s.projects.find((p) => p.id === projectId)?.trusted ?? false);
  return (
    <div className="project-checks">
      <h3>Your own checkout</h3>
      <button className="btn small" disabled={!trusted || run?.status === 'running'} onClick={() => runChecks(projectId, null)}>
        <Icon name="play" size={14} /> {run?.status === 'running' ? 'Running…' : 'Run checks'}
      </button>
      {run && <RunSummary run={run} />}
    </div>
  );
}

function ReviewPanel({ paneId }: { paneId: string }) {
  const onOpenSnippet = useApp.getState().showSnippet;
  const pane = useAgents((s) => s.panes.find((p) => p.id === paneId)) as Pane | undefined;
  const task = useAgents((s) => taskOf(s.tasks, paneId));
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
  if (!review && !error) {
    return <div className="skeleton" role="status" aria-label="Loading"><i style={{ width: '45%' }} /><i style={{ width: '25%' }} /><i style={{ width: '80%' }} /><i style={{ width: '65%' }} /></div>;
  }
  const state = review ? STATE_LABEL[review.state] : null;
  const run: CheckRun | null = runTick ?? review?.lastRun ?? null;

  const moved = task?.status === 'approved' && review && task.approvedSignature !== review.signature;
  const canApprove = task && review && (task.status === 'verifying' || moved);
  return (
    <div className="review">
      <header className="review-top">
        <div className="review-title">
          <h1 style={{ fontSize: 'var(--t-4)' }}>{task ? task.title : pane.title}</h1>
          <div className="meta">
            {task && <span>T-{task.number}</span>}
            <span className="pane-chip"><i className="swatch" style={{ background: pane.color }} />{pane.title}</span>
            <span className="row" style={{ gap: 4 }}><Icon name={pane.branch ? 'branch' : 'folder'} size={12} /><span className="mono">{pane.branch ?? 'your project folder'}</span></span>
            {task?.status === 'approved' && !moved && <span className="ok">Approved by {task.approvedBy ?? 'someone'}</span>}
            {task?.status === 'shipped' && <span className="ok">Shipped</span>}
          </div>
        </div>
        <div className="review-actions">
          {state && <span className={`state ${state.cls}`}><Ring state={state.ring} />{state.text}</span>}
          {state && <span className="meta">{review?.evidence && review.state === 'verified' ? review.evidence : state.hint}</span>}
          <span className="grow" />
          <div className="row">
          {task && verifiers.length > 0 && (
            <Menu
              label="Ask an agent"
              className="btn small"
              items={verifiers.flatMap((v) => [
                { label: `Verify with ${v.label}`, hint: 'Does it do what was asked?', onSelect: () => void startReviewer(task.id, 'verifier', v.id) },
                { label: `Review with ${v.label}`, hint: 'Is the code good?', onSelect: () => void startReviewer(task.id, 'reviewer', v.id) },
              ])}
            />
          )}
          <button className="btn small" disabled={run?.status === 'running'} onClick={() => runChecks(pane.projectId, paneId)}>
            <Icon name="play" size={14} /> {run?.status === 'running' ? 'Running checks…' : 'Run checks'}
          </button>
          {canApprove && (
            <button
              className="btn primary small"
              title="Approves exactly the code shown here. If it changes, it needs approving again."
              onClick={() => void useAgents.getState().setTaskStatus(task.id, 'approved', review.signature)}
            >
              <Icon name="check" size={14} /> {moved ? 'Approve the new version' : 'Approve'}
            </button>
          )}
          </div>
        </div>
        {moved && <div className="notice warn"><Icon name="alert" /><span>The code changed after {task.approvedBy ?? 'someone'} approved it, so that approval no longer counts.</span></div>}
      </header>
      {error && <div className="notice bad" role="alert"><Icon name="alert" /><span>{error}</span></div>}

      {review && review.smells.length > 0 && (
        <section className="review-section">
          <h3>Look at these first <span className="n">{review.smells.length}</span></h3>
          <ul className="smells">
            {review.smells.map((s, i) => (
              <li key={i}>
                <span className="tag warn">{s.rule.replace(/_/g, ' ')}</span>
                <span>
                  {s.message}{' '}
                  <button className="link mono" onClick={() => (s.snippetId ? onOpenSnippet(s.snippetId) : setFile(s.file))} title={s.snippetId ? 'Show its place' : 'Show the change'}>
                    {s.file}{s.line ? `:${s.line}` : ''}
                  </button>
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {review && review.changes.length > 0 ? (
        <div className="review-body">
          <section className="review-files review-section" style={{ alignContent: 'start' }}>
            <h3>Changed files <span className="n">{review.changes.length}</span></h3>
            <ul>
              {review.changes.map((c) => (
                <li key={c.file}>
                  <button className="file-row" aria-current={file === c.file} title={`${c.file}. ${ATTENTION[c.attention]}.`} onClick={() => setFile(c.file)}>
                    <span className={`attention ${c.attention}`} />
                    <span className="path-end mono"><bdi>{c.file}</bdi></span>
                    <span className="counts"><span className="ok">+{c.additions}</span> <span className="bad">−{c.deletions}</span></span>
                    <span className="sr">{ATTENTION[c.attention]}</span>
                  </button>
                </li>
              ))}
            </ul>
            <div className="attention-key meta" title="Based on how much depends on the changed code, and on what CIC noticed">
              {(['careful', 'read', 'skim'] as const).filter((a) => review.changes.some((c) => c.attention === a)).map((a) => (
                <span key={a}><i className={`attention ${a}`} />{ATTENTION[a]}</span>
              ))}
            </div>
          </section>
          <section className="review-diff" aria-label={`Changes in ${file ?? 'the selected file'}`}>{file && <DiffView paneId={paneId} file={file} version={version} />}</section>
        </div>
      ) : (
        review && <p className="hint">This agent hasn't changed any files yet.</p>
      )}

      {run && (
        <section className="review-section">
          <h3>Checks</h3>
          <RunSummary run={run} onOpenSnippet={onOpenSnippet} />
        </section>
      )}

      {review && review.reports.length > 0 && (
        <section className="review-section">
          <h3>What other agents found</h3>
          {review.reports.map((r) => (
            <article key={r.id} className={`report verdict-${r.verdict}`}>
              <div className="row small"><span className={`tag ${r.verdict === 'pass' ? 'ok' : 'bad'}`}>{r.kind}: {r.verdict.replace(/_/g, ' ')}</span><span className="meta">{new Date(r.createdAt).toLocaleString()}</span></div>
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
          <h3>Earlier versions <span className="n">{review.snapshots.length}</span></h3>
          <ol className="timeline">
            {review.snapshots.map((s) => (
              <li key={s.id}>
                <span className="mono muted">{new Date(s.at).toLocaleTimeString()}</span>
                <span>{s.message}</span>
                <span className="meta">{s.files === 0 ? 'the first version saved' : `${s.files} ${s.files === 1 ? 'file' : 'files'}`}</span>
                {file && (
                  <button className="link" onClick={() => void restore(paneId, s.id, file)}>Restore {file.split('/').pop()}</button>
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
    useAgents.getState().show(paneId);
  } catch (e) {
    useApp.getState().setError(message(e));
  }
}

function RestoreAll({ onConfirm }: { onConfirm: () => Promise<void> }) {
  const [asking, setAsking] = useState(false);
  if (!asking) return <button className="link" onClick={() => setAsking(true)}>Restore everything…</button>;
  return (
    <span className="confirm-inline">
      Replace every file with this version? The current one is saved here first.{' '}
      <button className="btn small" onClick={() => { setAsking(false); void onConfirm(); }}>Restore</button>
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
      <div className="row small">
        <span className={`tag ${run.status === 'passed' ? 'ok' : run.status === 'running' ? '' : 'bad'}`}>{run.status}</span>
        <span className="meta">{new Date(run.startedAt).toLocaleTimeString()}</span>
      </div>
      {run.note && <p className="small warn-text">{run.note}</p>}
      {run.results.map((r) => (
        <details key={r.name} className="check-result" open={r.exitCode !== 0 && run.status !== 'running'}>
          <summary title={r.command}>
            <Icon name="right" size={12} />
            <Icon name={r.exitCode === 0 ? 'check' : 'close'} size={14} className={r.exitCode === 0 ? 'ok' : 'bad'} />
            <span>{r.name}</span>
            {r.timedOut ? <span className="bad">timed out</span> : r.exitCode !== 0 && <span className="bad">exit code {r.exitCode}</span>}
            <span className="meta">{(r.durationMs / 1000).toFixed(1)} s</span>
          </summary>
          {r.locations.length > 0 && onOpenSnippet && (
            <div className="chips">
              {r.locations.map((l) => (
                <button key={`${l.file}:${l.line}`} className="chip mono" disabled={!l.snippetId} onClick={() => l.snippetId && onOpenSnippet(l.snippetId)}>
                  {l.file}:{l.line}
                </button>
              ))}
            </div>
          )}
          <pre className="check-output" tabIndex={0}>{`> ${r.command}\n${r.output.slice(-6000)}`}</pre>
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
        <li key={i}>
          <span className={`tag sev-${f.severity}`}>{f.severity}</span>
          <span>
            {f.message}{' '}
            {(f.file || f.snippetId) && (
              <button className="link mono" disabled={!f.snippetId} onClick={() => f.snippetId && onOpenSnippet(f.snippetId)}>
                {f.file ? `${f.file}${f.line ? `:${f.line}` : ''}` : 'Show'}
              </button>
            )}
          </span>
        </li>
      ))}
    </ul>
  );
}
