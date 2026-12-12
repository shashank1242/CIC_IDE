import { describe, expect, it } from 'vitest';
import { LANGUAGES, hasGrammar, loadLanguage } from '../src/index.js';

const withGrammar = Object.values(LANGUAGES).filter((l) => l.grammar);

describe('grammars and queries', () => {
  it('has every grammar on disk (run `npm run grammars -w @cic/indexer` if this fails)', () => {
    const missing = withGrammar.filter((l) => !hasGrammar(l)).map((l) => l.id);
    expect(missing).toEqual([]);
  });

  for (const spec of withGrammar) {
    it(`compiles the ${spec.id} query`, async () => {
      const loaded = await loadLanguage(spec);
      expect(loaded.query.captureNames.length).toBeGreaterThan(0);
    });
  }
});
