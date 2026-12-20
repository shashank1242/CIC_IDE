import { useEffect, useState } from 'react';
import { partHolds, type Handoff, type Pane, type PaneScreen, type Part, type PartLevel } from '@cic/protocol';
import { connection, message, useApp } from '../store';
import { useAgents } from '../agents/store';

const cache = new Map<string, Promise<PartLevel>>();
/** The levels already here: shown at once, without a moment of "Opening…" in between. */
const known = new Map<string, PartLevel>();
const keyOf = (projectId: string, part: string) => `${projectId}:${useApp.getState().indexStatus[projectId]?.stats?.indexedAt ?? 0}:${part}`;

/** One level of the project, fetched once per version of its code. */
export function loadLevel(projectId: string, part: string): Promise<PartLevel> {
  const key = keyOf(projectId, part);
  let l = cache.get(key);
  if (!l) {
    if (cache.size > 200) (cache.clear(), known.clear());
    l = connection.request('parts.level', { projectId, part });
    l.then((level) => cache.get(key) === l && known.set(key, level), () => cache.delete(key));
    cache.set(key, l);
  }
  return l;
}

/** The level around a part. While the next one loads, the last one stays. */
export function useLevel(projectId: string, part: string): { level: PartLevel | null; error: string | null } {
  const version = useApp((s) => s.indexStatus[projectId]?.stats?.indexedAt ?? 0);
  // Going somewhere while the connection was lost: fetch it once it is back.
  const online = useApp((s) => s.status === 'open');
  const [state, set] = useState<{ level: PartLevel | null; error: string | null }>({ level: null, error: null });
  useEffect(() => {
    let cancelled = false;
    loadLevel(projectId, part).then(
      (level) => !cancelled && set({ level, error: null }),
      (e) => !cancelled && set((s) => ({ ...s, error: message(e) })),
    );
    return () => {
      cancelled = true;
    };
  }, [projectId, part, version, online]);
  // Already here: shown in this very render, not after a round trip with the last level (or "Opening…") meanwhile.
  const ready = known.get(`${projectId}:${version}:${part}`);
  return ready ? { level: ready, error: null } : state;
}

/** Where you are, in a sentence: what the picture around a terminal shows at a glance. */
export function surroundings(level: PartLevel, siblings: { id: string }[]): string {
  const at = siblings.findIndex((s) => s.id === level.part.id);
  const parent = level.trail.at(-1);
  const inside = level.children.map((c) => c.label);
  const shown = inside.length > 5 ? 4 : 5;
  const more = inside.length - shown;
  return [
    parent && (at >= 0 && siblings.length > 1 ? `${at + 1} of ${siblings.length} in ${parent.label}.` : `In ${parent.label}.`),
    inside.length ? `Around it: ${inside.slice(0, shown).join(', ')}${more > 0 ? ` and ${more} more` : ''}.` : '',
  ].filter(Boolean).join(' ');
}

/** The terminals on this level a part's code is linked to, the strongest link first: the dotted lines, in words. */
export function linkedTo(level: PartLevel, id: string): string[] {
  const weight = new Map<string, number>();
  for (const [a, b, w] of level.links) {
    const other = a === id ? b : b === id ? a : null;
    if (other !== null && other !== id) weight.set(other, (weight.get(other) ?? 0) + w);
  }
  return [...weight].sort((a, b) => b[1] - a[1]).flatMap(([p]) => level.children.find((c) => c.id === p)?.label ?? []);
}

// ---------------------------------------------------------------- agents on a level

/** What an agent is doing, in the words used on screen. */
export type AgentState = 'asleep' | 'starting' | 'working' | 'ready' | 'asking';
export const STATE_WORD: Record<AgentState, string> = { asleep: 'asleep', starting: 'starting', working: 'working', ready: 'ready', asking: 'needs you' };

export function stateOf(pane: Pane | undefined, screen: PaneScreen | undefined, notice: { delivery: { reason: string } | null } | undefined): AgentState {
  if (!pane || pane.status !== 'running') return 'asleep';
  if (screen?.state === 'asking' || notice?.delivery?.reason === 'question' || notice?.delivery?.reason === 'unsure') return 'asking';
  return screen?.state ?? 'starting';
}

/** The part on this level that stands for `id`: itself, or what it is inside of. Null when it is not below this level. */
export function standsFor(level: PartLevel, id: string): Part | null {
  if (id === level.part.id) return level.part;
  return level.children.find((c) => partHolds(c, id)) ?? null;
}

/**
 * The agents that belong to the terminal in the middle: those of this very part, and those of parts
 * inside it that no longer exist (their file was renamed, say), which would otherwise be lost.
 */
export function sessionsHere(level: PartLevel, panes: Pane[]): Pane[] {
  return panes.filter((p) => p.part === level.part.id || (partHolds(level.part, p.part) && !level.children.some((c) => partHolds(c, p.part))));
}

/** The session a terminal opens with: the running worker, else any running agent, else the last one that stopped. */
export function mainSession(sessions: Pane[]): Pane | undefined {
  const running = sessions.filter((p) => p.status === 'running');
  return running.filter((p) => p.role === 'worker' && p.agent !== 'shell').at(-1) ?? running.at(-1) ?? sessions.filter((p) => p.role === 'worker').at(-1) ?? sessions.at(-1);
}

export const PENDING: Handoff['state'][] = ['writing', 'queued', 'sending', 'failed'];

const RULE = /^[\s─━═│┃|╭╮╰╯┌┐└┘├┤]*$/;
const CHROME = /\? for shortcuts|shift\+tab|esc to interrupt|ctrl\+[a-z] to|auto-?(mode|accept|update)|^\s*(─|━){3}|context left|bypass permissions/i;
const PROMPT = /^[\s│┃|]*[❯›>]\s*(\S.*)?$/;

/** The lines of a terminal worth showing on a card: what the agent said or did, not its input box. */
export function gist(screen: PaneScreen, max: number): PaneScreen['lines'] {
  const text = (l: PaneScreen['lines'][number]) => l.map(([t]) => t).join('');
  // A question is all about its choices: leave those alone.
  const keep = screen.state === 'asking' ? screen.lines.filter((l) => !RULE.test(text(l))) : screen.lines.filter((l) => !RULE.test(text(l)) && !CHROME.test(text(l)) && !PROMPT.test(text(l)));
  return keep.slice(-max).map((l) => {
    const first = l[0];
    return first ? [[first[0].trimStart(), first[1]] as [string, string | null], ...l.slice(1)] : l;
  });
}

/** Agents anywhere that are waiting for an answer. */
export function useNeedsYou(): Pane[] {
  const panes = useAgents((s) => s.panes);
  const screens = useAgents((s) => s.screens);
  const notices = useAgents((s) => s.notices);
  return panes.filter((p) => p.agent !== 'shell' && stateOf(p, screens[p.id], notices[p.id]) === 'asking');
}
