import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SKILL_NAME, type Skill, type SkillScope, type SkillVersion } from '@cic/protocol';
import type { Db } from '../db.js';
import { RpcError } from '../errors.js';

/** Built-in skills shipped with CIC (apps/server/skills). */
export const BUILTIN_DIR = fileURLToPath(new URL('../../skills/', import.meta.url));

export interface SkillFile {
  name: string;
  description: string;
  body: string;
}

/** Parse a SKILL.md: YAML-ish frontmatter (name, description) then markdown. */
export function parseSkill(text: string): SkillFile | null {
  const m = /^﻿?---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!m) return null;
  const fields: Record<string, string> = {};
  const lines = m[1]!.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const kv = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(lines[i]!);
    if (!kv) continue;
    let value = kv[2]!.trim();
    if (value === '|' || value === '>') {
      // Block scalar: indented continuation lines.
      const parts: string[] = [];
      while (i + 1 < lines.length && /^\s+\S/.test(lines[i + 1]!)) parts.push(lines[++i]!.trim());
      value = parts.join(kv[2] === '|' ? '\n' : ' ');
    } else if (/^(["']).*\1$/.test(value)) {
      value = value.slice(1, -1).replace(/\\"/g, '"');
    }
    fields[kv[1]!.toLowerCase()] = value;
  }
  if (!fields.name || !fields.description) return null;
  return { name: fields.name, description: fields.description, body: m[2]!.replace(/^\r?\n/, '') };
}

export function serializeSkill(s: SkillFile): string {
  const description = /[:#\n"']|^\s|\s$/.test(s.description) ? JSON.stringify(s.description.replace(/\r?\n/g, ' ')) : s.description;
  return `---\nname: ${s.name}\ndescription: ${description}\n---\n\n${s.body.replace(/^\s*\n/, '')}${s.body.endsWith('\n') ? '' : '\n'}`;
}

interface Found extends SkillFile {
  scope: SkillScope;
  dir: string;
  files: string[];
  updatedAt: number;
}

function readDir(root: string, scope: SkillScope): Found[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: Found[] = [];
  for (const e of entries) {
    if (!e.isDirectory() || !SKILL_NAME.test(e.name)) continue;
    const dir = path.join(root, e.name);
    const file = path.join(dir, 'SKILL.md');
    let text: string;
    let st: fs.Stats;
    try {
      text = fs.readFileSync(file, 'utf8');
      st = fs.statSync(file);
    } catch {
      continue;
    }
    const parsed = parseSkill(text);
    if (!parsed) continue;
    const files: string[] = [];
    const walk = (d: string, rel: string) => {
      for (const f of fs.readdirSync(d, { withFileTypes: true })) {
        const r = rel ? `${rel}/${f.name}` : f.name;
        if (f.isDirectory()) walk(path.join(d, f.name), r);
        else if (r !== 'SKILL.md') files.push(r);
        if (files.length > 200) return;
      }
    };
    walk(dir, '');
    // The folder name is the identity; a mismatching `name:` is corrected on save.
    out.push({ ...parsed, name: e.name, scope, dir, files, updatedAt: st.mtimeMs });
  }
  return out;
}

const RANK: Record<SkillScope, number> = { project: 0, global: 1, builtin: 2 };

/**
 * The skill library: built-in, global (~/.cic/skills, versioned with git) and
 * per-project (<repo>/.cic/skills, committed with the project so a team shares
 * them). For a name defined in several scopes the most specific one wins.
 */
export class SkillStore {
  readonly globalDir: string;

  constructor(
    private readonly db: Db,
    cicHome: string,
    private readonly builtinDir: string = BUILTIN_DIR,
  ) {
    this.globalDir = path.join(cicHome, 'skills');
  }

  projectDir(root: string): string {
    return path.join(root, '.cic', 'skills');
  }

  private scopeDir(scope: 'global' | 'project', root: string): string {
    return scope === 'global' ? this.globalDir : this.projectDir(root);
  }

  disabled(projectId: string): Set<string> {
    const row = this.db.prepare('SELECT disabled_skills_json FROM project_settings WHERE project_id = ?').get(projectId) as
      | { disabled_skills_json: string | null }
      | undefined;
    return new Set(row?.disabled_skills_json ? (JSON.parse(row.disabled_skills_json) as string[]) : []);
  }

  setEnabled(projectId: string, name: string, enabled: boolean): void {
    const set = this.disabled(projectId);
    if (enabled) set.delete(name);
    else set.add(name);
    this.db
      .prepare(
        `INSERT INTO project_settings (project_id, disabled_skills_json) VALUES (?, ?)
         ON CONFLICT(project_id) DO UPDATE SET disabled_skills_json = excluded.disabled_skills_json`,
      )
      .run(projectId, JSON.stringify([...set].sort()));
  }

  /** Every skill definition visible to a project, including overridden ones (for the UI). */
  list(projectId: string, root: string): Skill[] {
    const all = [...readDir(this.projectDir(root), 'project'), ...readDir(this.globalDir, 'global'), ...readDir(this.builtinDir, 'builtin')];
    const winner = new Map<string, SkillScope>();
    for (const s of all) {
      const cur = winner.get(s.name);
      if (!cur || RANK[s.scope] < RANK[cur]) winner.set(s.name, s.scope);
    }
    const disabled = this.disabled(projectId);
    return all
      .map((s) => ({
        name: s.name,
        description: s.description,
        body: s.body,
        scope: s.scope,
        files: s.files,
        overriddenBy: winner.get(s.name) !== s.scope ? winner.get(s.name)! : null,
        enabled: !disabled.has(s.name),
        updatedAt: s.updatedAt,
      }))
      .sort((a, b) => a.name.localeCompare(b.name) || RANK[a.scope] - RANK[b.scope]);
  }

  /** The skills an agent in this project actually gets: winners only, enabled only. */
  effective(projectId: string, root: string): (SkillFile & { scope: SkillScope; dir: string })[] {
    const all = [...readDir(this.projectDir(root), 'project'), ...readDir(this.globalDir, 'global'), ...readDir(this.builtinDir, 'builtin')];
    const disabled = this.disabled(projectId);
    const best = new Map<string, Found>();
    for (const s of all) {
      const cur = best.get(s.name);
      if (!cur || RANK[s.scope] < RANK[cur.scope]) best.set(s.name, s);
    }
    return [...best.values()].filter((s) => !disabled.has(s.name)).map(({ name, description, body, scope, dir }) => ({ name, description, body, scope, dir }));
  }

  /** The winning definition of one skill, enabled or not. */
  resolve(projectId: string, root: string, name: string): (SkillFile & { scope: SkillScope; dir: string }) | null {
    const all = [...readDir(this.projectDir(root), 'project'), ...readDir(this.globalDir, 'global'), ...readDir(this.builtinDir, 'builtin')].filter(
      (s) => s.name === name,
    );
    all.sort((a, b) => RANK[a.scope] - RANK[b.scope]);
    const s = all[0];
    return s ? { name: s.name, description: s.description, body: s.body, scope: s.scope, dir: s.dir } : null;
  }

  async save(scope: 'global' | 'project', root: string, skill: SkillFile, previousName?: string): Promise<void> {
    if (!SKILL_NAME.test(skill.name)) throw new RpcError('invalid_params', 'Invalid skill name');
    const base = this.scopeDir(scope, root);
    const dir = path.join(base, skill.name);
    if (previousName && previousName !== skill.name) {
      const old = path.join(base, previousName);
      if (fs.existsSync(dir)) throw new RpcError('conflict', `A ${scope} skill named ${skill.name} already exists`);
      if (fs.existsSync(old)) fs.renameSync(old, dir);
    }
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'SKILL.md'), serializeSkill(skill));
    if (scope === 'global') await this.commitGlobal(`Save ${skill.name}`);
  }

  async delete(scope: 'global' | 'project', root: string, name: string): Promise<boolean> {
    if (!SKILL_NAME.test(name)) return false;
    const dir = path.join(this.scopeDir(scope, root), name);
    if (!fs.existsSync(dir)) return false;
    fs.rmSync(dir, { recursive: true, force: true });
    if (scope === 'global') await this.commitGlobal(`Delete ${name}`); // recoverable from history
    return true;
  }

  // ---------------------------------------------------------------- global history (git)

  private git(args: string[]): Promise<{ code: number; stdout: string }> {
    return new Promise((resolve) => {
      execFile(
        'git',
        ['-c', 'core.autocrlf=false', '-c', 'user.name=CIC', '-c', 'user.email=cic@localhost', '-c', 'commit.gpgsign=false', ...args],
        { cwd: this.globalDir, windowsHide: true, maxBuffer: 16 * 1024 * 1024 },
        (err, stdout) => resolve({ code: err ? 1 : 0, stdout: String(stdout) }),
      );
    });
  }

  private async commitGlobal(message: string): Promise<void> {
    fs.mkdirSync(this.globalDir, { recursive: true });
    if (!fs.existsSync(path.join(this.globalDir, '.git'))) await this.git(['init', '-q']);
    await this.git(['add', '-A']);
    await this.git(['commit', '-q', '--allow-empty-message', '-m', message]);
  }

  async history(name: string): Promise<SkillVersion[]> {
    if (!SKILL_NAME.test(name) || !fs.existsSync(path.join(this.globalDir, '.git'))) return [];
    const r = await this.git(['log', '-50', '--format=%H%x1f%ct%x1f%s', '--', `${name}/`]);
    return r.stdout
      .split('\n')
      .filter((l) => l.includes('\x1f'))
      .map((l) => {
        const [id, ct, msg] = l.split('\x1f');
        return { id: id!, at: Number(ct) * 1000, message: msg ?? '' };
      });
  }

  async restore(name: string, versionId: string): Promise<void> {
    if (!SKILL_NAME.test(name) || !/^[0-9a-f]{7,64}$/.test(versionId)) throw new RpcError('invalid_params', 'Invalid version');
    // Take the folder as it was in that version (a "Delete" commit has no content: use its parent).
    let r = await this.git(['checkout', versionId, '--', `${name}/`]);
    if (r.code !== 0) r = await this.git(['checkout', `${versionId}^`, '--', `${name}/`]);
    if (r.code !== 0) throw new RpcError('not_found', 'That version does not contain this skill');
    await this.commitGlobal(`Restore ${name} from ${versionId.slice(0, 8)}`);
  }
}

/** Fill {{task.x}} / {{branch}} placeholders in a role skill. */
export function renderTemplate(body: string, vars: Record<string, string>): string {
  return body.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_m, key: string) => vars[key] ?? '');
}
