import { useId, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import type { SnippetSummary, Task, TaskStatus } from '@cic/protocol';
import { useApp } from '../store';
import { useAgents } from './store';
import { creatorName, useTeam } from '../team/store';
import { displayName, useSnippets } from '../lib/universe';
import { focusOn } from '../lib/focus';
import { Dialog } from '../ui/Dialog';
import { Icon, Ring, type RingState } from '../ui/Icon';
import { Menu } from '../ui/Menu';
import { TaskDialog } from './TaskDialog';
import { cancelOutcome } from './cancel';
import { Worked } from './Worked';
import { usePartChoices } from './PartSelect';

export const TASK_RING: Record<TaskStatus, RingState> = {
  queued: 'empty', working: 'started', verifying: 'nearly', approved: 'full', shipped: 'done', cancelled: 'off',
};

const COLUMNS: { status: TaskStatus; label: string; hint: string }[] = [
  { status: 'queued', label: 'Queued', hint: 'Waiting for an agent' },
  { status: 'working', label: 'Working', hint: 'An agent has it' },
  { status: 'verifying', label: 'To review', hint: 'The agent says it is done' },
  { status: 'approved', label: 'Approved', hint: 'Ready to ship' },
  { status: 'shipped', label: 'Shipped', hint: 'Merged or in a pull request' },
];

/** The project's tasks, from people and from agents, by how close they are to shipped. */
export function TaskBoard({ projectId }: { projectId: string }) {
  const tasks = useAgents((s) => s.tasks);
  const trusted = useApp((s) => s.projects.find((p) => p.id === projectId)?.trusted ?? false);
  const [showCancelled, setShowCancelled] = useState(false);
  const byStatus = useMemo(() => {
    const m = new Map<TaskStatus, Task[]>();
    for (const t of tasks) m.set(t.status, [...(m.get(t.status) ?? []), t]);
    return m;
  }, [tasks]);
  const snippets = useSnippets(projectId, useMemo(() => [...new Set(tasks.flatMap((t) => t.snippetIds.slice(0, 6)))], [tasks]));
  const cancelled = byStatus.get('cancelled') ?? [];
  const choices = usePartChoices(projectId);
  // Kept here, not on the card: the card moves to another column when its agent finishes, and the dialog must not go with it.
  const [cancelling, setCancelling] = useState<string | null>(null);
  const cancelTarget = cancelling ? tasks.find((t) => t.id === cancelling) : undefined;
  // Once cancelled, its card is gone: focus goes to it among the cancelled ones, or else to the column it left.
  const refocus = useRef<{ id: string; from: TaskStatus } | null>(null);
  useLayoutEffect(() => {
    const r = refocus.current;
    if (!r || cancelling) return;
    refocus.current = null;
    focusOn(document.querySelector<HTMLElement>(`[data-home="task ${CSS.escape(r.id)}"]`) ?? document.querySelector<HTMLElement>(`.board-col[data-status="${r.from}"]`));
  }, [cancelling]);

  return (
    <div className="board">
      <div className="page-head">
        <h1>Tasks</h1>
        <NewTask />
        {cancelled.length > 0 && (
          <button className="btn ghost small" aria-pressed={showCancelled} onClick={() => setShowCancelled((v) => !v)}>
            {showCancelled ? 'Hide' : 'Show'} {cancelled.length} cancelled
          </button>
        )}
      </div>
      {!trusted && <div className="notice"><Icon name="lock" />You can plan tasks now. Agents start once you trust the project.</div>}
      {tasks.length === 0 ? (
        <div className="empty">
          <h2>Nothing planned yet</h2>
          <p>A task is one change you want made. Give it to an agent, and it moves across this board until you approve and ship it.</p>
          <p className="hint">You can also tell any terminal in the universe what to do: that makes a task too.</p>
        </div>
      ) : (
        <div className="board-cols">
          {[...COLUMNS, ...(showCancelled ? [{ status: 'cancelled' as const, label: 'Cancelled', hint: '' }] : [])].map((col) => {
            const list = byStatus.get(col.status) ?? [];
            return (
              <section key={col.status} className={`board-col ${list.length ? '' : 'none'}`} data-status={col.status} aria-label={col.label}>
                <header title={col.hint}>
                  <Ring state={TASK_RING[col.status]} size={14} />
                  <h2>{col.label}</h2>
                  {list.length > 0 && <span className="n">{list.length}</span>}
                </header>
                {list.length === 0 && <p className="meta">{col.hint}</p>}
                {list.map((t) => <TaskCard key={t.id} task={t} snippets={snippets} choices={choices} trusted={trusted} onCancel={() => setCancelling(t.id)} />)}
              </section>
            );
          })}
        </div>
      )}
      {cancelTarget && (
        <CancelDialog
          task={cancelTarget}
          onClose={(done) => {
            if (done) refocus.current = { id: cancelTarget.id, from: cancelTarget.status };
            setCancelling(null);
          }}
        />
      )}
    </div>
  );
}

/** Ask why before cancelling (optional), and say whether an agent is working on it and will be told. */
function CancelDialog({ task, onClose }: { task: Task; onClose: (cancelled: boolean) => void }) {
  const panes = useAgents((s) => s.panes);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const outcome = useId();
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    const done = await useAgents.getState().cancelTask(task.id, reason);
    setBusy(false);
    if (done) onClose(true);
  }
  return (
    <Dialog title={`Cancel T-${task.number}?`} onClose={() => onClose(false)} keepOnBackdrop>
      <form onSubmit={submit}>
        <label className="field">
          <span className="label">Why? (optional)</span>
          <textarea className="input" rows={3} maxLength={2000} data-autofocus value={reason} onChange={(e) => setReason(e.target.value)} aria-describedby={outcome} />
        </label>
        <p id={outcome}>{cancelOutcome(task, panes)}</p>
        <div className="dialog-foot">
          <button type="button" className="btn ghost" onClick={() => onClose(false)}>Keep it</button>
          <button className="btn primary" disabled={busy}>{busy ? 'Cancelling…' : 'Cancel task'}</button>
        </div>
      </form>
    </Dialog>
  );
}

