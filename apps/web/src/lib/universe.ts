import { useEffect, useState } from 'react';
import type { GraphNode, SnippetSummary, UniverseGraph } from '@cic/protocol';
import { connection, useApp } from '../store';

let cached: { projectId: string; version: number; graph: Promise<UniverseGraph> } | null = null;

/** The current map of a project, fetched once per index version and shared by everything that needs it. */
export function loadUniverse(projectId: string, fresh = false): Promise<UniverseGraph> {
  const version = useApp.getState().indexStatus[projectId]?.stats?.indexedAt ?? 0;
  if (!fresh && cached?.projectId === projectId && cached.version === version) return cached.graph;
  const entry = { projectId, version, graph: connection.request('graph.get', { projectId }) };
  cached = entry;
  entry.graph.catch(() => {
    if (cached === entry) cached = null;
  });
  return entry.graph;
}

/** Hide the index's internal prefixes ("#block:…"). */
export const displayName = (s: Pick<GraphNode, 'qualifiedName'>) => s.qualifiedName.replace(/^#(block|section):/, '');

const names = new Map<string, SnippetSummary | null>();

/** Snippets by id. Missing from the result: not loaded yet. null: no longer in the code. */
export function useSnippets(projectId: string, ids: string[]): Map<string, SnippetSummary | null> {
  const version = useApp((s) => s.indexStatus[projectId]?.stats?.indexedAt ?? 0);
  const [, redraw] = useState(0);
  const key = ids.join();
  const at = (id: string) => `${projectId}:${version}:${id}`;
  useEffect(() => {
    const need = [...new Set(ids)].filter((id) => !names.has(at(id))).slice(0, 500);
    if (!need.length) return;
    let cancelled = false;
    connection.request('snippets.summaries', { projectId, ids: need }).then(
      (found) => {
        if (names.size > 5000) names.clear();
        for (const id of need) names.set(at(id), found.find((s) => s.id === id) ?? null);
        if (!cancelled) redraw((n) => n + 1);
      },
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, version, key]);
  return new Map(ids.flatMap((id) => (names.has(at(id)) ? [[id, names.get(at(id))!] as const] : [])));
}
