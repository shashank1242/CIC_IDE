import { partHolds, type Handoff, type Part, type Proof } from './parts.js';
import type { Note } from './notes.js';
import type { Pane, Task } from './agents.js';
import type { Report } from './review.js';

/**
 * What became of the work in a project, boiled down to what still matters. Every piece of work is one
 * strand, told by where it ended up: the open ends first, then what is done. Made only from what CIC has
 * on record, by the same rules for people (the browser has the records live) and for agents (the daemon
 * tells them when they wake), so both know the same things.
 */

/** Where a piece of work stands, in the order a person should hear about it. Up to "approved" nothing moves without a person. */
const STANDS = ['lost', 'changes', 'failing', 'review', 'approved', 'checking', 'working', 'stopped', 'waiting', 'done'] as const;
export type Stand = (typeof STANDS)[number];

export interface Records {
  tasks: Task[];
  panes: Pane[];
  handoffs: Handoff[];
  reports: Report[];
  proofs: Proof[];
  /** The file a snippet is in, if it still exists: work nobody has yet belongs where its code is. */
  fileOf(snippetId: string): string | undefined;
}

export interface Strand {
  id: string;
  stand: Stand;
  /** When it got there. */
  at: number;
  /** The part whose agent has it; until someone does, the parts it is about. */
  parts: string[];
  /** What it is, as it was asked. Empty when an agent changed code without a task. */
  title: string;
  /** The last word on it, by whoever had it. */
  said: string | null;
  by: 'agent' | 'verifier' | 'reviewer' | 'asker' | 'cic' | null;
  task: Task | null;
  pane: Pane | null;
  proof: Proof | null;
  /** The review that decides where it stands. */
  report: Report | null;
  /** How it came to its part. */
  handoff: Handoff | null;
  /** Pieces of it that its agent gave to others. */
  pieces: Strand[];
}

const rank = (s: Strand) => STANDS.indexOf(s.stand);
/** Nothing happens here until a person decides. */
export const needsPerson = (s: Strand) => rank(s) <= STANDS.indexOf('approved');
export const isOpen = (s: Strand) => s.stand !== 'done';

