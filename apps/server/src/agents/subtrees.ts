import crypto from 'node:crypto';
import {
  MAX_SUBTREE_DEPTH, OUTSIDE, Topics, cut, partFile, quoted,
  type Flow, type Member, type Note, type Pane, type Part, type Project, type Relevant, type Subtree, type Task, type Tie,
} from '@cic/protocol';
import type { Db } from '../db.js';
import { RpcError } from '../errors.js';
import type { Hub } from '../hub.js';
import type { PartTree, PartsService } from '../parts.js';
import type { ProjectRegistry } from '../projects/registry.js';
import type { Handoffs } from './handoffs.js';
import type { PaneManager } from './panes.js';
import type { AgentStore } from './store.js';

/** Words from an agent, a person or a file: only CIC's own lines may start the way CIC's lines do. */
const said = quoted;
/** What a woken member is told of its part, at most: the rest is in cic_overview. */
const BRIEF_MOST = 1200;
/** Subtrees open at once in a project, and opened by agents per hour: enough for real work, not for a runaway. */
const MAX_OPEN = 12;
const MAX_PER_HOUR = 30;
/** Parts considered and not chosen that a subtree keeps, to show what was left out. */
const LEFT_OUT_MOST = 6;
/** A folder with this many files or fewer is one pane for a goal, not several. */
const SMALL_FOLDER = 3;
/** What waits for room looks again this often. */
const LOOK_AGAIN_MS = 3000;
/** Finished subtrees a project keeps. */
const KEEP = 200;

const OPEN_STATES = ['gathering', 'working', 'reporting'] as const;
const isOpen = (s: Subtree) => (OPEN_STATES as readonly string[]).includes(s.state);
/** Still to do something for the subtree. */
const busy = (m: Member) => m.state === 'waiting' || m.state === 'working' || m.state === 'asked';

/** A member as stored: with what it reported, which only the merged result shows. */
type Stored = Member & { said?: string };
interface Row {
  id: string; project_id: string; number: number; goal: string; root_pane: string; root_part: string; parent: string | null; depth: number;
  state: string; members: string; created_by: string; reason: string | null; result: string | null; created_at: number; updated_at: number;
}
interface FlowRow {
  id: string; subtree_id: string; from_part: string; to_part: string; kind: string; summary: string; size: number; source: string | null;
  text: string | null; from_pane: string | null; to_pane: string | null; pending: number; answered: number; at: number;
}
const membersOf = (r: Row): Stored[] => JSON.parse(r.members) as Stored[];
const toSubtree = (r: Row): Subtree => ({
  id: r.id, projectId: r.project_id, number: Number(r.number), goal: r.goal, rootPane: r.root_pane, rootPart: r.root_part, parent: r.parent,
  depth: Number(r.depth), state: r.state as Subtree['state'], members: membersOf(r).map(({ said: _said, ...m }) => m), createdBy: r.created_by,
  createdAt: Number(r.created_at), updatedAt: Number(r.updated_at), reason: r.reason, result: r.result,
});
const toFlow = (r: FlowRow): Flow => ({
  id: r.id, subtreeId: r.subtree_id, from: r.from_part, to: r.to_part, kind: r.kind as Flow['kind'], summary: r.summary, size: Number(r.size), at: Number(r.at), source: r.source,
});

const name = (part: string) => (part === '' ? 'the Origin' : partFile(part) || 'the loose files at the top');
const line = (s: string, max = 160) => cut(s.replace(/\s+/g, ' '), max);

// ---------------------------------------------------------------- relevance, without AI

const STOP = new Set(
  'the and for with that this from into what when where which while have has had are was were will would should could can not but all any its our your their them they then than also just only more most some such each other about over under after before make makes made show shows add adds use uses used get gets set sets new way ways one two does doing done how why who whom whose there here very much many like need needs want wants let lets work works'.split(' '),
);
/** The words of a text that can say what it is about, each cut to its stem. */
export function stems(text: string): Set<string> {
  const out = new Set<string>();
  for (const w of text.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/)) {
    if (w.length < 3 || STOP.has(w) || /^\d+$/.test(w)) continue;
    out.add(stem(w));
  }
  return out;
}
const stem = (w: string) => w.replace(/(ings|ing|ies|ied|ers|er|ed|es|s)$/, '').slice(0, 6) || w;

/** Files that are documents or settings rather than code. */
const META = /\.(md|markdown|txt|rst|json|jsonc|ya?ml|toml|ini|lock|cfg|conf)$/i;

