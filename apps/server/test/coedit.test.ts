import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import * as Y from 'yjs';
import { createServer, type CicServer } from '../src/app.js';

const TOKEN = 'e'.repeat(64);
let server: CicServer;
let port: number;
let home: string;
let repo: string;
let owner: WebSocket;
let projectId: string;

// ---------------------------------------------------------------- helpers
function request(method: string, url: string, body?: unknown) {
  return new Promise<{ status: number; headers: http.IncomingHttpHeaders }>((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, method, path: url, headers: { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}`, 'content-type': 'application/json' } },
      (res) => {
        res.resume();
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers }));
      },
    );
    req.on('error', reject);
    req.end(JSON.stringify(body ?? {}));
  });
}
const cookieOf = (res: { headers: http.IncomingHttpHeaders }) => String(res.headers['set-cookie']).split(';')[0]!;
function connect(cookie: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { origin: `http://127.0.0.1:${port}`, cookie } });
    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
  });
}
let seq = 0;
function call(ws: WebSocket, method: string, params: unknown = {}): Promise<any> {
  const id = String(++seq);
  return new Promise((resolve) => {
    const on = (raw: WebSocket.RawData) => {
      const m = JSON.parse(raw.toString());
      if (m.t === 'res' && m.id === id) {
        ws.off('message', on);
        resolve(m);
      }
    };
    ws.on('message', on);
    ws.send(JSON.stringify({ t: 'req', id, method, params }));
  });
}
async function until(what: string, fn: () => boolean, ms = 8000): Promise<void> {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}
async function member(name: string): Promise<WebSocket> {
  const r = await call(owner, 'team.createInvite', { name });
  const res = await request('POST', '/api/join/invite', { code: r.result.code, name });
  expect(res.status).toBe(204);
  return connect(cookieOf(res));
}
async function snippetId(name: string): Promise<string> {
  const r = await call(owner, 'snippets.search', { projectId, query: name });
  const hit = r.result.items.find((s: any) => s.name === name);
  if (!hit) throw new Error(`no snippet ${name}`);
  return hit.id;
}

/** One browser tab's view of a shared snippet: a local Yjs doc kept in step like the web app does. */
class Tab {
  doc = new Y.Doc();
  text = this.doc.getText('code');
  roomId = '';
  you = '';
  state: any = null;
  cursors: any[] = [];
  private sends: Promise<any>[] = [];

  constructor(readonly ws: WebSocket) {
    ws.on('message', (raw) => {
      const m = JSON.parse(raw.toString());
      if (m.t !== 'evt' || m.data?.roomId !== this.roomId) return;
      if (m.topic === 'coedit.update') Y.applyUpdate(this.doc, Buffer.from(m.data.update, 'base64'), 'remote');
      if (m.topic === 'coedit.state') this.state = m.data;
      if (m.topic === 'coedit.cursor') this.cursors.push(m.data);
    });
    this.doc.on('update', (u: Uint8Array, origin: unknown) => {
      if (origin === 'remote' || !this.roomId) return;
      this.sends.push(call(ws, 'coedit.update', { roomId: this.roomId, update: Buffer.from(u).toString('base64') }));
    });
  }

  async join(id: string): Promise<any> {
    const r = await call(this.ws, 'coedit.join', { projectId, snippetId: id });
    if (!r.ok) return r;
    this.roomId = r.result.roomId;
    this.you = r.result.you;
    this.state = r.result;
    Y.applyUpdate(this.doc, Buffer.from(r.result.update, 'base64'), 'remote');
    return r;
  }

  edit(fn: (t: Y.Text) => void) {
    this.doc.transact(() => fn(this.text));
  }

  async flush() {
    const all = await Promise.all(this.sends.splice(0));
    for (const r of all) expect(r).toMatchObject({ ok: true });
  }
}

