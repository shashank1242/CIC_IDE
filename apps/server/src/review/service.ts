import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  Topics,
  type CheckRun,
  type FileChange,
  type Finding,
  type Pane,
  type Project,
  type Report,
  type Review,
  type Smell,
  type Task,
  type VerificationState,
  type Proof,
} from '@cic/protocol';
import type { Db } from '../db.js';
import { insideProject } from '../edit.js';
import { RpcError } from '../errors.js';
import type { GraphService } from '../graph.js';
import type { Hub } from '../hub.js';
import type { IndexService } from '../indexing/service.js';
import type { IndexStore } from '../indexing/store.js';
import type { ProjectRegistry } from '../projects/registry.js';
import { snippetsForRanges } from '../agents/activity.js';
import { addDetachedWorktree, git, patchRanges, removeWorktree, worktreeChanges } from '../agents/git.js';
import type { PaneNotices } from '../agents/notices.js';
import type { PaneManager } from '../agents/panes.js';
import type { AgentStore } from '../agents/store.js';
import { ChecksSettings, evidenceLine, parseLocations, runCommand } from './checks.js';
import { WEAKENING, checkDefinitionChanges } from './integrity.js';
import { WorktreeSetup } from './setup.js';
import { ShadowHistory } from './shadow.js';
import { reviewFeedbackPrompt, reviewerPrompt, verifierPrompt } from './skills.js';
import { sensitiveChanges } from './sensitive.js';
import { detectSmells, parseUnifiedDiff } from './smells.js';
import { renderTemplate } from '../skills/store.js';

const PROSE_OR_CONFIG = /\.(md|mdx|rst|txt|json|ya?ml|toml|ini|cfg|lock)$/i;

export interface ReviewDeps {
  db: Db;
  hub: Hub;
  projects: ProjectRegistry;
  agents: AgentStore;
  panes: PaneManager;
  index: IndexService;
  indexStore: IndexStore;
  graph: GraphService;
  cicHome: string;
  notices: PaneNotices;
  log: { warn(obj: unknown, msg?: string): void };
  /** Role skills (cic-verifier / cic-reviewer) shape the verifier and reviewer prompts. */
  skills?: import('../skills/store.js').SkillStore;
  /** Pane keyboard locks: automatic text waits until nobody is typing in the pane. */
  live?: import('../team/live.js').LiveTeam;
}

interface RunRow {
  id: string; project_id: string; pane_id: string | null; task_id: string | null; signature: string | null;
  status: CheckRun['status']; started_at: number; finished_at: number | null; results_json: string; note: string | null;
}
interface ReportRow {
  id: string; project_id: string; task_id: string | null; pane_id: string | null; author: string;
  kind: Report['kind']; verdict: Report['verdict']; summary: string; findings_json: string; created_at: number; signature: string | null;
}

const toRun = (r: RunRow): CheckRun => ({
  id: r.id, projectId: r.project_id, paneId: r.pane_id, taskId: r.task_id, signature: r.signature, status: r.status, note: r.note ?? null,
  startedAt: Number(r.started_at), finishedAt: r.finished_at === null ? null : Number(r.finished_at), results: JSON.parse(r.results_json),
});
const toReport = (r: ReportRow): Report => ({
  id: r.id, projectId: r.project_id, taskId: r.task_id, paneId: r.pane_id, author: r.author, kind: r.kind,
  verdict: r.verdict, summary: r.summary, findings: JSON.parse(r.findings_json), signature: r.signature ?? null, createdAt: Number(r.created_at),
});

/** Changed places shown per file: past this many the file is simply changed. */
const MARKS = 400;

interface Inspection {
  changes: FileChange[];
  smells: Smell[];
  /** Changed lines of each file, as ranges with both ends included. */
  lines: Map<string, [number, number][]>;
}

