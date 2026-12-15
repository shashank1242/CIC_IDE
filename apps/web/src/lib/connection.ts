import type { MethodName, MethodParams, MethodResult, ServerMessage } from '@cic/protocol';

export type ConnectionStatus = 'connecting' | 'open' | 'closed';

export class RpcFailure extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'RpcFailure';
  }
}

interface Pending {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

const REQUEST_TIMEOUT_MS = 30_000;

/**
 * One WebSocket to the daemon: typed request/response plus pushed events.
 * Reconnects with backoff; requests made while disconnected fail fast.
 */
export class Connection {
  private ws: WebSocket | null = null;
  private seq = 0;
  private readonly pending = new Map<string, Pending>();
  private readonly listeners = new Map<string, Set<(data: unknown) => void>>();
  private readonly statusListeners = new Set<(s: ConnectionStatus) => void>();
  private retry = 0;
  private stopped = false;
  status: ConnectionStatus = 'closed';

  constructor(private readonly url: string) {}

  start(): void {
    this.stopped = false;
    this.open();
  }

  stop(): void {
    this.stopped = true;
    const ws = this.ws;
    ws?.close();
    if (ws) this.lost(ws);
  }

  onStatus(fn: (s: ConnectionStatus) => void): () => void {
    this.statusListeners.add(fn);
    return () => this.statusListeners.delete(fn);
  }

  on(topic: string, fn: (data: unknown) => void): () => void {
    let set = this.listeners.get(topic);
    if (!set) this.listeners.set(topic, (set = new Set()));
    set.add(fn);
    return () => set!.delete(fn);
  }

  /** `timeoutMs`: for work that really takes long (running checks before a merge, pushing). */
  request<M extends MethodName>(method: M, params: MethodParams<M>, timeoutMs = REQUEST_TIMEOUT_MS): Promise<MethodResult<M>> {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new RpcFailure('disconnected', 'Not connected to the CIC daemon'));
    }
    const id = String(++this.seq);
    return new Promise<MethodResult<M>>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new RpcFailure('timeout', `${method} timed out`));
      }, timeoutMs);
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
      ws.send(JSON.stringify({ t: 'req', id, method, params }));
    });
  }

  private setStatus(s: ConnectionStatus) {
    this.status = s;
    for (const fn of this.statusListeners) fn(s);
  }

  private open() {
    this.setStatus('connecting');
    const ws = new WebSocket(this.url);
    this.ws = ws;
    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.retry = 0;
      this.setStatus('open');
    };
    ws.onmessage = (ev) => this.handle(ev.data);
    ws.onclose = () => this.lost(ws);
  }

  private lost(ws: WebSocket) {
    if (this.ws !== ws) return; // an earlier one, heard of late
    this.ws = null;
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new RpcFailure('disconnected', 'Connection lost'));
      this.pending.delete(id);
    }
    this.setStatus('closed');
    if (!this.stopped) {
      const delay = Math.min(10_000, 250 * 2 ** this.retry++);
      setTimeout(() => !this.stopped && !this.ws && this.open(), delay);
    }
  }

  private handle(raw: unknown) {
    if (typeof raw !== 'string') return;
    let msg: ServerMessage;
    try {
      msg = JSON.parse(raw) as ServerMessage;
    } catch {
      return;
    }
    if (msg.t === 'evt') {
      for (const fn of this.listeners.get(msg.topic) ?? []) fn(msg.data);
      return;
    }
    const p = this.pending.get(msg.id);
    if (!p) return;
    this.pending.delete(msg.id);
    clearTimeout(p.timer);
    if (msg.ok) p.resolve(msg.result);
    else p.reject(new RpcFailure(msg.error.code, msg.error.message));
  }
}

export function daemonSocketUrl(): string {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${location.host}/ws`;
}
