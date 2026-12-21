import { describe, expect, it } from 'vitest';
import { PAGE_IDS, placeHash, readPlace } from '../src/lib/place';

const P = 'a4d5c6df-dc18-462d-9733-8c112c987c74';
const S = '0853bb4fc6c18d5b';

describe('where you are, in the address', () => {
  it('reads back every place it writes', () => {
    for (const page of PAGE_IDS) {
      const place = { projectId: P, page, part: '', snippetId: null };
      expect(readPlace(placeHash(place))).toEqual(place);
    }
    for (const part of ['apps/server', 'a b/ü%.ts', `src/a.ts#${S}`, '//files', 'src//more/11', 'x/at/y']) {
      const place = { projectId: P, page: 'universe' as const, part, snippetId: null };
      expect(readPlace(placeHash(place))).toEqual(place);
    }
  });

  it('names the part only in the universe, so a link to another page lands on that page', () => {
    expect(placeHash({ projectId: P, page: 'tasks', part: 'apps' })).toBe(`#/p/${P}/tasks`);
  });

  it('still understands links to a snippet from before terminals', () => {
    expect(readPlace(`#/p/${P}/n/${S}`)).toEqual({ projectId: P, page: 'universe', part: '', snippetId: S });
  });

  it('falls back to the Origin for a page it does not know, and to the project list for anything else', () => {
    expect(readPlace(`#/p/${P}/nonsense`)).toEqual({ projectId: P, page: 'universe', part: '', snippetId: null });
    expect(readPlace(`#/p/${P}/at/%E0%A4%A`)).toMatchObject({ projectId: P, part: '' });
    for (const bad of ['', '#', '#/x', `#/p/${P}/n/short`, `#/p/../../etc`, `#/p/${P}/tasks/more`]) expect(readPlace(bad).projectId).toBeNull();
    expect(placeHash({ projectId: null, page: 'tasks', part: '' })).toBe('');
  });
});
