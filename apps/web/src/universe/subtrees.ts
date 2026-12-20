import { useEffect, useState } from 'react';
import type { PartLevel } from '@cic/protocol';
import { connection } from '../store';

// The model of E:\cic-swarm\SUBTREES.md (packages/protocol/src/subtrees.ts on swarm/subtrees), with the same names.
// Kept here until that branch is merged; then these become imports from @cic/protocol.

export type SubtreeState = 'gathering' | 'working' | 'reporting' | 'done' | 'failed' | 'cancelled';
export type MemberState = 'waiting' | 'asked' | 'working' | 'answered' | 'left-out';
export interface Member {
  part: string;
  paneId: string | null;
  ask: string;
  /** One line: why this pane matters to the goal (or, left out, why it does not). */
  why: string;
  state: MemberState;
}
export interface Subtree {
  id: string;
  projectId: string;
  number: number;
  goal: string;
  rootPane: string;
  rootPart: string;
  parent: string | null;
  depth: number;
  state: SubtreeState;
  members: Member[];
  createdBy: string;
  createdAt: number;
  updatedAt: number;
}
export type FlowKind = 'ask' | 'answer' | 'context' | 'result' | 'fetch';
export interface Flow {
  id: string;
  subtreeId: string;
  from: string;
  to: string | 'outside';
  kind: FlowKind;
  summary: string;
  size: number;
  at: number;
  /** For a fetch: where it came from. */
  source?: string;
}
export interface Processes {
  subtrees: Subtree[];
  flows: Flow[];
}

const NONE: Processes = { subtrees: [], flows: [] };

/** The page shows a made-up afternoon of processes when asked to (?subtrees=fixture): until the server has them. */
export function wantsFixture(): boolean {
  try {
    return new URLSearchParams(location.search).get('subtrees') === 'fixture' || localStorage.getItem('cic.subtrees.fixture') === '1';
  } catch {
    return false;
  }
}

type Loose = (method: string, params: unknown) => Promise<unknown>;
const ask = connection.request.bind(connection) as unknown as Loose;

async function load(projectId: string): Promise<Processes> {
  const listed = (await ask('subtrees.list', { projectId })) as Subtree[] | { subtrees: Subtree[]; flows?: Flow[] };
  const subtrees = Array.isArray(listed) ? listed : listed.subtrees;
  if (!Array.isArray(listed) && listed.flows) return { subtrees, flows: listed.flows };
  const got = await Promise.all(subtrees.map((s) => ask('subtrees.get', { projectId, id: s.id }).catch(() => null)));
  const flows = got.flatMap((g) => ((g as { flows?: Flow[] } | null)?.flows ?? []));
  return { subtrees, flows };
}