/** Checks, verification state, smells, reports, history and verifier/reviewer agents. */
export class ReviewService {
  readonly shadow: ShadowHistory;
  readonly settings: ChecksSettings;
  readonly setup: WorktreeSetup;
  private closed = false;
  private readonly inspections = new Map<string, { key: string; result: Promise<Inspection> }>();
  private readonly running = new Map<string, { run: CheckRun; done: Promise<CheckRun> }>();

  constructor(private readonly d: ReviewDeps) {
    this.shadow = new ShadowHistory(path.join(d.cicHome, 'shadow'));
    this.settings = new ChecksSettings(d.db);
    this.setup = new WorktreeSetup(path.join(d.cicHome, 'setup'));
  }

  /** Daemon shutdown: stop installs in progress, and write nothing more. */
  async close(): Promise<void> {
    this.closed = true;
    await this.setup.close();
  }

  /** A pane is being deleted: stop what runs in its folder and drop what CIC kept about it. */
  async forgetPane(pane: Pane): Promise<void> {
    this.inspections.delete(pane.id);
    await this.setup.forget(pane.cwd);
    await this.shadow.removePane(pane.projectId, pane.id);
  }

  // ------------------------------------------------------------ worktree setup

  /**
   * Install the project's dependencies in a pane's own worktree if that hasn't happened yet.
   * Resolves to the failed result, or null when the worktree is ready to use.
   */
  async prepare(project: Project, pane: Pane): Promise<Omit<CheckRun['results'][number], 'locations'> | null> {
    if (!pane.isolated || !project.trusted) return null;
    const { setup: command } = this.settings.get(project.id, project.root);
    const run = this.setup.ensure(pane.cwd, command);
    if (!run) {
      if (command) this.d.notices.update(pane, { setup: { state: 'ok', command, output: '' } });
      return null;
    }
    this.d.notices.update(pane, { setup: { state: 'running', command: command!, output: '' } });
    const r = await run;
    const ok = r.exitCode === 0;
    if (!this.closed) this.d.notices.update(pane, { setup: { state: ok ? 'ok' : 'failed', command: r.command, output: ok ? '' : r.output.slice(-3000) } });
    return ok ? null : r;
  }

  private project(id: string): Project {
    const p = this.d.projects.get(id);
    if (!p) throw new RpcError('not_found', `Unknown project: ${id}`);
    return p;
  }

  // ------------------------------------------------------------ snapshots

  /** Snapshot a worker pane's code if it changed (called from the activity poll). */
  async snapshot(pane: Pane): Promise<string | null> {
    if (pane.role !== 'worker') return null;
    try {
      const r = await this.shadow.snapshot(pane.projectId, pane.id, pane.cwd, pane.intent ?? 'edit');
      if (r.created) this.d.hub.broadcast(Topics.paneSnapshot, { paneId: pane.id, projectId: pane.projectId });
      return r.tree;
    } catch (err) {
      this.d.log.warn({ err, pane: pane.id }, 'snapshot failed');
      return null;
    }
  }

  // ------------------------------------------------------------ checks

  /** The pane whose code a pane is looking at: itself, or for verifier/reviewer panes the worker under review. */
  subjectPane(pane: Pane): Pane {
    if (pane.role === 'worker' || !pane.reviewTaskId) return pane;
    const task = this.d.agents.task(pane.reviewTaskId);
    return (task?.paneId && this.d.agents.pane(task.paneId)) || pane;
  }

  /** The pane whose folder holds the code to look at: a verifier's own frozen copy when it has one. */
  codePane(pane: Pane): Pane {
    return pane.reviewSignature ? pane : this.subjectPane(pane);
  }

  lastRun(paneId: string): CheckRun | null {
    const r = this.d.db.prepare('SELECT * FROM check_runs WHERE pane_id = ? ORDER BY started_at DESC LIMIT 1').get(paneId) as RunRow | undefined;
    return r ? toRun(r) : null;
  }

  /** The latest finished run on exactly this code, whoever ran it. */
  private runOn(paneId: string, signature: string | null): CheckRun | null {
    if (!signature) return null;
    const r = this.d.db
      .prepare("SELECT * FROM check_runs WHERE pane_id = ? AND signature = ? AND status IN ('passed', 'failed') ORDER BY started_at DESC LIMIT 1")
      .get(paneId, signature) as RunRow | undefined;
    return r ? toRun(r) : null;
  }