interface Candidate { part: Part; words: string | null; ties: { uses: Tie[]; usedBy: Tie[] } }
/** `a` and `b` are the same part, or one holds the other. The Origin holds everything, so it is near only itself. */
const near = (a: string, b: string) => a === b || (a !== '' && b !== '' && (b.startsWith(`${a}/`) || a.startsWith(`${b}/`) || b.startsWith(`${a}#`) || a.startsWith(`${b}#`)));

/**
 * The parts that matter for a goal, ranked, each with one line saying why: from their names, what they are for, notes and recent
 * work there, and how they are tied to the asking part and to each other. Cheap and the same every time for the same project.
 */
export function rank(goal: string, from: string, candidates: Candidate[], notes: Note[], recent: { part: string; task: Task }[]): { part: Part; score: number; why: string }[] {
  const want = stems(goal);
  const hits = (text: string | null | undefined) => (text ? [...stems(text)].filter((s) => want.has(s)) : []);
  const scored = candidates.map(({ part, words, ties }) => {
    const reasons: [number, string][] = [];
    let score = 0;
    // Its own name: what is above it says nothing about it in particular.
    const named = hits(part.label);
    if (named.length) {
      score += 3 * named.length;
      reasons.push([3, `its name says "${named.join('", "')}"`]);
    }
    // Documents and settings describe the whole project in its own words: only their names count.
    const meta = part.kind === 'file' && META.test(part.id);
    const purpose = meta ? [] : hits(words);
    if (purpose.length) {
      score += 2 * purpose.length;
      reasons.push([2, `it is for: ${line(words!, 110)}`]);
    }
    const inside = meta ? [] : part.inside.filter((n) => hits(n).length).slice(0, 3);
    if (inside.length) {
      score += inside.length;
      reasons.push([1, `it holds ${inside.join(', ')}`]);
    }
    const note = notes.find((n) => near(part.id, n.part) && hits(n.text).length);
    if (note) {
      score += 1.5;
      reasons.push([1.5, `a note there says "${line(note.text, 90)}"`]);
    }
    const work = recent.find((r) => near(part.id, r.part) && hits(`${r.task.title} ${r.task.summary ?? ''}`).length);
    if (work) {
      score += 1.5;
      reasons.push([1.5, `recent work there: T-${work.task.number} "${line(work.task.title, 70)}"`]);
    }
    const uses = ties.usedBy.some((t) => near(t.id, from));
    const usedBy = ties.uses.some((t) => near(t.id, from));
    if (score > 0 && (uses || usedBy)) {
      score += 1;
      reasons.push([0.5, uses ? 'your part uses it' : 'it uses your part']);
    }
    return { part, ties, score, reasons };
  });
  // What the strongest ones lean on matters too, even when its words don't say so.
  const top = scored.filter((s) => s.score > 0).sort((a, b) => b.score - a.score).slice(0, 3);
  for (const s of scored) {
    if (s.score > 0 || (s.part.kind === 'file' && META.test(s.part.id))) continue;
    const by = top.find((t) => t.ties.uses.some((u) => near(u.id, s.part.id)));
    if (by) {
      s.score = 0.75;
      s.reasons.push([0.5, `${name(by.part.id)} uses it`]);
    }
  }
  // In a small folder, the folder is the pane: what a file in it matches counts for the folder.
  const small = (s: (typeof scored)[number]) => s.part.kind !== 'file' && s.part.files <= SMALL_FOLDER;
  for (const s of [...scored].sort((a, b) => b.part.id.length - a.part.id.length)) {
    if (s.score <= 0) continue;
    const holder = scored.filter((o) => o !== s && small(o) && s.part.id.startsWith(`${o.part.id}/`)).sort((a, b) => a.part.id.length - b.part.id.length)[0];
    if (!holder) continue;
    if (s.score > holder.score) {
      holder.reasons.push([s.score, `${s.reasons.sort((a, b) => b[0] - a[0])[0]?.[1] ?? 'it matters'} (${s.part.label})`]);
      holder.score = s.score;
    }
    s.score = 0;
  }
  const kept = scored.filter((s) => s.score > 0);
  // A larger folder whose own part inside says more is the same answer, less precisely.
  // And a part inside a folder that matters as much is that folder's business.
  const best = kept.filter(
    (s) => !kept.some((o) => o !== s && ((o.part.id.startsWith(`${s.part.id}/`) && o.score > s.score) || (s.part.id.startsWith(`${o.part.id}/`) && s.score <= o.score))),
  );
  return best
    .sort((a, b) => b.score - a.score || b.part.snippets - a.part.snippets || (a.part.id < b.part.id ? -1 : 1))
    .map((s) => {
      const why = s.reasons.sort((a, b) => b[0] - a[0]).slice(0, 2).map((r) => r[1]).join('; ');
      return { part: s.part, score: Math.round(s.score * 100) / 100, why: said(why.charAt(0).toUpperCase() + why.slice(1)) };
    });
}

