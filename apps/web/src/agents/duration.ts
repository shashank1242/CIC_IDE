import type { Task } from '@cic/protocol';

/** How long agents have worked on a task by now, in words. Null when none has yet. */
export function workedFor({ workedMs, workingSince }: Pick<Task, 'workedMs' | 'workingSince'>, now: number): string | null {
  if (workingSince === null && workedMs === 0) return null;
  const minutes = Math.floor((workedMs + (workingSince === null ? 0 : Math.max(0, now - workingSince))) / 60_000);
  if (minutes < 1) return 'under 1 min';
  const h = Math.floor(minutes / 60);
  const min = minutes % 60;
  return [h && `${h} h`, min && `${min} min`].filter(Boolean).join(' ');
}
