import type { Pane, Task } from '@cic/protocol';

/** What 'tasks.update' gets when a person cancels a task: the reason only when they wrote one. */
export function cancelParams(id: string, reason: string): { id: string; status: 'cancelled'; reason?: string } {
  const why = reason.trim();
  return { id, status: 'cancelled', ...(why ? { reason: why } : {}) };
}

/** What cancelling does, said before the person decides: is an agent working on it, to be told and stopped? */
export function cancelOutcome(task: Pick<Task, 'paneId'>, panes: Pick<Pane, 'id' | 'status'>[]): string {
  return panes.find((p) => p.id === task.paneId)?.status === 'running'
    ? 'Its agent is told right away, with your reason, and stops.'
    : 'No agent is working on it right now.';
}