// ---------------------------------------------------------------- the service

export interface SubtreeDeps {
  db: Db;
  hub: Hub;
  projects: ProjectRegistry;
  agents: AgentStore;
  panes: PaneManager;
  parts: PartsService;
  handoffs: Pick<Handoffs, 'agentOf' | 'wake'>;
  notes: { list(projectId: string): Note[] };
  /** Where a part stands, in lines for an agent. */
  brief: (project: Project, part: string, most: number) => Promise<string>;
  /** Runs `fn` once nobody is typing in the pane. */
  whenFree: (paneId: string, fn: () => void) => 'now' | 'queued';
  log: { warn(obj: unknown, msg?: string): void };
}

/**
 * Processes that swarm only the panes a goal needs. The calling pane chooses its members (cic_relevant helps), each gets
 * a letter with only its part, they work at the same time, ask each other single questions, and the root gets one
 * merged result. A member can open a subtree of its own; its result goes to that member, which reports up.
 */
export class Subtrees {
  private readonly chains = new Map<string, Promise<void>>();
  private readonly held = new Set<string>();
  private readonly again: NodeJS.Timeout;
  private closed = false;

  constructor(private readonly d: SubtreeDeps) {
    this.again = setInterval(() => {
      for (const id of [...this.held]) {
        this.held.delete(id);
        void this.pump(id);
      }
    }, LOOK_AGAIN_MS);
    this.again.unref();
  }

  close(): void {
    this.closed = true;
    clearInterval(this.again);
  }

  /** What was open when CIC stopped: its agents are gone, and waking them by itself would surprise people. */
  afterRestart(): void {
    this.d.db.prepare(`UPDATE subtrees SET state = 'failed', reason = 'CIC was restarted before it finished.' WHERE state IN ('gathering', 'working', 'reporting')`).run();
  }

  /** The project's agents are being stopped (trust withdrawn, or the project removed): nothing open goes on. */
  stopping(projectId: string): void {
    for (const s of this.list(projectId).filter(isOpen)) this.set(s.id, { state: 'failed', reason: 'The agents in this project were stopped.' });
  }

  // ---------------------------------------------------------------- records

  list(projectId: string, limit = 60): Subtree[] {
    const open = this.rows("SELECT * FROM subtrees WHERE project_id = ? AND state IN ('gathering', 'working', 'reporting') ORDER BY created_at, rowid", projectId);
    const ended = this.rows("SELECT * FROM subtrees WHERE project_id = ? AND state NOT IN ('gathering', 'working', 'reporting') ORDER BY created_at DESC, rowid DESC LIMIT ?", projectId, limit).reverse();
    return [...ended, ...open].sort((a, b) => a.createdAt - b.createdAt);
  }

  private rows(sql: string, ...args: (string | number)[]): Subtree[] {
    return (this.d.db.prepare(sql).all(...args) as unknown as Row[]).map(toSubtree);
  }

  private row(id: string): Row | null {
    return (this.d.db.prepare('SELECT * FROM subtrees WHERE id = ?').get(id) as Row | undefined) ?? null;
  }

  require(id: string): Subtree {
    const r = this.row(id);
    if (!r) throw new RpcError('not_found', `Unknown subtree: ${id}`);
    return toSubtree(r);
  }

  get(id: string): { subtree: Subtree; flows: Flow[] } {
    const subtree = this.require(id);
    return { subtree, flows: (this.d.db.prepare('SELECT * FROM subtree_flows WHERE subtree_id = ? ORDER BY at, rowid').all(id) as unknown as FlowRow[]).map(toFlow) };
  }

  private set(id: string, patch: Partial<Pick<Subtree, 'state' | 'reason' | 'result'>> & { members?: Stored[] }): Subtree {
    const r = this.row(id)!;
    const members = patch.members ?? membersOf(r);
    const next = { state: patch.state ?? r.state, reason: patch.reason === undefined ? r.reason : patch.reason, result: patch.result === undefined ? r.result : patch.result };
    this.d.db.prepare('UPDATE subtrees SET state = ?, reason = ?, result = ?, members = ?, updated_at = ? WHERE id = ?').run(next.state, next.reason, next.result, JSON.stringify(members), Date.now(), id);
    const s = this.require(id);
    this.d.hub.broadcast(Topics.subtreeChanged, s);
    return s;
  }

