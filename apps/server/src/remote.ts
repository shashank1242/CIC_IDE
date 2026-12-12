import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

/**
 * What `daemon.json` records about a running daemon. Never the sign-in token: agents run as
 * your own user and could read it here, then approve their own work as the owner.
 */
export interface DaemonInfo {
  pid: number;
  port: number;
}

export function readDaemonInfo(cicHome: string): DaemonInfo | null {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(cicHome, 'daemon.json'), 'utf8')) as Partial<DaemonInfo>;
    if (typeof raw.pid !== 'number' || typeof raw.port !== 'number') return null;
    return { pid: raw.pid, port: raw.port };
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

/** One request to a local daemon: status and body, or null when nothing answers. */
function ask(port: number, method: string, url: string): Promise<{ status: number; body: string } | null> {
  return new Promise((resolve) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: url, agent: false, timeout: 3000 }, (res) => {
      let body = '';
      res.on('data', (d) => (body += d));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
      res.on('error', () => resolve(null));
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(null));
    req.end();
  });
}

/** Does a CIC daemon answer on this port? */
export async function cicAnswers(port: number): Promise<boolean> {
  const r = await ask(port, 'GET', '/api/health');
  try {
    return r?.status === 200 && (JSON.parse(r.body) as { app?: unknown }).app === 'cic';
  } catch {
    return false;
  }
}

/** Ask a running daemon to print its sign-in link in its own terminal. */
export async function requestLink(port: number): Promise<boolean> {
  return (await ask(port, 'POST', '/api/print-link'))?.status === 204;
}

/** The daemon already running with this CIC_HOME, if it really is one. */
export async function runningDaemon(cicHome: string): Promise<DaemonInfo | null> {
  const info = readDaemonInfo(cicHome);
  return info && isRunning(info.pid) && (await cicAnswers(info.port)) ? info : null;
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
    '  To see this link again here, run: npm run url',
    '',
  );
  return lines.join('\n');
}
