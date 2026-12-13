import crypto from 'node:crypto';
import os from 'node:os';
import type { AuditEntry, GitHubSignIn, Invite, Role, User } from '@cic/protocol';
import type { Db } from '../db.js';
import { RpcError } from '../errors.js';

/** Sessions unused for this long stop working. */
export const SESSION_IDLE_MS = 30 * 24 * 3600_000;
/** last_seen is written at most this often per session (sign-ins read it, not every request). */
const TOUCH_EVERY_MS = 60_000;
const USER_COLORS = ['#7aa2ff', '#ff9e64', '#c3e88d', '#ff79c6', '#ffd866', '#7dcfff', '#c792ea', '#f78c6c', '#89ddff', '#a6e3a1'];
const GITHUB_KEY = 'team.github';

interface UserRow {
  id: string; name: string; color: string; role: string; kind: string; github_login: string | null; github_id: string | null;
  created_at: number; last_seen_at: number | null; disabled_at: number | null;
}
interface InviteRow {
  id: string; name: string; created_by: string; created_at: number; expires_at: number; used_at: number | null; used_by: string | null; revoked_at: number | null;
}

export const sha256 = (s: string) => crypto.createHash('sha256').update(s, 'utf8').digest('hex');
const newSecret = (prefix: string) => prefix + crypto.randomBytes(32).toString('base64url');

export interface SessionUser {
  user: User;
  sessionId: string;
}

/** One line of visible text: names end up in commits, pull requests and the audit log. */
function cleanName(name: string): string {
  return name.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 40);
}

/**
 * People who may use this daemon. Secrets (session cookies, invite codes) are
 * random 256-bit values handed out once; only their SHA-256 is stored, so a
 * copy of the database can't be used to sign in.
 */
export class TeamStore {
  private readonly touched = new Map<string, number>();

  constructor(
    private readonly db: Db,
    private readonly isOnline: (userId: string) => boolean = () => false,
  ) {}

  private toUser(r: UserRow): User {
    return {
      id: r.id, name: r.name, color: r.color, role: r.role as Role, kind: r.kind as User['kind'],
      githubLogin: r.github_login, createdAt: r.created_at, lastSeenAt: r.last_seen_at,
      disabled: r.disabled_at !== null, online: this.isOnline(r.id),
    };
  }

  // ---------------------------------------------------------------- users

  /** The owner (whoever holds the daemon token); created on first use. */
  owner(): User {
    const row = this.db.prepare(`SELECT * FROM users WHERE role = 'owner' LIMIT 1`).get() as UserRow | undefined;
    if (row) return this.toUser(row);
    let name = 'Owner';
    try {
      name = os.userInfo().username.slice(0, 40) || name;
    } catch {
      /* keep the default */
    }
    return this.createUser({ name, role: 'owner', kind: 'owner', githubLogin: null });
  }

  /** Is someone else already called that? Approvals show names, so nobody may pass for another person. */
  private nameTaken(name: string, exceptId?: string): boolean {
    const same = (s: string) => s.normalize('NFKC').toLowerCase();
    return this.list().some((u) => u.id !== exceptId && !u.disabled && same(u.name) === same(name));
  }

  private freeName(wanted: string, fallback: string): string {
    const base = cleanName(wanted) || cleanName(fallback) || 'Teammate';
    let name = base;
    for (let n = 2; this.nameTaken(name); n++) name = `${base.slice(0, 36)} ${n}`;
    return name;
  }

