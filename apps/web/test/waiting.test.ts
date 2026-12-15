import { describe, expect, it } from 'vitest';
import type { Task } from '@cic/protocol';
import { taskOf, waitingFirst } from '../src/review/waiting';

const task = (id: string, paneId: string, status: Task['status']) => ({ id, paneId, status }) as Task;

describe('taskOf', () => {
  it("is the terminal's latest task that wasn't cancelled", () => {
    const tasks = [task('a', 'p', 'shipped'), task('b', 'p', 'verifying'), task('c', 'p', 'cancelled'), task('d', 'q', 'working')];
    expect(taskOf(tasks, 'p')?.id).toBe('b');
    expect(taskOf(tasks, 'nobody')).toBeUndefined();
  });

  it('is a cancelled one when there is nothing else', () => {
    expect(taskOf([task('a', 'p', 'cancelled')], 'p')?.id).toBe('a');
  });
});

describe('waitingFirst', () => {
  const ids = (list: { id: string }[]) => list.map((x) => x.id).join('');
  const list = [...'abcd'].map((id) => ({ id }));

  it('puts waiting work on top and keeps the order otherwise', () => {
    expect(ids(waitingFirst(list, ['d', 'b']))).toBe('bdac');
    expect(ids(waitingFirst(list, []))).toBe('abcd');
  });
});
