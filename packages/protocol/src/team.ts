import { z } from 'zod';

/**
 * Multiplayer: people who can use this daemon, their presence, pane control
 * locks and how the daemon is shared on a network.
 *
 * Anyone who can type into an agent pane has a shell on the owner's machine,
 * so every member is trusted with that; the owner alone manages membership,
 * project trust, sharing and the GitHub PR credentials.
 */

export const Role = z.enum(['owner', 'member']);
export type Role = z.infer<typeof Role>;

export const User = z.object({
  id: z.string(),
  name: z.string(),
  color: z.string(),
  role: Role,
  /** How they joined. */
  kind: z.enum(['owner', 'invite', 'github']),
  githubLogin: z.string().nullable(),
  createdAt: z.number(),
  lastSeenAt: z.number().nullable(),
  /** Revoked members can no longer sign in. */
  disabled: z.boolean(),
  online: z.boolean(),
});
export type User = z.infer<typeof User>;

export const Invite = z.object({
  id: z.string(),
  name: z.string(),
  createdBy: z.string(),
  createdAt: z.number(),
  expiresAt: z.number(),
  usedAt: z.number().nullable(),
  usedBy: z.string().nullable(),
});
export type Invite = z.infer<typeof Invite>;

export const AuditEntry = z.object({
  id: z.number(),
  at: z.number(),
  userId: z.string().nullable(),
  userName: z.string().nullable(),
  action: z.string(),
  detail: z.string(),
});
export type AuditEntry = z.infer<typeof AuditEntry>;

export const GitHubSignIn = z.object({
  /** Public client ID of an OAuth App with device flow enabled; null = GitHub sign-in off. */
  clientId: z.string().nullable(),
  /** GitHub logins allowed to sign in (case-insensitive). */
  allowed: z.array(z.string()),
});
export type GitHubSignIn = z.infer<typeof GitHubSignIn>;

/** Where someone is and what they're looking at. Sent by each browser, fanned out to everyone. */
export const PresenceState = z.object({
  projectId: z.string().nullable(),
  page: z.string().nullable(),
  /** Where in the universe they are. */
  part: z.string().max(2000).nullable(),
  /** Selected snippet in the universe. */
  snippetId: z.string().nullable(),
  /** Snippet open with unsaved edits. */
  editingSnippetId: z.string().nullable(),
  /** Agent pane in view. */
  paneId: z.string().nullable(),
  /** The universe as terminals, or as a picture of the code. */
  look: z.enum(['terminals', 'code']).nullable().optional(),
});
export type PresenceState = z.infer<typeof PresenceState>;

export const Presence = PresenceState.extend({
  userId: z.string(),
  name: z.string(),
  color: z.string(),
  at: z.number(),
});
export type Presence = z.infer<typeof Presence>;

/** Who is in control of a pane's keyboard right now (null = free). */
export const PaneLock = z.object({
  paneId: z.string(),
  userId: z.string().nullable(),
  userName: z.string().nullable(),
  since: z.number().nullable(),
});
export type PaneLock = z.infer<typeof PaneLock>;

/** Idle time after which a pane's keyboard lock is released. */
export const PANE_LOCK_IDLE_MS = 2 * 60_000;

export const Sharing = z.object({
  /** Extra https origins (Tailscale, LAN) accepted besides loopback. */
  publicOrigins: z.array(z.string()),
  tailscale: z.object({
    installed: z.boolean(),
    /** e.g. "laptop.tail1234.ts.net" when logged in */
    dnsName: z.string().nullable(),
    /** Serve is publishing this daemon. */
    serving: z.boolean(),
    url: z.string().nullable(),
    note: z.string().nullable(),
  }),
  lan: z.object({
    enabled: z.boolean(),
    address: z.string().nullable(),
    port: z.number().nullable(),
    url: z.string().nullable(),
    /** SHA-256 fingerprint of the self-signed certificate, for teammates to check. */
    fingerprint: z.string().nullable(),
    /** Network addresses of this machine to choose from. */
    candidates: z.array(z.object({ name: z.string(), address: z.string() })),
  }),
});
export type Sharing = z.infer<typeof Sharing>;

const Id = z.string().min(1).max(200);
const Ok = z.object({ ok: z.boolean() });

export const TeamMethods = {
  /** The signed-in user. */
  'team.me': { params: z.object({}).strict(), result: User },
  'team.users': { params: z.object({}).strict(), result: z.array(User) },
  /** Rename / recolour yourself (the owner may edit anyone). */
  'team.updateUser': {
    params: z.object({ userId: Id, name: z.string().trim().min(1).max(40).optional(), color: z.string().regex(/^#[0-9a-f]{6}$/i).optional() }).strict(),
    result: User,
  },
  'presence.update': { params: PresenceState.strict(), result: Ok },
  'presence.list': { params: z.object({}).strict(), result: z.array(Presence) },
  'panes.locks': { params: z.object({}).strict(), result: z.array(PaneLock) },
  /** Give up the keyboard of a pane you control. */
  'panes.release': { params: z.object({ paneId: Id }).strict(), result: Ok },
} as const;

/** Owner-only administration. */
export const TeamOwnerMethods = {
  'team.invites': { params: z.object({}).strict(), result: z.array(Invite) },
  /** The code is returned once; only its hash is stored. */
  'team.createInvite': {
    params: z.object({ name: z.string().trim().min(1).max(40), hours: z.number().int().min(1).max(24 * 14).optional() }).strict(),
    result: z.object({ invite: Invite, code: z.string() }),
  },
  'team.revokeInvite': { params: z.object({ id: Id }).strict(), result: Ok },
  /** Remove a member: their sessions end and their connections close now. */
  'team.revokeUser': { params: z.object({ userId: Id }).strict(), result: Ok },
  'team.github': { params: z.object({}).strict(), result: GitHubSignIn },
  'team.setGithub': { params: GitHubSignIn.extend({ allowed: z.array(z.string().trim().regex(/^[A-Za-z0-9-]{1,39}$/)).max(200) }).strict(), result: GitHubSignIn },
  'team.audit': { params: z.object({ limit: z.number().int().min(1).max(500).optional() }).strict(), result: z.array(AuditEntry) },
  /** Take a pane's keyboard from someone (stuck or away). Audited. */
  'panes.takeover': { params: z.object({ paneId: Id }).strict(), result: PaneLock },
  'sharing.status': { params: z.object({}).strict(), result: Sharing },
  'sharing.setOrigins': { params: z.object({ origins: z.array(z.string().max(300)).max(20) }).strict(), result: Sharing },
  /** Runs `tailscale serve --bg <port>` (changes your Tailscale config). */
  'sharing.tailscaleOn': { params: z.object({}).strict(), result: Sharing },
  'sharing.tailscaleOff': { params: z.object({}).strict(), result: Sharing },
  /** Serve HTTPS on a network address with a self-signed certificate. */
  'sharing.lanOn': { params: z.object({ address: z.string().max(100), port: z.number().int().min(1024).max(65535).optional() }).strict(), result: Sharing },
  'sharing.lanOff': { params: z.object({}).strict(), result: Sharing },
} as const;

/**
 * Methods only the owner may call. Besides team administration: trusting a
 * project (decides what runs on the owner's machine) and the GitHub PR credentials.
 */
export const OWNER_ONLY = new Set<string>([
  ...Object.keys(TeamOwnerMethods),
  'projects.setTrusted',
  'git.setProvider',
  'git.setToken',
  'git.deleteToken',
]);

export function isOwnerOnly(method: string): boolean {
  return OWNER_ONLY.has(method);
}