  /** Signature of the code in a pane's folder right now. */
  signature(pane: Pane): Promise<string | null> {
    return this.shadow.tree(pane.projectId, pane.id, pane.cwd);
  }

  /**
   * Start the project's checks in a pane's folder. Resolves once the run is recorded;
   * `done` resolves when every command has finished. A verifier checks its own frozen
   * copy, and the result is recorded for the worker whose code that is.
   */
  async startChecks(project: Project, pane: Pane | null, taskId: string | null): Promise<{ run: CheckRun; done: Promise<CheckRun> }> {
    if (!project.trusted) throw new RpcError('forbidden', 'Trust this project before running its checks.');
    const cfg = this.settings.get(project.id, project.root);
    if (cfg.checks.length === 0) {
      throw new RpcError('invalid_params', 'No checks configured. Add test/lint commands in Settings or a cic.config.json.');
    }
    const key = pane?.id ?? project.id;
    const existing = this.running.get(key);
    if (existing) return existing;
    const cwd = pane?.cwd ?? project.root;
    const subject = pane ? this.subjectPane(pane) : null;
    const run: CheckRun = {
      id: crypto.randomUUID(), projectId: project.id, paneId: subject?.id ?? null, taskId, signature: null, note: null, status: 'running',
      startedAt: Date.now(), finishedAt: null, results: [],
    };
    this.record(run);
    const done = this.execute(project, run, cwd, cfg.checks, cfg.timeoutSec, pane).finally(() => this.running.delete(key));
    // Callers that only start a run never look at `done`.
    done.catch((err) => this.d.log.warn({ err }, 'checks failed to run'));
    const entry = { run, done };
    this.running.set(key, entry);
    return entry;
  }

  /** Start checks and wait for the result (agents' cic_checks_run). */
  async runChecks(project: Project, pane: Pane | null, taskId: string | null): Promise<CheckRun> {
    return (await this.startChecks(project, pane, taskId)).done;
  }

  private record(run: CheckRun): void {
    this.d.db
      .prepare('INSERT INTO check_runs (id, project_id, pane_id, task_id, signature, status, started_at, finished_at, results_json, note) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)')
      .run(run.id, run.projectId, run.paneId, run.taskId, run.signature, run.status, run.startedAt, '[]', run.note);
    this.d.hub.broadcast(Topics.checkRun, run);
  }

  private async execute(project: Project, run: CheckRun, cwd: string, checks: { name: string; command: string }[], timeoutSec: number, pane: Pane | null): Promise<CheckRun> {
    if (pane) {
      const failed = await this.prepare(project, pane);
      // Dependencies that don't install are a failed check, not a mystery in every check after it.
      if (failed) return this.finish(run, [{ ...failed, locations: [] }]);
      run.signature = pane.role === 'worker' ? await this.snapshot(pane) : await this.signature(pane);
      this.d.hub.broadcast(Topics.checkRun, run);
    }
    await this.runAll(project, run, cwd, checks, timeoutSec);
    // The result vouches for the code only if that code is still what was there at the end.
    if (pane && !this.closed && (await this.signature(pane)) !== run.signature) {
      run.signature = null;
      run.note = 'Files changed while the checks were running, so this result does not count. Run the checks again.';
    }
    return this.finish(run);
  }

  private async runAll(project: Project, run: CheckRun, cwd: string, checks: { name: string; command: string }[], timeoutSec: number): Promise<void> {
    for (const check of checks) {
      const r = await runCommand(cwd, check, timeoutSec);
      const locations = parseLocations(r.output, cwd).map((l) => ({
        ...l,
        snippetId: snippetsForRanges(this.d.indexStore.inFile(project.id, l.file), [[l.line - 1, l.line - 1]])[0] ?? null,
      }));
      run.results.push({ ...r, locations });
      this.d.hub.broadcast(Topics.checkRun, run);
    }
  }

