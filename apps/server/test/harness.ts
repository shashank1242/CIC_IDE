import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import { createServer, type CicServer } from '../src/app.js';
import type { ServerConfig } from '../src/config.js';

export const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=CIC Test', '-c', 'user.email=test@example.invalid', ...args], { cwd, stdio: 'pipe' }).toString();

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function until<T>(fn: () => T | undefined | null | false | Promise<T | undefined | null | false>, ms = 20_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('timed out waiting');
    await sleep(40);
  }
}

export interface World {
  server: CicServer;
  tmp: string;
  home: string;
  repo: string;
  projectId: string;
  events: { topic: string; data: any }[];
  call(method: string, params?: unknown): Promise<any>;
  /** Like call, but throws when the server answers with an error. */
  ok(method: string, params?: unknown): Promise<any>;
  close(): Promise<void>;
}

/** A daemon with one trusted project (a git repo holding `files`) and a signed-in owner connection. */
export async function world(files: Record<string, string>, config: Partial<ServerConfig> = {}): Promise<World> {
  const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'cic-world-')));
  const home = path.join(tmp, 'home');
  const repo = path.join(tmp, 'repo');
  for (const [f, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true });
    fs.writeFileSync(path.join(repo, f), text);
  }
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.name', 'CIC Test');
  git(repo, 'config', 'user.email', 'test@example.invalid');
  git(repo, 'config', 'core.autocrlf', 'false');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'init');
  process.env.CIC_LOG_LEVEL = 'silent';
  const token = 'a1'.repeat(32);
  const server = await createServer({ cicHome: home, workspaceRoot: path.join(home, 'ws'), host: '127.0.0.1', port: 0, extraAllowedPorts: [], webDist: null, token, ...config });
  const port = await server.listen();
  const ws = await new Promise<WebSocket>((resolve, reject) => {
    const s = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { authorization: `Bearer ${token}` } });
    s.once('open', () => resolve(s));
    s.once('error', reject);
  });
  const events: World['events'] = [];
  const pending = new Map<string, (m: any) => void>();
  ws.on('message', (raw) => {
    const m = JSON.parse(raw.toString());
    if (m.t === 'evt') events.push({ topic: m.topic, data: m.data });
    else pending.get(m.id)?.(m);
  });
  let seq = 0;
  const call: World['call'] = (method, params = {}) => {
    const id = String(++seq);
    return new Promise((resolve) => {
      pending.set(id, resolve);
      ws.send(JSON.stringify({ t: 'req', id, method, params }));
    });
  };
  const ok: World['ok'] = async (method, params) => {
    const r = await call(method, params);
    if (!r.ok) throw new Error(`${method}: ${r.error.code} ${r.error.message}`);
    return r.result;
  };
  const projectId = (await ok('projects.add', { path: repo })).id;
  await ok('projects.setTrusted', { id: projectId, trusted: true });
  await ok('projects.open', { id: projectId });
  await until(() => events.find((e) => e.topic === 'index.status' && e.data.state === 'ready'));
  return {
    server, tmp, home, repo, projectId, events, call, ok,
    async close() {
      ws.close();
      await server.close();
      for (let i = 0; i < 10; i++) {
        try {
          fs.rmSync(tmp, { recursive: true, force: true });
          return;
        } catch {
          await sleep(300); // Windows keeps terminal handles briefly
        }
      }
    },
  };
}
