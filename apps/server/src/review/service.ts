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
import { changedRanges, git } from '../agents/git.js';
import type { PaneManager } from '../agents/panes.js';
import type { AgentStore } from '../agents/store.js';
import { ChecksSettings, evidenceLine, parseLocations, runCommand } from './checks.js';
import { ShadowHistory } from './shadow.js';
import { reviewFeedbackPrompt, reviewerPrompt, verifierPrompt } from './skills.js';
import { detectSmells } from './smells.js';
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
  log: { warn(obj: unknown, msg?: string): void };
  /** Role skills (cic-verifier / cic-reviewer) shape the verifier and reviewer prompts. */
  skills?: import('../skills/store.js').SkillStore;
  /** Pane keyboard locks: automatic text waits until nobody is typing in the pane. */
  live?: import('../team/live.js').LiveTeam;
}

interface RunRow {
  id: string; project_id: string; pane_id: string | null; task_id: string | null; signature: string | null;
  status: CheckRun['status']; started_at: number; finished_at: number | null; results_json: string;
}
interface ReportRow {
  id: string; project_id: string; task_id: string | null; pane_id: string | null; author: string;
  kind: Report['kind']; verdict: Report['verdict']; summary: string; findings_json: string; created_at: number;
}

const toRun = (r: RunRow): CheckRun => ({
  id: r.id, projectId: r.project_id, paneId: r.pane_id, taskId: r.task_id, signature: r.signature, status: r.status,
  startedAt: Number(r.started_at), finishedAt: r.finished_at === null ? null : Number(r.finished_at), results: JSON.parse(r.results_json),
});
const toReport = (r: ReportRow): Report => ({
  id: r.id, projectId: r.project_id, taskId: r.task_id, paneId: r.pane_id, author: r.author, kind: r.kind,
  verdict: r.verdict, summary: r.summary, findings: JSON.parse(r.findings_json), createdAt: Number(r.created_at),
});

/** Checks, verification state, smells, reports, history and verifier/reviewer agents. */
export class ReviewService {
  readonly shadow: ShadowHistory;
  readonly settings: ChecksSettings;
  private readonly running = new Map<string, { run: CheckRun; done: Promise<CheckRun> }>();

