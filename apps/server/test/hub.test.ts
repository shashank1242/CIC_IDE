import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it } from 'vitest';
import type { WebSocket } from 'ws';
import { Hub } from '../src/hub.js';
import { until } from './harness.js';

/** A browser's connection that takes in nothing until told to. */
class Slow extends EventEmitter {
  readonly OPEN = 1;
  readyState = 1;
  bufferedAmount = 0;
  got: { topic: string; data: any }[] = [];
  constructor(private readonly keepsUp: boolean) {
    super();
  }
  send(frame: string) {
    this.got.push(JSON.parse(frame));
    if (!this.keepsUp) this.bufferedAmount += frame.length;
  }
  close() {}
}

describe('terminal output for a browser that cannot keep up', () => {
  const hub = new Hub();
  afterEach(() => hub.closeAll());

  it('is skipped instead of piling up, and the browser hears where the output had got to', async () => {
    const slow = new Slow(false);
    const quick = new Slow(true);
    hub.add(slow as unknown as WebSocket, 'a', 'a');
    hub.add(quick as unknown as WebSocket, 'b', 'b');
    const chunk = 'x'.repeat(100_000);
    for (let i = 0; i < 100; i++) hub.output('p', chunk, i * chunk.length);
    expect(quick.got).toHaveLength(100);
    expect(slow.bufferedAmount).toBeLessThan(2_000_000);
    const before = slow.got.length;
    // Anything else still arrives.
    hub.broadcast('task.changed', {});
    expect(slow.got.at(-1)!.topic).toBe('task.changed');
    slow.bufferedAmount = 0;
    await until(() => slow.got.length === before + 2);
    expect(slow.got.at(-1)).toEqual({ t: 'evt', topic: 'pane.output', data: { paneId: 'p', data: '', start: 10_000_000 } });
  });
});
