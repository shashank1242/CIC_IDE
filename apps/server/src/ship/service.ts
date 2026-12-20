import { execFile } from 'node:child_process';
import { Entry } from '@napi-rs/keyring';
import { Topics, agentWords, type FileChange, type GitProvider, type Pane, type Project, type ShipGate, type ShipStatus, type Task, type Together } from '@cic/protocol';
import type { Db } from '../db.js';
import { RpcError } from '../errors.js';
import type { Hub } from '../hub.js';
import type { ProjectRegistry } from '../projects/registry.js';
import crypto from 'node:crypto';
import path from 'node:path';
import { addDetachedWorktree, differsFromCommit, git, pick, removeWorktree, sameFiles } from '../agents/git.js';
import { which } from '../agents/profiles.js';
import type { AgentStore } from '../agents/store.js';
import { WEAKENING } from '../review/integrity.js';
import { NEEDS_PERSON } from '../review/sensitive.js';
import type { ReviewService } from '../review/service.js';
import { evidenceLine } from '../review/checks.js';
import { parseRepoUrl } from '../repos/url.js';

const KEYCHAIN_SERVICE = 'cic-ide';
const KEYCHAIN_ACCOUNT = 'github-token';

export interface ShipDeps {
  db: Db;
  hub: Hub;
  projects: ProjectRegistry;
  agents: AgentStore;
  review: ReviewService;
  /** Where CIC puts its git worktrees. */
  worktreesRoot: string;
  /** A copy that started from unmerged work now starts from this commit of the main checkout. */
  setBase: (project: Project, paneId: string, baseRef: string) => void;
  /** GitHub REST API base (tests point this at a local fake). */
  githubApi?: string;
  /** Token store (tests inject an in-memory one instead of the OS keychain). */
  tokens?: { get(): string | null; set(token: string): void; delete(): void };
  /** Remember who did what. */
  audit?: (userId: string, action: string, detail: string) => void;
}

/** The person shipping. */
export interface By {
  userId: string;
  name: string;
}

const keychain = {
  get: (): string | null => {
    try {
      return new Entry(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT).getPassword() ?? null;
    } catch {
      return null;
    }
  },
  set: (token: string) => new Entry(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT).setPassword(token),
  delete: () => {
    try {
      new Entry(KEYCHAIN_SERVICE, KEYCHAIN_ACCOUNT).deletePassword();
    } catch {
      // nothing stored
    }
  },
};

function run(file: string, args: string[], cwd: string, input?: string): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = execFile(file, args, { cwd, windowsHide: true, timeout: 120_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GH_PROMPT_DISABLED: '1' } }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : 1) : 0;
      resolve({ code, stdout: String(stdout), stderr: String(stderr) });
    });
    if (input !== undefined) {
      child.stdin?.write(input);
      child.stdin?.end();
    }
  });
}

export { agentWords };

/** A commit message from the task, what changed, and what CIC knows of the checks and approval now. */
export function commitMessage(task: Task | null, gate: ShipGate, evidence: string | null, changes: FileChange[]): string {
  const lines = [task ? `${task.title} (T-${task.number})` : 'Agent changes', ''];
  const words = agentWords(task?.summary ?? null);
  if (words) lines.push(words, '');
  if (changes.length) {
    const verb = { added: 'Added', modified: 'Changed', deleted: 'Deleted', renamed: 'Renamed' } as const;
    const shown = changes.slice(0, 12);
    lines.push(...shown.map((c) => `- ${verb[c.status]} ${c.file}`));
    if (changes.length > shown.length) lines.push(`- and ${changes.length - shown.length} more files`);
    lines.push('');
  }
  lines.push(`Checks: ${gate.checks === 'verified' ? 'passed' : gate.checks.replace(/_/g, ' ')}${evidence ? ` (${evidence})` : ''}`);
  if (gate.approvedBy) lines.push(`Approved by: ${gate.approvedBy}`);
  return lines.join('\n');
}