function TaskCard({ task, snippets, choices, trusted, onCancel }: { task: Task; snippets: Map<string, SnippetSummary | null>; choices: { id: string; label: string }[]; trusted: boolean; onCancel: () => void }) {
  const panes = useAgents((s) => s.panes);
  const users = useTeam((s) => s.users);
  const me = useTeam((s) => s.me);
  const pane = panes.find((p) => p.id === task.paneId);
  const createdByAgent = task.createdBy !== 'user' && !task.createdBy.startsWith('user:') ? panes.find((p) => p.id === task.createdBy) : null;
  const createdByPerson = me && task.createdBy === `user:${me.id}` ? null : creatorName(task.createdBy, users);
  const { handOff, setTaskStatus, show } = useAgents.getState();
  const more = task.snippetIds.length - 6;
  const menu = [
    ...(['verifying', 'working', 'cancelled'].includes(task.status) ? [{ label: 'Put back in the queue', onSelect: () => void setTaskStatus(task.id, 'queued') }] : []),
    ...(task.status !== 'cancelled' && task.status !== 'shipped' ? [{ label: 'Cancel task…', onSelect: onCancel }] : []),
  ];
  return (
    <article className="task-card" tabIndex={-1} data-home={`task ${task.id}`} aria-label={`T-${task.number} ${task.title}`}>
      <h3 className="task-title"><span className="meta">T-{task.number}</span>{task.title}</h3>
      {task.body && <p className="task-body" title={task.body}>{task.body}</p>}
      {task.snippetIds.length > 0 && (
        <div className="chips">
          {task.snippetIds.slice(0, 6).map((id) => {
            const s = snippets.get(id);
            if (s === null) return <span key={id} className="chip muted" title="This snippet was removed or renamed">gone from the code</span>;
            return (
              <button key={id} className="chip" onClick={() => useApp.getState().showSnippet(id)} title={s ? `${s.file}: go to it` : 'Go to it'}>
                <span className="clip">{s ? displayName(s) : '…'}</span>
              </button>
            );
          })}
          {more > 0 && <span className="meta">and {more} more</span>}
        </div>
      )}
      {task.intent && task.status === 'working' && <p className="task-note"><span className="muted">Doing now:</span> {task.intent}</p>}
      {task.summary && <p className="task-note"><span className="muted">Done:</span> {task.summary}</p>}
      {task.cancelReason && <p className="task-note"><span className="muted">Cancelled:</span> {task.cancelReason}</p>}
      <div className="task-foot">
        <Worked task={task} />
        {pane && <button className="chip" onClick={() => show(pane.id)} title="Go to its terminal"><Icon name="terminal" size={12} /><span className="clip">{pane.title}</span></button>}
        {createdByAgent && <span className="meta">from {createdByAgent.title}</span>}
        {createdByPerson && <span className="meta">from {createdByPerson}</span>}
        <span className="grow" />
        <div className="row" style={{ gap: 2 }}>
        {task.status === 'queued' && trusted && (
          <select className="input" value="" onChange={(e) => e.target.value && void handOff({ from: null, to: e.target.value === '/' ? '' : e.target.value, work: '', taskId: task.id })} aria-label={`Give T-${task.number} to an agent`}>
            <option value="">Give to…</option>
            {choices.map((c) => <option key={c.id} value={c.id || '/'}>{c.label}</option>)}
          </select>
        )}
        {task.status === 'verifying' && pane && (
          <button className="btn small" onClick={() => useAgents.getState().openReview(pane.id)}>Review</button>
        )}
        {task.status === 'verifying' && !pane && <button className="btn small" onClick={() => void setTaskStatus(task.id, 'approved')}>Approve</button>}
        {menu.length > 0 && <Menu name={`More for T-${task.number}`} className="btn ghost small icon-only" label={<Icon name="more" />} items={menu} />}
        </div>
      </div>
    </article>
  );
}

/** Type a title and press Enter; the dialog is there for details and choosing an agent. */
function NewTask() {
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const [details, setDetails] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!title.trim() || busy) return;
    setBusy(true);
    const t = await useAgents.getState().createTask({ title: title.trim() });
    setBusy(false);
    if (t) setTitle('');
  }
  return (
    <>
    <form className="new-task" onSubmit={submit}>
      <input className="input" placeholder="New task: what should change?" aria-label="New task" maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} />
      <button className="btn" disabled={busy || !title.trim()}>Add</button>
      <button type="button" className="btn ghost" onClick={() => setDetails(true)}>With details…</button>
    </form>
    {details && <TaskDialog title={title} onClose={() => { setDetails(false); setTitle(''); }} />}
    </>
  );
}