  private finish(run: CheckRun, results: CheckRun['results'] = run.results): CheckRun {
    run.results = results;
    run.status = run.results.every((r) => r.exitCode === 0 && !r.timedOut) ? 'passed' : 'failed';
    run.finishedAt = Date.now();
    if (this.closed) return run;
    this.d.db
      .prepare('UPDATE check_runs SET status = ?, finished_at = ?, results_json = ?, signature = ?, note = ? WHERE id = ?')
      .run(run.status, run.finishedAt, JSON.stringify(run.results), run.signature, run.note, run.id);
    this.d.hub.broadcast(Topics.checkRun, run);
    return run;
  }

  /**
   * Check a merge commit in a throwaway worktree. Both sides can pass on their own and
   * still break together, so this runs before the merge reaches the main checkout.
   */
  async checkMerge(project: Project, pane: Pane, worktree: string, base: string, note?: string): Promise<CheckRun> {
    const cfg = this.settings.get(project.id, project.root);
    const run: CheckRun = {
      id: crypto.randomUUID(), projectId: project.id, paneId: pane.id, taskId: null, signature: null, status: 'running',
      note: note ?? `Checks on this work merged together with the latest ${base}.`, startedAt: Date.now(), finishedAt: null, results: [],
    };
    this.record(run);
    const setup = await this.setup.ensure(worktree, cfg.setup);
    if (setup && setup.exitCode !== 0) return this.finish(run, [{ ...setup, locations: [] }]);
    await this.runAll(project, run, worktree, cfg.checks, cfg.timeoutSec);
    return this.finish(run);
  }

  // ------------------------------------------------------------ verification

  async status(pane: Pane): Promise<{ state: VerificationState; evidence: string | null; smells: Smell[]; signature: string | null; changes: FileChange[] }> {
    const project = this.project(pane.projectId);
    const signature = await this.signature(pane);
    const { changes, smells } = await this.inspect(project, pane, signature);
    return { ...this.judge(pane, signature, changes, smells), smells, signature, changes };
  }

  private readonly proving = new Map<string, Promise<Proof[]>>();

  /**
   * Every agent's change that isn't merged yet, and how far it is proven. One agent whose folder is gone doesn't
   * hide the others. It runs git in every agent's folder: whoever asks while a run is under way shares it.
   */
  proofs(projectId: string): Promise<Proof[]> {
    let p = this.proving.get(projectId);
    if (!p) {
      p = this.prove(projectId).finally(() => this.proving.delete(projectId));
      this.proving.set(projectId, p);
    }
    return p;
  }

  private async prove(projectId: string): Promise<Proof[]> {
    // Telling what changed takes git, which runs nowhere a person doesn't trust (any more).
    if (!this.project(projectId).trusted) return [];
    const tasks = this.d.agents.listTasks(projectId);
    const out: Proof[] = [];
    for (const pane of this.d.agents.listPanes(projectId)) {
      // Verifiers look at someone else's change, and what is shipped is no longer a change.
      if (pane.role !== 'worker' || !pane.isolated || tasks.filter((t) => t.paneId === pane.id).at(-1)?.status === 'shipped') continue;
      try {
        const signature = await this.signature(pane);
        const { changes, smells, lines } = await this.inspect(this.project(projectId), pane, signature);
        if (!changes.length) continue;
        out.push({
          paneId: pane.id,
          state: this.judge(pane, signature, changes, smells).state,
          files: changes.map((c) => ({ file: c.file, status: c.status, lines: (lines.get(c.file) ?? []).slice(0, MARKS).map(([a, b]) => [a, Math.min(b, 1e6)] as [number, number]) })),
        });
      } catch {
        // Its folder is gone, say. The others still show.
      }
    }
    return out;
  }

