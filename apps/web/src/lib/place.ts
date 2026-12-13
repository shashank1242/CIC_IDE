/** The pages of an open project. */
export const PAGE_IDS = ['universe', 'tasks', 'reports', 'skills', 'settings', 'team'] as const;
export type Page = (typeof PAGE_IDS)[number];

/** Where in CIC you are, as kept in the address: refresh, Back and shared links all land there. */
export interface Place {
  projectId: string | null;
  page: Page;
  /** The part of the project whose terminal you are at ('' is the Origin). */
  part: string;
  /** Links from before terminals named a snippet instead. */
  snippetId: string | null;
}

const NOWHERE: Place = { projectId: null, page: 'universe', part: '', snippetId: null };

/** #/p/<project>, #/p/<project>/at/<part> or #/p/<project>/<page> */
export function readPlace(hash: string): Place {
  const m = /^#\/p\/([\w-]+)(?:\/at\/([^/]+)|\/n\/([0-9a-f]{16})|\/([a-z]+))?$/.exec(hash);
  if (!m) return NOWHERE;
  let part = '';
  try {
    part = m[2] ? decodeURIComponent(m[2]) : '';
  } catch {
    /* a mangled link: the Origin */
  }
  return { projectId: m[1]!, page: PAGE_IDS.find((p) => p === m[4]) ?? 'universe', part, snippetId: m[3] ?? null };
}

export function placeHash({ projectId, page, part }: Pick<Place, 'projectId' | 'page' | 'part'>): string {
  if (!projectId) return '';
  if (page !== 'universe') return `#/p/${projectId}/${page}`;
  return `#/p/${projectId}${part ? `/at/${encodeURIComponent(part)}` : ''}`;
}