/** Git refuses to commit or merge as nobody. Say so up front, before anything is touched. */
async function requireIdentity(cwd: string): Promise<void> {
  for (const who of ['GIT_AUTHOR_IDENT', 'GIT_COMMITTER_IDENT']) {
    if ((await git(cwd, ['var', who])).code !== 0) {
      throw new RpcError(
        'invalid_params',
        'Git does not know who you are yet, so it cannot commit. On the computer running CIC, run these two commands in a terminal, then try again: git config --global user.name "Your Name" and git config --global user.email "you@example.com"',
      );
    }
  }
}

/** Merge into `dir`, or leave it as it was and say why not. */
async function mergeInto(dir: string, work: string, message: string): Promise<void> {
  // (merge has no stdin message option; execFile passes -m safely without a shell)
  const m = await run('git', ['merge', '--no-ff', '-m', message, work], dir);
  if (m.code === 0) return;
  const clash = (await git(dir, ['ls-files', '--unmerged'])).stdout.trim() !== '';
  await git(dir, ['merge', '--abort']);
  const said = (clash ? m.stdout || m.stderr : m.stderr || m.stdout).trim().slice(0, 800);
  throw new RpcError('conflict', `${clash ? 'Merge conflict' : 'Git could not merge'}, nothing was changed: ${said}`);
}

/** Commit, gate, push, PR, merge: getting an agent's verified work into the codebase. */
export class ShipService {
  private readonly tokens: NonNullable<ShipDeps['tokens']>;

  constructor(private readonly d: ShipDeps) {
    this.tokens = d.tokens ?? keychain;
  }

  // ---------------------------------------------------------------- provider

  private setting(key: string): string | null {
    const r = this.d.db.prepare('SELECT value FROM app_settings WHERE key = ?').get(key) as { value: string } | undefined;
    return r?.value ?? null;
  }