  private judge(pane: Pane, signature: string | null, changes: FileChange[], smells: Smell[]): { state: VerificationState; evidence: string | null } {
    if (pane.baseRef && changes.length === 0) return { state: 'no_changes', evidence: null };
    const subject = this.subjectPane(pane);
    const run = this.runOn(subject.id, signature);
    if (run) {
      const altered = smells.some((s) => WEAKENING.has(s.rule));
      return { state: run.status !== 'passed' ? 'failed' : altered ? 'checks_altered' : 'verified', evidence: evidenceLine(run.results) };
    }
    const last = this.d.db
      .prepare("SELECT * FROM check_runs WHERE pane_id = ? AND status != 'running' ORDER BY started_at DESC LIMIT 1")
      .get(subject.id) as RunRow | undefined;
    if (!last) return { state: 'never_checked', evidence: null };
    return { state: 'checked_then_edited', evidence: evidenceLine(toRun(last).results) };
  }

  /**
   * Who vouches for this exact code, if anyone: the person who approved it, or agent
   * reviews of it that all pass, unless the project only lets people approve. Nothing
   * said about another version of the code counts.
   */
  approval(pane: Pane, task: Task | null, signature: string | null): { by: string | null; person: boolean; reason: string | null } {
    const none = (reason: string) => ({ by: null, person: false, reason });
    if (!task) return none('This work belongs to no task, so nobody can approve it. Give the agent a task first.');
    const approvedOnce = task.status === 'approved' || task.status === 'shipped';
    if (approvedOnce && task.approvedBy && signature && task.approvedSignature === signature) return { by: task.approvedBy, person: true, reason: null };

    const reports = this.listReports(pane.projectId).filter((r) => r.paneId === pane.id && r.taskId === task.id);
    const current = reports.filter((r) => signature !== null && r.signature === signature);
    const latest = [...new Set(current.map((r) => r.kind))].map((k) => current.find((r) => r.kind === k)!);
    const against = latest.find((r) => r.verdict !== 'pass');
    const { verifierApproves } = this.settings.get(pane.projectId, this.project(pane.projectId).root);
    if (against) return none(`The ${against.kind} agent did not pass this code.${verifierApproves ? '' : ' In this project only a person can approve work.'}`);
    if (latest.length && verifierApproves) return { by: `${latest[0]!.kind} report`, person: false, reason: null };
    if (approvedOnce) return none('The code changed after it was approved. Look at it again and approve it.');
    if (!verifierApproves) {
      return none(latest.length
        ? `The ${latest[0]!.kind} agent passed this code, but in this project only a person can approve work. Nobody has yet.`
        : 'Not approved yet. In this project only a person can approve work.');
    }
    if (reports.some((r) => r.verdict === 'pass')) return none('The code changed after it was reviewed. Review it again, or approve it.');
    return none('Not approved yet (approve the task, or get a passing verifier/reviewer report).');
  }

  /** What a pane's changes are and what stands out in them. Remembered until the code, the index or the checks change. */
  private inspect(project: Project, pane: Pane, signature: string | null): Promise<Inspection> {
    const checks = this.settings.get(project.id, project.root).checks;
    const key = JSON.stringify([signature, pane.baseRef, this.d.index.status(project).stats?.indexedAt, checks]);
    const known = this.inspections.get(pane.id);
    if (signature && known?.key === key) return known.result;
    const result = this.inspectNow(project, pane, checks);
    if (signature) {
      this.inspections.set(pane.id, { key, result });
      result.catch(() => this.inspections.delete(pane.id));
    }
    return result;
  }

