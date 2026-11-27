import { describe, expect, it } from 'vitest';

import { formsNeeded, matchFullSet, splitForms } from './forms.ts';
import { languageMeta } from './languages.ts';

const meta = languageMeta('ga');
const triplet = 'bád · an bád · i mbád';
const item = (over: Partial<{ tier: 0 | 1 | 2 | 3; tierStreak: number; expected: string }> = {}) => ({
  expected: triplet,
  tier: 1 as const,
  tierStreak: 0,
  kind: 'core' as const,
  ...over,
});

describe('staged forms', () => {
  it('splits only genuine multi-form answers', () => {
    expect(splitForms(triplet)).toEqual(['bád', 'an bád', 'i mbád']);
    expect(splitForms('la maison')).toBeNull();
  });

  it('asks for one form the first time it is typed, then the full set', () => {
    expect(formsNeeded(item(), 1, 'drill')).toBe('one');
    expect(formsNeeded(item({ tierStreak: 1 }), 1, 'drill')).toBe('all');
    expect(formsNeeded(item({ tier: 2 }), 2, 'drill')).toBe('all');
    expect(formsNeeded(item({ tier: 3 }), 3, 'drill')).toBe('all');
    expect(formsNeeded(item(), 0, 'drill')).toBeNull();
    expect(formsNeeded(item({ expected: 'la maison' }), 1, 'drill')).toBeNull();
  });

  it('matches the whole set whatever separator is typed, and refuses a part', () => {
    expect(matchFullSet('bád · an bád · i mbád', triplet, meta).verdict).toBe('correct');
    expect(matchFullSet('bád, an bád, i mbád', triplet, meta).verdict).toBe('correct');
    expect(matchFullSet('bád / an bád / i mbád', triplet, meta).verdict).toBe('correct');
    expect(matchFullSet('an bád', triplet, meta).verdict).toBe('wrong');
    expect(matchFullSet('bád · an bád', triplet, meta).verdict).toBe('wrong');
    expect(matchFullSet('bád · an bhád · i mbád', triplet, meta).verdict).toBe('wrong');
    expect(matchFullSet('bad · an bad · i mbad', triplet, meta).verdict).toBe('almost');
  });
});