  private flow(f: { id?: string; subtreeId: string; projectId: string; from: string; to: string; kind: Flow['kind']; summary: string; size: number; source?: string | null; text?: string | null; fromPane?: string | null; toPane?: string | null; pending?: boolean }): Flow {
    const id = f.id ?? crypto.randomUUID();
    this.d.db
      .prepare('INSERT INTO subtree_flows (id, subtree_id, from_part, to_part, kind, summary, size, source, text, from_pane, to_pane, pending, answered, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)')
      .run(id, f.subtreeId, f.from, f.to, f.kind, line(f.summary), f.size, f.source ?? null, f.text ?? null, f.fromPane ?? null, f.toPane ?? null, f.pending ? 1 : 0, Date.now());
    const flow = toFlow(this.d.db.prepare('SELECT * FROM subtree_flows WHERE id = ?').get(id) as unknown as FlowRow);
    this.d.hub.broadcast(Topics.subtreeFlow, { ...flow, projectId: f.projectId });
    return flow;
  }

  private project(id: string): Project {
    const p = this.d.projects.get(id);
    if (!p) throw new RpcError('not_found', `Unknown project: ${id}`);
    return p;
  }

  private agentState(projectId: string, part: string): Relevant['agent'] {
    const a = this.d.handoffs.agentOf(projectId, part);
    return !a ? 'asleep' : this.d.agents.activeTask(a.id) ? 'working' : 'idle';
  }

  // ---------------------------------------------------------------- choosing

  /** The parts of the project a goal could need: the top two levels, without snippets. */
  private async candidates(project: Project, tree: PartTree): Promise<Candidate[]> {
    const out: Candidate[] = [];
    const visit = async (id: string, depth: number) => {
      const level = tree.level(id);
      const words = await this.d.parts.wordsOn(project, tree, level);
      for (const [i, c] of level.children.entries()) {
        if (c.kind === 'snippet') continue;
        const w = words[i + 1];
        out.push({ part: c, words: w ? `${w.of ? `${w.of}: ` : ''}${w.words}` : null, ties: tree.ties(c.id) });
        if (depth < 2 && (c.kind === 'folder' || c.kind === 'group')) await visit(c.id, depth + 1);
      }
    };
    await visit('', 1);
    return out;
  }

  async relevant(projectId: string, from: string, goal: string, limit = 8): Promise<{ goal: string; parts: Relevant[]; notChosen: number; all: { part: Part; score: number; why: string }[] }> {
    const project = this.project(projectId);
    const tree = await this.d.parts.tree(project);
    const candidates = (await this.candidates(project, tree)).filter((c) => c.part.id !== from);
    const panes = new Map(this.d.agents.listPanes(projectId).map((p) => [p.id, p.part]));
    const weekAgo = Date.now() - 14 * 24 * 60 * 60_000;
    const recent = this.d.agents.listTasks(projectId).filter((t) => t.paneId && t.updatedAt > weekAgo && t.status !== 'cancelled').map((task) => ({ part: panes.get(task.paneId!) ?? '', task })).reverse();
    const all = rank(goal, from, candidates, this.d.notes.list(projectId), recent);
    const parts = all.slice(0, limit).map((r) => ({ part: r.part.id, kind: r.part.kind, label: r.part.label, score: r.score, why: r.why, agent: this.agentState(projectId, r.part.id) }));
    return { goal, parts, notChosen: candidates.length - parts.length, all };
  }

  // ---------------------------------------------------------------- opening

  /** The open subtree this pane is a member of and still has to report to, deepest first. */
  private memberOf(paneId: string, projectId: string): { s: Subtree; m: Member } | null {
    const open = this.list(projectId).filter(isOpen).sort((a, b) => b.depth - a.depth || b.createdAt - a.createdAt);
    for (const s of open) {
      const m = s.members.find((x) => x.paneId === paneId && (x.state === 'working' || x.state === 'waiting'));
      if (m) return { s, m };
    }
    return null;
  }

