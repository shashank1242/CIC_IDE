import os from 'node:os';
import path from 'node:path';
import { DEFAULT_PORT } from '@cic/protocol';

export interface ServerConfig {
  /** Directory for all CIC state (db, workspaces, skills). */
  cicHome: string;
  /** Interface to bind. Always loopback: PTYs give shell access, never expose this. */
  host: '127.0.0.1';
  port: number;
  /** Extra ports whose Host/Origin are accepted (the Vite dev server in development). */
  extraAllowedPorts: number[];
  /**
   * Local ports a browser may use to reach us through an SSH tunnel on a
   * different port (`ssh -L 9000:127.0.0.1:7777` -> CIC_ALLOW_PORTS=9000).
   * Only loopback host names are ever accepted, whatever the port.
   */
  forwardedPorts?: number[];
  /** Running in an SSH session (or CIC_REMOTE=1): no GUI credential prompts, print tunnelling help. */
  remote?: boolean;
  /** Built web UI to serve, or null to serve nothing (dev uses Vite). */
  webDist: string | null;
  /** Where cloned repositories go: <workspaceRoot>/<host>/<owner>/<repo>. */
  workspaceRoot: string;
  /** Tests only: allow cloning file:// remotes. */
  allowLocalRemotes?: boolean;
  /** Tests only: GitHub API base URL and an in-memory token store instead of the OS keychain. */
  githubApi?: string;
  /** Tests only: GitHub web base URL (device flow endpoints). */
  githubWeb?: string;
  /** Tests only: allow LAN sharing on 127.0.0.1. */
  allowLoopbackLan?: boolean;
  /** Tests only: tailscale binary to run. */
  tailscaleBin?: string;
  tokenStore?: { get(): string | null; set(token: string): void; delete(): void };
  /** Print the sign-in link again in this process's terminal (`npm run url`). */
  printLink?: () => void;
  /** Tests only: faster checks of whether an agent is ready for text. */
  delivery?: Partial<import('./agents/delivery.js').DeliveryOptions>;
  /** How long an agent at work may print nothing, and nobody type to it, before CIC counts it as stalled (tests shorten it). */
  stallMs?: number;
  /** Fixed token (tests). When null a random token is generated at startup. */
  token: string | null;
}

function parsePort(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 65535) {
    throw new Error(`Invalid port "${raw}": expected an integer 1-65535`);
  }
  return n;
}

/** A path from the environment. Blank counts as not set: resolving it would give the current folder. */
function pathFromEnv(raw: string | undefined, fallback: string): string {
  return path.resolve(raw?.trim() ? raw : fallback);
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const cicHome = pathFromEnv(env.CIC_HOME, path.join(os.homedir(), '.cic'));
  const port = parsePort(env.CIC_PORT, DEFAULT_PORT);
  const extraAllowedPorts = env.CIC_DEV_PORT ? [parsePort(env.CIC_DEV_PORT, 0)] : [];
  const forwardedPorts = (env.CIC_ALLOW_PORTS ?? '')
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => parsePort(p, 0));
  const remote = env.CIC_REMOTE === '1' || (env.CIC_REMOTE !== '0' && Boolean(env.SSH_CONNECTION || env.SSH_TTY));
  return {
    cicHome,
    workspaceRoot: pathFromEnv(env.CIC_WORKSPACES, path.join(cicHome, 'workspaces')),
    host: '127.0.0.1',
    port,
    extraAllowedPorts,
    forwardedPorts,
    remote,
    webDist: env.CIC_WEB_DIST?.trim() ? path.resolve(env.CIC_WEB_DIST) : null,
    token: env.CIC_TOKEN && env.CIC_TOKEN.length >= 32 ? env.CIC_TOKEN : null,
  };
}