  private async inspectNow(project: Project, pane: Pane, checks: { name: string; command: string }[]): Promise<Inspection> {
    const base = pane.baseRef;
    if (!base) return { changes: [], smells: [], lines: new Map() };
    const { patch, files } = await worktreeChanges(pane.cwd, base);
    const before = async (file: string) => {
      const r = await git(pane.cwd, ['show', `${base}:${file}`]);
      return r.code === 0 ? r.stdout : null;
    };
    const after = async (file: string) => {
      try {
        return fs.readFileSync(insideProject(pane.cwd, file), 'utf8');
      } catch {
        return null;
      }
    };
    // A renamed file is gone from its old place: a moved test setup is a changed one.
    const moves = files.flatMap((f) => (f.from ? [{ file: f.from, status: 'deleted' as const }, { file: f.file, status: 'added' as const }] : [{ file: f.file, status: f.status }]));
    const scripts = (text: string | null) => {
      try {
        return ((JSON.parse(text ?? '{}') as { scripts?: Record<string, string> }).scripts ?? {});
      } catch {
        return {};
      }
    };
    const found = [
      ...(await checkDefinitionChanges({ checks, changes: moves, before, after })),
      ...(await sensitiveChanges(moves, async () => ({ before: scripts(await before('package.json')), after: scripts(await after('package.json')) }))),
      ...detectSmells(patch),
    ];
    const inFile = new Map<string, ReturnType<IndexStore['inFile']>>();
    const snippets = (file: string) => {
      if (!inFile.has(file)) inFile.set(file, this.d.indexStore.inFile(project.id, file));
      return inFile.get(file)!;
    };
    const smells: Smell[] = found.map((s) => ({ ...s, snippetId: s.line ? (snippetsForRanges(snippets(s.file), [[s.line - 1, s.line - 1]])[0] ?? null) : null }));
    const ranges = new Map(patchRanges(patch).map((r) => [r.file, r.ranges]));
    const counts = new Map(parseUnifiedDiff(patch).map((f) => [f.file, f]));
    const changes = files.map(({ file, status }): FileChange => {
      const snippetIds = snippetsForRanges(snippets(file), ranges.get(file) ?? []);
      const fanIn = Math.max(0, ...snippetIds.map((id) => this.d.indexStore.fanIn(project.id, id)));
      const additions = counts.get(file)?.added.length ?? 0;
      const deletions = counts.get(file)?.removed.length ?? 0;
      const smelly = smells.some((s) => s.file === file);
      const attention: FileChange['attention'] =
        smelly || fanIn >= 5 ? 'careful' : PROSE_OR_CONFIG.test(file) || (status !== 'added' && additions + deletions <= 3 && fanIn === 0) ? 'skim' : 'read';
      return { file, status, additions, deletions, snippetIds, attention };
    });
    return { changes, smells, lines: ranges };
  }

  async diff(pane: Pane, maxChars: number): Promise<{ diff: string; truncated: boolean; files: FileChange[] }> {
    const project = this.project(pane.projectId);
    const [diff, { changes }] = await Promise.all([
      pane.baseRef ? worktreeChanges(pane.cwd, pane.baseRef).then((c) => c.patch) : '',
      this.signature(pane).then((s) => this.inspect(project, pane, s)),
    ]);
    return { diff: diff.slice(0, maxChars), truncated: diff.length > maxChars, files: changes };
  }

  async review(pane: Pane): Promise<Review> {
    const [status, snapshots] = await Promise.all([this.status(pane), this.shadow.list(pane.projectId, pane.id, pane.cwd)]);
    const reports = (this.d.db.prepare('SELECT * FROM reports WHERE pane_id = ? ORDER BY created_at DESC').all(pane.id) as unknown as ReportRow[]).map(toReport);
    return { paneId: pane.id, branch: pane.branch, baseRef: pane.baseRef, ...status, lastRun: this.lastRun(pane.id), reports, snapshots };
  }

  async fileVersions(pane: Pane, file: string): Promise<{ file: string; before: string | null; after: string | null }> {
    const abs = insideProject(pane.cwd, file);
    let before: string | null = null;
    if (pane.baseRef) {
      const r = await git(pane.cwd, ['show', `${pane.baseRef}:${file.replace(/\\/g, '/')}`]);
      before = r.code === 0 ? r.stdout : null;
    }
    let after: string | null = null;
    try {
      after = fs.readFileSync(abs, 'utf8');
    } catch {
      after = null;
    }
    return { file, before, after };
  }