  async open(paneId: string, goal: string, wanted: { part: string; ask: string }[]): Promise<Subtree> {
    const pane = this.d.agents.requirePane(paneId);
    if (pane.role !== 'worker') throw new RpcError('forbidden', 'Verifiers and reviewers report with cic_report_submit; they do not open subtrees.');
    const project = this.project(pane.projectId);
    if (!project.trusted) throw new RpcError('forbidden', 'Trust this project before starting agents in it.');
    const parent = this.memberOf(paneId, project.id);
    const depth = parent ? parent.s.depth + 1 : 1;
    if (depth > MAX_SUBTREE_DEPTH) throw new RpcError('forbidden', `Subtrees go ${MAX_SUBTREE_DEPTH} deep at most, and this one would be ${depth} deep. Do it yourself, or ask single questions with cic_ask.`);
    const open = this.list(project.id).filter(isOpen);
    if (open.length >= MAX_OPEN) throw new RpcError('forbidden', `${MAX_OPEN} subtrees are open in this project already. Wait for one to finish.`);
    const lastHour = this.d.db.prepare("SELECT COUNT(*) AS n FROM subtrees WHERE project_id = ? AND created_by NOT LIKE 'user:%' AND created_at > ?").get(project.id, Date.now() - 3600_000) as { n: number };
    if (Number(lastHour.n) >= MAX_PER_HOUR) throw new RpcError('forbidden', `Agents opened ${MAX_PER_HOUR} subtrees in the last hour, which is the limit. Ask the person in your terminal how to go on.`);

    const tree = await this.d.parts.tree(project);
    const chosen: { part: string; ask: string }[] = [];
    for (const w of wanted) {
      const part = tree.named(w.part);
      if (part === null) throw new RpcError('not_found', `No single part called "${w.part}". Use an id from cic_relevant or cic_parts.`);
      if (part === pane.part) throw new RpcError('invalid_params', 'Your own part is not a member: you are the root of the subtree. Do that piece yourself.');
      if (chosen.some((c) => c.part === part)) throw new RpcError('invalid_params', `${name(part)} is named twice. Give each part one ask.`);
      chosen.push({ part, ask: w.ask.trim() });
    }
    const { all } = await this.relevant(project.id, pane.part, goal, 30);
    const whyOf = new Map(all.map((r) => [r.part.id, r.why]));
    const members: Stored[] = chosen.map((c) => ({
      part: c.part, paneId: null, ask: c.ask, state: 'waiting',
      why: whyOf.get(c.part) ?? all.find((r) => near(r.part.id, c.part))?.why ?? said(`Chosen by ${name(pane.part)}: ${line(c.ask, 120)}`),
    }));
    for (const r of all) {
      if (members.length >= chosen.length + LEFT_OUT_MOST) break;
      if ((pane.part !== '' && near(r.part.id, pane.part)) || [...chosen.map((c) => c.part), ...members.map((m) => m.part)].some((c) => near(c, r.part.id))) continue;
      members.push({ part: r.part.id, paneId: null, ask: '', why: r.why, state: 'left-out' });
    }
    const now = Date.now();
    const id = crypto.randomUUID();
    const number = Number((this.d.db.prepare('SELECT COALESCE(MAX(number), 0) AS n FROM subtrees WHERE project_id = ?').get(project.id) as { n: number }).n) + 1;
    this.d.db
      .prepare('INSERT INTO subtrees (id, project_id, number, goal, root_pane, root_part, parent, depth, state, members, created_by, reason, result, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?)')
      .run(id, project.id, number, goal.trim(), paneId, pane.part, parent?.s.id ?? null, depth, 'gathering', JSON.stringify(members), paneId, now, now);
    const s = this.require(id);
    this.d.hub.broadcast(Topics.subtreeChanged, s);
    // Each member's letter, written now: the goal, its own ask and its part, nothing else.
    for (const m of members.filter((x) => x.state === 'waiting')) {
      const text = await this.letter(project, s, m);
      this.flow({ subtreeId: id, projectId: project.id, from: pane.part, to: m.part, kind: 'ask', summary: m.ask, size: text.length, text, fromPane: paneId, pending: true });
    }
    this.prune(project.id);
    void this.pump(project.id);
    return this.require(id);
  }

  private prune(projectId: string): void {
    this.d.db
      .prepare(`DELETE FROM subtrees WHERE project_id = ? AND state IN ('done', 'failed', 'cancelled') AND id NOT IN (SELECT id FROM subtrees WHERE project_id = ? ORDER BY created_at DESC LIMIT ?)`)
      .run(projectId, projectId, KEEP);
  }

  // ---------------------------------------------------------------- letters

  /** What parts this one uses have reported in this subtree so far. */
  private heard(tree: PartTree, s: Subtree, part: string): string[] {
    const uses = tree.ties(part).uses;
    return (membersOf(this.row(s.id)!) as Stored[])
      .filter((o) => o.part !== part && o.state === 'answered' && o.said && uses.some((t) => near(t.id, o.part)))
      .map((o) => `- ${name(o.part)} said: ${said(o.said!)}`);
  }

