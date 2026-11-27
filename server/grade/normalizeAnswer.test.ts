import { describe, expect, it } from 'vitest';

import { languageMeta } from './languages.ts';
import { accentGaps, dedupKey, matchAnswer } from './normalizeAnswer.ts';

const es = languageMeta('es');
const fr = languageMeta('fr');
const ar = languageMeta('ar');
const en = languageMeta('en');

describe('Spanish: a protected character is not a diacritic', () => {
  it('marks "anos" for "años" WRONG, not almost', () => {
    // The whole reason the protect list exists. "anos" and "años" are
    // genuinely different words and folding ñ→n merges them.
    expect(matchAnswer('anos', ['años'], es).verdict).toBe('wrong');
  });

  it('still accepts the correct spelling', () => {
    expect(matchAnswer('años', ['años'], es).verdict).toBe('correct');
  });

  it('forgives an ordinary Spanish accent', () => {
    expect(matchAnswer('estacion', ['estación'], es).verdict).toBe('almost');
  });
});

describe('French', () => {
  it('forgives a dropped accent as almost', () => {
    expect(matchAnswer('eleve', ['élève'], fr).verdict).toBe('almost');
  });

  it('marks it wrong outright under strict accents', () => {
    expect(matchAnswer('eleve', ['élève'], fr, true).verdict).toBe('wrong');
  });

  it('normalises a curly apostrophe', () => {
    expect(matchAnswer('l’eau', ["l'eau"], fr).verdict).toBe('correct');
  });
});

describe('Arabic: undiacritized is correct, not nearly correct', () => {
  it('accepts a bare consonantal skeleton', () => {
    // Arabic is conventionally written without harakat. Marking this "almost"
    // would be marking correct Arabic as an error.
    expect(matchAnswer('كتب', ['كَتَبَ'], ar).verdict).toBe('correct');
  });

  it('folds alef variants', () => {
    expect(matchAnswer('أحمد', ['احمد'], ar).verdict).toBe('correct');
  });

  it('strips tatweel', () => {
    expect(matchAnswer('كتـــب', ['كتب'], ar).verdict).toBe('correct');
  });

  it('does NOT fold ta marbuta to ha — different words', () => {
    expect(matchAnswer('مدرسه', ['مدرسة'], ar).verdict).toBe('wrong');
  });
});

describe('aliases', () => {
  it('accepts a listed alternative and says it was an alias', () => {
    const result = matchAnswer('lorry', ['truck', 'lorry'], en);
    expect(result.verdict).toBe('correct');
    expect(result.how).toBe('alias');
    expect(result.expected).toBe('truck');
  });

  it('reports the canonical form as exact', () => {
    expect(matchAnswer('truck', ['truck', 'lorry'], en).how).toBe('exact');
  });

  it('rejects an empty answer', () => {
    expect(matchAnswer('   ', ['truck'], en).verdict).toBe('wrong');
  });
});

describe('dedupKey', () => {
  it('collapses accent variants so an import cannot land both', () => {
    expect(dedupKey('élève', fr)).toBe(dedupKey('eleve', fr));
  });

  it('keeps genuinely different Spanish words apart', () => {
    expect(dedupKey('años', es)).not.toBe(dedupKey('anos', es));
  });
});

describe('accentGaps', () => {
  it('points at the character that lost its accent', () => {
    expect(accentGaps('eleve', 'élève')).toEqual([0, 2]);
  });

  it('returns nothing when the lengths differ', () => {
    expect(accentGaps('el', 'élève')).toEqual([]);
  });
});
