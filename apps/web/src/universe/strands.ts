import { useEffect, useMemo, useState } from 'react';
import { Topics, isOpen, needsPerson, partHolds, strandsOf, type About, type Part, type PartAbout, type Proof, type Strand } from '@cic/protocol';
import { connection, useApp } from '../store';
import { useAgents } from '../agents/store';
import { isNews, type Visit } from '../lib/away';
import { useSnippets } from '../lib/universe';
import { plain } from './architecture';

/** All work in the project, the open ends first. Follows the records as they change. */
export function useStrands(projectId: string, proofs: Proof[]): Strand[] {
  const tasks = useAgents((s) => s.tasks);
  const panes = useAgents((s) => s.panes);
  const handoffs = useAgents((s) => s.handoffs);
  const reports = useAgents((s) => s.reports);
  const ids = useMemo(() => [...new Set(tasks.filter((t) => !t.paneId && t.status !== 'cancelled').flatMap((t) => t.snippetIds))], [tasks]);
  const snippets = useSnippets(projectId, ids);
  const files = ids.map((id) => snippets.get(id)?.file ?? '').join('\n');
  return useMemo(() => {
    const at = files.split('\n');
    return strandsOf({ tasks, panes, handoffs, reports, proofs, fileOf: (id) => at[ids.indexOf(id)] || undefined });
  }, [tasks, panes, handoffs, reports, proofs, ids, files]);
}

/** Which snippets of a file agents changed in their copies: snippet id to panes. Asked again when their changes move. */
export function useEdited(projectId: string, file: string | null, proofs: Proof[]): Record<string, string[]> {
  const [known, set] = useState<{ file: string; edited: Record<string, string[]> } | null>(null);
  // Asked again only when what agents changed in this very file moved, not on every refresh of all changes.
  const here = file === null ? '' : JSON.stringify(proofs.flatMap((p) => p.files.filter((f) => f.file === file).map((f) => [p.paneId, f.status, f.lines])));
  const touched = here !== '' && here !== '[]';
  useEffect(() => {
    if (!file || !touched) return;
    let cancelled = false;
    connection.request('parts.edited', { projectId, file }, 60_000).then((edited) => !cancelled && set({ file, edited }), () => undefined);
    return () => {
      cancelled = true;
    };
  }, [projectId, file, touched, here]);
  return touched && known?.file === file ? known.edited : {};
}

const cache = new Map<string, PartAbout>();

/** What a part and those inside it are for, and what people did there. Null until it is known. */
export function useAbout(projectId: string, part: string | null): PartAbout | null {
  const version = useApp((s) => s.indexStatus[projectId]?.stats?.indexedAt ?? 0);
  const shipped = useAgents((s) => s.tasks.filter((t) => t.status === 'shipped').length);
  const [, redraw] = useState(0);
  // Commits are made outside CIC: look again when the person comes back to this window.
  const [again, setAgain] = useState(0);
  useEffect(() => {
    const look = () => setAgain((n) => n + 1);
    window.addEventListener('focus', look);
    const off = connection.on(Topics.repoChanged, look);
    return () => {
      window.removeEventListener('focus', look);
      off();
    };
  }, []);
  const key = `${projectId}:${part}`;
  useEffect(() => {
    if (part === null) return;
    let cancelled = false;
    connection.request('parts.about', { projectId, part }, 60_000).then((a) => {
      if (JSON.stringify(cache.get(key)) === JSON.stringify(a)) return;
      if (cache.size > 100) cache.clear();
      cache.set(key, a);
      if (!cancelled) redraw((n) => n + 1);
    }, () => undefined);
    return () => {
      cancelled = true;
    };
  }, [projectId, part, key, version, shipped, again]);
  // What was known last time shows at once, and is made good when the answer comes.
  return part === null ? null : (cache.get(key) ?? null);
}

export const within = (part: Part, strands: Strand[]) => strands.filter((s) => s.parts.some((p) => partHolds(part, p)));

/** Unfinished work of other parts that changed something in this one. */
export const reaching = (part: Part, strands: Strand[]) =>
  strands.filter((s) => isOpen(s) && !s.parts.some((p) => partHolds(part, p)) && s.proof?.files.some((f) => partHolds(part, f.file)));

/** The whole project in one sentence of counts, the part that needs a person first. */
export function headline(open: Strand[]): { you: number; rest: string[] } {
  const n = (s: Strand['stand'][]) => open.filter((x) => s.includes(x.stand)).length;
  const rest = [[n(['checking', 'working', 'stopped']), 'unfinished'], [n(['waiting']), 'not started']] as const;
  return { you: open.filter(needsPerson).length, rest: rest.filter(([k]) => k > 0).map(([k, w]) => `${k} ${w}`) };
}

const WEEK = 7 * 86_400_000;

/** What a card tells of a part: the open end that matters most, else what was finished lately. */
export function tipOf(strands: Strand[], visit: Visit, now: number): { strand: Strand; more: number } | null {
  const first = strands[0];
  if (!first) return null;
  if (isOpen(first)) return { strand: first, more: strands.filter(isOpen).length - 1 };
  return now - first.at < WEEK || isNews(visit, first.parts[0]!, first.at) ? { strand: first, more: 0 } : null;
}

/** What a part is for, or else what is in it. */
export const wordsOf = (part: Part, about: About | undefined): string =>
  about?.words && plain(about.words) ? `${about.of ? `${about.of}: ` : ''}${plain(about.words)}`
  // The keys of a settings file say nothing about what it is for.
  : part.kind === 'file' && /\.(json|ya?ml|toml|lock|ini)$/i.test(part.path) ? ''
  : part.inside.filter((n) => n !== 'imports' && !/[<>({]/.test(n)).map((n) => n.replace(/\/$/, '')).join(', ');
