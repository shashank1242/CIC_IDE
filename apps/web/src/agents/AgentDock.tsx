import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { Pane, Project } from '@cic/protocol';
import { connection } from '../store';
import { Dialog } from '../ui/Dialog';
import { Icon } from '../ui/Icon';
import { TaskDialog } from './TaskDialog';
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

  const tabs = useRef<HTMLDivElement>(null);
  useEffect(() => {
    tabs.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [activePane, panes.length]);

  const active = panes.find((p) => p.id === activePane) ?? null;
  const task = active ? tasks.find((t) => t.paneId === active.id && (t.status === 'working' || t.status === 'queued')) : undefined;

  if (!project.trusted) {
    return (
      <div className="dock-empty">
        <h2>Agents are off here</h2>
        <p>An agent can run commands and edit code, so CIC only starts one in a project you trust.</p>
        <p>Use “Review and trust” at the top to turn them on.</p>
      </div>
    );
  }

  /** Arrow keys move between tabs, as in any tab list. */
  function onTabKey(e: React.KeyboardEvent) {
    const i = panes.findIndex((p) => p.id === activePane);
    const to = e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowLeft' ? i - 1 : null;
    const next = to === null ? null : panes[(to + panes.length) % panes.length];
    if (!next) return;
    e.preventDefault();
    useAgents.setState({ activePane: next.id });
    tabs.current?.querySelector<HTMLElement>(`[data-pane="${next.id}"]`)?.focus();
  }

  return (
    <div className="agent-dock">
      <div className="pane-tabs">
        <div role="tablist" aria-label="Agents" ref={tabs} onKeyDown={onTabKey}>
          {panes.map((p) => (
            <button
              key={p.id}
              role="tab"
              data-pane={p.id}
              aria-selected={p.id === activePane}
              tabIndex={p.id === activePane ? 0 : -1}
              className="pane-tab"
              onClick={() => useAgents.getState().setActive(p.id)}
              title={`${p.title}, ${p.agent}${p.branch ? `, on ${p.branch}` : ''}`}
            >
              <i className="swatch" style={p.status === 'exited' ? { background: 'none', boxShadow: `inset 0 0 0 1.5px ${p.color}` } : { background: p.color }} />
              {p.title}
              {p.status === 'exited' && <span className="meta">stopped</span>}
              <AttentionBadge paneId={p.id} />
              <LockBadge paneId={p.id} />
            </button>
          ))}
        </div>
        <button className="btn ghost small" aria-expanded={launcher} onClick={() => setLauncher((v) => !v)} title="Start another agent"><Icon name="plus" size={14} /> New agent</button>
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
            <h2>Put an agent to work</h2>
            <p>Claude Code, Codex and others run here in real terminals. Each one gets its own copy and branch of the project, so several can work at once without touching your files.</p>
            <button className="btn primary" onClick={() => setLauncher(true)}>Start an agent</button>
            <p className="hint">Once one is running, drag snippets onto it from the map to give it a task.</p>
          </div>
        )}
        {panes.map((p) => (
          <TerminalView key={`${p.id}:${p.launches}`} paneId={p.id} active={p.id === activePane} running={p.status === 'running'} />
        ))}
        {dropTarget && <div className="drop-hint">Drop to give {active?.title} a task about this</div>}
        {active?.status === 'running' && <PaneLockBar paneId={active.id} />}
      </div>

      {active && <PaneNoticeBar pane={active} />}

      {active && (
        <div className="pane-foot">
          <div className="pane-meta">
            {task && <span className="clip" title={task.title}><span className="muted">T-{task.number}</span> {task.title}</span>}
            <span className="row meta" title={active.cwd}>
              <Icon name={active.branch ? 'branch' : 'folder'} size={12} />
              <span className="clip">{active.branch ?? (active.isolated ? 'Its own copy of the work under review' : 'Your project folder, shared')}</span>
            </span>
            {active.intent && <span className="meta clip" title={active.intent}>Doing now: {active.intent}</span>}
          </div>
          {active.status === 'running' ? (
            <button className="btn ghost small" title="Stop this agent. Its work is kept." onClick={() => void useAgents.getState().closePane(active.id)}>Stop</button>
          ) : (
            <StoppedActions key={active.id} pane={active} canResume={profiles.find((p) => p.id === active.agent)?.resume ?? false} />
          )}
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
      <button className="btn ghost small danger" disabled={busy} title="Remove this agent and its copy of the project" onClick={() => act(async () => setWarning(await discardPane(pane.id)))}>
        Discard
      </button>
      {warning && (
        <Dialog title="Delete this work?" alert onClose={() => setWarning(null)}>
          <p>{warning}</p>
          <div className="dialog-foot">
            <button className="btn" data-autofocus onClick={() => setWarning(null)}>Keep it</button>
            <button className="btn danger" onClick={() => { setWarning(null); act(() => discardPane(pane.id, true)); }}>Delete for good</button>
          </div>
        </Dialog>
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
          <Icon name={delivery.reason === 'question' || delivery.reason === 'unsure' ? 'alert' : 'send'} />
          <span className="grow">{DELIVERY_TEXT[delivery.reason]}</span>
          {delivery.reason === 'unsure' && (
            <button className="btn small" onClick={() => void connection.request('panes.deliverNow', { paneId: pane.id }).catch(() => undefined)}>Yes, send now</button>
          )}
        </div>
      )}
      {setup?.state === 'running' && (
        <div className="pane-notice" role="status"><span>Installing dependencies for this copy (<span className="mono">{setup.command}</span>)…</span></div>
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
    <form className="launcher" onSubmit={submit} onKeyDown={(e) => e.key === 'Escape' && (e.stopPropagation(), onDone())}>
      <fieldset>
        <legend>Which agent?</legend>
        {/* Installed ones first: the rest only show what else would work. */}
        {[...profiles].sort((a, b) => Number(Boolean(b.command)) - Number(Boolean(a.command))).map((p) => (
          <label key={p.id} className={`agent-choice ${p.command ? '' : 'missing'}`}>
            <input type="radio" name="agent" value={p.id} checked={agent === p.id} disabled={!p.command} onChange={() => setAgent(p.id)} />
            <span>{p.label}</span>
            {!p.command ? <span className="meta">not installed</span> : p.cicTools && <span className="tag ok" title="It can read the map, take tasks and report back">CIC tools</span>}
          </label>
        ))}
      </fieldset>
      {chosen?.note && <p className="hint">{chosen.note}</p>}
      <label className="field">
        <span className="label">Name (optional)</span>
        <input className="input" placeholder="e.g. Parser refactor" maxLength={60} value={title} onChange={(e) => setTitle(e.target.value)} />
      </label>
      <label className="check">
        <input type="checkbox" checked={isolate} onChange={(e) => setIsolate(e.target.checked)} />
        Work in its own copy and branch (recommended, needs git)
      </label>
      <div className="dialog-foot">
        <button type="button" className="btn ghost" onClick={onDone}>Cancel</button>
        <button className="btn primary" disabled={busy || !chosen?.command}>{busy ? 'Starting…' : 'Start'}</button>
      </div>
    </form>
  );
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
          <span className="grow">You're typing here. Others can watch.</span>
          <button className="btn ghost small" onClick={() => void connection.request('panes.release', { paneId }).catch(() => undefined)}>Release</button>
        </>
      ) : (
        <>
          <Icon name="lock" />
          <span className="grow"><b>{lock.userName}</b> is typing here. You can watch until they leave it.</span>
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
  return <span className="tag warn" title={DELIVERY_TEXT[reason]}>needs you</span>;
}

/** Tab marker: someone else is typing in this pane. */
function LockBadge({ paneId }: { paneId: string }) {
  const holder = useTeam((s) => {
    const l = s.locks[paneId];
    return l?.userId && l.userId !== s.me?.id ? l.userName : null;
  });
  return holder ? <span className="lock-badge" title={`${holder} is typing here`}><Icon name="lock" size={12} /> {holder}</span> : null;
}
