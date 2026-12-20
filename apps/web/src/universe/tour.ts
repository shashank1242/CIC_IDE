import type { Relation, Tiers } from './architecture';

export type Words = (string | { part: string })[];

/** One stop of the tour: what it says, and what it lights while it says it. */
export interface Stop {
  id: string;
  title: string;
  words: Words;
  /** Gold: what this stop is about. */
  spot: string[];
  /** Blue: what it names besides. */
  lit: string[];
  /** Arrows to light, as [from, to]. */
  edges: [string, string][];
  /** For a stop about one part: what is in it. */
  inside?: string[];
}

export interface TourInput {
  project: string;
  /** What the project says it is, in its own words. */
  says: string | null;
  parts: { id: string; label: string; words: string | null; inside: string[] }[];
  rel: Relation[];
  tiers: Tiers;
  /** Parts with an agent awake inside, and how. */
  awake: { part: string; state: 'asking' | 'working' | 'ready' | 'starting' }[];
  processes: { number: number; goal: string; in: string[]; out: string[] }[];
}

const MOST_PARTS = 6;

const and = (ids: string[]): Words => ids.flatMap((p, i) => [...(i === 0 ? [] : [i === ids.length - 1 ? ' and ' : ', ']), { part: p }]);
const sentence = (s: string) => {
  const t = s.trim().replace(/\s+/g, ' ');
  return /[.!?]$/.test(t) ? t : `${t}.`;
};

/**
 * The tour a newcomer gets the first time: the whole in one sentence, then each main part from the ones people
 * start at down to what everything stands on (what it is, what it uses, who relies on it), then what is going on
 * right now, then how to use the map. Built only from what the project and its parts say about themselves.
 */
export function tourOf(t: TourInput): Stop[] {
  const main = t.tiers.rows.flat();
  const label = (id: string) => t.parts.find((p) => p.id === id)?.label ?? id;
  const stops: Stop[] = [];
  stops.push({
    id: 'whole',
    title: `${t.project}, in one minute`,
    words: [
      t.says ? `${sentence(t.says)} ` : '',
      main.length === 0 ? 'Its parts do not use each other, so each can be read on its own.' : `It has ${main.length} main ${main.length === 1 ? 'part' : 'parts'}, each with an agent of its own. An arrow from one part to another means its code relies on the other.`,
    ],
    spot: [], lit: main, edges: [],
  });
  const told = main.slice(0, MOST_PARTS);
  told.forEach((id, i) => {
    const part = t.parts.find((p) => p.id === id);
    const uses = t.rel.filter((r) => r.from === id).map((r) => r.to);
    const usedBy = t.rel.filter((r) => r.to === id).map((r) => r.from);
    const words: Words = [part?.words ? `${sentence(part.words)} ` : 'It does not say what it is for. '];
    if (uses.length) words.push('It uses ', ...and(uses), '. ');
    if (usedBy.length) words.push(...and(usedBy), usedBy.length === 1 ? ' relies on it.' : ' rely on it.');
    else words.push(i === 0 ? 'Nothing else here uses it: this is where things start.' : 'Nothing else here uses it.');
    if (!uses.length && usedBy.length) words.push(' It uses nothing else here: it is a foundation.');
    stops.push({ id: `part:${id}`, title: label(id), words, inside: part?.inside ?? [], spot: [id], lit: [...new Set([...uses, ...usedBy])], edges: t.rel.filter((r) => r.from === id || r.to === id).map((r) => [r.from, r.to]) });
  });
  const rest = main.slice(MOST_PARTS);
  if (rest.length) stops.push({ id: 'rest', title: 'And the rest', words: [...and(rest), rest.length === 1 ? ' is' : ' are', ' smaller; point at one to see what it connects.'], spot: [], lit: rest, edges: [] });
  if (t.tiers.aside.length) {
    stops.push({
      id: 'aside', title: 'Beside them', words: [...and(t.tiers.aside), t.tiers.aside.length === 1 ? ' stands' : ' stand', ' on its own: no code here uses it, and it uses none. Settings, documents and scripts usually are.'],
      spot: [], lit: t.tiers.aside, edges: [],
    });
  }
  const asking = t.awake.filter((a) => a.state === 'asking').map((a) => a.part);
  const working = t.awake.filter((a) => a.state !== 'asking').map((a) => a.part);
  const now: Words = [];
  if (asking.length) now.push(...and(asking), asking.length === 1 ? ' needs you. ' : ' need you. ');
  if (working.length) now.push(...and(working), working.length === 1 ? ' has an agent at work. ' : ' have agents at work. ');
  for (const p of t.processes.slice(0, 2)) {
    now.push(`Process ${p.number}, “${p.goal}”, involves `, ...and(p.in.filter((x) => x !== '')), p.out.length ? `, and left out ${p.out.length} ${p.out.length === 1 ? 'part' : 'parts'} it does not need. ` : '. ');
  }
  if (t.processes.length > 2) now.push(`${t.processes.length - 2} more processes are under way. `);
  if (!now.length) now.push('Nothing is running. Every agent is asleep until someone gives it work.');
  stops.push({
    id: 'now', title: 'What is going on now', words: now,
    spot: asking, lit: [...new Set([...working, ...t.processes.flatMap((p) => p.in)])].filter((p) => !asking.includes(p)), edges: [],
  });
  stops.push({
    id: 'map', title: 'This is your map now',
    words: ['The same picture stays. Point at a part to see what it connects, open it to talk to its agent, and press T to take this tour again.', t.processes.length ? ' Processes under way are listed above the map: each can be told as a story.' : ''],
    spot: [], lit: [...main, ...t.tiers.aside], edges: [],
  });
  return stops;
}
