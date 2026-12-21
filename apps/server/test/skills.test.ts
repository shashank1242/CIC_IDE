import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { createServer, type CicServer } from '../src/app.js';
import { parseSkill, renderTemplate, serializeSkill } from '../src/skills/store.js';

describe('SKILL.md format', () => {
  it('round-trips frontmatter and body', () => {
    const text = serializeSkill({ name: 'release', description: 'Cut a release: bump, tag, changelog', body: '# Release\n\n1. Bump\n' });
    expect(text).toBe('---\nname: release\ndescription: "Cut a release: bump, tag, changelog"\n---\n\n# Release\n\n1. Bump\n');
    expect(parseSkill(text)).toEqual({ name: 'release', description: 'Cut a release: bump, tag, changelog', body: '# Release\n\n1. Bump\n' });
  });

  it('reads block-scalar descriptions and rejects files without frontmatter', () => {
    expect(parseSkill('---\nname: x\ndescription: >\n  folded\n  text\n---\nbody')).toEqual({ name: 'x', description: 'folded text', body: 'body' });
    expect(parseSkill('# just markdown')).toBeNull();
    expect(parseSkill('---\nname: x\n---\nno description')).toBeNull();
  });

  it('fills role templates', () => {
    expect(renderTemplate('T-{{task.number}} {{ task.title }}{{branch}}{{unknown}}', { 'task.number': '3', 'task.title': 'Fix', branch: ' on b' })).toBe('T-3 Fix on b');
  });
});

const TOKEN = 'e'.repeat(64);
let server: CicServer;
let port: number;
let home: string;
let repo: string;
let ui: WebSocket;
let projectId: string;
let seq = 0;

function call(method: string, params: unknown = {}): Promise<any> {
  const id = String(++seq);
  return new Promise((resolve) => {
    const on = (raw: WebSocket.RawData) => {
      const m = JSON.parse(raw.toString());
      if (m.t === 'res' && m.id === id) {
        ui.off('message', on);
        resolve(m);
      }
    };
    ui.on('message', on);
    ui.send(JSON.stringify({ t: 'req', id, method, params }));
  });
}

beforeAll(async () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'cic-home-'));
  repo = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'cic-repo-')));
  fs.writeFileSync(path.join(repo, 'a.py'), 'def f():\n    return 1\n');
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo });
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'add', '.'], { cwd: repo });
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'init'], { cwd: repo });
  process.env.CIC_LOG_LEVEL = 'silent';
  server = await createServer({ cicHome: home, workspaceRoot: path.join(home, 'ws'), host: '127.0.0.1', port: 0, extraAllowedPorts: [], webDist: null, token: TOKEN });
  port = await server.listen();
  ui = await new Promise<WebSocket>((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { authorization: `Bearer ${TOKEN}` } });
    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
  });
  projectId = (await call('projects.add', { path: repo })).result.id;
}, 60_000);

