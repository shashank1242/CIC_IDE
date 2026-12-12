import { useMemo, useState, type FormEvent } from 'react';
import type { Task, TaskStatus } from '@cic/protocol';
import { useApp } from '../store';
import { useAgents } from './store';
import { creatorName, useTeam } from '../team/store';

const COLUMNS: { status: TaskStatus; label: string; hint: string }[] = [
  { status: 'queued', label: 'Queued', hint: 'Waiting for an agent' },
  { status: 'working', label: 'Working', hint: 'An agent has it' },
  { status: 'verifying', label: 'Verifying', hint: 'Agent says done; awaiting checks and review' },
  { status: 'approved', label: 'Approved', hint: 'Ready to ship' },
  { status: 'shipped', label: 'Shipped', hint: 'Merged / pushed' },
];

/** Kanban of the project's tasks, from the user and from agents. */
export function TaskBoard({ projectId, onOpenSnippet }: { projectId: string; onOpenSnippet: (id: string) => void }) {
  const tasks = useAgents((s) => s.tasks);
  const panes = useAgents((s) => s.panes);
  const trusted = useApp((s) => s.projects.find((p) => p.id === projectId)?.trusted ?? false);
  const [showCancelled, setShowCancelled] = useState(false);
  const byStatus = useMemo(() => {
    const m = new Map<TaskStatus, Task[]>();
    for (const t of tasks) m.set(t.status, [...(m.get(t.status) ?? []), t]);
    return m;
  }, [tasks]);
  const cancelled = byStatus.get('cancelled') ?? [];

  return (
    <div className="board">
      <div className="board-head">
        <h2>Tasks</h2>
        <NewTask />
        {cancelled.length > 0 && (
          <button className="btn ghost small" onClick={() => setShowCancelled((v) => !v)}>
            {showCancelled ? 'Hide' : 'Show'} {cancelled.length} cancelled
          </button>
        )}
      </div>
      {!trusted && <p className="muted small pad-x">Tasks can be planned now; agents start once the project is trusted.</p>}
      <div className="board-cols">
        {[...COLUMNS, ...(showCancelled ? [{ status: 'cancelled' as const, label: 'Cancelled', hint: '' }] : [])].map((col) => (
          <section key={col.status} className="board-col">
            <header title={col.hint}>
              {col.label} <span className="muted">{byStatus.get(col.status)?.length ?? 0}</span>
            </header>
            {(byStatus.get(col.status) ?? []).map((t) => (
              <TaskCard key={t.id} task={t} panes={panes} onOpenSnippet={onOpenSnippet} />
            ))}
          </section>
        ))}
      </div>
    </div>
  );
}

function TaskCard({ task, panes, onOpenSnippet }: { task: Task; panes: ReturnType<typeof useAgents.getState>['panes']; onOpenSnippet: (id: string) => void }) {
  const pane = panes.find((p) => p.id === task.paneId);
  const running = panes.filter((p) => p.status === 'running' && p.agent !== 'shell');
  const users = useTeam((s) => s.users);
  const createdByAgent = task.createdBy !== 'user' && !task.createdBy.startsWith('user:') ? panes.find((p) => p.id === task.createdBy) : null;
  const createdByPerson = creatorName(task.createdBy, users);
  const { assignTask, setTaskStatus } = useAgents.getState();
  return (
    <article className="task-card" style={pane ? { borderLeftColor: pane.color } : undefined}>
      <div className="task-title">
        <span className="muted">T-{task.number}</span> {task.title}
      </div>
      {task.body && <p className="task-body small">{task.body.slice(0, 280)}{task.body.length > 280 ? '…' : ''}</p>}
      {task.snippetIds.length > 0 && (
        <div className="chips">
          {task.snippetIds.slice(0, 6).map((id) => (
            <button key={id} className="chip link-chip" onClick={() => onOpenSnippet(id)} title="Show in the universe">◉ {id.slice(0, 6)}</button>
          ))}
          {task.snippetIds.length > 6 && <span className="muted small">+{task.snippetIds.length - 6}</span>}
        </div>
      )}
      {task.intent && <p className="small task-intent">Intent: {task.intent}</p>}
      {task.summary && <p className="small task-summary">Summary: {task.summary}</p>}
      <div className="task-foot small">
        {pane ? (
          <span className="pane-chip"><i style={{ background: pane.color }} />{pane.title}</span>
        ) : (
          <span className="muted">unassigned</span>
        )}
        {createdByAgent && <span className="muted">filed by {createdByAgent.title}</span>}
        {createdByPerson && users.length > 1 && <span className="muted">by {createdByPerson}</span>}
        <span className="grow" />
        {task.status === 'queued' && running.length > 0 && (
          <select className="input small" value="" onChange={(e) => e.target.value && void assignTask(task.id, e.target.value)} aria-label="Give to agent">
            <option value="">Give to…</option>
            {running.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
          </select>
        )}
        {task.status === 'verifying' && <button className="btn small" onClick={() => void setTaskStatus(task.id, 'approved')}>Approve</button>}
        {(task.status === 'verifying' || task.status === 'working') && (
          <button className="btn ghost small" onClick={() => void setTaskStatus(task.id, 'queued')}>Requeue</button>
        )}
        {task.status !== 'cancelled' && task.status !== 'shipped' && (
          <button className="btn ghost small" onClick={() => void setTaskStatus(task.id, 'cancelled')} title="Cancel task">✕</button>
        )}
      </div>
    </article>
  );
}

function NewTask() {
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState('');
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!title.trim()) return;
    const t = await useAgents.getState().createTask({ title: title.trim() });
    if (t) {
      setTitle('');
      setOpen(false);
    }
  }
  if (!open) return <button className="btn small" onClick={() => setOpen(true)}>＋ New task</button>;
  return (
    <form className="row" onSubmit={submit}>
      <input className="input" autoFocus placeholder="Task title" value={title} onChange={(e) => setTitle(e.target.value)} />
      <button className="btn primary small">Add</button>
      <button type="button" className="btn ghost small" onClick={() => setOpen(false)}>Cancel</button>
    </form>
  );
}