/** Every piece of work that wasn't called off: what needs a person first, then what is unfinished, then what is done, newest first. */
export function strandsOf(r: Records): Strand[] {
  const panes = new Map(r.panes.map((p) => [p.id, p]));
  const proofs = new Map(r.proofs.map((p) => [p.paneId, p]));
  const sent = new Map<string, Handoff>();
  for (const h of r.handoffs) if (h.kind === 'work' && h.taskId && h.state !== 'cancelled') sent.set(h.taskId, h);
  const judged = new Map<string, Report>();
  for (const x of r.reports) if (x.taskId && x.createdAt >= (judged.get(x.taskId)?.createdAt ?? 0)) judged.set(x.taskId, x);
  const checking = new Set(r.panes.filter((p) => p.role !== 'worker' && p.status === 'running').map((p) => p.reviewTaskId));

  const out: Strand[] = [];
  for (const task of r.tasks) {
    if (task.status === 'cancelled') continue;
    const pane = (task.paneId && panes.get(task.paneId)) || null;
    const handoff = sent.get(task.id) ?? null;
    const proof = (pane && proofs.get(pane.id)) ?? null;
    const last = judged.get(task.id);
    // A review that asks for changes stands until the agent says it is done again.
    const report = last && (last.verdict !== 'pass') === (task.status === 'working') ? last : null;
    const about = task.snippetIds.flatMap((id) => (r.fileOf(id) ? [`${r.fileOf(id)}#${id}`] : []));
    const base = {
      id: task.id, title: task.title, task, pane, proof, handoff, report, pieces: [],
      parts: pane ? [pane.part] : handoff ? [handoff.toPart] : about.length ? [...new Set(about)] : [''],
    };
    const own = { said: task.summary, by: 'agent' as const, at: task.updatedAt };
    const intent = { said: task.intent ?? pane?.intent ?? null, by: 'agent' as const };
    if (task.status === 'shipped') out.push({ ...base, ...own, stand: 'done' });
    else if (task.status === 'approved') out.push({ ...base, ...own, stand: 'approved' });
    else if (task.status === 'verifying') out.push({ ...base, ...own, stand: proof?.state === 'failed' ? 'failing' : checking.has(task.id) ? 'checking' : 'review' });
    else if (handoff?.state === 'failed') out.push({ ...base, stand: 'lost', at: handoff.updatedAt, said: handoff.reason, by: 'cic' });
    else if (!pane || task.status === 'queued') out.push({ ...base, stand: 'waiting', at: task.createdAt, said: task.body || null, by: 'asker' });
    else if (pane.status === 'running') out.push({ ...base, ...intent, stand: 'working', at: task.updatedAt });
    else if (report) out.push({ ...base, stand: 'changes', at: report.createdAt, said: report.summary, by: report.kind === 'reviewer' ? 'reviewer' : 'verifier' });
    else out.push({ ...base, ...intent, stand: 'stopped', at: pane.stoppedAt ?? task.updatedAt });
  }

  const busy = new Set(out.map((s) => s.pane?.id));
  for (const pane of r.panes) {
    // Someone talked to this agent directly, and it left changes behind that nothing else tells of.
    const proof = proofs.get(pane.id);
    if (!proof?.files.length || busy.has(pane.id) || pane.status === 'running') continue;
    out.push({ id: pane.id, stand: 'stopped', at: pane.stoppedAt ?? pane.createdAt, parts: [pane.part], title: '', said: pane.intent, by: 'agent', task: null, pane, proof, report: null, handoff: null, pieces: [] });
  }
  for (const h of r.handoffs) {
    if (h.kind === 'context' && h.state === 'failed') out.push({ id: h.id, stand: 'lost', at: h.updatedAt, parts: [h.toPart], title: h.title, said: h.reason, by: 'cic', task: null, pane: null, proof: null, report: null, handoff: h, pieces: [] });
  }
  for (const s of out) {
    if (s.pane && s.task) s.pieces = out.filter((x) => x !== s && x.handoff && x.handoff.fromPane === s.pane!.id && x.handoff.createdAt >= s.task!.createdAt);
  }
  return out.sort((a, b) => rank(a) - rank(b) || b.at - a.at);
}

/** Where it stands, in a few plain words. */
export function standWord(s: Strand): string {
  switch (s.stand) {
    case 'lost': return 'Did not arrive';
    case 'changes': return 'Changes wanted';
    case 'failing': return 'Done, but checks fail';
    case 'review': return 'Ready to review';
    case 'approved': return 'Approved, not merged';
    case 'checking': return 'Being checked';
    case 'working': return 'In progress';
    case 'stopped': return s.task ? 'Stopped, not finished' : 'Changed, not merged';
    case 'waiting': return 'Waiting for an agent';
    case 'done': return s.task?.prUrl ? 'In a pull request' : 'Merged';
  }
}

/** What an unmerged change amounts to: how much, and whether it is proven. */
export function changeWords(p: Proof): string {
  const n = p.files.length;
  const fresh = p.files.filter((f) => f.status === 'added').length;
  const much = `${n} ${n === 1 ? 'file' : 'files'} changed${fresh && n > 1 ? `, ${fresh} of them new` : ''}`;
  const proven: Record<Proof['state'], string> = {
    verified: 'the checks passed on exactly this code', checks_altered: 'the checks passed, but it also changes the checks', failed: 'the checks fail on it',
    checked_then_edited: 'edited after the checks', never_checked: 'not checked yet', no_changes: '',
  };
  return proven[p.state] ? `${much}; ${proven[p.state]}` : much;
}

/**
 * Without what can't be seen: characters that change how text reads (right-to-left marks, zero-width ones)
 * and control characters. Shown or told, a line then says what it seems to say. Line breaks and tabs stay.
 */
export const clean = (text: string): string => text.replace(/\p{Cf}+/gu, '').replace(/[\p{Cc}\u2028\u2029]/gu, (c) => (c === '\n' || c === '\t' ? c : ' '));

