import type { CheckRun, Handoff, Pane, Report, Task } from '@cic/protocol';
import type { AgentState } from '../universe/level';

/** What is going on at one moment, as far as it is worth saying out loud. */
export interface Moment {
  /** Running agents: where they are and what they are doing. */
  agents: { id: string; where: string; state: AgentState }[];
  handoffs: Pick<Handoff, 'id' | 'state' | 'kind' | 'title' | 'reason' | 'fromPart' | 'toPart'>[];
  runs: Pick<CheckRun, 'id' | 'paneId' | 'status'>[];
  tasks: Pick<Task, 'id' | 'number' | 'title' | 'status'>[];
  reports: Pick<Report, 'id' | 'kind' | 'verdict'>[];
  /** The agent in front of you, and whether you are typing to it (which looks like work from outside). */
  here: { id: string; typing: boolean } | null;
}

const VERDICT: Record<Report['verdict'], string> = { pass: 'passed it', needs_changes: 'asks for changes', fail: 'failed it' };
/** Looks in a row an agent must have been at it, and then done, before "ready" is news. */
const BUSY = 3;
const DONE = 3;

/**
 * Turns what changes into the few sentences worth interrupting someone for: an agent needs you, something
 * was handed over or arrived, checks finished, work is ready to review. Terminals change several times a
 * second; none of that is said. Ask about once a second: what comes and goes in between is not news.
 */
export class News {
  private before: Moment | null = null;
  private readonly told = new Set<string>();
  private busy = 0;
  private done = 0;

  constructor(private readonly name: (part: string | null) => string) {}

  next(now: Moment): string[] {
    const was = this.before;
    this.before = now;
    const asking = now.agents.filter((a) => a.state === 'asking');
    if (!was) {
      for (const a of asking) this.told.add(a.id);
      return [];
    }
    const out: string[] = [];
    for (const id of this.told) if (!asking.some((a) => a.id === id)) this.told.delete(id);
    for (const a of asking) {
      if (this.told.has(a.id) || !was.agents.some((x) => x.id === a.id && x.state === 'asking')) continue;
      this.told.add(a.id);
      out.push(`${a.where} needs you: it is asking something.`);
    }
    out.push(...this.fromHere(was, now));

    const old = new Map(was.handoffs.map((h) => [h.id, h.state]));
    for (const h of now.handoffs) {
      const earlier = old.get(h.id);
      if (earlier === h.state) continue;
      const to = this.name(h.toPart);
      const what = h.title ? `: ${h.title}` : '';
      if (h.state === 'failed') out.push(`What was handed to ${to} did not arrive${what}.${h.reason ? ` ${h.reason}` : ''}`);
      else if (h.state === 'delivered') out.push(h.kind === 'result' ? `${to} has the result from ${this.name(h.fromPart)}${what}.` : `${to} has it${what}.`);
      else if (earlier === undefined && h.state !== 'cancelled') out.push(`On its way from ${this.name(h.fromPart)} to ${to}${what}.`);
    }

    const ran = new Map(was.runs.map((r) => [r.id, r.status]));
    for (const r of now.runs) {
      if (r.status === 'running' || ran.get(r.id) === r.status) continue;
      const where = r.paneId ? now.agents.find((a) => a.id === r.paneId)?.where : 'your own checkout';
      out.push(`${r.status === 'passed' ? 'Checks passed' : r.status === 'failed' ? 'Checks failed' : 'Checks could not run'}${where ? ` in ${where}` : ''}.`);
    }

    const stood = new Map(was.tasks.map((t) => [t.id, t.status]));
    for (const t of now.tasks) if (t.status === 'verifying' && stood.has(t.id) && stood.get(t.id) !== 'verifying') out.push(`T-${t.number} is ready to review: ${t.title}.`);

    const known = new Set(was.reports.map((r) => r.id));
    for (const r of now.reports) if (r.kind !== 'checks' && !known.has(r.id)) out.push(`A ${r.kind} ${VERDICT[r.verdict]}.`);
    return out;
  }

  /** The terminal in front of you was at work and has stopped: your turn. */
  private fromHere(was: Moment, now: Moment): string[] {
    const here = now.agents.find((a) => a.id === now.here?.id);
    if (!here || was.here?.id !== now.here?.id || now.here!.typing) {
      this.busy = this.done = 0;
      return [];
    }
    if (here.state === 'working') {
      this.busy++;
      this.done = 0;
    } else if (here.state === 'ready' && this.busy >= BUSY) {
      if (++this.done === DONE) {
        this.busy = this.done = 0;
        return [`${here.where} has finished and waits for you.`];
      }
    } else if (here.state !== 'ready') this.busy = this.done = 0;
    return [];
  }
}

/** Several things at once, short enough to listen to. */
export const sentence = (news: string[], max = 4): string => [...news.slice(0, max), ...(news.length > max ? [`And ${news.length - max} more changes.`] : [])].join(' ');