beforeAll(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'cic-coedit-'));
  repo = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'cic-coedit-repo-')));
  // CRLF on purpose: the shared text is LF, the file keeps its own line endings.
  fs.writeFileSync(path.join(repo, 'a.py'), 'def alpha():\r\n    return 1\r\n\r\n\r\ndef beta():\r\n    return 2\r\n');
  fs.writeFileSync(path.join(repo, 'b.py'), 'def gamma():\n    return 3\n');
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo });
  process.env.CIC_LOG_LEVEL = 'silent';
  server = await createServer({
    cicHome: home, workspaceRoot: path.join(home, 'ws'), host: '127.0.0.1', port: 0, extraAllowedPorts: [], webDist: null, token: TOKEN,
  });
  port = await server.listen();
  owner = await connect(cookieOf(await request('POST', '/api/session', { token: TOKEN })));
  projectId = (await call(owner, 'projects.add', { path: repo })).result.id;
  await call(owner, 'projects.open', { id: projectId });
  await server.index.idle(projectId);
}, 60_000);

afterAll(async () => {
  owner?.close();
  await server?.close();
  for (let i = 0; i < 5; i++) {
    try {
      fs.rmSync(home, { recursive: true, force: true });
      break;
    } catch {
      await new Promise((r) => setTimeout(r, 300));
    }
  }
  fs.rmSync(repo, { recursive: true, force: true });
});

