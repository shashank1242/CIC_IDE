import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDb, type Db } from '../src/db.js';
import { Hub } from '../src/hub.js';
import { ProjectRegistry } from '../src/projects/registry.js';
import { CloneManager, explainCloneFailure, parseProgress } from '../src/repos/clone.js';

class RecordingHub extends Hub {
  events: { topic: string; data: any }[] = [];
  override broadcast(topic: string, data: unknown): void {
    this.events.push({ topic, data });
  }
  wait(topic: string, timeoutMs = 20_000): Promise<any> {
    return new Promise((resolve, reject) => {
      const started = Date.now();
      const tick = () => {
        const e = this.events.find((x) => x.topic === topic);
        if (e) return resolve(e.data);
        if (Date.now() - started > timeoutMs) return reject(new Error(`no ${topic} event`));
        setTimeout(tick, 25);
      };
      tick();
    });
  }
}

let tmp: string;
let db: Db;

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=CIC Test', '-c', 'user.email=test@example.invalid', ...args], { cwd, stdio: 'pipe' });

beforeEach(() => {
  tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'cic-clone-')));
  db = openDb(path.join(tmp, 'home'));
});

afterEach(() => {
  db.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

function makeRemote(): string {
  const src = path.join(tmp, 'origin', 'demo');
  fs.mkdirSync(src, { recursive: true });
  git(src, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(src, 'app.py'), 'def main():\n    return 1\n');
  git(src, 'add', '.');
  git(src, 'commit', '-q', '-m', 'init');
  git(src, 'branch', 'feature');
  return pathToFileURL(src).href;
}

describe('CloneManager', () => {
  it('clones into <workspace>/<host>/<name>, registers an untrusted git project, and detects re-clones', async () => {
    const url = makeRemote();
    const hub = new RecordingHub();
    const projects = new ProjectRegistry(db);
    const clones = new CloneManager(path.join(tmp, 'ws'), projects, hub, true);

    const start = clones.start({ url, branch: 'feature' });
    expect(start.status).toBe('started');
    const done = await hub.wait('clone.done');
    expect(done.project).toMatchObject({ name: 'demo', trusted: false, source: { kind: 'git', url } });
    expect(fs.existsSync(path.join(tmp, 'ws', 'local', 'demo', 'app.py'))).toBe(true);
    const head = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: done.project.root }).toString().trim();
    expect(head).toBe('feature');

    expect(clones.start({ url })).toEqual({
      status: 'exists',
      target: path.join(tmp, 'ws', 'local', 'demo'),
      projectId: done.project.id,
    });
  });

  it('reports failures with a hint and leaves no partial folder behind', async () => {
    const hub = new RecordingHub();
    const clones = new CloneManager(path.join(tmp, 'ws'), new ProjectRegistry(db), hub, true);
    const missing = pathToFileURL(path.join(tmp, 'nope', 'ghost')).href;
    const start = clones.start({ url: missing });
    expect(start.status).toBe('started');
    const failed = await hub.wait('clone.failed');
    expect(failed.message).toBeTruthy();
    expect(fs.existsSync(path.join(tmp, 'ws', 'local', 'ghost'))).toBe(false);
  });

  it('rejects bad branch names and non-git URLs before running git', () => {
    const clones = new CloneManager(path.join(tmp, 'ws'), new ProjectRegistry(db), new RecordingHub(), false);
    expect(() => clones.start({ url: 'acme/app', branch: '--upload-pack=x' })).toThrow(/Invalid branch/);
    expect(() => clones.start({ url: 'file:///etc' })).toThrow();
    expect(() => clones.start({ url: 'ext::sh -c id' })).toThrow();
    expect(clones.preview('acme/app')).toMatchObject({
      cloneUrl: 'https://github.com/acme/app.git',
      target: path.join(tmp, 'ws', 'github.com', 'acme', 'app'),
      exists: false,
    });
  });
});

describe('clone helpers', () => {
  it('parses git progress lines', () => {
    expect(parseProgress('Receiving objects:  45% (450/1000), 1.2 MiB | 2 MiB/s')).toEqual({ phase: 'Receiving objects', percent: 45 });
    expect(parseProgress('remote: Counting objects: 100% (10/10), done.')).toEqual({ phase: 'Counting objects', percent: 100 });
    expect(parseProgress("Cloning into 'x'...")).toEqual({ phase: 'Connecting', percent: null });
    expect(parseProgress('warning: something')).toBeNull();
  });

  it('explains common failures', () => {
    expect(explainCloneFailure("fatal: could not read Username for 'https://github.com': terminal prompts disabled").message).toMatch(/sign in/);
    expect(explainCloneFailure('remote: Repository not found.\nfatal: repository not found').message).toBe('Repository not found');
    expect(explainCloneFailure('git@github.com: Permission denied (publickey).').message).toMatch(/SSH key/);
    expect(explainCloneFailure("fatal: unable to access 'https://x/': Could not resolve host: x").message).toMatch(/reach/);
    expect(explainCloneFailure('warning: Remote branch nope not found in upstream origin').message).toMatch(/branch/);
  });
});
