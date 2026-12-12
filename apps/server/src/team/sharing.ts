import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import https from 'node:https';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import os from 'node:os';
import path from 'node:path';
import type { Sharing } from '@cic/protocol';
import type { Db } from '../db.js';
import { RpcError } from '../errors.js';

const KEY = 'team.sharing';

interface Saved {
  publicOrigins: string[];
  lan: { enabled: boolean; address: string | null; port: number | null };
}

/** Exact `https://host[:port]`, nothing else (no path, credentials, or plain http). */
export function normalizeOrigin(raw: string): string {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw new RpcError('invalid_params', `Not a URL: ${raw}`);
  }
  if (u.protocol !== 'https:') throw new RpcError('invalid_params', `Only https:// addresses can be shared (${raw}). Use an SSH tunnel for plain http.`);
  if (u.username || u.password || (u.pathname !== '/' && u.pathname !== '') || u.search || u.hash) {
    throw new RpcError('invalid_params', `Give just the address, like https://laptop.tail1234.ts.net (${raw}).`);
  }
  return u.origin.toLowerCase();
}

export interface SharingDeps {
  db: Db;
  cicHome: string;
  /** Port the daemon (and its UI) listens on, for `tailscale serve`. */
  port: () => number;
  /** New list of accepted public origins (the request guard is rebuilt from it). */
  onOrigins: (origins: string[]) => void;
  /** Hand a request from the LAN listener to the app (fastify.routing). */
  route: (req: IncomingMessage, res: ServerResponse) => void;
  upgrade: (req: IncomingMessage, socket: Duplex, head: Buffer) => void;
  log: { info(o: unknown, m?: string): void; warn(o: unknown, m?: string): void };
  /** Tests: accept loopback as a "network" address. */
  allowLoopbackLan?: boolean;
  /** Tests: the tailscale binary to run. */
  tailscaleBin?: string;
}

/**
 * How teammates reach this daemon. CIC itself only ever listens on loopback,
 * except in LAN mode, which the owner turns on explicitly for one address.
 *
 * - Tailscale Serve (recommended): Tailscale publishes https://<machine>.<tailnet>.ts.net
 *   to the tailnet only, with a real certificate, and forwards to 127.0.0.1.
 * - LAN mode: HTTPS on a chosen network address with a self-signed certificate;
 *   teammates check its fingerprint once.
 * - SSH tunnels need nothing here (see remote.ts).
 */
export class SharingService {
  private lanServer: https.Server | null = null;
  private fingerprint: string | null = null;

  constructor(private readonly d: SharingDeps) {}

  private saved(): Saved {
    const r = this.d.db.prepare('SELECT value FROM app_settings WHERE key = ?').get(KEY) as { value: string } | undefined;
    const empty: Saved = { publicOrigins: [], lan: { enabled: false, address: null, port: null } };
    if (!r) return empty;
    try {
      const v = JSON.parse(r.value) as Partial<Saved>;
      return { publicOrigins: Array.isArray(v.publicOrigins) ? v.publicOrigins : [], lan: { ...empty.lan, ...(v.lan ?? {}) } };
    } catch {
      return empty;
    }
  }

  private save(s: Saved) {
    this.d.db
      .prepare('INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(KEY, JSON.stringify(s));
    this.d.onOrigins(this.origins());
  }

  /** Every non-loopback origin the browser may use: configured ones plus LAN mode's own. */
  origins(): string[] {
    const s = this.saved();
    const out = new Set(s.publicOrigins);
    if (s.lan.enabled && s.lan.address && s.lan.port) out.add(lanOrigin(s.lan.address, s.lan.port));
    return [...out];
  }

  /** Bring LAN mode back after a restart. */
  async restore(): Promise<void> {
    this.d.onOrigins(this.origins());
    const s = this.saved();
    if (s.lan.enabled && s.lan.address && s.lan.port) {
      try {
        await this.startLan(s.lan.address, s.lan.port);
      } catch (err) {
        this.d.log.warn({ err }, 'could not restore LAN sharing; turned it off');
        this.save({ ...s, lan: { ...s.lan, enabled: false } });
      }
    }
  }

  candidates(): { name: string; address: string }[] {
    const out: { name: string; address: string }[] = [];
    for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
      for (const a of addrs ?? []) {
        if (a.internal || a.family !== 'IPv4' || a.address.startsWith('169.254.')) continue;
        out.push({ name, address: a.address });
      }
    }
    return out;
  }