  constructor(private readonly d: ReviewDeps) {
    this.shadow = new ShadowHistory(path.join(d.cicHome, 'shadow'));
    this.settings = new ChecksSettings(d.db);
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

  lastRun(paneId: string): CheckRun | null {
    const r = this.d.db.prepare('SELECT * FROM check_runs WHERE pane_id = ? ORDER BY started_at DESC LIMIT 1').get(paneId) as RunRow | undefined;
    return r ? toRun(r) : null;
  }

  /**
   * Start the project's checks. Resolves once the run is recorded (with its content
   * signature); `done` resolves when every command has finished.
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
    const signature = pane ? await this.snapshot(pane) : null;
    const run: CheckRun = {
      id: crypto.randomUUID(), projectId: project.id, paneId: pane?.id ?? null, taskId, signature, status: 'running',
      startedAt: Date.now(), finishedAt: null, results: [],
    };
    this.d.db
      .prepare('INSERT INTO check_runs (id, project_id, pane_id, task_id, signature, status, started_at, finished_at, results_json) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)')
      .run(run.id, run.projectId, run.paneId, run.taskId, run.signature, run.status, run.startedAt, '[]');
    this.d.hub.broadcast(Topics.checkRun, run);
    const done = this.execute(project, run, cwd, cfg.checks, cfg.timeoutSec).finally(() => this.running.delete(key));
    const entry = { run, done };
    this.running.set(key, entry);
    return entry;
  }

  /** Start checks and wait for the result (agents' cic_checks_run). */
  async runChecks(project: Project, pane: Pane | null, taskId: string | null): Promise<CheckRun> {
    return (await this.startChecks(project, pane, taskId)).done;
  }

  private async execute(project: Project, run: CheckRun, cwd: string, checks: { name: string; command: string }[], timeoutSec: number): Promise<CheckRun> {
    for (const check of checks) {
      const r = await runCommand(cwd, check, timeoutSec);
      const locations = parseLocations(r.output, cwd).map((l) => ({
        ...l,
        snippetId: snippetsForRanges(this.d.indexStore.inFile(project.id, l.file), [[l.line - 1, l.line - 1]])[0] ?? null,
      }));
      run.results.push({ ...r, locations });
      this.d.hub.broadcast(Topics.checkRun, run);
    }
    run.status = run.results.every((r) => r.exitCode === 0 && !r.timedOut) ? 'passed' : 'failed';
    run.finishedAt = Date.now();
    this.d.db
      .prepare('UPDATE check_runs SET status = ?, finished_at = ?, results_json = ? WHERE id = ?')
      .run(run.status, run.finishedAt, JSON.stringify(run.results), run.id);
    this.d.hub.broadcast(Topics.checkRun, run);
    return run;
  }

  // ------------------------------------------------------------ verification

  async status(pane: Pane): Promise<{ state: VerificationState; evidence: string | null; smells: Smell[] }> {
    const project = this.project(pane.projectId);
    const changes = pane.baseRef ? await changedRanges(pane.cwd, pane.baseRef) : [];
    const smells = await this.smells(project, pane);
    if (pane.baseRef && changes.length === 0) return { state: 'no_changes', evidence: null, smells };
    const tree = await this.shadow.tree(project.id, pane.id, pane.cwd);
    const last = this.lastRun(pane.id);
    if (!last || last.status === 'running') return { state: 'never_checked', evidence: null, smells };
    const evidence = evidenceLine(last.results);
    if (last.signature && tree && last.signature === tree) {
      return { state: last.status === 'passed' ? 'verified' : 'failed', evidence, smells };
    }
    return { state: 'checked_then_edited', evidence, smells };
  }

  private async rawDiff(pane: Pane): Promise<string> {
    if (!pane.baseRef) return '';
    const tracked = await git(pane.cwd, ['-c', 'core.quotepath=off', 'diff', '--no-color', '--no-ext-diff', pane.baseRef, '--']);
    const untracked = await git(pane.cwd, ['ls-files', '--others', '--exclude-standard', '-z']);
    let out = tracked.stdout;
    for (const f of untracked.stdout.split('\0').filter(Boolean).slice(0, 200)) {
      const r = await git(pane.cwd, ['diff', '--no-color', '--no-index', '--', process.platform === 'win32' ? 'NUL' : '/dev/null', f]);
      out += r.stdout;
    }
    return out;
  }

  private async smells(project: Project, pane: Pane): Promise<Smell[]> {
    const diff = await this.rawDiff(pane);
    return detectSmells(diff).map((s) => ({
      ...s,
      snippetId: s.line ? (snippetsForRanges(this.d.indexStore.inFile(project.id, s.file), [[s.line - 1, s.line - 1]])[0] ?? null) : null,
    }));
  }

  async diff(pane: Pane, maxChars: number): Promise<{ diff: string; truncated: boolean; files: FileChange[] }> {
    const diff = await this.rawDiff(pane);
    const files = await this.changes(this.project(pane.projectId), pane);
    return { diff: diff.slice(0, maxChars), truncated: diff.length > maxChars, files };
  }

  private async changes(project: Project, pane: Pane): Promise<FileChange[]> {
    if (!pane.baseRef) return [];
    const [numstat, status, ranges, smells] = await Promise.all([
      git(pane.cwd, ['-c', 'core.quotepath=off', 'diff', '--numstat', pane.baseRef, '--']),
      git(pane.cwd, ['-c', 'core.quotepath=off', 'diff', '--name-status', pane.baseRef, '--']),
      changedRanges(pane.cwd, pane.baseRef),
      this.smells(project, pane),
    ]);
    const stats = new Map<string, { a: number; d: number }>();
    for (const line of numstat.stdout.split('\n')) {
      const [a, d, f] = line.split('\t');
      if (f) stats.set(f, { a: Number(a) || 0, d: Number(d) || 0 });
    }
    const kinds = new Map<string, FileChange['status']>();
    for (const line of status.stdout.split('\n')) {
      const [s, ...rest] = line.split('\t');
      if (!s || !rest.length) continue;
      kinds.set(rest.at(-1)!, s.startsWith('A') ? 'added' : s.startsWith('D') ? 'deleted' : s.startsWith('R') ? 'renamed' : 'modified');
    }
    const links = this.d.graph.linkIndex(project.id, this.d.index.status(project).stats?.indexedAt ?? 0);
    return ranges.map((c) => {
      const snippetIds = c.ranges.length ? snippetsForRanges(this.d.indexStore.inFile(project.id, c.file), c.ranges) : [];
      const fanIn = Math.max(0, ...snippetIds.map((id) => (links.inn.get(id) ?? []).filter((l) => l.kind !== 'contains').length));
      const st = stats.get(c.file);
      let additions = st?.a ?? 0;
      if (!st && c.ranges.length === 0) {
        try {
          additions = fs.readFileSync(insideProject(pane.cwd, c.file), 'utf8').split('\n').length;
        } catch {
          additions = 0;
        }
      }
      const deletions = st?.d ?? 0;
      const smelly = smells.some((s) => s.file === c.file);
      const attention: FileChange['attention'] =
        smelly || fanIn >= 5 ? 'careful' : PROSE_OR_CONFIG.test(c.file) || (additions + deletions <= 3 && fanIn === 0) ? 'skim' : 'read';
      return { file: c.file, status: kinds.get(c.file) ?? (st ? 'modified' : 'added'), additions, deletions, snippetIds, attention };
    });
  }

  async review(pane: Pane): Promise<Review> {
    const project = this.project(pane.projectId);
    const [status, changes, snapshots] = await Promise.all([
      this.status(pane),
      this.changes(project, pane),
      this.shadow.list(project.id, pane.id, pane.cwd),
    ]);
    const reports = (this.d.db.prepare('SELECT * FROM reports WHERE pane_id = ? ORDER BY created_at DESC').all(pane.id) as unknown as ReportRow[]).map(toReport);
    return { paneId: pane.id, branch: pane.branch, baseRef: pane.baseRef, ...status, changes, lastRun: this.lastRun(pane.id), reports, snapshots };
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

  submitReport(author: Pane, input: { taskId: string; verdict: Report['verdict']; summary: string; findings?: { severity: Finding['severity']; message: string; snippetId?: string; file?: string; line?: number }[] }): Report {
    const task = this.d.agents.requireTask(input.taskId, author.projectId);
    const findings: Finding[] = (input.findings ?? []).map((f) => {
      let snippetId = f.snippetId ?? null;
      if (!snippetId && f.file && f.line) {
        snippetId = snippetsForRanges(this.d.indexStore.inFile(author.projectId, f.file.replace(/\\/g, '/')), [[f.line - 1, f.line - 1]])[0] ?? null;
      }
      return { severity: f.severity, message: f.message, snippetId, file: f.file ?? null, line: f.line ?? null };
    });
    const report: Report = {
      id: crypto.randomUUID(), projectId: author.projectId, taskId: task.id, paneId: task.paneId, author: author.id,
      kind: author.role === 'reviewer' ? 'reviewer' : 'verifier', verdict: input.verdict, summary: input.summary, findings, createdAt: Date.now(),
    };
    this.d.db
      .prepare('INSERT INTO reports (id, project_id, task_id, pane_id, author, kind, verdict, summary, findings_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(report.id, report.projectId, report.taskId, report.paneId, report.author, report.kind, report.verdict, report.summary, JSON.stringify(findings), report.createdAt);
    this.d.hub.broadcast(Topics.report, report);
    // Close the loop: send the findings back to the worker agent.
    const worker = task.paneId ? this.d.agents.pane(task.paneId) : null;
    // Never paste into a plain shell: it would run the text as commands.
    if (report.verdict !== 'pass') {
      this.d.hub.broadcast(Topics.taskChanged, this.d.agents.updateTask(task.id, { status: 'working' }));
      if (worker && worker.agent !== 'shell' && this.d.panes.isLive(worker.id)) {
        const prompt = reviewFeedbackPrompt(task, report.verdict, report.summary, findings);
        const send = () => this.d.panes.isLive(worker.id) && this.d.panes.paste(worker.id, prompt);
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
    const pane = await this.d.panes.create(project, {
      agent,
      title: `${role === 'verifier' ? 'Verify' : 'Review'} T-${task.number}`,
      isolate: false,
      cwd: worker.cwd,
      role,
      reviewTaskId: task.id,
    });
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
    // Give the CLI a moment to draw its input box before pasting.
    setTimeout(() => this.d.panes.paste(pane.id, prompt), 6000);
    return pane;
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