  async restore(pane: Pane, snapshotId: string, file: string | null): Promise<number> {
    if (this.d.panes.isLive(pane.id) && pane.role === 'worker') {
      // Restoring under a running agent is allowed but the agent should know.
      this.d.agents.addMessage(pane.projectId, 'user', pane.id, `The user restored ${file ?? 'all files'} from snapshot ${snapshotId.slice(0, 8)}.`);
    }
    if (file) insideProject(pane.cwd, file);
    try {
      return await this.shadow.restore(pane.projectId, pane.id, pane.cwd, snapshotId, file);
    } catch (err) {
      throw new RpcError('invalid_params', err instanceof Error ? err.message : String(err));
    }
  }

  // ------------------------------------------------------------ reports

  listReports(projectId: string): Report[] {
    return (this.d.db.prepare('SELECT * FROM reports WHERE project_id = ? ORDER BY created_at DESC LIMIT 500').all(projectId) as unknown as ReportRow[]).map(toReport);
  }

  /** The last review of a task, when it asks for changes that the agent hasn't answered yet. */
  objection(task: Task): Report | null {
    const last = task.status === 'working' ? this.listReports(task.projectId).find((r) => r.taskId === task.id) : undefined;
    return last && last.verdict !== 'pass' ? last : null;
  }

