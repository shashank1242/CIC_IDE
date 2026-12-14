import type { WebSocket } from 'ws';
import { Topics, type EventMessage } from '@cic/protocol';

/** A browser this far behind gets no more terminal output until it has caught up. */
const MAX_BEHIND = 1024 * 1024;
const CAUGHT_UP_MS = 250;

/** All signed-in browser connections (and whose they are), for pushing events. */
export class Hub {
  private readonly sockets = new Map<WebSocket, string>();
  /** Sign-in session behind each socket, so signing out closes every tab of it. */
  private readonly sessions = new WeakMap<WebSocket, string>();
  /** Connection id -> socket, for events meant for some tabs only (co-editing rooms). */
  private readonly conns = new Map<string, WebSocket>();
  /** Terminal output a slow browser was not sent: the stream offset each pane had reached. */
  private readonly missed = new Map<WebSocket, Map<string, number>>();
  private catchUp: NodeJS.Timeout | null = null;
  private readonly leftListeners = new Set<(userId: string) => void>();
  private readonly connClosedListeners = new Set<(conn: string) => void>();

  /** Register a browser connection of a user (`conn` names this one tab). */
  add(ws: WebSocket, userId = 'owner', conn?: string, sessionId?: string): void {
    this.sockets.set(ws, userId);
    if (sessionId) this.sessions.set(ws, sessionId);
    if (conn) this.conns.set(conn, ws);
    ws.once('close', () => {
      this.sockets.delete(ws);
      this.missed.delete(ws);
      if (conn) {
        this.conns.delete(conn);
        for (const fn of this.connClosedListeners) fn(conn);
      }
      if (!this.isOnline(userId)) for (const fn of this.leftListeners) fn(userId);
    });
  }

  /** Called when one tab's connection closes. */
  onConnClosed(fn: (conn: string) => void): void {
    this.connClosedListeners.add(fn);
  }

  /** Push an event to some connections only. */
  sendTo(conns: Iterable<string>, topic: string, data: unknown): void {
    const frame = JSON.stringify({ t: 'evt', topic, data } satisfies EventMessage);
    for (const conn of conns) {
      const ws = this.conns.get(conn);
      if (ws && ws.readyState === ws.OPEN) ws.send(frame);
    }
  }

  get size(): number {
    return this.sockets.size;
  }

  isOnline(userId: string): boolean {
    for (const u of this.sockets.values()) if (u === userId) return true;
    return false;
  }

  /** Called when a user's last connection closes. */
  onUserLeft(fn: (userId: string) => void): void {
    this.leftListeners.add(fn);
  }

  broadcast(topic: string, data: unknown): void {
    const msg: EventMessage = { t: 'evt', topic, data };
    const frame = JSON.stringify(msg);
    for (const ws of this.sockets.keys()) {
      if (ws.readyState === ws.OPEN) ws.send(frame);
    }
  }

  /**
   * What a terminal printed. A program can print far more than a browser takes in, and everything not yet
   * taken in is kept in memory: a browser that is too far behind skips some. It sees from the offsets that
   * something is missing, and fetches the pane's scrollback again.
   */
  output(paneId: string, data: string, start: number): void {
    let frame: string | null = null;
    for (const ws of this.sockets.keys()) {
      if (ws.readyState !== ws.OPEN) continue;
      if (ws.bufferedAmount <= MAX_BEHIND) {
        ws.send((frame ??= JSON.stringify({ t: 'evt', topic: Topics.paneOutput, data: { paneId, data, start } } satisfies EventMessage)));
        continue;
      }
      let panes = this.missed.get(ws);
      if (!panes) this.missed.set(ws, (panes = new Map()));
      panes.set(paneId, start + data.length);
      this.catchUp ??= setInterval(() => this.tellMissed(), CAUGHT_UP_MS);
    }
  }

  /** A pane may have fallen silent since: without this, a browser that skipped its last lines would never know. */
  private tellMissed(): void {
    for (const [ws, panes] of this.missed) {
      if (ws.readyState === ws.OPEN && ws.bufferedAmount > MAX_BEHIND / 4) continue;
      this.missed.delete(ws);
      if (ws.readyState !== ws.OPEN) continue;
      for (const [paneId, start] of panes) ws.send(JSON.stringify({ t: 'evt', topic: Topics.paneOutput, data: { paneId, data: '', start } } satisfies EventMessage));
    }
    if (this.missed.size === 0 && this.catchUp) {
      clearInterval(this.catchUp);
      this.catchUp = null;
    }
  }

  /** Cut off a user (revoked): their sockets close with 4401 so the UI returns to sign-in. */
  closeUser(userId: string, reason: string): void {
    for (const [ws, u] of this.sockets) if (u === userId) ws.close(4401, reason.slice(0, 120));
  }

  /** Signed out: close the other tabs that used the same session. */
  closeSession(sessionId: string): void {
    for (const ws of this.sockets.keys()) if (this.sessions.get(ws) === sessionId) ws.close(4401, 'Signed out');
  }

  closeAll(): void {
    // Shutting down: nobody "leaves" (state is about to be closed).
    this.leftListeners.clear();
    this.connClosedListeners.clear();
    this.conns.clear();
    for (const ws of this.sockets.keys()) ws.close(1001, 'server shutting down');
    this.sockets.clear();
    this.missed.clear();
    if (this.catchUp) clearInterval(this.catchUp);
    this.catchUp = null;
  }
}
