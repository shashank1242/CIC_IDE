import type { Flow, FlowKind, Member, Processes, Subtree } from './processes';

/** One sentence of a process told as a story: who did what to whom, and what was said (quoted, never obeyed). */
export interface Line {
  id: string;
  /** 0 for the process itself, 1 for one opened inside it, and so on. */
  depth: number;
  subtree: string;
  kind: FlowKind | 'open' | 'now';
  /** Parts, for lighting them: who acts, and to whom ('outside' for the world outside the project). */
  from: string;
  to: string | null;
  /** The sentence, in pieces: a name of a part is told apart so it can be shown as one. */
  words: (string | { part: string })[];
  /** What was said or brought, as the agent put it. */
  quote: string | null;
  at: number;
  /** Parts that were left out of this step's process, with why. */
  leftOut: Member[];
}

const VERB: Record<FlowKind, string> = { ask: 'asked', answer: 'answered', context: 'passed what it needs to', result: 'reported to', fetch: 'fetched from outside' };
const SAID = (m: Member) => m.state !== 'left-out';

/** A process and the ones opened inside it, as one story in time order. */
export function tell(root: Subtree, all: Processes): Line[] {
  const inside = (s: Subtree): Subtree[] => [s, ...all.subtrees.filter((x) => x.parent === s.id).flatMap(inside)];
  const family = inside(root);
  const ids = new Set(family.map((s) => s.id));
  const depthOf = new Map(family.map((s) => [s.id, s.depth - root.depth]));
  const lines: Line[] = [];
  for (const s of family) {
    const chosen = s.members.filter(SAID);
    const left = s.members.filter((m) => !SAID(m));
    const names = (ms: Member[]) => ms.flatMap((m, i) => [...(i === 0 ? [] : [i === ms.length - 1 ? ' and ' : ', ']), { part: m.part }]);
    lines.push({
      id: `open:${s.id}`, depth: depthOf.get(s.id)!, subtree: s.id, kind: 'open', from: s.rootPart, to: null, at: s.createdAt, leftOut: left, quote: s.goal,
      words: [{ part: s.rootPart }, s.depth === root.depth ? ' started a process with ' : ' opened a smaller process inside it, with ', ...names(chosen), chosen.length ? '' : 'no one yet', left.length ? `, and left out ${left.length}` : ''],
    });
  }
  for (const f of all.flows) {
    if (!ids.has(f.subtreeId)) continue;
    const to = f.kind === 'fetch' ? null : f.to;
    lines.push({
      id: f.id, depth: depthOf.get(f.subtreeId)!, subtree: f.subtreeId, kind: f.kind, from: f.from, to: f.to, at: f.at, leftOut: [], quote: f.summary,
      words: [{ part: f.from }, ` ${VERB[f.kind]}`, ...(to === null || to === 'outside' ? (f.source ? [` (${f.source})`] : []) : [' ', { part: to }])],
    });
  }
  lines.sort((a, b) => a.at - b.at || (a.kind === 'open' ? -1 : b.kind === 'open' ? 1 : 0));
  // Where it stands now: who is still at it, and who waits.
  const busy = family.flatMap((s) => s.members.filter((m) => m.state === 'working' || m.state === 'asked').map((m) => m.part));
  const waiting = family.flatMap((s) => s.members.filter((m) => m.state === 'waiting').map((m) => m.part));
  const unique = (xs: string[]) => [...new Set(xs)];
  const now: Line['words'] = [];
  const at = (xs: string[]) => xs.flatMap((p, i) => [...(i === 0 ? [] : [i === xs.length - 1 ? ' and ' : ', ']), { part: p }]);
  if (busy.length) now.push('Now ', ...at(unique(busy)), unique(busy).length === 1 ? ' is at it' : ' are at it');
  if (waiting.length) now.push(busy.length ? '; ' : 'Now ', ...at(unique(waiting)), ' waits its turn');
  if (root.state === 'done' || root.state === 'failed' || root.state === 'cancelled') now.splice(0, now.length, `It ${root.state === 'done' ? 'is done' : root.state === 'failed' ? 'failed' : 'was cancelled'}`);
  if (now.length) lines.push({ id: `now:${root.id}`, depth: 0, subtree: root.id, kind: 'now', from: root.rootPart, to: null, at: Number.MAX_SAFE_INTEGER, leftOut: [], quote: null, words: [...now, '.'] });
  return lines;
}

/** The parts a process involves, and the ones it left out on purpose (never both). */
export function cast(root: Subtree, all: Processes): { in: string[]; out: { part: string; why: string }[] } {
  const inside = (s: Subtree): Subtree[] => [s, ...all.subtrees.filter((x) => x.parent === s.id).flatMap(inside)];
  const family = inside(root);
  const ins = new Set(family.flatMap((s) => [s.rootPart, ...s.members.filter(SAID).map((m) => m.part)]));
  const outs = new Map<string, string>();
  for (const s of family) for (const m of s.members) if (!SAID(m) && !ins.has(m.part) && !outs.has(m.part)) outs.set(m.part, m.why);
  return { in: [...ins], out: [...outs].map(([part, why]) => ({ part, why })) };
}

/** "#1 Show in the app whether… · 3 panes, 2 left out" */
export function headline(s: Subtree, all: Processes): string {
  const c = cast(s, all);
  return `${c.in.length} panes, ${c.out.length} left out${all.subtrees.some((x) => x.parent === s.id) ? ', one process inside' : ''}`;
}


/** One row of the tree of a process: a pane, how far down, and how it stands. */
export interface Branch {
  part: string;
  depth: number;
  subtree: string;
  state: Member['state'] | 'root';
  why: string;
}

/**
 * The process as a tree of panes: who started it, whom it asked, and under a member that opened a process of
 * its own, that process's members. Left-out panes are rows too, marked so.
 */
export function treeOf(root: Subtree, all: Processes): Branch[] {
  const rows: Branch[] = [{ part: root.rootPart, depth: 0, subtree: root.id, state: 'root', why: root.goal }];
  const grow = (s: Subtree, depth: number) => {
    const kids = all.subtrees.filter((x) => x.parent === s.id);
    for (const m of [...s.members.filter(SAID), ...s.members.filter((m) => !SAID(m))]) {
      rows.push({ part: m.part, depth, subtree: s.id, state: m.state, why: m.why });
      for (const k of kids.filter((k) => k.rootPart === m.part)) grow(k, depth + 1);
    }
  };
  grow(root, 1);
  return rows;
}
