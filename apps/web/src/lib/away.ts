import { useState } from 'react';
import { create } from 'zustand';

/**
 * When you were last here, so that what happened since can be told from old news. Kept in this browser,
 * for each project: nobody else learns when you were at your desk.
 */
export interface Visit {
  /** The last time you did something here. */
  last: number;
  /** What happened after this is news. */
  since: number;
  /** When you left, before this visit. Null on the first one. */
  left: number | null;
  /** When you last had a part's terminal in front of you. */
  seen: Record<string, number>;
}

/** Shorter than this is a cup of coffee, not being away. */
const AWAY_MS = 15 * 60_000;
const SEEN_MOST = 200;

/** You are here now: the same visit going on, or a new one. */
export function arrive(before: Visit | null, now: number): Visit {
  if (!before) return { last: now, since: now, left: null, seen: {} };
  if (now - before.last < AWAY_MS) return { ...before, last: now };
  return { last: now, since: before.last, left: before.last, seen: before.seen };
}

/** You have a part in front of you: what it says is no longer news elsewhere. */
export function look(v: Visit, part: string, now: number): Visit {
  const kept = Object.entries(v.seen).filter(([p]) => p !== part).sort((a, b) => b[1] - a[1]).slice(0, SEEN_MOST - 1);
  return { ...v, seen: Object.fromEntries([[part, now], ...kept]) };
}

export const isNews = (v: Visit | null, part: string, at: number) => v !== null && at > Math.max(v.since, v.seen[part] ?? 0);

const KEY = (projectId: string) => `cic.visit.${projectId}`;
const store = create<{ projectId: string | null; visit: Visit | null }>(() => ({ projectId: null, visit: null }));

function read(projectId: string): Visit | null {
  try {
    // Another tab may know better than this one.
    const saved = JSON.parse(localStorage.getItem(KEY(projectId)) ?? 'null') as Visit | null;
    if (saved) return saved;
  } catch {
    /* private mode: this tab remembers for itself */
  }
  const now = store.getState();
  return now.projectId === projectId ? now.visit : null;
}

function change(projectId: string, next: (v: Visit | null) => Visit) {
  const visit = next(read(projectId));
  store.setState({ projectId, visit });
  try {
    localStorage.setItem(KEY(projectId), JSON.stringify(visit));
  } catch {
    /* private mode: until the page is closed */
  }
}

/** This visit, kept up to date. */
export function useVisit(projectId: string): Visit {
  const known = store((s) => (s.projectId === projectId ? s.visit : null));
  const [first] = useState(() => known ?? arrive(read(projectId), Date.now()));
  return known ?? first;
}

export const seePart = (projectId: string, part: string) => change(projectId, (v) => look(arrive(v, Date.now()), part, Date.now()));

/** Notice when the person comes and goes. A page left open while nobody touches it is not a visit. */
export function watchVisit(projectId: string): () => void {
  let noted = 0;
  const here = () => {
    const now = Date.now();
    if (document.hidden || now - noted < 20_000) return;
    noted = now;
    change(projectId, (v) => arrive(v, now));
  };
  here();
  const signs = ['pointermove', 'pointerdown', 'keydown', 'wheel', 'focus'] as const;
  for (const s of signs) window.addEventListener(s, here, { passive: true, capture: true });
  return () => {
    for (const s of signs) window.removeEventListener(s, here, { capture: true });
  };
}
