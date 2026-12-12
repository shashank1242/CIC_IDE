import { useEffect, useMemo, useState, type FormEvent } from 'react';
import type { Pane, Project } from '@cic/protocol';
import { connection, useApp } from '../store';
import { useTeam } from '../team/store';
import { TerminalView } from './TerminalView';
import { readSnippetDrag, SNIPPET_DRAG_TYPE, useAgents, wireAgentEvents, type DraggedSnippets } from './store';

/** Right-hand dock: terminal agents working on the project. */
export function AgentDock({ project }: { project: Project }) {
  const { panes, activePane, profiles, tasks } = useAgents();
  const [launcher, setLauncher] = useState(false);
  const [dropTarget, setDropTarget] = useState(false);
  const [drop, setDrop] = useState<{ pane: Pane; snippets: DraggedSnippets } | null>(null);

  useEffect(() => {
    wireAgentEvents();
    void useAgents.getState().load(project.id);
  }, [project.id]);

  const active = panes.find((p) => p.id === activePane) ?? null;
  const task = active ? tasks.find((t) => t.paneId === active.id && (t.status === 'working' || t.status === 'queued')) : undefined;

  if (!project.trusted) {
    return (
      <div className="dock-empty">
        <p className="muted small">Agents can run commands and edit code, so they only start in trusted projects.</p>
        <p className="muted small">Use “Review &amp; trust…” above to enable them.</p>
      </div>
    );
  }

  return (
    <div className="agent-dock">
      <div className="pane-tabs" role="tablist">
        {panes.map((p) => (
          <button
            key={p.id}
            role="tab"
            aria-selected={p.id === activePane}
            className={`pane-tab ${p.id === activePane ? 'on' : ''} ${p.status}`}
            onClick={() => useAgents.getState().setActive(p.id)}
            title={`${p.title} · ${p.agent} · ${p.status}${p.branch ? ` · ${p.branch}` : ''}`}
          >
            <i style={{ background: p.color }} />
            {p.title}
            {p.status === 'exited' && <span className="muted"> (stopped)</span>}
            <AttentionBadge paneId={p.id} />
            <LockBadge paneId={p.id} />
          </button>
        ))}
        <button className="pane-tab add" onClick={() => setLauncher((v) => !v)} title="Start an agent">＋ Agent</button>
      </div>

      {launcher && <Launcher profiles={profiles} onDone={() => setLauncher(false)} />}

      <div
        className={`pane-body ${dropTarget ? 'drop' : ''}`}
        onDragOver={(e) => {
          if (!active || active.status !== 'running' || active.agent === 'shell' || !e.dataTransfer.types.includes(SNIPPET_DRAG_TYPE)) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = 'copy';
          setDropTarget(true);
        }}
        onDragLeave={() => setDropTarget(false)}
        onDrop={(e) => {
          setDropTarget(false);
          const snippets = readSnippetDrag(e);
          if (snippets && active) {
            e.preventDefault();
            setDrop({ pane: active, snippets });
          }
        }}
      >
        {panes.length === 0 && !launcher && (
          <div className="dock-empty">
            <p>No agents yet.</p>
            <button className="btn primary" onClick={() => setLauncher(true)}>Start an agent</button>
            <p className="muted small">Each agent works in its own git worktree and branch, so several can work in parallel.</p>
          </div>
        )}
        {panes.map((p) => (
          <TerminalView key={`${p.id}:${p.launches}`} paneId={p.id} active={p.id === activePane} running={p.status === 'running'} />
        ))}
        {dropTarget && <div className="drop-hint">Drop to give these snippets to {active?.title}</div>}
        {active?.status === 'running' && <PaneLockBar paneId={active.id} />}
      </div>

      {active && <PaneNoticeBar pane={active} />}

      {active && (
        <div className="pane-foot small">
          <div className="pane-meta">
            <span className="mono muted" title={active.cwd}>{active.branch ? `⎇ ${active.branch}` : active.isolated ? 'own copy of the work under review' : 'shared project folder'}</span>
            {task && <span className="pane-task">T-{task.number} {task.title}</span>}
            {active.intent && <span className="pane-intent" title="Declared with cic_intent">“{active.intent}”</span>}
          </div>
          <div className="row">
            {active.status === 'running' ? (
              <button className="btn ghost small" onClick={() => void useAgents.getState().closePane(active.id)}>Stop</button>
            ) : (
              <StoppedActions key={active.id} pane={active} canResume={profiles.find((p) => p.id === active.agent)?.resume ?? false} />
            )}
          </div>
        </div>
      )}

      {drop && <TaskDialog pane={drop.pane} snippets={drop.snippets} onClose={() => setDrop(null)} />}
    </div>
  );
}