  private async letter(project: Project, s: Subtree, m: Member): Promise<string> {
    const tree = await this.d.parts.tree(project);
    const brief = await this.d.brief(project, m.part, BRIEF_MOST).catch((err) => {
      this.d.log.warn({ err, part: m.part }, 'could not sum up a part');
      return '';
    });
    const heard = this.heard(tree, s, m.part);
    return [
      `[CIC subtree S-${s.number}, from ${name(s.rootPart)}] ${said(s.goal)}`,
      `Your part in it: ${said(m.ask)}`,
      `Why you: ${m.why}`,
      heard.length ? `What parts your code uses said already:\n${heard.join('\n')}` : '',
      said(brief),
      `Only the parts this needs were woken, and you get only what concerns yours. Work in your own part. If you need a fact another part holds, ask it one question with cic_ask instead of reading its code. ` +
        `If you need information from outside the project (a web page, docs), get it when you need it and record it with cic_fetch. ` +
        `If your piece itself spans several parts, you may open a subtree of your own with cic_subtree. When done, answer with cic_report in one paragraph: what you found or changed, and what the others need to know.`,
    ].filter(Boolean).join('\n\n');
  }

  // ---------------------------------------------------------------- questions, outside facts, reports

  /** Where this pane speaks from: the subtree it works in as a member, else the newest it opened. */
  private current(pane: Pane): Subtree {
    const mine = this.memberOf(pane.id, pane.projectId);
    if (mine) return mine.s;
    const rooted = this.list(pane.projectId).filter((s) => isOpen(s) && s.rootPane === pane.id).at(-1);
    if (rooted) return rooted;
    throw new RpcError('conflict', 'You are in no open subtree. Open one with cic_subtree, or hand work over with cic_handoff.');
  }

  async ask(paneId: string, to: string, question: string): Promise<{ subtree: number; askId: string; part: string }> {
    const pane = this.d.agents.requirePane(paneId);
    const project = this.project(pane.projectId);
    if (!project.trusted) throw new RpcError('forbidden', 'Trust this project before starting agents in it.');
    const s = this.current(pane);
    const part = (await this.d.parts.tree(project)).named(to);
    if (part === null) throw new RpcError('not_found', `No single part called "${to}". Use an id from cic_relevant or cic_parts.`);
    if (part === pane.part) throw new RpcError('invalid_params', 'That is your own part.');
    const r = this.row(s.id)!;
    const members = membersOf(r);
    const known = members.find((m) => m.part === part);
    if (!known || known.state === 'left-out') {
      const joined: Stored = { part, paneId: null, ask: question.trim(), why: said(`${name(pane.part)} asked it one question: ${line(question, 110)}`), state: 'asked' };
      if (known) Object.assign(known, joined);
      else members.push(joined);
      this.set(s.id, { members });
    }
    const id = crypto.randomUUID().slice(0, 8);
    const text =
      `[CIC question ${id} from ${name(pane.part)}, subtree S-${s.number}] ${said(question)}\n\n` +
      `It is for this goal: ${said(s.goal)}\n\nAnswer it in a few sentences with cic_report, askId "${id}". Then carry on with what you were doing.`;
    // A question's flow is named by the short id the agent types back.
    this.flow({ id: `q-${id}`, subtreeId: s.id, projectId: project.id, from: pane.part, to: part, kind: 'ask', summary: question, size: text.length, text, fromPane: paneId, pending: true });
    void this.pump(project.id);
    return { subtree: s.number, askId: id, part };
  }

  fetched(paneId: string, source: string, why: string, size: number | undefined): Flow {
    const pane = this.d.agents.requirePane(paneId);
    const s = this.current(pane);
    return this.flow({ subtreeId: s.id, projectId: pane.projectId, from: pane.part, to: OUTSIDE, kind: 'fetch', summary: why, size: size ?? 0, source: line(source, 2000) });
  }