afterAll(async () => {
  ui?.close();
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

describe('skill library', () => {
  it('ships the built-in CIC skills, enabled by default', async () => {
    const list = (await call('skills.list', { projectId })).result;
    expect(list.map((s: any) => `${s.name}/${s.scope}`)).toEqual(['cic-graph-navigator/builtin', 'cic-reviewer/builtin', 'cic-subtrees/builtin', 'cic-verifier/builtin']);
    expect(list.every((s: any) => s.enabled && s.overriddenBy === null)).toBe(true);
  });

  it('lets global and project skills override by name, most specific first', async () => {
    const g = await call('skills.save', { projectId, scope: 'global', name: 'cic-verifier', description: 'Our verifier', body: 'Always run e2e too. T-{{task.number}}' });
    expect(g.result).toMatchObject({ scope: 'global', description: 'Our verifier' });
    await call('skills.save', { projectId, scope: 'project', name: 'house-style', description: 'Team style rules', body: '- tabs, not spaces\n' });
    expect(fs.readFileSync(path.join(repo, '.cic', 'skills', 'house-style', 'SKILL.md'), 'utf8')).toContain('tabs, not spaces');
    const list = (await call('skills.list', { projectId })).result;
    const verifier = list.filter((s: any) => s.name === 'cic-verifier');
    expect(verifier.map((s: any) => `${s.scope}:${s.overriddenBy}`)).toEqual(['global:null', 'builtin:global']);
  });

  it('enables and disables skills per project, and agents only see enabled winners', async () => {
    await call('skills.setEnabled', { projectId, name: 'cic-reviewer', enabled: false });
    await call('checks.setConfig', { projectId, checks: [], timeoutSec: 60, autoRun: false, autoVerifier: null }); // must not wipe skill settings
    const list = (await call('skills.list', { projectId })).result;
    expect(list.find((s: any) => s.name === 'cic-reviewer').enabled).toBe(false);

    await call('projects.setTrusted', { id: projectId, trusted: true });
    const pane = (await call('panes.create', { projectId, agent: 'shell', title: 'S' })).result;
    const agent = { kind: 'agent' as const, paneId: pane.id, projectId };
    const names = ((await server.invoke('agent.skills', {}, agent)) as any).result.map((s: any) => s.name);
    expect(names.sort()).toEqual(['cic-graph-navigator', 'cic-subtrees', 'cic-verifier', 'house-style']);
    expect(await server.invoke('agent.skill', { name: 'cic-verifier' }, agent)).toMatchObject({ ok: true, result: { description: 'Our verifier' } });
    expect(await server.invoke('agent.skill', { name: 'cic-reviewer' }, agent)).toMatchObject({ ok: false, error: { code: 'not_found' } });

    // The pane got its skills as a private Claude plugin, never inside the worktree.
    const plugin = path.join(home, 'panes', pane.id, 'cic-skills');
    expect(JSON.parse(fs.readFileSync(path.join(plugin, '.claude-plugin', 'plugin.json'), 'utf8')).name).toBe('cic-skills');
    expect(fs.readdirSync(path.join(plugin, 'skills')).sort()).toEqual(['cic-graph-navigator', 'cic-subtrees', 'cic-verifier', 'house-style']);
    expect(fs.existsSync(path.join(pane.cwd, '.claude'))).toBe(false);
    expect(execFileSync('git', ['status', '--porcelain'], { cwd: pane.cwd }).toString().trim()).toBe('');

    // Re-enabling refreshes running panes' plugins.
    await call('skills.setEnabled', { projectId, name: 'cic-reviewer', enabled: true });
    await call('panes.close', { paneId: pane.id });
  }, 30_000);

  it('versions global skills in git and restores old versions', async () => {
    await call('skills.save', { projectId, scope: 'global', name: 'cic-verifier', description: 'Our verifier v2', body: 'Second version' });
    const history = (await call('skills.history', { name: 'cic-verifier' })).result;
    expect(history.length).toBe(2);
    await call('skills.restore', { name: 'cic-verifier', versionId: history[1].id });
    const list = (await call('skills.list', { projectId })).result;
    expect(list.find((s: any) => s.name === 'cic-verifier' && s.scope === 'global').description).toBe('Our verifier');
    expect((await call('skills.history', { name: 'cic-verifier' })).result.length).toBe(3);
  });

  it('renames and deletes skills, and validates names', async () => {
    const r = await call('skills.save', { projectId, scope: 'project', name: 'team-style', description: 'Team style rules', body: 'x', previousName: 'house-style' });
    expect(r.result.name).toBe('team-style');
    expect(fs.existsSync(path.join(repo, '.cic', 'skills', 'house-style'))).toBe(false);
    expect(await call('skills.save', { projectId, scope: 'project', name: '../evil', description: 'x', body: 'x' })).toMatchObject({ ok: false, error: { code: 'invalid_params' } });
    expect((await call('skills.delete', { projectId, scope: 'project', name: 'team-style' })).result.deleted).toBe(true);
    expect((await call('skills.usage', { name: 'cic-graph-navigator' })).result.map((p: any) => p.projectId)).toEqual([projectId]);
  });
});