  async status(): Promise<Sharing> {
    const s = this.saved();
    const ts = await this.tailscale();
    return {
      publicOrigins: s.publicOrigins,
      tailscale: ts,
      lan: {
        enabled: Boolean(this.lanServer),
        address: s.lan.address,
        port: s.lan.port,
        url: this.lanServer && s.lan.address && s.lan.port ? lanOrigin(s.lan.address, s.lan.port) : null,
        fingerprint: this.lanServer ? this.fingerprint : null,
        candidates: this.candidates(),
      },
    };
  }

  setOrigins(origins: string[]): Promise<Sharing> {
    const clean = [...new Set(origins.filter((o) => o.trim()).map(normalizeOrigin))];
    this.save({ ...this.saved(), publicOrigins: clean });
    return this.status();
  }

  // ---------------------------------------------------------------- Tailscale

  private run(args: string[]): Promise<{ ok: boolean; missing: boolean; out: string }> {
    return new Promise((resolve) => {
      execFile(this.d.tailscaleBin ?? 'tailscale', args, { timeout: 20_000, windowsHide: true }, (err, stdout, stderr) => {
        resolve({ ok: !err, missing: (err as NodeJS.ErrnoException | null)?.code === 'ENOENT', out: `${stdout}${stderr}`.trim() });
      });
    });
  }

  private async tailscale(): Promise<Sharing['tailscale']> {
    const st = await this.run(['status', '--json']);
    if (st.missing) {
      return { installed: false, dnsName: null, serving: false, url: null, note: 'Tailscale is not installed on this machine.' };
    }
    let dnsName: string | null = null;
    let note: string | null = null;
    try {
      const j = JSON.parse(st.out) as { BackendState?: string; Self?: { DNSName?: string } };
      dnsName = j.Self?.DNSName?.replace(/\.$/, '') || null;
      if (j.BackendState && j.BackendState !== 'Running') note = `Tailscale is ${j.BackendState}. Sign in to Tailscale first.`;
    } catch {
      note = st.out ? st.out.split('\n')[0]!.slice(0, 200) : 'Could not read Tailscale status.';
    }
    const url = dnsName ? `https://${dnsName}` : null;
    const serve = await this.run(['serve', 'status', '--json']);
    const serving = serve.ok && new RegExp(`127\\.0\\.0\\.1:${this.d.port()}\\b|localhost:${this.d.port()}\\b`).test(serve.out);
    return { installed: true, dnsName, serving, url, note };
  }

  async tailscaleOn(): Promise<Sharing> {
    const before = await this.tailscale();
    if (!before.installed) throw new RpcError('unavailable', 'Install Tailscale and sign in, then try again.');
    if (!before.dnsName) throw new RpcError('unavailable', before.note ?? 'Tailscale is not signed in.');
    // Tailnet only (serve, never funnel); proxies https://<machine>.ts.net -> http://127.0.0.1:<port>.
    const res = await this.run(['serve', '--bg', String(this.d.port())]);
    if (!res.ok) {
      throw new RpcError('unavailable', `tailscale serve failed: ${res.out.slice(0, 400) || 'no output'}. If it mentions HTTPS, enable HTTPS certificates for your tailnet (the message links to it).`);
    }
    const s = this.saved();
    this.save({ ...s, publicOrigins: [...new Set([...s.publicOrigins, normalizeOrigin(`https://${before.dnsName}`)])] });
    return this.status();
  }

  async tailscaleOff(): Promise<Sharing> {
    const ts = await this.tailscale();
    const res = await this.run(['serve', '--https=443', 'off']);
    if (!res.ok && ts.serving) throw new RpcError('unavailable', `tailscale serve off failed: ${res.out.slice(0, 400)}`);
    if (ts.dnsName) {
      const origin = normalizeOrigin(`https://${ts.dnsName}`);
      const s = this.saved();
      this.save({ ...s, publicOrigins: s.publicOrigins.filter((o) => o !== origin) });
    }
    return this.status();
  }