describe('live co-editing', () => {
  it('two people edit one snippet live, and either can save the shared text', async () => {
    const id = await snippetId('alpha');
    const ann = new Tab(owner);
    const bobWs = await member('Bob');
    const bob = new Tab(bobWs);
    const a = await ann.join(id);
    expect(a.result).toMatchObject({ dirty: false, stale: false, members: [{ name: expect.any(String) }] });
    expect(ann.text.toString()).toBe('def alpha():\n    return 1');
    await bob.join(id);
    expect(bob.roomId).toBe(ann.roomId);
    await until('Ann sees Bob', () => ann.state.members.length === 2);

    // Concurrent edits at both ends converge.
    bob.edit((t) => t.insert(t.length, ' + 41'));
    ann.edit((t) => t.insert(0, '# shared\n'));
    await Promise.all([ann.flush(), bob.flush()]);
    const expected = '# shared\ndef alpha():\n    return 1 + 41';
    await until('convergence', () => ann.text.toString() === expected && bob.text.toString() === expected);
    await until('dirty state', () => ann.state.dirty && bob.state.dirty);
    expect(ann.state.editors).toHaveLength(2);

    // Cursors are relayed (as relative positions) with who they belong to.
    const pos = Buffer.from(Y.encodeRelativePosition(Y.createRelativePositionFromTypeIndex(bob.text, 3))).toString('base64');
    expect(await call(bobWs, 'coedit.cursor', { roomId: bob.roomId, anchor: pos, head: pos })).toMatchObject({ ok: true });
    await until('cursor', () => ann.cursors.some((c) => c.name === 'Bob' && c.head === pos));
    const rel = Y.decodeRelativePosition(Buffer.from(ann.cursors.at(-1).head, 'base64'));
    expect(Y.createAbsolutePositionFromRelativePosition(rel, ann.doc)?.index).toBe(3);

    // Bob saves: the file gets the shared text with its CRLF line endings, everyone sees it saved.
    const saved = await call(bobWs, 'coedit.save', { roomId: bob.roomId });
    expect(saved).toMatchObject({ ok: true });
    expect(fs.readFileSync(path.join(repo, 'a.py'), 'utf8')).toBe('# shared\r\ndef alpha():\r\n    return 1 + 41\r\n\r\n\r\ndef beta():\r\n    return 2\r\n');
    await until('clean after save', () => !ann.state.dirty && ann.state.lastSave?.by === 'Bob');
    expect(ann.state.editors).toEqual([]);
    // The leading comment belongs to the function's snippet, so the shared text is unchanged.
    expect(saved.result.code).toBe('# shared\r\ndef alpha():\r\n    return 1 + 41');
    expect(ann.text.toString()).toBe(expected);
    expect(bob.text.toString()).toBe(expected);

    // Leaving: the room ends once nobody is in it and nothing is unsaved.
    await call(bobWs, 'coedit.leave', { roomId: bob.roomId });
    await until('Bob gone', () => ann.state.members.length === 1);
    await call(owner, 'coedit.leave', { roomId: ann.roomId });
    expect(server.coedit.list().filter((r) => r.roomId === ann.roomId)).toEqual([]);
    bobWs.close();
  });

  it('follows the file when nothing is unsaved, and refuses to overwrite a newer file', async () => {
    const id = await snippetId('gamma');
    const ann = new Tab(owner);
    await ann.join(id);
    expect(ann.text.toString()).toBe('def gamma():\n    return 3');

    // Changed outside CIC (an agent, another editor) with no unsaved edits: the shared text follows.
    fs.writeFileSync(path.join(repo, 'b.py'), 'def gamma():\n    return 30\n');
    await until('follow the file', () => ann.text.toString() === 'def gamma():\n    return 30');
    expect(ann.state.dirty).toBe(false);

    // With unsaved edits, a newer file marks the room stale and saving is refused.
    ann.edit((t) => t.insert(t.length, '  # mine'));
    await ann.flush();
    await until('dirty', () => ann.state.dirty);
    fs.writeFileSync(path.join(repo, 'b.py'), 'def gamma():\n    return 300\n');
    await until('stale', () => ann.state.stale);
    expect(ann.text.toString()).toBe('def gamma():\n    return 30  # mine');
    expect(await call(owner, 'coedit.save', { roomId: ann.roomId })).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(fs.readFileSync(path.join(repo, 'b.py'), 'utf8')).toBe('def gamma():\n    return 300\n');

    // Discard: back to what the file has now, for everyone.
    expect(await call(owner, 'coedit.discard', { roomId: ann.roomId })).toMatchObject({ ok: true });
    await until('discarded', () => ann.text.toString() === 'def gamma():\n    return 300' && !ann.state.dirty && !ann.state.stale);
    await call(owner, 'coedit.leave', { roomId: ann.roomId });
  });

  it('keeps unsaved shared edits across a dropped connection, and follows a rename', async () => {
    const id = await snippetId('beta');
    const ws = await member('Dee');
    const dee = new Tab(ws);
    await dee.join(id);
    dee.edit((t) => {
      t.delete(4, 4);
      t.insert(4, 'delta');
    });
    await dee.flush();
    const roomId = dee.roomId;
    ws.close();
    await until('room empty', () => server.coedit.list().find((r) => r.roomId === roomId)?.members.length === 0);
    expect(server.coedit.list().find((r) => r.roomId === roomId)?.dirty).toBe(true);

    // Back within the grace period: the same room, edits intact (a reconnecting tab merges back in).
    const ws2 = await member('Dee again');
    const again = new Tab(ws2);
    await again.join(id);
    expect(again.roomId).toBe(roomId);
    expect(again.text.toString()).toBe('def delta():\r\n    return 2'.replace(/\r/g, ''));

    // Saving a rename: the room follows the snippet's new id.
    const saved = await call(ws2, 'coedit.save', { roomId });
    expect(saved).toMatchObject({ ok: true, result: { name: 'delta' } });
    await until('renamed', () => again.state.snippetId === saved.result.id && !again.state.dirty);
    expect(again.state.snippetId).not.toBe(id);
    ws2.close();
    await until('room ends', () => !server.coedit.list().some((r) => r.roomId === roomId));
  });

  it('only people in a room can change it', async () => {
    const id = await snippetId('gamma');
    const ann = new Tab(owner);
    await ann.join(id);
    const ws = await member('Eve');
    const update = Buffer.from(Y.encodeStateAsUpdate(new Y.Doc())).toString('base64');
    expect(await call(ws, 'coedit.update', { roomId: ann.roomId, update })).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(await call(ws, 'coedit.save', { roomId: ann.roomId })).toMatchObject({ ok: false, error: { code: 'not_found' } });
    expect(await call(owner, 'coedit.update', { roomId: ann.roomId, update: '!!notbase64' })).toMatchObject({ ok: false, error: { code: 'invalid_params' } });
    expect(await call(owner, 'coedit.update', { roomId: ann.roomId, update: Buffer.from('garbage').toString('base64') })).toMatchObject({ ok: false });
    expect(ann.text.toString()).toBe('def gamma():\n    return 300');
    await call(owner, 'coedit.leave', { roomId: ann.roomId });
    ws.close();
  });
});
