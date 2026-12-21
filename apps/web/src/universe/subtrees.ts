import { useEffect, useState } from 'react';
import { Topics, type PartLevel } from '@cic/protocol';
import { connection } from '../store';
import { NONE, made, type Processes } from './processes';

export type { Flow, Member, Processes, Subtree } from './processes';

/** The page shows a made-up afternoon of processes when asked to (?subtrees=fixture): until the server has them. */
export function wantsFixture(): boolean {
  try {
    return new URLSearchParams(location.search).get('subtrees') === 'fixture' || localStorage.getItem('cic.subtrees.fixture') === '1';
  } catch {
    return false;
  }
}

async function load(projectId: string): Promise<Processes> {
  const subtrees = await connection.request('subtrees.list', { projectId });
  const got = await Promise.all(subtrees.map((s) => connection.request('subtrees.get', { id: s.id }).catch(() => null)));
  return { subtrees, flows: got.flatMap((g) => g?.flows ?? []) };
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
    // A burst of flows is read once.
    let timer: ReturnType<typeof setTimeout> | null = null;
    const soon = (data: unknown) => {
      if ((data as { projectId?: string } | null)?.projectId !== projectId) return;
      if (!timer) timer = setTimeout(() => ((timer = null), again()), 150);
    };
    const offs = [Topics.subtreeChanged, Topics.subtreeFlow].map((t) => connection.on(t, soon));
    return () => {
      live = false;
      offs.forEach((off) => off());
      if (timer) clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, fixture, ids]);
  return got;
}