  private setSetting(key: string, value: string): void {
    this.d.db.prepare('INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
  }

  async provider(): Promise<GitProvider> {
    const kind = (this.setting('git.provider') as GitProvider['kind'] | null) ?? 'gh';
    if (kind === 'api') {
      const has = Boolean(this.tokens.get());
      return { kind, ready: has, detail: has ? 'GitHub token stored in the OS keychain.' : 'No token yet: add a GitHub token with repo access.' };
    }
    const gh = which('gh');
    if (!gh) return { kind, ready: false, detail: 'GitHub CLI not found. Install it from https://cli.github.com, run `gh auth login`, then restart CIC.' };
    const st = await run(gh, ['auth', 'status'], process.cwd());
    return st.code === 0
      ? { kind, ready: true, detail: 'GitHub CLI is signed in.' }
      : { kind, ready: false, detail: 'GitHub CLI is installed but not signed in: run `gh auth login` in a terminal.' };
  }

  setProvider(kind: GitProvider['kind']): Promise<GitProvider> {
    this.setSetting('git.provider', kind);
    return this.provider();
  }

  setToken(token: string): Promise<GitProvider> {
    if (!/^[A-Za-z0-9_]+$/.test(token)) throw new RpcError('invalid_params', 'That does not look like a GitHub token.');
    this.tokens.set(token);
    return this.provider();
  }

  deleteToken(): Promise<GitProvider> {
    this.tokens.delete();
    return this.provider();
  }

  // ---------------------------------------------------------------- status

  private pane(paneId: string): Pane {
    const pane = this.d.agents.requirePane(paneId);
    if (pane.role !== 'worker') throw new RpcError('invalid_params', 'Only worker panes ship code.');
    if (!pane.isolated || !pane.branch) throw new RpcError('invalid_params', 'This pane works in the shared project folder, not on its own branch: commit from your own tools.');
    const project = this.d.projects.get(pane.projectId);
    if (!project?.trusted) throw new RpcError('forbidden', 'Trust this project before shipping from it.');
    return pane;
  }

  private task(pane: Pane): Task | null {
    return this.d.agents.listTasks(pane.projectId).filter((t) => t.paneId === pane.id && t.status !== 'cancelled').at(-1) ?? null;
  }

  async gate(pane: Pane): Promise<ShipGate> {
    const { state, signature, smells } = await this.d.review.status(pane);
    const approval = this.d.review.approval(pane, this.task(pane), signature);
    const approvedBy = approval.by;
    const reasons: string[] = [];
    const before = pane.buildsOn ? this.d.agents.task(pane.buildsOn) : null;
    if (before && before.status !== 'shipped') {
      reasons.push(before.status === 'cancelled' ? `This builds on T-${before.number} “${before.title}”, which was cancelled. Tell the agent to do without it.` : `This builds on T-${before.number} “${before.title}”. Ship that first, or ship the two together.`);
    }
    if (state === 'checks_altered') {
      // Passing checks prove less when the change also touched the checks: an agent's word isn't enough.
      if (!approval.person) {
        const files = [...new Set(smells.filter((s) => WEAKENING.has(s.rule)).map((s) => s.file))];
        reasons.push(`This change also alters the tests or how they run (${files.slice(0, 5).join(', ')}${files.length > 5 ? ', …' : ''}), so a person has to approve it.`);
      }
    } else if (state !== 'verified') {
      reasons.push(
        state === 'never_checked' ? 'Checks have not run on this code.'
          : state === 'failed' ? 'The latest checks failed.'
            : state === 'checked_then_edited' ? 'The code changed after the last checks.'
              : 'There are no changes to ship.',
      );
    }
    const risky = approval.person ? [] : smells.filter((s) => NEEDS_PERSON.has(s.rule));
    if (risky.length) {
      const what = risky.slice(0, 3).map((s) => `${s.file}: ${s.message}`).join('; ');
      reasons.push(`Only a person can approve this change (${what}${risky.length > 3 ? `; and ${risky.length - 3} more` : ''}).`);
    }
    if (approval.reason && !(reasons.length && (state === 'checks_altered' || risky.length))) reasons.push(approval.reason);
    const needsApproval = !approval.person && (!approvedBy || state === 'checks_altered' || risky.length > 0);
    return { checks: state, approved: Boolean(approvedBy), approvedBy, needsApproval, ok: reasons.length === 0, reasons };
  }

  /** Panes whose finished work still needs approving, as the code is now. One whose folder is gone doesn't hide the others. */
  async waiting(projectId: string): Promise<string[]> {
    const out: string[] = [];
    for (const pane of this.d.agents.listPanes(projectId)) {
      const status = pane.role === 'worker' ? this.task(pane)?.status : undefined;
      // Work in the project folder itself doesn't ship from here, and that folder keeps changing: approving it once is enough.
      if (status !== 'verifying' && !(status === 'approved' && pane.isolated)) continue;
      try {
        const gate = await this.gate(pane);
        if (gate.needsApproval && gate.checks !== 'no_changes') out.push(pane.id);
      } catch {
        // Its folder is gone, say. The others still show.
      }
    }
    return out;
  }

  private async requireGate(pane: Pane, override: string | undefined): Promise<ShipGate> {
    const gate = await this.gate(pane);
    if (!gate.ok && !override) throw new RpcError('forbidden', `Ship gate: ${gate.reasons.join(' ')} Fix this, or ship with an override reason.`);
    return gate;
  }

  /**
   * The commit that would ship, after making sure it holds exactly the files that were
   * checked and reviewed. `git status` can't be asked: it skips files it was told to skip.
   */
  private async checkedCommit(pane: Pane): Promise<string> {
    const commit = (await git(pane.cwd, ['rev-parse', 'HEAD'])).stdout.trim();
    const differing = await differsFromCommit(pane.cwd, commit);
    if (differing.length) {
      throw new RpcError('invalid_params', `Commit the changes first. These files are not the same as in the last commit, so it isn't what was checked: ${differing.slice(0, 5).join(', ')}${differing.length > 5 ? ', …' : ''}`);
    }
    return commit;
  }

  private log(pane: Pane, action: string, by: By | undefined, gate: ShipGate, override: string | undefined): void {
    if (!by) return;
    const title = this.task(pane)?.title ?? pane.title;
    if (override && !gate.ok) this.d.audit?.(by.userId, 'ship.override', `${action} “${title}”: ${override} (${gate.reasons.join(' ')})`);
    else this.d.audit?.(by.userId, `ship.${action}`, title);
  }

  private async baseBranch(root: string): Promise<string | null> {
    const origin = await git(root, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']);
    if (origin.code === 0 && origin.stdout.trim()) return origin.stdout.trim().replace(/^origin\//, '');
    const head = await git(root, ['rev-parse', '--abbrev-ref', 'HEAD']);
    return head.code === 0 && head.stdout.trim() !== 'HEAD' ? head.stdout.trim() : null;
  }

  private async remote(root: string): Promise<ShipStatus['remote']> {
    const r = await git(root, ['remote', 'get-url', 'origin']);
    if (r.code !== 0 || !r.stdout.trim()) return null;
    const url = r.stdout.trim();
    let github: { owner: string; repo: string } | null = null;
    try {
      const parsed = parseRepoUrl(url);
      if (parsed.host === 'github.com' && parsed.segments.length === 2) github = { owner: parsed.segments[0]!, repo: parsed.segments[1]! };
    } catch {
      // not a URL we understand (e.g. a local path remote)
    }
    return { url, github };
  }

  message(task: Task | null, gate: ShipGate, evidence: string | null, changes: FileChange[] = []): string {
    return commitMessage(task, gate, evidence, changes);
  }

  async status(paneId: string): Promise<ShipStatus> {
    const pane = this.pane(paneId);
    const project = this.d.projects.get(pane.projectId)!;
    const [gate, review, base, remote, porcelain, provider] = await Promise.all([
      this.gate(pane),
      this.d.review.status(pane),
      this.baseBranch(project.root),
      this.remote(project.root),
      git(pane.cwd, ['status', '--porcelain']),
      this.provider(),
    ]);
    const ahead = pane.baseRef ? await git(pane.cwd, ['rev-list', '--count', `${pane.baseRef}..HEAD`]) : null;
    const upstream = await git(pane.cwd, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']);
    const task = this.task(pane);
    return {
      paneId,
      taskId: task?.id ?? null,
      branch: pane.branch,
      base,
      remote,
      uncommitted: porcelain.stdout.split('\n').filter(Boolean).length,
      ahead: ahead && ahead.code === 0 ? Number(ahead.stdout.trim()) : 0,
      pushed: upstream.code === 0,
      prUrl: task?.prUrl ?? null,
      gate,
      provider,
      message: this.message(task, gate, review.evidence, review.changes),
      together: await this.together(pane),
    };
  }

  // ---------------------------------------------------------------- together

  /**
   * This pane's task and the unshipped tasks it builds on, oldest first. Work that only compiles with what it builds on
   * can't pass its checks alone, so these ship as one: checked once combined, approved once, merged in order.
   */
  private chain(pane: Pane): { pane: Pane; task: Task }[] {
    const own = this.task(pane);
    if (!own) throw new RpcError('invalid_params', 'This work belongs to no task. Give the agent a task first.');
    const out = [{ pane, task: own }];
    for (let next = pane.buildsOn; next; ) {
      const task = this.d.agents.task(next);
      if (!task || task.status === 'shipped') break;
      const name = `T-${task.number} “${task.title}”`;
      if (task.status === 'cancelled') throw new RpcError('invalid_params', `This builds on ${name}, which was cancelled. Tell the agent to do without it.`);
      const under = task.paneId ? this.d.agents.pane(task.paneId) : null;
      if (!under || under.role !== 'worker' || !under.isolated || !under.branch) throw new RpcError('invalid_params', `This builds on ${name}, which has no branch of its own to ship.`);
      if (this.task(under)?.id !== task.id) throw new RpcError('invalid_params', `The agent of ${name} has gone on to other work since. Ship ${name} on its own first.`);
      if (out.some((o) => o.pane.id === under.id) || out.length >= 10) throw new RpcError('invalid_params', 'These tasks build on each other in a circle, so they cannot be put in order.');
      out.unshift({ pane: under, task });
      next = under.buildsOn;
    }
    return out;
  }

  /** What shipping together needs, or null when this work builds on nothing unshipped. */
  async together(pane: Pane): Promise<Together | null> {
    if (!pane.buildsOn) return null;
    let chain: { pane: Pane; task: Task }[];
    try {
      chain = this.chain(pane);
    } catch (err) {
      return { parts: [], ok: false, needsApproval: false, reasons: [(err as Error).message] };
    }
    if (chain.length < 2) return null;
    const reasons: string[] = [];
    let needsApproval = false;
    const parts: Together['parts'] = [];
    for (const { pane: p, task } of chain) {
      const name = `T-${task.number} “${task.title}”`;
      const { state, signature, smells } = await this.d.review.status(p);
      const approval = this.d.review.approval(p, task, signature);
      // The same rule as for one task: some changes need a person, whatever an agent said.
      const personNeeded = state === 'checks_altered' || smells.some((s) => NEEDS_PERSON.has(s.rule));
      if (!(approval.person || (approval.by && !personNeeded))) needsApproval = true;
      const uncommitted = (await git(p.cwd, ['status', '--porcelain'])).stdout.split('\n').filter(Boolean).length;
      if (state === 'no_changes') reasons.push(`${name} has no changes to ship.`);
      else if (uncommitted) reasons.push(`Commit ${name} first.`);
      parts.push({ taskId: task.id, number: task.number, title: task.title, paneId: p.id, signature, approvedBy: approval.by, uncommitted });
    }
    if (needsApproval) reasons.push(`Not approved yet. One approval covers ${parts.map((x) => `T-${x.number}`).join(' and ')}.`);
    return { parts, ok: reasons.length === 0, needsApproval, reasons };
  }

  /** A person approves this work and all it builds on at once, each exactly as it is now. */
  async approveTogether(paneId: string, signatures: (string | null)[], by: By): Promise<{ approved: string[] }> {
    const chain = this.chain(this.pane(paneId));
    if (chain.length < 2) throw new RpcError('invalid_params', 'This work builds on nothing that is not shipped yet. Approve it on its own.');
    const now = await Promise.all(chain.map((c) => this.d.review.signature(c.pane)));
    if (now.length !== signatures.length || now.some((s, i) => !s || s !== signatures[i])) {
      throw new RpcError('conflict', 'The code changed since you looked at it. Look at the changes again, then approve.');
    }
    chain.forEach(({ task }, i) => this.d.hub.broadcast(Topics.taskChanged, this.d.agents.updateTask(task.id, { status: 'approved', approvedBy: by.name, approvedSignature: now[i]! })));
    this.d.audit?.(by.userId, 'ship.approve', `together: ${chain.map((c) => `T-${c.task.number} “${c.task.title}”`).join(', ')}`);
    return { approved: chain.map((c) => c.task.id) };
  }

  /**
   * Merge this work and all it builds on, oldest first, in a throwaway worktree; run the checks once on the result; only
   * then move the main checkout there. There is no override: none of it was checked on its own.
   */
  async mergeTogether(paneId: string, base: string, by?: By): Promise<{ commit: string; shipped: string[] }> {
    const pane = this.pane(paneId);
    const together = await this.together(pane);
    if (!together) throw new RpcError('invalid_params', 'This work builds on nothing that is not shipped yet. Merge it on its own.');
    if (!together.ok) throw new RpcError('forbidden', `Ship gate: ${together.reasons.join(' ')}`);
    const chain = this.chain(pane);
    if (chain.map((c) => c.task.id).join() !== together.parts.map((p) => p.taskId).join()) throw new RpcError('conflict', 'The tasks changed while you looked. Try again.');
    const project = this.d.projects.get(pane.projectId)!;
    const root = project.root;
    await requireIdentity(root);
    const works: string[] = [];
    for (const c of chain) works.push(await this.checkedCommit(c.pane));
    const head = await git(root, ['rev-parse', '--abbrev-ref', 'HEAD']);
    if (head.stdout.trim() !== base) throw new RpcError('conflict', `The main checkout is on "${head.stdout.trim()}", not "${base}". Switch it to ${base} first.`);
    if ((await git(root, ['status', '--porcelain', '--untracked-files=no'])).stdout.trim()) throw new RpcError('conflict', 'The main checkout has uncommitted changes. Commit or stash them first.');
    const names = chain.map((c) => `T-${c.task.number}`).join(' and ');
    const start = (await git(root, ['rev-parse', 'HEAD'])).stdout.trim();
    const dir = path.join(this.d.worktreesRoot, project.id, `merge-${crypto.randomUUID().slice(0, 8)}`);
    try {
      await addDetachedWorktree(root, dir, start);
      for (const [i, c] of chain.entries()) {
        const message = `Merge ${c.pane.branch} (T-${c.task.number}, shipped together with ${names})`;
        const before = (await git(dir, ['rev-parse', 'HEAD'])).stdout.trim();
        if (c.pane.buildsOn) await this.ownPart(c.pane, dir, works[i]!, before, base, message);
        else await mergeInto(dir, works[i]!, message);
      }
      const merged = (await git(dir, ['rev-parse', 'HEAD'])).stdout.trim();
      const checks = await this.d.review.checkMerge(project, pane, dir, base, `Checks on ${names} together, merged with the latest ${base}.`);
      if (checks.status !== 'passed') {
        throw new RpcError('conflict', `The checks fail on ${names} together with the latest ${base} (${evidenceLine(checks.results) ?? 'no output'}). ${base} was not changed.`);
      }
      const ff = await run('git', ['merge', '--ff-only', merged], root);
      const now = (await git(root, ['rev-parse', 'HEAD'])).stdout.trim();
      if (ff.code !== 0 || now !== merged) throw new RpcError('conflict', `${base} changed while the merge was being checked, so nothing was merged. Try again.`);
      for (const c of chain) if (c.pane.buildsOn && (await git(c.pane.cwd, ['reset', '--keep', merged])).code === 0) this.d.setBase(project, c.pane.id, start);
    } finally {
      await this.d.review.setup.forget(dir);
      await removeWorktree(root, dir, null, this.d.worktreesRoot).catch(() => undefined);
    }
    if (by) this.d.audit?.(by.userId, 'ship.merge', `together: ${chain.map((c) => `T-${c.task.number} “${c.task.title}”`).join(', ')}`);
    for (const c of chain) this.markShipped(c.pane, {});
    return { commit: (await git(root, ['rev-parse', 'HEAD'])).stdout.trim(), shipped: chain.map((c) => c.task.id) };
  }

  // ---------------------------------------------------------------- actions

  async commit(paneId: string, message: string): Promise<{ commit: string; files: number }> {
    const pane = this.pane(paneId);
    await requireIdentity(pane.cwd);
    const add = await git(pane.cwd, ['add', '-A']);
    if (add.code !== 0) throw new RpcError('internal', `git add failed: ${add.stderr.trim()}`);
    const staged = await git(pane.cwd, ['diff', '--cached', '--name-only']);
    const files = staged.stdout.split('\n').filter(Boolean).length;
    if (files === 0) throw new RpcError('invalid_params', 'Nothing to commit.');
    // Trusted project: its own commit hooks (pre-commit, lint) run as usual.
    const c = await run('git', ['commit', '-q', '-F', '-'], pane.cwd, message);
    if (c.code !== 0) throw new RpcError('internal', `git commit failed: ${(c.stderr || c.stdout).trim().slice(0, 800)}`);
    const head = await git(pane.cwd, ['rev-parse', 'HEAD']);
    return { commit: head.stdout.trim(), files };
  }

  async push(paneId: string, override?: string, by?: By): Promise<{ branch: string; output: string }> {
    const pane = this.pane(paneId);
    const gate = await this.requireGate(pane, override);
    const commit = await this.checkedCommit(pane);
    const r = await git(pane.cwd, ['push', 'origin', `${commit}:refs/heads/${pane.branch}`], 180_000);
    if (r.code !== 0) throw new RpcError('internal', `git push failed: ${(r.stderr || r.stdout).trim().slice(0, 800)}`);
    await git(pane.cwd, ['branch', `--set-upstream-to=origin/${pane.branch}`]);
    this.log(pane, 'push', by, gate, override);
    return { branch: pane.branch!, output: (r.stderr || r.stdout).trim().slice(0, 2000) };
  }

  async pr(paneId: string, opts: { base: string; title: string; body: string; override?: string; draft?: boolean; by?: By }): Promise<{ url: string }> {
    const pane = this.pane(paneId);
    const gate = await this.requireGate(pane, opts.override);
    const project = this.d.projects.get(pane.projectId)!;
    const remote = await this.remote(project.root);
    if (!remote?.github) throw new RpcError('invalid_params', 'Pull requests need a github.com "origin" remote.');
    const upstream = await git(pane.cwd, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']);
    if (upstream.code !== 0) throw new RpcError('invalid_params', 'Push the branch first.');
    const commit = await this.checkedCommit(pane);
    if ((await git(pane.cwd, ['rev-parse', '@{u}'])).stdout.trim() !== commit) throw new RpcError('invalid_params', 'The pushed branch is not the version that was checked. Push again first.');
    const body = opts.override && !gate.ok ? `${opts.body}\n\n> Shipped past the CIC gate${opts.by ? ` by ${opts.by.name}` : ''}: ${opts.override}\n> (${gate.reasons.join(' ')})` : opts.body;
    const provider = await this.provider();
    if (!provider.ready) throw new RpcError('invalid_params', provider.detail);
    let url: string;
    if (provider.kind === 'gh') {
      const args = ['pr', 'create', '--repo', `${remote.github.owner}/${remote.github.repo}`, '--base', opts.base, '--head', pane.branch!, '--title', opts.title, '--body-file', '-'];
      if (opts.draft) args.push('--draft');
      const r = await run(which('gh')!, args, pane.cwd, body);
      if (r.code !== 0) throw new RpcError('internal', `gh pr create failed: ${(r.stderr || r.stdout).trim().slice(0, 800)}`);
      url = r.stdout.trim().split('\n').at(-1)!;
    } else {
      const token = this.tokens.get();
      if (!token) throw new RpcError('invalid_params', 'No GitHub token stored.');
      const api = this.d.githubApi ?? 'https://api.github.com';
      const res = await fetch(`${api}/repos/${encodeURIComponent(remote.github.owner)}/${encodeURIComponent(remote.github.repo)}/pulls`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'content-type': 'application/json', 'x-github-api-version': '2022-11-28', 'user-agent': 'cic-ide' },
        body: JSON.stringify({ title: opts.title, head: pane.branch, base: opts.base, body, draft: Boolean(opts.draft) }),
      });
      const json = (await res.json().catch(() => ({}))) as { html_url?: string; message?: string; errors?: { message?: string }[] };
      if (!res.ok || !json.html_url) {
        throw new RpcError('internal', `GitHub refused the pull request (${res.status}): ${json.message ?? ''} ${json.errors?.map((e) => e.message).join('; ') ?? ''}`.trim());
      }
      url = json.html_url;
    }
    this.log(pane, 'pr', opts.by, gate, opts.override);
    this.markShipped(pane, { prUrl: url });
    return { url };
  }

  async merge(paneId: string, base: string, override?: string, by?: By): Promise<{ commit: string }> {
    const pane = this.pane(paneId);
    const gate = await this.requireGate(pane, override);
    const project = this.d.projects.get(pane.projectId)!;
    const root = project.root;
    await requireIdentity(root);
    // Merge this commit, not the branch: the branch could move while we look.
    const work = await this.checkedCommit(pane);
    const head = await git(root, ['rev-parse', '--abbrev-ref', 'HEAD']);
    if (head.stdout.trim() !== base) throw new RpcError('conflict', `The main checkout is on "${head.stdout.trim()}", not "${base}". Switch it to ${base} first.`);
    const dirtyRoot = await git(root, ['status', '--porcelain', '--untracked-files=no']);
    if (dirtyRoot.stdout.trim()) throw new RpcError('conflict', 'The main checkout has uncommitted changes. Commit or stash them first.');
    const message = `Merge ${pane.branch}${override ? `\n\nShipped past the CIC gate${by ? ` by ${by.name}` : ''}: ${override}` : ''}`;
    // When main hasn't moved since this work started, the merged code is the code that was checked.
    const upToDate = (await git(root, ['merge-base', '--is-ancestor', 'HEAD', work])).code === 0;
    if (pane.buildsOn || (!upToDate && !override)) await this.mergeChecked(pane, work, root, base, message, Boolean(override));
    else await mergeInto(root, work, message);
    const commit = (await git(root, ['rev-parse', 'HEAD'])).stdout.trim();
    this.log(pane, 'merge', by, gate, override);
    this.markShipped(pane, {});
    return { commit };
  }

  /** Merge in a throwaway worktree, run the checks there, and only then move the main checkout to the result. */
  private async mergeChecked(pane: Pane, work: string, root: string, base: string, message: string, unchecked: boolean): Promise<void> {
    const project = this.d.projects.get(pane.projectId)!;
    const start = (await git(root, ['rev-parse', 'HEAD'])).stdout.trim();
    const dir = path.join(this.d.worktreesRoot, project.id, `merge-${crypto.randomUUID().slice(0, 8)}`);
    try {
      await addDetachedWorktree(root, dir, start);
      if (pane.buildsOn) await this.ownPart(pane, dir, work, start, base, message);
      else await mergeInto(dir, work, message);
      const merged = (await git(dir, ['rev-parse', 'HEAD'])).stdout.trim();
      // Often true for work that started from what was merged just before it: this very code was checked already.
      const known = unchecked || (await sameFiles(dir, merged, work));
      const checks = known ? null : await this.d.review.checkMerge(project, pane, dir, base);
      if (checks && checks.status !== 'passed') {
        throw new RpcError(
          'conflict',
          `This work passes on its own, but the checks fail once it is put together with the latest ${base} (${evidenceLine(checks.results) ?? 'no output'}). ${base} was not changed. Ask the agent to merge ${base} into its branch and fix it.`,
        );
      }
      const ff = await run('git', ['merge', '--ff-only', merged], root);
      const now = (await git(root, ['rev-parse', 'HEAD'])).stdout.trim();
      if (ff.code !== 0 || now !== merged) throw new RpcError('conflict', `${base} changed while the merge was being checked, so nothing was merged. Try again.`);
      // Its branch still holds the other task as it was when this one began. All of it is in the main checkout now.
      if (pane.buildsOn && (await git(pane.cwd, ['reset', '--keep', merged])).code === 0) this.d.setBase(project, pane.id, start);
    } finally {
      await this.d.review.setup.forget(dir);
      await removeWorktree(root, dir, null, this.d.worktreesRoot).catch(() => undefined);
    }
  }

  /**
   * Work that started from another task's unmerged code: merge only what it changed itself. The other task may have
   * shipped in a later version, and nobody reviewed the one in here as part of this work.
   */
  private async ownPart(pane: Pane, dir: string, work: string, start: string, base: string, message: string): Promise<void> {
    const clash = await pick(dir, pane.baseRef!, work);
    if (clash.length) {
      const before = this.d.agents.task(pane.buildsOn!);
      throw new RpcError('conflict', `Merge conflict with the latest ${base} in ${clash.slice(0, 5).join(', ')}, nothing was changed. Ask the agent to bring the merged code into its copy with cic_build_on T-${before?.number ?? '?'} and to settle the conflicts.`);
    }
    const r = await git(dir, ['commit-tree', 'HEAD^{tree}', '-p', start, '-p', 'HEAD', '-m', message]);
    if (r.code !== 0 || (await git(dir, ['reset', '-q', '--hard', r.stdout.trim()])).code !== 0) throw new RpcError('internal', `git could not write the merge: ${r.stderr.trim()}`);
  }

  private markShipped(pane: Pane, patch: { prUrl?: string }) {
    const task = this.task(pane);
    if (!task) return;
    this.d.hub.broadcast(Topics.taskChanged, this.d.agents.updateTask(task.id, { status: 'shipped', ...(patch.prUrl ? { prUrl: patch.prUrl } : {}) }));
  }
}