  // ---------------------------------------------------------------- LAN HTTPS

  async lanOn(address: string, port = 7443): Promise<Sharing> {
    const allowed = this.candidates().map((c) => c.address);
    if (this.d.allowLoopbackLan) allowed.push('127.0.0.1');
    if (!allowed.includes(address)) throw new RpcError('invalid_params', `${address} is not a network address of this machine.`);
    await this.stopLan();
    await this.startLan(address, port);
    this.save({ ...this.saved(), lan: { enabled: true, address, port } });
    return this.status();
  }

  async lanOff(): Promise<Sharing> {
    await this.stopLan();
    const s = this.saved();
    this.save({ ...s, lan: { ...s.lan, enabled: false } });
    return this.status();
  }

  /** Self-signed certificate for this address, kept in CIC_HOME/tls (private to you). */
  private async certificate(address: string): Promise<{ key: string; cert: string; fingerprint: string }> {
    const dir = path.join(this.d.cicHome, 'tls');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const keyFile = path.join(dir, 'lan-key.pem');
    const certFile = path.join(dir, 'lan-cert.pem');
    const metaFile = path.join(dir, 'lan.json');
    try {
      const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8')) as { address: string; notAfter: number };
      if (meta.address === address && meta.notAfter > Date.now() + 7 * 24 * 3600_000) {
        const cert = fs.readFileSync(certFile, 'utf8');
        return { key: fs.readFileSync(keyFile, 'utf8'), cert, fingerprint: certFingerprint(cert) };
      }
    } catch {
      /* make a new one */
    }
    const { generate } = await import('selfsigned');
    const notAfter = new Date(Date.now() + 365 * 24 * 3600_000);
    const pems = await generate([{ name: 'commonName', value: `CIC IDE (${os.hostname()})` }], {
      keyType: 'ec',
      curve: 'P-256',
      notAfterDate: notAfter,
      extensions: [
        { name: 'basicConstraints', cA: false },
        { name: 'keyUsage', digitalSignature: true, keyEncipherment: true },
        { name: 'extKeyUsage', serverAuth: true },
        { name: 'subjectAltName', altNames: [{ type: 7, ip: address }] },
      ],
    });
    fs.writeFileSync(keyFile, pems.private, { mode: 0o600 });
    fs.writeFileSync(certFile, pems.cert, { mode: 0o600 });
    fs.writeFileSync(metaFile, JSON.stringify({ address, notAfter: notAfter.getTime() }), { mode: 0o600 });
    return { key: pems.private, cert: pems.cert, fingerprint: certFingerprint(pems.cert) };
  }

  private async startLan(address: string, port: number) {
    const tls = await this.certificate(address);
    const server = https.createServer({ key: tls.key, cert: tls.cert, minVersion: 'TLSv1.2' }, (req, res) => this.d.route(req, res));
    server.on('upgrade', (req, socket, head) => this.d.upgrade(req, socket, head));
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, address, () => {
        server.off('error', reject);
        resolve();
      });
    }).catch((err: NodeJS.ErrnoException) => {
      throw new RpcError('unavailable', err.code === 'EADDRINUSE' ? `Port ${port} is in use on ${address}.` : `Could not listen on ${address}:${port} (${err.message}).`);
    });
    this.lanServer = server;
    this.fingerprint = tls.fingerprint;
    this.d.log.info({ address, port }, 'sharing on the local network (HTTPS)');
  }

  private async stopLan() {
    const s = this.lanServer;
    this.lanServer = null;
    this.fingerprint = null;
    if (!s) return;
    s.closeAllConnections();
    await new Promise<void>((resolve) => s.close(() => resolve()));
  }

  async close(): Promise<void> {
    await this.stopLan();
  }
}

function lanOrigin(address: string, port: number): string {
  return `https://${address}${port === 443 ? '' : `:${port}`}`;
}

/** SHA-256 fingerprint as browsers show it (AA:BB:...). */
export function certFingerprint(pem: string): string {
  const der = new crypto.X509Certificate(pem).raw;
  return crypto.createHash('sha256').update(der).digest('hex').toUpperCase().match(/.{2}/g)!.join(':');
}