/** Brackets that could make a line pass as one of CIC's own ("[CIC task T-3] …"), and what closes each. */
const OPENS = '[［⟦〔【⁅';
const CLOSES = ']］⟧〕】⁆';
const TAG = new RegExp(`[${OPENS.replace(/[[\]]/g, '\\$&')}](\\s*CIC\\b[^${CLOSES.replace(/[[\]]/g, '\\$&')}\\n]{0,120})[${CLOSES.replace(/[[\]]/g, '\\$&')}]`, 'giu');
const OPEN = new RegExp(`[${OPENS.replace(/[[\]]/g, '\\$&')}](?=\\s*CIC\\b)`, 'giu');

/**
 * Words from files, agents and people, to be told to an agent: clean, and never able to pass as CIC's own lines. A
 * bracketed CIC tag in them is shown in guillemets, «CIC task T-3», which reads as a quote of one, not as a typo.
 */
export const quoted = (text: string): string => clean(text).replace(TAG, '«$1»').replace(OPEN, '«');

/** Abbreviations whose dot ends no sentence. */
const SHORT = /\b(e\.g|i\.e|etc|vs|cf|approx|no|mr|mrs|ms|dr|st)\.$/i;

/**
 * Someone's words, short enough: whole when they fit, else up to the end of a sentence, else up to the end
 * of a word with "…" to show that there is more. Only a single word longer than all the room is cut inside.
 * Never longer than `max`.
 */
export function cut(text: string, max: number): string {
  const t = clean(text).replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  if (max < 2) return '';
  // A dot inside a name ("a.ts") doesn't end a sentence: what follows must look like a new one.
  let end = 0;
  for (const m of t.slice(0, max + 2).matchAll(/[.!?][)"”’]?(?= [\p{Lu}\p{N}"“`(])/gu)) {
    if (m.index + m[0].length <= max && !SHORT.test(t.slice(Math.max(0, m.index - 8), m.index + 1))) end = m.index + m[0].length;
  }
  if (end >= max * 0.2) return t.slice(0, end);
  const room = t.slice(0, max);
  const space = room.lastIndexOf(' ');
  const words = space > 0 ? room.slice(0, space).replace(/[\s,;:.–—-]+$/, '') : '';
  return `${words || t.slice(0, max - 1)}…`;
}

/**
 * The notes worth reading about a part: those of it and of what is in it. What an agent said when it
 * finished a task waits while that task is still open (the open end quotes it) unless a person corrected
 * it, and is left out when the work was called off: what it claimed was not taken.
 */
export function notesOf(part: { id: string; kind: Part['kind']; holds: string[] }, notes: Note[], tasks: Pick<Task, 'id' | 'status'>[]): Note[] {
  const status = new Map(tasks.map((t) => [t.id, t.status]));
  return notes.filter((n) => {
    if (!partHolds(part, n.part)) return false;
    const s = n.taskId ? status.get(n.taskId) : undefined;
    if (s === 'cancelled') return false;
    return n.editedBy !== null || s === undefined || s === 'shipped';
  });
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** How long ago, as you would say it. */
export function ago(at: number, now: number): string {
  const gone = now - at;
  const n = (k: number, one: string) => `${k} ${one}${k === 1 ? '' : 's'} ago`;
  if (gone < MINUTE) return 'just now';
  if (gone < HOUR) return `${Math.floor(gone / MINUTE)} min ago`;
  const midnight = new Date(now).setHours(0, 0, 0, 0);
  if (at >= midnight || gone < 6 * HOUR) return `${Math.floor(gone / HOUR)} h ago`;
  // Whole days by the calendar: last night is yesterday, not "9 h ago".
  const days = Math.ceil((midnight - at) / DAY);
  if (days <= 1) return 'yesterday';
  if (days < 14) return n(days, 'day');
  if (days < 60) return n(Math.floor(days / 7), 'week');
  return days < 365 ? n(Math.floor(days / 30), 'month') : n(Math.floor(days / 365), 'year');
}
