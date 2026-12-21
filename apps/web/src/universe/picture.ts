import { useEffect, useMemo, useRef, useState } from 'react';
import type { Proof, SnippetSummary } from '@cic/protocol';
import { connection, useApp } from '../store';
import { useAgents } from '../agents/store';

/** One file of a picture, unpacked. Rows are [indent, length, light], and can stand for several lines. */
export interface Drawn {
  path: string;
  child: number;
  lines: number;
  rows: Uint8Array;
}
export interface Picture {
  files: Drawn[];
  /** Position of a file by its path. */
  at: Map<string, number>;
}

const cache = new Map<string, Promise<Picture>>();
/** Pictures already drawn once: shown at once when you come back, instead of drawing in again. */
const known = new Map<string, Picture>();

function load(projectId: string, part: string, version: number): Promise<Picture> {
  const key = `${projectId}:${version}:${part}`;
  let p = cache.get(key);
  if (!p) {
    p = connection.request('parts.picture', { projectId, part }, 60_000).then((r) => {
      const files = r.files.map((f) => ({ ...f, rows: Uint8Array.from(atob(f.rows), (c) => c.charCodeAt(0)) }));
      return { files, at: new Map(files.map((f, i) => [f.path, i])) };
    });
    const mine = p;
    p.then((picture) => cache.get(key) === mine && known.set(key, picture), () => cache.delete(key));
    if (cache.size > 24) {
      const old = cache.keys().next().value!;
      cache.delete(old);
      known.delete(old);
    }
    cache.set(key, p);
  }
  return p;
}

/** What the code of a part looks like, or null until it is drawn. Belongs to `part`: never shows the last one's code meanwhile. */
export function usePicture(projectId: string, part: string | null): Picture | null {
  const version = useApp((s) => s.indexStatus[projectId]?.stats?.indexedAt ?? 0);
  const [state, set] = useState<{ part: string; picture: Picture } | null>(null);
  useEffect(() => {
    if (part === null) return;
    let cancelled = false;
    load(projectId, part, version).then((picture) => !cancelled && set({ part, picture }), () => undefined);
    return () => {
      cancelled = true;
    };
  }, [projectId, part, version]);
  const ready = part === null ? undefined : known.get(`${projectId}:${version}:${part}`);
  return ready ?? (state && state.part === part ? state.picture : null);
}

// ---------------------------------------------------------------- what is going on in the code

/** live: an agent is changing it. open: changed, nothing proven yet. proven: the checks passed on exactly this code. broken: they failed. */
export type Tone = 'live' | 'open' | 'proven' | 'broken';
export const TONE_WORD: Record<Tone, string> = {
  live: 'an agent is changing it', open: 'changed, not proven yet', proven: 'changed, and the checks passed on it', broken: 'changed, and the checks failed',
};
/** When several things are true of one place, the one a person should know first. */
const RANK: Record<Tone, number> = { proven: 0, open: 1, live: 2, broken: 3 };

export interface Work {
  files: Map<string, Tone>;
  /** Changed lines of a file, both ends included. */
  lines: Map<string, { from: number; to: number; tone: Tone }[]>;
  /** Files agents made that are not in the project yet, so the picture has no place for them. */
  fresh: string[];
}

/** What a change looks like on the picture, given how far it is proven and whether its agent is still on it. */
export function toneOf(state: Proof['state'], busy: boolean): Tone | null {
  if (state === 'no_changes') return null;
  if (state === 'verified') return 'proven';
  // While someone is at work, a failure is a step on the way, not news.
  if (busy) return 'live';
  return state === 'failed' ? 'broken' : 'open';
}

/** The unmerged changes of all agents, and how far each is proven. Asked again whenever something happened that can change it. */
export function useProofs(projectId: string): Proof[] {
  const tasks = useAgents((s) => s.tasks);
  const runs = useAgents((s) => s.runs);
  const snapshotTick = useAgents((s) => s.snapshotTick);
  const panes = useAgents((s) => s.panes.length);
  const [proofs, setProofs] = useState<Proof[]>([]);
  const asked = useRef(false);
  useEffect(() => {
    let cancelled = false;
    // At once when the page opens; after that agents save often, so once things are quiet for a moment.
    const t = setTimeout(() => {
      connection.request('review.proofs', { projectId }, 60_000).then((p) => !cancelled && setProofs(p), () => undefined);
    }, asked.current ? 700 : 0);
    asked.current = true;
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [projectId, snapshotTick, runs, tasks, panes]);
  return proofs;
}

/** Everything agents changed that isn't merged yet, as places in the code. */
export function useWork(proofs: Proof[]): Work {
  // Screens change twice a second; only whether an agent is at work matters here.
  const busy = useAgents((s) => Object.values(s.screens).filter((x) => x.state === 'working' || x.state === 'starting').map((x) => x.paneId).sort().join());
  return useMemo(() => placeWork(proofs, new Set(busy.split(','))), [proofs, busy]);
}

/** Where on the picture each agent's change belongs. Where two agents changed the same place, the more urgent one shows. */
export function placeWork(proofs: Proof[], busy: Set<string>): Work {
  const work: Work = { files: new Map(), lines: new Map(), fresh: [] };
  for (const p of proofs) {
    const tone = toneOf(p.state, busy.has(p.paneId));
    if (!tone) continue;
    for (const f of p.files) {
      if (f.status === 'added' && !work.fresh.includes(f.file)) work.fresh.push(f.file);
      const now = work.files.get(f.file);
      if (!now || RANK[tone] > RANK[now]) work.files.set(f.file, tone);
      const l = work.lines.get(f.file) ?? [];
      for (const [from, to] of f.lines) l.push({ from, to, tone });
      if (l.length) work.lines.set(f.file, l);
    }
  }
  // Drawn in this order, so the most urgent ends up on top.
  for (const l of work.lines.values()) l.sort((a, b) => RANK[a.tone] - RANK[b.tone]);
  return work;
}

// ---------------------------------------------------------------- what is where in a file

const outlines = new Map<string, Promise<SnippetSummary[]>>();

/** The snippets of a file. Asked for when someone points at it. */
export function outlineOf(projectId: string, file: string): Promise<SnippetSummary[]> {
  const version = useApp.getState().indexStatus[projectId]?.stats?.indexedAt ?? 0;
  const key = `${projectId}:${version}:${file}`;
  let o = outlines.get(key);
  if (!o) {
    o = connection.request('snippets.search', { projectId, file, limit: 500 }).then((r) => r.items);
    o.catch(() => outlines.delete(key));
    if (outlines.size > 300) outlines.clear();
    outlines.set(key, o);
  }
  return o;
}

/** The innermost snippet a line belongs to. */
export function snippetAt(outline: SnippetSummary[], line: number): SnippetSummary | null {
  let best: SnippetSummary | null = null;
  for (const s of outline) if (s.startLine <= line && s.endLine >= line && (!best || s.endLine - s.startLine <= best.endLine - best.startLine)) best = s;
  return best;
}