  async report(paneId: string, summary: string, askId?: string): Promise<{ subtree: number; merged: boolean }> {
    const pane = this.d.agents.requirePane(paneId);
    const project = this.project(pane.projectId);
    if (askId) return this.answer(pane, project, askId.replace(/^q-/, ''), summary);
    const mine = this.memberOf(paneId, project.id);
    if (!mine) throw new RpcError('conflict', 'You have nothing to report to: you are no working member of an open subtree. To answer a question, pass its askId.');
    const { s, m } = mine;
    const below = this.list(project.id).find((x) => isOpen(x) && x.rootPane === paneId && x.parent === s.id);
    if (below) throw new RpcError('conflict', `S-${below.number}, which you opened, has not reported yet. Its result comes to you here; report after it.`);
    const members = membersOf(this.row(s.id)!);
    const me = members.find((x) => x.part === m.part)!;
    Object.assign(me, { state: 'answered', said: summary.trim() });
    this.set(s.id, { members });
    this.flow({ subtreeId: s.id, projectId: project.id, from: pane.part, to: s.rootPart, kind: 'result', summary, size: summary.length, text: summary, fromPane: paneId, toPane: s.rootPane });
    // Members still at work whose code uses this part hear what it said.
    const tree = await this.d.parts.tree(project);
    for (const o of members.filter((x) => x.state === 'working' && x.paneId && x.part !== pane.part)) {
      if (!tree.ties(o.part).uses.some((t) => near(t.id, pane.part))) continue;
      const text = `[CIC subtree S-${s.number}] ${name(pane.part)} reported, and your part's code uses it: ${said(summary)}`;
      this.flow({ subtreeId: s.id, projectId: project.id, from: pane.part, to: o.part, kind: 'context', summary: `What ${name(pane.part)} said, for ${name(o.part)}, whose code uses it.`, size: text.length, text, fromPane: paneId, toPane: o.paneId, pending: true });
    }
    const merged = this.settle(s.id);
    void this.pump(project.id);
    return { subtree: s.number, merged };
  }

  private answer(pane: Pane, project: Project, askId: string, text: string): { subtree: number; merged: boolean } {
    const q = this.d.db.prepare("SELECT * FROM subtree_flows WHERE id = ? AND kind = 'ask'").get(`q-${askId}`) as FlowRow | undefined;
    const s = q ? this.require(q.subtree_id) : null;
    if (!q || !s || s.projectId !== project.id || q.to_part !== pane.part) throw new RpcError('not_found', `No question "${askId}" was asked of your part.`);
    if (q.answered) throw new RpcError('conflict', 'That question was answered already.');
    if (!isOpen(s)) throw new RpcError('conflict', `S-${s.number} is ${s.state}: nobody waits for this answer any more.`);
    this.d.db.prepare('UPDATE subtree_flows SET answered = 1 WHERE id = ?').run(q.id);
    const letter = `[CIC] ${name(pane.part)} answered your question (S-${s.number}, ${askId}): ${said(text)}`;
    this.flow({ subtreeId: s.id, projectId: project.id, from: pane.part, to: q.from_part, kind: 'answer', summary: text, size: text.length, text: letter, fromPane: pane.id, toPane: q.from_pane, pending: true });
    const members = membersOf(this.row(s.id)!);
    const me = members.find((m) => m.part === pane.part);
    const open = this.d.db.prepare("SELECT 1 AS x FROM subtree_flows WHERE subtree_id = ? AND kind = 'ask' AND to_part = ? AND id LIKE 'q-%' AND answered = 0").get(s.id, pane.part);
    if (me && me.state === 'asked' && !open) {
      me.state = 'answered';
      this.set(s.id, { members });
    }
    const merged = this.settle(s.id);
    void this.pump(project.id);
    return { subtree: s.number, merged };
  }

  /** Everyone answered: the root gets one merged result. */
  private settle(id: string): boolean {
    const r = this.row(id)!;
    const s = toSubtree(r);
    if (s.state !== 'gathering' && s.state !== 'working') return false;
    const members = membersOf(r);
    if (members.some(busy)) return false;
    const answered = members.filter((m) => m.state === 'answered' && m.said);
    const left = members.filter((m) => m.state === 'left-out').map((m) => name(m.part));
    const parent = s.parent ? this.require(s.parent) : null;
    const result = [
      `[CIC subtree S-${s.number}] Everyone answered: ${said(s.goal)}`,
      ...answered.map((m) => `${name(m.part)}: ${said(m.said!)}`),
      left.length ? `Left out as not needed: ${left.join(', ')}.` : '',
      parent && isOpen(parent) ? `Put this together, then report to S-${parent.number} with cic_report in one paragraph.` : 'Put this together and carry on.',
    ].filter(Boolean).join('\n\n');
    this.set(id, { state: 'reporting', result });
    return true;
  }

  // ---------------------------------------------------------------- people

  cancel(id: string, by: string, reason?: string): Subtree {
    const s = this.require(id);
    if (!isOpen(s)) throw new RpcError('conflict', `S-${s.number} is already ${s.state}.`);
    const why = reason?.trim() ? `${by} cancelled it: ${reason.trim()}` : `${by} cancelled it.`;
    const stop = (x: Subtree) => {
      for (const child of this.list(x.projectId).filter((c) => c.parent === x.id && isOpen(c))) stop(child);
      const tell = new Set([x.rootPane, ...x.members.filter((m) => busy(m) && m.paneId).map((m) => m.paneId!)]);
      this.set(x.id, { state: 'cancelled', reason: why });
      const text = `[CIC] Subtree S-${x.number} was cancelled by ${said(by)}${reason?.trim() ? `: ${said(reason.trim())}` : '.'} Stop working on it; nobody waits for its report.`;
      for (const p of tell) if (this.d.panes.isLive(p)) this.d.whenFree(p, () => void this.d.panes.deliver(p, text));
    };
    stop(s);
    return this.require(id);
  }