/** The processes of a project: subtrees of panes and what passed between them. Follows them as they change. */
export function useProcesses(projectId: string, origin: PartLevel | null): Processes {
  const [got, set] = useState<Processes>(NONE);
  const fixture = wantsFixture();
  const ids = origin?.children.map((c) => c.id).join('\n') ?? '';
  useEffect(() => {
    if (fixture) {
      if (origin) set(made(projectId, origin.children.map((c) => c.id)));
      return;
    }
    let live = true;
    const again = () => void load(projectId).then((p) => live && set(p), () => live && set(NONE));
    again();
    const offs = ['subtree.changed', 'subtree.flow'].map((t) => connection.on(t, again));
    return () => {
      live = false;
      offs.forEach((off) => off());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, fixture, ids]);
  return got;
}

/**
 * A believable state with two processes, one inside the other, on the parts of this project. On CIC itself it
 * tells of real parts; elsewhere it picks parts by how tied they are.
 */
export function made(projectId: string, parts: string[], now = Date.now()): Processes {
  const has = (p: string) => parts.includes(p);
  const cic = ['apps/server', 'apps/web', 'packages/protocol', 'packages/indexer', 'packages/mcp'].every(has);
  const [a, b, c, d, e] = cic ? ['apps/server', 'packages/protocol', 'apps/web', 'packages/indexer', 'packages/mcp'] : [...parts.filter((p) => !p.startsWith('//') && !p.startsWith('.')), '', '', '', '', ''];
  if (!a || !b) return NONE;
  const min = 60_000;
  const t0 = now - 14 * min;
  const s1: Subtree = {
    id: 'st-1', projectId, number: 1, depth: 0, parent: null, rootPane: 'origin', rootPart: '', state: 'working', createdBy: 'Maya Torres', createdAt: t0, updatedAt: now - min,
    goal: cic ? 'Show in the app whether a project is ready to work in' : `Make ${a} and ${b} agree on one shape`,
    members: [
      { part: a, paneId: null, state: 'working', ask: cic ? 'Answer whether a project is ready' : `Change ${a}`, why: cic ? 'it is the only part that knows when reading a project has finished' : `${a} uses ${b} the most` },
      { part: b, paneId: null, state: 'answered', ask: cic ? 'Add a Ready type the server and the app share' : `Say what ${b} offers`, why: cic ? 'the answer travels between server and app in its types' : `${b} holds what ${a} relies on` },
      ...(c ? [{ part: c, paneId: null, state: 'waiting' as const, ask: cic ? 'Show readiness next to the project name' : `Follow the change in ${c}`, why: cic ? 'people see the answer here' : `${c} uses both` }] : []),
      ...(d ? [{ part: d, paneId: null, state: 'left-out' as const, ask: '', why: cic ? 'reads the files; when it is done is told by the server' : 'not tied to this goal' }] : []),
      ...(e ? [{ part: e, paneId: null, state: 'left-out' as const, ask: '', why: cic ? 'agents’ tools; nothing for people to see' : 'not tied to this goal' }] : []),
    ],
  };
  const s2: Subtree = {
    id: 'st-2', projectId, number: 2, depth: 1, parent: 'st-1', rootPane: 'pane-a', rootPart: a, state: 'working', createdBy: 'Maya Torres', createdAt: t0 + 6 * min, updatedAt: now - min,
    goal: cic ? 'Find where a project counts as ready' : `Find what ${a} needs from the others`,
    members: [
      ...(d ? [{ part: d, paneId: null, state: 'answered' as const, ask: cic ? 'When is a project fully read?' : 'What do you hold?', why: cic ? 'it knows when indexing finished' : `${a} uses it` }] : []),
      { part: b, paneId: null, state: 'asked', ask: cic ? 'Is there a status type already?' : 'Is there a type for it?', why: cic ? 'a status type may exist there' : 'shared types live here' },
      ...(c ? [{ part: c, paneId: null, state: 'left-out' as const, ask: '', why: cic ? 'shows the answer; does not decide it' : 'not needed for this' }] : []),
    ],
  };
  let n = 0;
  const flow = (s: Subtree, from: string, to: string, kind: FlowKind, summary: string, at: number, size = 400, source?: string): Flow => ({ id: `f${++n}`, subtreeId: s.id, from, to, kind, summary, size, at: t0 + at * min, ...(source ? { source } : {}) });
  const flows: Flow[] = cic ? [
    flow(s1, '', a, 'ask', 'Answer whether a project is ready, over the wire', 0.2, 620),
    flow(s1, '', b, 'ask', 'Add a Ready type the server and the app share', 0.3, 540),
    flow(s1, '', c, 'ask', 'Show readiness next to the project name, once the type exists', 0.4, 480),
    flow(s1, b, '', 'answer', 'Added Ready: { state, since, why } in parts.ts', 3, 900),
    flow(s1, '', a, 'context', 'protocol: the Ready type is in parts.ts', 3.4, 300),
    flow(s2, a, d, 'ask', 'When is a project fully read?', 6.2, 120),
    flow(s2, d, a, 'answer', 'When index.status turns ready; the store knows the time', 7.5, 680),
    flow(s1, a, 'outside', 'fetch', 'How Fastify answers health checks', 8.2, 2400, 'fastify.dev/docs/latest/Guides/Recommendations'),
    flow(s2, a, b, 'ask', 'Is there a status type already?', 9, 110),
  ] : [
    flow(s1, '', a, 'ask', s1.members[0]!.ask, 0.2),
    flow(s1, '', b, 'ask', s1.members[1]!.ask, 0.3),
    flow(s1, b, '', 'answer', `${b} answered`, 3),
    flow(s2, a, b, 'ask', 'Is there a type for it?', 6),
  ];
  return { subtrees: [s1, s2], flows };
}
