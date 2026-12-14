import { PANE_LOCK_IDLE_MS, Topics, type PaneLock, type Presence, type PresenceState, type User } from '@cic/protocol';
import { RpcError } from '../errors.js';
import type { Hub } from '../hub.js';

interface Lock {
  userId: string;
  userName: string;
  since: number;
  lastInput: number;
}

/** Presence is fanned out at most this often (cursor-ish updates arrive much faster). */
const PRESENCE_FLUSH_MS = 120;
const SWEEP_MS = 10_000;

/**
 * Who is online and where, and who holds each agent pane's keyboard.
 *
 * Pane rule (the owner's choice): anyone may type into any pane, but only one
 * person at a time. Typing takes the pane when it is free; it stays yours until
 * you release it, look at another pane, disconnect, or stop typing for
 * PANE_LOCK_IDLE_MS. Others can watch, not type. The owner can take over.
 * Text CIC itself sends (review feedback) waits until the pane is free, so it
 * never lands in the middle of someone's typing.
 */
export class LiveTeam {
  private readonly presence = new Map<string, Presence>();
  private readonly locks = new Map<string, Lock>();
  private readonly waiting = new Map<string, (() => void)[]>();
  private flushTimer: NodeJS.Timeout | null = null;
  private readonly sweeper: NodeJS.Timeout;

  constructor(
    private readonly hub: Hub,
    private readonly now: () => number = Date.now,
  ) {
    this.sweeper = setInterval(() => this.sweep(), SWEEP_MS);
    this.sweeper.unref();
  }

  // ---------------------------------------------------------------- presence

  updatePresence(user: Pick<User, 'id' | 'name' | 'color'>, state: PresenceState): void {
    this.presence.set(user.id, { ...state, userId: user.id, name: user.name, color: user.color, at: this.now() });
    // Looking at another pane (or none) lets go of a pane you held.
    for (const [paneId, lock] of this.locks) {
      if (lock.userId === user.id && state.paneId !== paneId) this.release(paneId, user.id);
    }
    this.schedulePresence();
  }

  listPresence(): Presence[] {
    return [...this.presence.values()];
  }

  /** The user's last browser connection closed. */
  userLeft(userId: string): void {
    this.presence.delete(userId);
    for (const [paneId, lock] of this.locks) if (lock.userId === userId) this.release(paneId, userId);
    this.schedulePresence();
  }

  /** A user was renamed / recoloured: refresh their presence entry. */
  userChanged(user: Pick<User, 'id' | 'name' | 'color'>): void {
    const p = this.presence.get(user.id);
    if (p) this.presence.set(user.id, { ...p, name: user.name, color: user.color });
    for (const lock of this.locks.values()) if (lock.userId === user.id) lock.userName = user.name;
    this.schedulePresence();
  }

  private schedulePresence() {
    this.flushTimer ??= setTimeout(() => {
      this.flushTimer = null;
      this.hub.broadcast(Topics.presence, this.listPresence());
    }, PRESENCE_FLUSH_MS);
  }

  // ---------------------------------------------------------------- pane locks

  lockOf(paneId: string): PaneLock {
    const l = this.locks.get(paneId);
    return { paneId, userId: l?.userId ?? null, userName: l?.userName ?? null, since: l?.since ?? null };
  }

  listLocks(): PaneLock[] {
    return [...this.locks.keys()].map((id) => this.lockOf(id));
  }

  /** Who else holds this pane (null when it's free or yours). */
  heldByOther(paneId: string, userId: string | null): Lock | null {
    const l = this.locks.get(paneId);
    if (!l || l.userId === userId) return null;
    if (this.now() - l.lastInput > PANE_LOCK_IDLE_MS) {
      this.release(paneId, l.userId);
      return null;
    }
    return l;
  }

  /** Keyboard input from a person: take the pane if free, refuse if someone else has it. */
  input(paneId: string, user: Pick<User, 'id' | 'name'>): void {
    const other = this.heldByOther(paneId, user.id);
    if (other) throw new RpcError('pane_in_use', `${other.userName} is using this pane. You can watch; it frees up when they leave it or stop typing.`);
    const t = this.now();
    const mine = this.locks.get(paneId);
    if (mine) mine.lastInput = t;
    else {
      this.locks.set(paneId, { userId: user.id, userName: user.name, since: t, lastInput: t });
      this.hub.broadcast(Topics.paneLock, this.lockOf(paneId));
    }
  }

  /** Whether this person may resize the terminal (only whoever holds it, or anyone when free). */
  mayResize(paneId: string, userId: string): boolean {
    return this.heldByOther(paneId, userId) === null;
  }

  release(paneId: string, userId: string): boolean {
    const l = this.locks.get(paneId);
    if (!l || l.userId !== userId) return false;
    this.locks.delete(paneId);
    this.hub.broadcast(Topics.paneLock, this.lockOf(paneId));
    this.flushWaiting(paneId);
    return true;
  }

  /** Owner override. Returns who had it. */
  takeover(paneId: string, owner: Pick<User, 'id' | 'name'>): string | null {
    const prev = this.locks.get(paneId)?.userName ?? null;
    const t = this.now();
    this.locks.set(paneId, { userId: owner.id, userName: owner.name, since: t, lastInput: t });
    this.hub.broadcast(Topics.paneLock, this.lockOf(paneId));
    return prev;
  }

  /** The pane stopped: forget its lock. What waited for it runs now, and finds out that nobody is there. */
  forgetPane(paneId: string): void {
    if (this.locks.delete(paneId)) this.hub.broadcast(Topics.paneLock, this.lockOf(paneId));
    this.flushWaiting(paneId);
  }

  /** Run now if nobody holds the pane, otherwise as soon as it frees up. */
  whenFree(paneId: string, fn: () => void): 'now' | 'queued' {
    if (!this.heldByOther(paneId, null)) {
      fn();
      return 'now';
    }
    const q = this.waiting.get(paneId) ?? [];
    q.push(fn);
    this.waiting.set(paneId, q);
    return 'queued';
  }

  private flushWaiting(paneId: string) {
    const q = this.waiting.get(paneId);
    if (!q) return;
    this.waiting.delete(paneId);
    for (const fn of q) fn();
  }

  private sweep() {
    const t = this.now();
    for (const [paneId, l] of this.locks) if (t - l.lastInput > PANE_LOCK_IDLE_MS) this.release(paneId, l.userId);
  }

  close(): void {
    clearInterval(this.sweeper);
    if (this.flushTimer) clearTimeout(this.flushTimer);
  }
}