  private createUser(u: { name: string; role: Role; kind: User['kind']; githubLogin: string | null; githubId?: string }): User {
    const id = crypto.randomUUID();
    const count = (this.db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n;
    this.db
      .prepare('INSERT INTO users (id, name, color, role, kind, github_login, github_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, u.name, USER_COLORS[count % USER_COLORS.length]!, u.role, u.kind, u.githubLogin, u.githubId ?? null, Date.now());
    return this.get(id)!;
  }

  get(id: string): User | null {
    const row = this.db.prepare('SELECT * FROM users WHERE id = ?').get(id) as UserRow | undefined;
    return row ? this.toUser(row) : null;
  }

  list(): User[] {
    return (this.db.prepare(`SELECT * FROM users ORDER BY role = 'owner' DESC, created_at`).all() as unknown as UserRow[]).map((r) => this.toUser(r));
  }

  update(id: string, patch: { name?: string; color?: string }): User {
    const user = this.get(id);
    if (!user) throw new RpcError('not_found', 'No such user');
    if (patch.name !== undefined) {
      const name = cleanName(patch.name);
      if (!name) throw new RpcError('invalid_params', 'Enter a name.');
      if (this.nameTaken(name, id)) throw new RpcError('conflict', `Someone here is already called ${name}.`);
      this.db.prepare('UPDATE users SET name = ? WHERE id = ?').run(name, id);
    }
    if (patch.color !== undefined) this.db.prepare('UPDATE users SET color = ? WHERE id = ?').run(patch.color.toLowerCase(), id);
    return this.get(id)!;
  }

  /** Revoke a member: they can't sign in again and all their sessions end. */
  disable(id: string): User {
    const user = this.get(id);
    if (!user) throw new RpcError('not_found', 'No such user');
    if (user.role === 'owner') throw new RpcError('forbidden', 'The owner cannot be removed.');
    this.db.prepare('UPDATE users SET disabled_at = ? WHERE id = ?').run(Date.now(), id);
    this.db.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
    return this.get(id)!;
  }

  // ---------------------------------------------------------------- sessions

  /** Start a session; the returned secret goes into the cookie and is never stored. */
  createSession(userId: string, userAgent: string | undefined): string {
    const secret = newSecret('cs_');
    const now = Date.now();
    this.db
      .prepare('INSERT INTO sessions (id, secret_hash, user_id, created_at, last_seen_at, user_agent) VALUES (?, ?, ?, ?, ?, ?)')
      .run(crypto.randomUUID(), sha256(secret), userId, now, now, (userAgent ?? '').slice(0, 200));
    this.db.prepare('UPDATE users SET last_seen_at = ? WHERE id = ?').run(now, userId);
    return secret;
  }

  /** The user behind a session secret, or null (unknown, expired or revoked). */
  resolveSession(secret: string | null | undefined): SessionUser | null {
    if (typeof secret !== 'string' || !secret.startsWith('cs_') || secret.length > 200) return null;
    const row = this.db
      .prepare('SELECT s.id AS sid, s.last_seen_at AS seen, u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.secret_hash = ?')
      .get(sha256(secret)) as (UserRow & { sid: string; seen: number }) | undefined;
    if (!row || row.disabled_at !== null) return null;
    const now = Date.now();
    if (now - row.seen > SESSION_IDLE_MS) {
      this.db.prepare('DELETE FROM sessions WHERE id = ?').run(row.sid);
      return null;
    }
    if (now - (this.touched.get(row.sid) ?? 0) > TOUCH_EVERY_MS) {
      this.touched.set(row.sid, now);
      this.db.prepare('UPDATE sessions SET last_seen_at = ? WHERE id = ?').run(now, row.sid);
      this.db.prepare('UPDATE users SET last_seen_at = ? WHERE id = ?').run(now, row.id);
    }
    return { user: this.toUser(row), sessionId: row.sid };
  }

  /** Sign out. Returns the session that ended, so its open connections can be closed. */
  endSession(secret: string | null | undefined): string | null {
    if (typeof secret !== 'string') return null;
    const row = this.db.prepare('DELETE FROM sessions WHERE secret_hash = ? RETURNING id').get(sha256(secret)) as { id: string } | undefined;
    return row?.id ?? null;
  }

  /** Forget sessions nobody can use any more. */
  tidy(): void {
    this.db.prepare('DELETE FROM sessions WHERE last_seen_at < ?').run(Date.now() - SESSION_IDLE_MS);
  }

  // ---------------------------------------------------------------- invites

  createInvite(by: string, name: string, hours = 24): { invite: Invite; code: string } {
    const code = newSecret('ci_');
    const id = crypto.randomUUID();
    const now = Date.now();
    this.db
      .prepare('INSERT INTO invites (id, code_hash, name, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, sha256(code), name, by, now, now + hours * 3600_000);
    return { invite: this.invites().find((i) => i.id === id)!, code };
  }

  /** Open and used invites (revoked ones are gone). */
  invites(): Invite[] {
    const rows = this.db.prepare('SELECT * FROM invites WHERE revoked_at IS NULL ORDER BY created_at DESC').all() as unknown as InviteRow[];
    return rows.map((r) => ({ id: r.id, name: r.name, createdBy: r.created_by, createdAt: r.created_at, expiresAt: r.expires_at, usedAt: r.used_at, usedBy: r.used_by }));
  }

  revokeInvite(id: string): void {
    this.db.prepare('UPDATE invites SET revoked_at = ? WHERE id = ? AND used_at IS NULL').run(Date.now(), id);
  }

  /** Redeem an invite (single use, unexpired) into a new member. Null when the code is no good. */
  acceptInvite(code: string, name: string | undefined): User | null {
    if (typeof code !== 'string' || !code.startsWith('ci_') || code.length > 200) return null;
    const row = this.db.prepare('SELECT * FROM invites WHERE code_hash = ?').get(sha256(code)) as InviteRow | undefined;
    if (!row || row.used_at !== null || row.revoked_at !== null || row.expires_at < Date.now()) return null;
    const user = this.createUser({ name: this.freeName(name ?? '', row.name), role: 'member', kind: 'invite', githubLogin: null });
    // Guarded update: if two browsers race the same code, only one wins.
    const res = this.db.prepare('UPDATE invites SET used_at = ?, used_by = ? WHERE id = ? AND used_at IS NULL').run(Date.now(), user.id, row.id);
    if (res.changes !== 1) {
      this.db.prepare('DELETE FROM users WHERE id = ?').run(user.id);
      return null;
    }
    return user;
  }

  // ---------------------------------------------------------------- GitHub sign-in

  github(): GitHubSignIn {
    const r = this.db.prepare('SELECT value FROM app_settings WHERE key = ?').get(GITHUB_KEY) as { value: string } | undefined;
    if (!r) return { clientId: null, allowed: [] };
    try {
      const v = JSON.parse(r.value) as GitHubSignIn;
      return { clientId: v.clientId ?? null, allowed: Array.isArray(v.allowed) ? v.allowed : [] };
    } catch {
      return { clientId: null, allowed: [] };
    }
  }

  setGithub(v: GitHubSignIn): GitHubSignIn {
    const clean: GitHubSignIn = {
      clientId: v.clientId?.trim() || null,
      allowed: [...new Set(v.allowed.map((l) => l.trim().toLowerCase()).filter(Boolean))],
    };
    this.db
      .prepare('INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(GITHUB_KEY, JSON.stringify(clean));
    // Off the list means out now, not whenever the session happens to end.
    for (const u of this.removedFromGithub(clean.allowed)) this.db.prepare('DELETE FROM sessions WHERE user_id = ?').run(u.id);
    return clean;
  }

  /** People who joined with GitHub and aren't on the list any more. */
  removedFromGithub(allowed = this.github().allowed): User[] {
    return this.list().filter((u) => u.githubLogin && !allowed.includes(u.githubLogin.toLowerCase()));
  }

  /**
   * A GitHub login that is on the allowlist becomes (or already is) a member. Null when not
   * allowed or revoked, or when the login now belongs to a different account than the one
   * that joined with it: GitHub lets anyone take a name its owner gave up.
   */
  githubUser(login: string, githubId: string, displayName: string | null): User | null {
    if (!this.github().allowed.includes(login.toLowerCase())) return null;
    const byId = this.db.prepare('SELECT * FROM users WHERE github_id = ?').get(githubId) as UserRow | undefined;
    const byLogin = this.db.prepare('SELECT * FROM users WHERE github_login = ?').get(login) as UserRow | undefined;
    if (byLogin && byLogin.id !== byId?.id && (byId || byLogin.github_id !== null)) return null;
    const row = byId ?? byLogin;
    if (!row) return this.createUser({ name: this.freeName(displayName ?? '', login), role: 'member', kind: 'github', githubLogin: login, githubId });
    if (row.disabled_at !== null) return null;
    this.db.prepare('UPDATE users SET github_id = ?, github_login = ? WHERE id = ?').run(githubId, login, row.id);
    return this.get(row.id);
  }

  // ---------------------------------------------------------------- audit

  audit(userId: string | null, action: string, detail = ''): void {
    this.db.prepare('INSERT INTO audit (at, user_id, action, detail) VALUES (?, ?, ?, ?)').run(Date.now(), userId, action, detail.slice(0, 500));
  }

  auditLog(limit = 100): AuditEntry[] {
    const rows = this.db
      .prepare('SELECT a.*, u.name AS user_name FROM audit a LEFT JOIN users u ON u.id = a.user_id ORDER BY a.id DESC LIMIT ?')
      .all(limit) as unknown as { id: number; at: number; user_id: string | null; user_name: string | null; action: string; detail: string }[];
    return rows.map((r) => ({ id: r.id, at: r.at, userId: r.user_id, userName: r.user_name, action: r.action, detail: r.detail }));
  }
}
