import { useEffect, useState } from 'react';
import type { PartLevel } from '@cic/protocol';
import { connection } from '../store';
import { NONE, made, type Flow, type Processes, type Subtree } from './processes';

export type { Flow, Member, Processes, Subtree } from './processes';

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
      // The seed of swarm/subtrees (tools/subtree-seed.cjs fixture()), put in by a script, else a made-up one.
      let given: Processes | null = null;
      try {
        given = JSON.parse(localStorage.getItem('cic.subtrees.data') ?? 'null') as Processes | null;
      } catch {
        given = null;
      }
      if (given?.subtrees && (given as { projectId?: string }).projectId === projectId) set(given);
      else if (origin) set(made(projectId, origin.children.map((c) => c.id)));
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