  // ---------------------------------------------------------------- delivering

  pump(projectId: string): Promise<void> {
    const next = (this.chains.get(projectId) ?? Promise.resolve())
      .then(() => this.step(projectId))
      .catch((err) => {
        if (!this.closed) this.d.log.warn({ err }, 'subtree delivery failed');
      });
    this.chains.set(projectId, next);
    return next;
  }

  private awake(projectId: string): number {
    return this.d.panes.livePanes().filter((p) => p.projectId === projectId && p.role === 'worker' && p.agent !== 'shell' && !this.d.panes.isStopping(p.id)).length;
  }

  /** The running agent of a part, woken if there is room. null: wait. */
  private async reach(project: Project, part: string, paneId: string | null): Promise<Pane | null> {
    const live = paneId && this.d.panes.isLive(paneId) && !this.d.panes.isStopping(paneId) ? this.d.agents.pane(paneId) : null;
    const running = live ?? this.d.handoffs.agentOf(project.id, part);
    if (running) return running;
    if (this.awake(project.id) >= project.maxAwake) {
      this.held.add(project.id);
      return null;
    }
    return this.d.handoffs.wake(project, part, null);
  }

  private async step(projectId: string): Promise<void> {
    const project = this.d.projects.get(projectId);
    if (this.closed || !project?.trusted) return;
    for (const s of this.list(projectId).filter(isOpen)) {
      if (this.closed) return;
      const pending = this.d.db.prepare('SELECT * FROM subtree_flows WHERE subtree_id = ? AND pending = 1 ORDER BY at, rowid').all(s.id) as unknown as FlowRow[];
      for (const f of pending) {
        const now = this.row(s.id);
        if (this.closed || !now || !isOpen(toSubtree(now))) break;
        // Passed-on context is news: it reaches a member that is awake, and never wakes one.
        if (f.kind === 'context' && !(f.to_pane && this.d.panes.isLive(f.to_pane))) {
          const m = membersOf(now).find((x) => x.part === f.to_part);
          if (!m || m.state !== 'working') this.d.db.prepare('UPDATE subtree_flows SET pending = 0 WHERE id = ?').run(f.id);
          continue;
        }
        let to: Pane | null;
        try {
          to = await this.reach(project, f.to_part, f.to_pane);
        } catch (err) {
          this.set(s.id, { state: 'failed', reason: `The agent of ${name(f.to_part)} could not start: ${err instanceof Error ? err.message : String(err)}` });
          break;
        }
        if (!to) continue;
        this.d.db.prepare('UPDATE subtree_flows SET pending = 0, to_pane = ? WHERE id = ?').run(to.id, f.id);
        if (f.kind === 'ask' && !f.id.startsWith('q-')) this.moveMember(s.id, f.to_part, { paneId: to.id, state: 'working' });
        else if (f.kind === 'ask') this.moveMember(s.id, f.to_part, { paneId: to.id });
        this.give(to.id, f.text ?? '', s.id);
      }
      const after = this.row(s.id);
      if (!after) continue;
      const t = toSubtree(after);
      if (t.state === 'gathering' && !t.members.some((m) => m.state === 'waiting')) this.set(s.id, { state: 'working' });
      if (t.state === 'reporting') {
        const root = await this.reach(project, t.rootPart, t.rootPane).catch(() => null);
        if (!root) continue;
        this.set(s.id, { state: 'done' });
        this.give(root.id, t.result ?? '', s.id);
      }
    }
  }

  private moveMember(id: string, part: string, patch: Partial<Member>): void {
    const members = membersOf(this.row(id)!);
    const m = members.find((x) => x.part === part);
    if (!m) return;
    if (m.state === 'answered' && patch.state) delete patch.state;
    Object.assign(m, patch);
    this.set(id, { members });
  }

  /** Type a letter into an agent once nobody is typing there, unless the subtree ended meanwhile. */
  private give(paneId: string, text: string, subtreeId: string): void {
    const wanted = () => {
      const r = this.row(subtreeId);
      return !!r && (isOpen(toSubtree(r)) || r.state === 'done');
    };
    this.d.whenFree(paneId, () => {
      if (this.closed || !wanted()) return;
      void this.d.panes.deliver(paneId, text, wanted);
    });
  }
}
