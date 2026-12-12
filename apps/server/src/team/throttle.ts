/**
 * Slows down guessing at sign-in (daemon token, invite codes, GitHub polling).
 * The secrets are 256-bit so guessing can't succeed; this keeps a network-
 * reachable daemon from being hammered and its log from being flooded.
 *
 * Per key (the remote address): the first FREE failures in WINDOW are free,
 * after that each failure blocks the key for 2^n seconds, capped at MAX.
 */
const FREE = 5;
const WINDOW_MS = 10 * 60_000;
const MAX_BLOCK_MS = 15 * 60_000;

interface Entry {
  failures: number;
  first: number;
  blockedUntil: number;
}

export class Throttle {
  private readonly entries = new Map<string, Entry>();

  constructor(private readonly now: () => number = Date.now) {}

  /** Milliseconds until this key may try again (0 = go ahead). */
  retryAfter(key: string): number {
    const e = this.entries.get(key);
    if (!e) return 0;
    return Math.max(0, e.blockedUntil - this.now());
  }

  fail(key: string): void {
    const t = this.now();
    let e = this.entries.get(key);
    if (!e || t - e.first > WINDOW_MS) {
      e = { failures: 0, first: t, blockedUntil: 0 };
      this.entries.set(key, e);
    }
    e.failures++;
    if (e.failures > FREE) e.blockedUntil = t + Math.min(MAX_BLOCK_MS, 1000 * 2 ** (e.failures - FREE));
    if (this.entries.size > 10_000) this.prune(t);
  }

  succeed(key: string): void {
    this.entries.delete(key);
  }

  private prune(t: number) {
    for (const [k, e] of this.entries) if (t - e.first > WINDOW_MS && e.blockedUntil < t) this.entries.delete(k);
  }
}
