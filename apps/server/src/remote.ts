import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** What `daemon.json` records about a running daemon (readable only by you). */
export interface DaemonInfo {
  pid: number;
  port: number;
  token: string;
}

export function readDaemonInfo(cicHome: string): DaemonInfo | null {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(cicHome, 'daemon.json'), 'utf8')) as Partial<DaemonInfo>;
    if (typeof raw.pid !== 'number' || typeof raw.port !== 'number' || typeof raw.token !== 'string') return null;
    return { pid: raw.pid, port: raw.port, token: raw.token };
  } catch {
    return null;
  }
}

export function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM: it exists but belongs to someone else.
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * The sign-in instructions printed to your terminal (never sent anywhere).
 * Over SSH the daemon is only reachable through a tunnel, so explain one.
 */
export function signInMessage(opts: { port: number; token: string; remote: boolean; forwardedPorts?: number[] }): string {
  const lines = ['', '  CIC IDE is running.'];
  if (!opts.remote) {
    lines.push(`  Open: http://127.0.0.1:${opts.port}/?token=${opts.token}`, '');
    return lines.join('\n');
  }
  let user = 'you';
  try {
    user = os.userInfo().username;
  } catch {
    /* keep the placeholder */
  }
  const local = opts.forwardedPorts?.[0] ?? opts.port;
  // Quote unusual user names (spaces etc.); double quotes work in both POSIX shells and PowerShell.
  const target = /^[\w.-]+$/.test(user) ? `${user}@${os.hostname()}` : `-l "${user.replace(/"/g, '')}" ${os.hostname()}`;
  lines.push(
    '  This looks like an SSH session. CIC only listens on this machine\'s loopback,',
    '  so reach it from your own computer through an SSH tunnel:',
    '',
    `    1. On your computer:  ssh -N -L ${local}:127.0.0.1:${opts.port} ${target}`,
    `    2. Then open:         http://localhost:${local}/?token=${opts.token}`,
    '',
    local === opts.port
      ? `  Using another local port? Restart CIC with CIC_ALLOW_PORTS=<that port>.`
      : `  Local ports accepted for tunnels: ${opts.forwardedPorts!.join(', ')}.`,
    '  Print this again any time with: npm run url',
    '',
  );
  return lines.join('\n');
}
