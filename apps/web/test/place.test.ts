import { describe, expect, it } from 'vitest';
import { PAGE_IDS, placeHash, readPlace } from '../src/lib/place';

const P = 'a4d5c6df-dc18-462d-9733-8c112c987c74';
const S = '0853bb4fc6c18d5b';

describe('where you are, in the address', () => {
  it('reads back every place it writes', () => {
    for (const page of PAGE_IDS) {
      const place = { projectId: P, page, snippetId: null };
      expect(readPlace(placeHash(place))).toEqual(place);
    }
    const open = { projectId: P, page: 'universe' as const, snippetId: S };
    expect(readPlace(placeHash(open))).toEqual(open);
  });

  it('names the open snippet only on the map, so a link to another page lands on that page', () => {
    expect(placeHash({ projectId: P, page: 'tasks', snippetId: S })).toBe(`#/p/${P}/tasks`);
  });

  it('falls back to the map for a page it does not know, and to the project list for anything else', () => {
    expect(readPlace(`#/p/${P}/nonsense`)).toEqual({ projectId: P, page: 'universe', snippetId: null });
    for (const bad of ['', '#', '#/x', `#/p/${P}/n/short`, `#/p/../../etc`, `#/p/${P}/tasks/more`]) {
      expect(readPlace(bad).projectId).toBeNull();
    }
    expect(placeHash({ projectId: null, page: 'tasks', snippetId: null })).toBe('');
  });
});