/** What to do with a stopped agent. Its worktree is still there, so nothing is lost until it is discarded. */
function StoppedActions({ pane, canResume }: { pane: Pane; canResume: boolean }) {
  const [warning, setWarning] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { resumePane, discardPane } = useAgents.getState();
  const act = (fn: () => Promise<unknown>) => {
    setBusy(true);
    void fn().finally(() => setBusy(false));
  };
  return (
    <>
      {canResume && (
        <button className="btn small" disabled={busy} title="Continue its conversation, in the same folder" onClick={() => act(() => resumePane(pane.id, false))}>Resume</button>
      )}
      <button
        className="btn ghost small"
        disabled={busy}
        title={canResume ? 'Start the agent again in the same folder, without its earlier conversation' : 'Start it again in the same folder'}
        onClick={() => act(() => resumePane(pane.id, true))}
      >
        {canResume ? 'Start fresh' : 'Start again'}
      </button>
      <button className="btn ghost small danger" disabled={busy} onClick={() => act(async () => setWarning(await discardPane(pane.id)))}>
        Discard{pane.branch ? ' worktree' : ''}
      </button>
      {warning && (
        <div className="modal-backdrop" onClick={() => setWarning(null)}>
          <div className="modal confirm" role="alertdialog" aria-label="Discard unmerged work" onClick={(e) => e.stopPropagation()}>
            <h2>Delete this work?</h2>
            <p>{warning}</p>
            <div className="row">
              <span className="grow" />
              <button className="btn" autoFocus onClick={() => setWarning(null)}>Keep it</button>
              <button className="btn danger" onClick={() => { setWarning(null); act(() => discardPane(pane.id, true)); }}>Delete for good</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

const DELIVERY_TEXT = {
  starting: 'CIC has instructions for this agent and will send them once it has started.',
  question: 'This agent is asking you something. Answer it above; CIC sends its instructions afterwards.',
  typing: 'CIC has instructions for this agent and will send them when you stop typing.',
  unsure: "CIC has instructions for this agent but can't tell whether it is ready. Is its input box empty and waiting?",
} as const;

/** What the terminal doesn't show: dependencies being installed, and text CIC is holding back. */
function PaneNoticeBar({ pane }: { pane: Pane }) {
  const notice = useAgents((s) => s.notices[pane.id]);
  if (!notice) return null;
  const { setup, delivery } = notice;
  return (
    <>
      {delivery && pane.status === 'running' && (
        <div className={`pane-notice ${delivery.reason === 'question' || delivery.reason === 'unsure' ? 'attention' : ''}`} role="status">
          <span className="grow">{DELIVERY_TEXT[delivery.reason]}</span>
          {delivery.reason === 'unsure' && (
            <button className="btn small" onClick={() => void connection.request('panes.deliverNow', { paneId: pane.id }).catch(() => undefined)}>Yes, send now</button>
          )}
        </div>
      )}
      {setup?.state === 'running' && (
        <div className="pane-notice" role="status">Installing this worktree&apos;s dependencies (<span className="mono">{setup.command}</span>)…</div>
      )}
      {setup?.state === 'failed' && (
        <details className="pane-notice attention">
          <summary>Installing dependencies failed (<span className="mono">{setup.command}</span>), so checks can&apos;t pass here. Change the command in Settings, or run checks to try again.</summary>
          <pre className="check-output">{setup.output}</pre>
        </details>
      )}
    </>
  );
}

function Launcher({ profiles, onDone }: { profiles: ReturnType<typeof useAgents.getState>['profiles']; onDone: () => void }) {
  const [agent, setAgent] = useState(profiles.find((p) => p.command)?.id ?? 'shell');
  const [title, setTitle] = useState('');
  const [isolate, setIsolate] = useState(true);
  const [busy, setBusy] = useState(false);
  const chosen = profiles.find((p) => p.id === agent);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    const pane = await useAgents.getState().createPane({ agent, ...(title.trim() ? { title: title.trim() } : {}), isolate });
    setBusy(false);
    if (pane) onDone();
  }

  return (
    <form className="launcher" onSubmit={submit}>
      <div className="launcher-agents">
        {profiles.map((p) => (
          <label key={p.id} className={`agent-choice ${agent === p.id ? 'on' : ''} ${p.command ? '' : 'missing'}`}>
            <input type="radio" name="agent" value={p.id} checked={agent === p.id} disabled={!p.command} onChange={() => setAgent(p.id)} />
            <span>{p.label}</span>
            {!p.command && <span className="muted small">not installed</span>}
            {p.command && p.cicTools && <span className="badge ok-badge">CIC tools</span>}
          </label>
        ))}
      </div>
      {chosen?.note && <p className="hint">{chosen.note}</p>}
      <input className="input" placeholder="Name (optional), e.g. Parser refactor" value={title} onChange={(e) => setTitle(e.target.value)} />
      <label className="check small">
        <input type="checkbox" checked={isolate} onChange={(e) => setIsolate(e.target.checked)} />
        Own git worktree and branch (recommended; needs a git repo)
      </label>
      <div className="row">
        <span className="grow" />
        <button type="button" className="btn ghost small" onClick={onDone}>Cancel</button>
        <button className="btn primary small" disabled={busy || !chosen?.command}>{busy ? 'Starting…' : 'Start'}</button>
      </div>
    </form>
  );
}

/** Turn dropped snippets into a task for a pane. */
export function TaskDialog({ pane, snippets, onClose }: { pane: Pane | null; snippets: DraggedSnippets; onClose: () => void }) {
  // Select the stable array and derive from it: a selector returning a new array every
  // time makes zustand re-render forever (React error #185).
  const allPanes = useAgents((s) => s.panes);
  // Only agents take tasks: a plain shell would run the text as commands.
  const panes = useMemo(() => allPanes.filter((p) => p.status === 'running' && p.agent !== 'shell'), [allPanes]);
  const [target, setTarget] = useState(pane?.id ?? '');
  const [title, setTitle] = useState(snippets.labels.length === 1 ? `Work on ${snippets.labels[0]}` : `Work on ${snippets.labels.length} snippets`);
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    const task = await useAgents.getState().createTask({
      title: title.trim(),
      body: body.trim(),
      snippetIds: snippets.ids,
      ...(target ? { paneId: target } : {}),
    });
    setBusy(false);
    if (task) onClose();
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <form className="modal task-dialog" onClick={(e) => e.stopPropagation()} onSubmit={submit}>
        <h2>New task</h2>
        <div className="chips">
          {snippets.labels.map((l, i) => <span key={snippets.ids[i]} className="chip">{l}</span>)}
        </div>
        <input className="input" autoFocus value={title} onChange={(e) => setTitle(e.target.value)} placeholder="What should happen?" />
        <textarea className="input" rows={5} value={body} onChange={(e) => setBody(e.target.value)} placeholder="Details, constraints, acceptance criteria (optional)" />
        <label className="small muted">
          Give to{' '}
          <select className="input" value={target} onChange={(e) => setTarget(e.target.value)}>
            <option value="">nobody yet (queue it)</option>
            {panes.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
          </select>
        </label>
        <div className="row">
          <span className="grow" />
          <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={busy || !title.trim()}>{target ? 'Send to agent' : 'Add to board'}</button>
        </div>
      </form>
    </div>
  );
}

export function useProjectTrusted(): boolean {
  return useApp((s) => s.projects.find((p) => p.id === s.currentProjectId)?.trusted ?? false);
}

/**
 * Who has this pane's keyboard. One person types at a time: typing takes a free pane; others watch until
 * the holder releases it, looks at another pane, disconnects or stops typing for 2 minutes. The owner can take over.
 */
function PaneLockBar({ paneId }: { paneId: string }) {
  const lock = useTeam((s) => s.locks[paneId]);
  const me = useTeam((s) => s.me);
  const teamSize = useTeam((s) => s.users.filter((u) => !u.disabled).length);
  const [confirm, setConfirm] = useState(false);
  if (!me || !lock?.userId) return null;
  const mine = lock.userId === me.id;
  // Alone on this CIC: nothing worth showing.
  if (mine && teamSize <= 1) return null;
  return (
    <div className={`pane-lock ${mine ? 'mine' : 'other'}`} role="status">
      {mine ? (
        <>
          <span>You have the keyboard of this pane. Others can watch.</span>
          <span className="grow" />
          <button className="btn ghost small" onClick={() => void connection.request('panes.release', { paneId }).catch(() => undefined)}>Release</button>
        </>
      ) : (
        <>
          <span>🔒 In use by <b>{lock.userName}</b>. You can watch; it frees up when they leave it.</span>
          <span className="grow" />
          {me.role === 'owner' &&
            (confirm ? (
              <>
                <button className="btn danger small" onClick={() => void connection.request('panes.takeover', { paneId }).catch(() => undefined).finally(() => setConfirm(false))}>
                  Take over from {lock.userName}
                </button>
                <button className="btn ghost small" onClick={() => setConfirm(false)}>Cancel</button>
              </>
            ) : (
              <button className="btn ghost small" onClick={() => setConfirm(true)}>Take over…</button>
            ))}
        </>
      )}
    </div>
  );
}

/** Tab marker: this agent needs you before it can go on. */
function AttentionBadge({ paneId }: { paneId: string }) {
  const reason = useAgents((s) => s.notices[paneId]?.delivery?.reason);
  if (reason !== 'question' && reason !== 'unsure') return null;
  return <span className="attention-badge" title={DELIVERY_TEXT[reason]}>needs you</span>;
}

/** Tab marker: someone else is typing in this pane. */
function LockBadge({ paneId }: { paneId: string }) {
  const holder = useTeam((s) => {
    const l = s.locks[paneId];
    return l?.userId && l.userId !== s.me?.id ? l.userName : null;
  });
  return holder ? <span className="lock-badge" title={`In use by ${holder}`}>🔒 {holder}</span> : null;
}
