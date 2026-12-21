import type { Task } from '@cic/protocol';

/** The task a terminal's work belongs to: its latest one that wasn't cancelled, which is also the one the ship gate goes by. */
export function taskOf(tasks: Task[], paneId: string): Task | undefined {
  const own = tasks.filter((t) => t.paneId === paneId);
  return own.filter((t) => t.status !== 'cancelled').at(-1) ?? own.at(-1);
}

/** What waits for a person on top, everything else in the order it had. */
export function waitingFirst<T extends { id: string }>(list: T[], waiting: string[]): T[] {
  return [...list.filter((x) => waiting.includes(x.id)), ...list.filter((x) => !waiting.includes(x.id))];
}
