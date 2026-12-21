import type { FlowKind, Member, Processes, Subtree } from './processes';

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
  /** The number of the process this line belongs to. */
  process: number;
  /** Flows are numbered once per story, in time order: the same number on the map and in the list. */
  n: number | null;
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
      id: `open:${s.id}`, depth: depthOf.get(s.id)!, subtree: s.id, process: s.number, n: null, kind: 'open', from: s.rootPart, to: null, at: s.createdAt, leftOut: left, quote: s.goal,
      words: [{ part: s.rootPart }, s.depth === root.depth ? ' started a process with ' : ' opened a smaller process inside it, with ', ...names(chosen), chosen.length ? '' : 'no one yet', left.length ? `, and left out ${left.length}` : ''],
    });
  }
  for (const f of all.flows) {
    if (!ids.has(f.subtreeId)) continue;
    const to = f.kind === 'fetch' ? null : f.to;
    lines.push({
      id: f.id, depth: depthOf.get(f.subtreeId)!, subtree: f.subtreeId, process: family.find((x) => x.id === f.subtreeId)!.number, n: null, kind: f.kind, from: f.from, to: f.to, at: f.at, leftOut: [], quote: f.summary,
      words: [{ part: f.from }, ` ${VERB[f.kind]}`, ...(to === null || to === 'outside' ? (f.source ? [` (${f.source})`] : []) : [' ', { part: to }])],
    });
  }
  lines.sort((a, b) => a.at - b.at || (a.kind === 'open' ? -1 : b.kind === 'open' ? 1 : 0));
  let n = 0;
  for (const l of lines) if (l.kind !== 'open' && l.kind !== 'now') l.n = ++n;
  // Where it stands now: who is still at it, and who waits.
  const busy = family.flatMap((s) => s.members.filter((m) => m.state === 'working' || m.state === 'asked').map((m) => m.part));
  const waiting = family.flatMap((s) => s.members.filter((m) => m.state === 'waiting').map((m) => m.part));
  const unique = (xs: string[]) => [...new Set(xs)];
  const now: Line['words'] = [];
  const at = (xs: string[]) => xs.flatMap((p, i) => [...(i === 0 ? [] : [i === xs.length - 1 ? ' and ' : ', ']), { part: p }]);
  if (busy.length) now.push('Now ', ...at(unique(busy)), unique(busy).length === 1 ? ' is at it' : ' are at it');
  if (waiting.length) now.push(busy.length ? '; ' : 'Now ', ...at(unique(waiting)), ' waits its turn');
  if (root.state === 'done' || root.state === 'failed' || root.state === 'cancelled') now.splice(0, now.length, `It ${root.state === 'done' ? 'is done' : root.state === 'failed' ? 'failed' : 'was cancelled'}`);
  if (now.length) lines.push({ id: `now:${root.id}`, depth: 0, subtree: root.id, process: root.number, n: null, kind: 'now', from: root.rootPart, to: null, at: Number.MAX_SAFE_INTEGER, leftOut: [], quote: null, words: [...now, '.'] });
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

/** A left-out reason worth showing: not the part's purpose again, and a path as it is written. Null when it says nothing. */
export function reasonOf(why: string): string | null {
  const t = why.trim();
  if (!t || /^it is for\b/i.test(t) || /^it holds\b/i.test(t) && t.length < 12) return null;
  // "Apps/server/src uses it": the server wrote a path at the start of a sentence.
  return /^[A-Z][a-z0-9._-]*\/\S/.test(t) ? t[0]!.toLowerCase() + t.slice(1) : t;
}

export interface Mark {
  label: string;
  text: string;
  tone: 'in' | 'out' | 'quiet';
}

const WORD: Record<Member['state'], string> = { waiting: 'waits', asked: 'asked', working: 'at work', answered: 'answered', 'left-out': 'left out' };

/**
 * How each card on the map stands in a story: lit when its part (or a part inside it) is in any process of the family;
 * left out only when the part itself was left out and is in none of them; a left-out part inside a card is a quiet line.
 * A card's note comes from its most relevant member: the current line's process first, then the deepest, its own part first.
 */
export function marks(root: Subtree, all: Processes, current: string | null, onMap: (part: string) => string | null): { lit: Set<string>; out: Map<string, string>; notes: Map<string, Mark> } {
  const inside = (s: Subtree): Subtree[] => [s, ...all.subtrees.filter((x) => x.parent === s.id).flatMap(inside)];
  const family = inside(root);
  const lit = new Set<string>();
  const picks = new Map<string, { s: Subtree; m: Member | null; exact: boolean }[]>();
  const leftSelf = new Map<string, string>();
  const leftInner = new Map<string, string[]>();
  for (const s of family) {
    const opener = onMap(s.rootPart);
    if (opener) {
      lit.add(opener);
      picks.set(opener, [...(picks.get(opener) ?? []), { s, m: null, exact: opener === s.rootPart }]);
    }
    for (const m of s.members) {
      const card = onMap(m.part);
      if (!card) continue;
      const exact = card === m.part;
      if (m.state !== 'left-out') {
        lit.add(card);
        picks.set(card, [...(picks.get(card) ?? []), { s, m, exact }]);
      } else if (exact) leftSelf.set(card, m.why);
      else leftInner.set(card, [...(leftInner.get(card) ?? []), m.part.slice(card.length + 1) || m.part]);
    }
  }
  const out = new Map<string, string>();
  for (const [card, why] of leftSelf) if (!lit.has(card)) out.set(card, reasonOf(why) ?? '');
  const notes = new Map<string, Mark>();
  for (const [card, ps] of picks) {
    const best = [...ps].sort((a, b) => Number(b.s.id === current) - Number(a.s.id === current) || b.s.depth - a.s.depth || Number(b.exact) - Number(a.exact) || Number(Boolean(b.m)) - Number(Boolean(a.m)))[0]!;
    notes.set(card, best.m ? { label: `${best.s.number} · ${WORD[best.m.state]}`, text: best.m.ask || reasonOf(best.m.why) || '', tone: 'in' } : { label: `${best.s.number} · opened it`, text: best.s.goal, tone: 'in' });
  }
  for (const [card, why] of out) notes.set(card, { label: 'left out', text: why, tone: 'out' });
  for (const [card, parts] of leftInner) if (!notes.has(card)) notes.set(card, { label: 'inside', text: `${parts.slice(0, 2).join(', ')} left out`, tone: 'quiet' });
  return { lit, out, notes };
}