  async submitReport(author: Pane, input: { taskId: string; verdict: Report['verdict']; summary: string; findings?: { severity: Finding['severity']; message: string; snippetId?: string; file?: string; line?: number }[] }): Promise<Report> {
    const task = this.d.agents.requireTask(input.taskId, author.projectId);
    if (task.id !== author.reviewTaskId) throw new RpcError('forbidden', 'You can only report on the task you were asked to review.');
    const subject = this.subjectPane(author);
    const signature = author.reviewSignature ?? (subject.id === author.id ? null : await this.signature(subject));
    if (input.verdict === 'pass' && author.role === 'verifier') {
      const { checks } = this.settings.get(author.projectId, this.project(author.projectId).root);
      const run = this.runOn(subject.id, signature);
      if (checks.length && run?.status !== 'passed') {
        throw new RpcError('conflict', run ? 'The checks fail on this code, so it cannot pass. Report needs_changes or fail with what you found.' : 'CIC has no passing checks for this exact code. Run cic_checks_run first, then report.');
      }
    }
    const findings: Finding[] = (input.findings ?? []).map((f) => {
      let snippetId = f.snippetId ?? null;
      if (!snippetId && f.file && f.line) {
        snippetId = snippetsForRanges(this.d.indexStore.inFile(author.projectId, f.file.replace(/\\/g, '/')), [[f.line - 1, f.line - 1]])[0] ?? null;
      }
      return { severity: f.severity, message: f.message, snippetId, file: f.file ?? null, line: f.line ?? null };
    });
    const report: Report = {
      id: crypto.randomUUID(), projectId: author.projectId, taskId: task.id, paneId: task.paneId, author: author.id,
      kind: author.role === 'reviewer' ? 'reviewer' : 'verifier', verdict: input.verdict, summary: input.summary, findings, signature, createdAt: Date.now(),
    };
    this.d.db
      .prepare('INSERT INTO reports (id, project_id, task_id, pane_id, author, kind, verdict, summary, findings_json, created_at, signature) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(report.id, report.projectId, report.taskId, report.paneId, report.author, report.kind, report.verdict, report.summary, JSON.stringify(findings), report.createdAt, report.signature);
    this.d.hub.broadcast(Topics.report, report);
    // Close the loop: send the findings back to the worker agent.
    const worker = task.paneId ? this.d.agents.pane(task.paneId) : null;
    // Never paste into a plain shell: it would run the text as commands.
    if (report.verdict !== 'pass') {
      this.d.hub.broadcast(Topics.taskChanged, this.d.agents.updateTask(task.id, { status: 'working' }));
      if (worker && worker.agent !== 'shell' && this.d.panes.isLive(worker.id)) {
        const prompt = reviewFeedbackPrompt(task, report.verdict, report.summary, findings);
        const send = () => this.d.panes.deliver(worker.id, prompt);
        // If someone is typing in that pane, the feedback waits until they leave it.
        if (this.d.live) this.d.live.whenFree(worker.id, () => void send());
        else send();
      }
    }
    return report;
  }

  // ------------------------------------------------------------ verifier / reviewer agents

  async startReviewer(taskId: string, role: 'verifier' | 'reviewer', agent: string): Promise<Pane> {
    const task = this.d.agents.requireTask(taskId);
    const project = this.project(task.projectId);
    const worker = task.paneId ? this.d.agents.pane(task.paneId) : null;
    if (!worker) throw new RpcError('invalid_params', 'This task has no agent pane whose work could be checked.');
    const copy = await this.freeze(project, worker);
    let pane: Pane;
    try {
      pane = await this.d.panes.create(project, {
        agent,
        title: `${role === 'verifier' ? 'Verify' : 'Review'} T-${task.number}`,
        isolate: false,
        cwd: copy?.dir ?? worker.cwd,
        ...(copy ? { ownCopy: copy } : {}),
        role,
        reviewTaskId: task.id,
        // Next to the agent whose work it checks.
        part: worker.part,
      });
    } catch (err) {
      if (copy) await removeWorktree(project.root, copy.dir, null, this.d.panes.worktreesRoot).catch(() => undefined);
      throw err;
    }
    const skill = this.d.skills?.resolve(project.id, project.root, role === 'verifier' ? 'cic-verifier' : 'cic-reviewer');
    const prompt = skill
      ? renderTemplate(skill.body, {
          'task.id': task.id,
          'task.number': String(task.number),
          'task.title': task.title,
          'task.body': task.body || task.title,
          'task.intent': task.intent ?? '(none)',
          'task.summary': task.summary ?? '(none)',
          branch: worker.branch ? ` on branch ${worker.branch}` : '',
        }).trim()
      : role === 'verifier'
        ? verifierPrompt(task, worker.branch)
        : reviewerPrompt(task, worker.branch);
    void this.d.panes.deliver(pane.id, prompt);
    return pane;
  }

  /**
   * Copy a worker's code as it is now into a worktree of its own. The reviewer then reads and
   * tests exactly the code its verdict is recorded for, and can't change the worker's files.
   * Null when the worker has no worktree to copy (it works in the project folder itself).
   */
  private async freeze(project: Project, worker: Pane): Promise<{ id: string; dir: string; baseRef: string; signature: string } | null> {
    if (!worker.isolated || !worker.baseRef) return null;
    const signature = await this.snapshot(worker);
    if (!signature) throw new RpcError('internal', 'Could not copy the code to review (see the daemon log).');
    const id = crypto.randomUUID();
    const dir = path.join(this.d.panes.worktreesRoot, project.id, id.slice(0, 8));
    try {
      await addDetachedWorktree(project.root, dir, worker.baseRef, true);
      await this.shadow.export(project.id, id, signature, dir);
    } catch (err) {
      await removeWorktree(project.root, dir, null, this.d.panes.worktreesRoot).catch(() => undefined);
      throw new RpcError('internal', `Could not copy the code to review: ${err instanceof Error ? err.message : String(err)}`);
    }
    return { id, dir, baseRef: worker.baseRef, signature };
  }

  /** Called when an agent completes a task: run checks, optionally start the verifier. */
  onTaskComplete(task: Task): void {
    const project = this.d.projects.get(task.projectId);
    const pane = task.paneId ? this.d.agents.pane(task.paneId) : null;
    if (!project?.trusted || !pane) return;
    const cfg = this.settings.get(project.id, project.root);
    if (cfg.autoRun && cfg.checks.length) {
      this.runChecks(project, pane, task.id).catch((err) => this.d.log.warn({ err }, 'auto checks failed'));
    }
    if (cfg.autoVerifier) {
      this.startReviewer(task.id, 'verifier', cfg.autoVerifier).catch((err) => this.d.log.warn({ err }, 'auto verifier failed'));
    }
  }
}
