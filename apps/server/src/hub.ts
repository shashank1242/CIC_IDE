import type { WebSocket } from 'ws';
import type { EventMessage } from '@cic/protocol';

/** All signed-in browser connections (and whose they are), for pushing events. */
export class Hub {
  private readonly sockets = new Map<WebSocket, string>();
  /** Sign-in session behind each socket, so signing out closes every tab of it. */
  private readonly sessions = new WeakMap<WebSocket, string>();
  /** Connection id -> socket, for events meant for some tabs only (co-editing rooms). */
  private readonly conns = new Map<string, WebSocket>();
  private readonly leftListeners = new Set<(userId: string) => void>();
  private readonly connClosedListeners = new Set<(conn: string) => void>();

  /** Register a browser connection of a user (`conn` names this one tab). */
  add(ws: WebSocket, userId = 'owner', conn?: string, sessionId?: string): void {
    this.sockets.set(ws, userId);
    if (sessionId) this.sessions.set(ws, sessionId);
    if (conn) this.conns.set(conn, ws);
    ws.once('close', () => {
      this.sockets.delete(ws);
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
  }
}
