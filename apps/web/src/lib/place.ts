/** The pages of an open project. */
export const PAGE_IDS = ['universe', 'tasks', 'reports', 'skills', 'settings', 'team'] as const;
export type Page = (typeof PAGE_IDS)[number];

/** Where in CIC you are, as kept in the address: refresh, Back and shared links all land there. */
export interface Place {
  projectId: string | null;
  page: Page;
  snippetId: string | null;
}

const NOWHERE: Place = { projectId: null, page: 'universe', snippetId: null };

/** #/p/<project>, #/p/<project>/n/<snippet> or #/p/<project>/<page> */
export function readPlace(hash: string): Place {
  const m = /^#\/p\/([\w-]+)(?:\/n\/([0-9a-f]{16})|\/([a-z]+))?$/.exec(hash);
  if (!m) return NOWHERE;
  const page = PAGE_IDS.find((p) => p === m[3]) ?? 'universe';
  return { projectId: m[1]!, page, snippetId: m[2] ?? null };
}

export function placeHash({ projectId, page, snippetId }: Place): string {
  if (!projectId) return '';
  if (page !== 'universe') return `#/p/${projectId}/${page}`;
  return `#/p/${projectId}${snippetId ? `/n/${snippetId}` : ''}`;
}
