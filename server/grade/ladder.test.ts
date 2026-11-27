import { describe, expect, it } from 'vitest';

import {
  DEFAULT_PROMOTION,
  applyLadder,
  arrangeChoices,
  mask,
  pickDistractors,
  presentationTier,
  revealedCount,
  typingAllowanceMs,
  type DistractorCandidate,
  type LadderInput,
} from './ladder.ts';
import type { Tier } from '../../shared/types.ts';

const base: LadderInput = {
  tier: 1,
  tierStreak: 0,
  tierFloor: 0,
  tierCeiling: 3,
  maxTier: 3,
  verdict: 'correct',
  attemptIndex: 0,
  mode: 'drill',
};

const step = (over: Partial<LadderInput>) => applyLadder({ ...base, ...over });

describe('promotion', () => {
  it('needs two clean recognitions to leave tier 0', () => {
    // One lucky click is not recognition, and the jump to typing was too quick.
    const first = step({ tier: 0, tierStreak: 0 });
    expect(first).toMatchObject({ tier: 0, tierStreak: 1, justPromoted: false });
    const second = step({ tier: 0, tierStreak: 1 });
    expect(second.tier).toBe(1);
    expect(second.justPromoted).toBe(true);
  });

  it('needs two clean answers for every rung above that', () => {
    const first = step({ tier: 1, tierStreak: 0 });
    expect(first.tier).toBe(1);
    expect(first.tierStreak).toBe(1);

    const second = step({ tier: 1, tierStreak: 1 });
    expect(second.tier).toBe(2);
    expect(second.justPromoted).toBe(true);
  });

  it('reaches free production in six clean encounters', () => {
    let tier: Tier = 0;
    let streak = 0;
    let encounters = 0;
    while (tier < 3) {
      const out = applyLadder({ ...base, tier, tierStreak: streak });
      tier = out.tier;
      streak = out.tierStreak;
      encounters += 1;
      if (encounters > 20) throw new Error('never promoted');
    }
    expect(encounters).toBe(6);
  });

  it('stops at the deck ceiling', () => {
    const out = step({ tier: 1, tierStreak: 5, maxTier: 1 });
    expect(out.tier).toBe(1);
  });
});

describe('demotion', () => {
  it('drops a rung on a miss', () => {
    const out = step({ tier: 2, tierStreak: 1, verdict: 'wrong' });
    expect(out.tier).toBe(1);
    expect(out.tierStreak).toBe(0);
  });

  it('drops two rungs over two consecutive misses, with no special case', () => {
    const first = step({ tier: 3, verdict: 'wrong' });
    const second = step({ tier: first.tier, verdict: 'wrong' });
    expect(second.tier).toBe(1);
  });

  it('never falls below the floor', () => {
    const out = step({ tier: 1, tierFloor: 1, verdict: 'wrong' });
    expect(out.tier).toBe(1);
  });

  it('treats a reveal as a miss', () => {
    expect(step({ tier: 2, verdict: 'revealed' }).tier).toBe(1);
  });
});

describe('what does not move the ladder', () => {
  it('holds the rung on an almost but resets the streak', () => {
    const out = step({ tier: 2, tierStreak: 1, verdict: 'almost' });
    expect(out.tier).toBe(2);
    expect(out.tierStreak).toBe(0);
  });

  it('ignores a skip entirely', () => {
    const out = step({ tier: 2, tierStreak: 1, verdict: 'skip' });
    expect(out.tier).toBe(2);
    expect(out.tierStreak).toBe(1);
  });

  it('ignores test mode — a test must not reshape what it measures', () => {
    expect(step({ tier: 0, mode: 'test' }).tier).toBe(0);
    expect(step({ tier: 2, mode: 'test', verdict: 'wrong' }).tier).toBe(2);
  });

  it('ignores the retype after a miss', () => {
    expect(step({ tier: 2, attemptIndex: 1 }).tierStreak).toBe(0);
  });
});

describe('presentationTier', () => {
  const item = {
    tier: 2 as Tier,
    tierFloor: 0 as Tier,
    tierCeiling: 3 as Tier,
    state: 2 as const,
    reps: 4,
    consecutiveSkips: 0,
  };

  it('shows anything brand new as multiple choice', () => {
    expect(presentationTier({ item: { ...item, state: 0, reps: 0 }, maxTier: 3, mode: 'drill' })).toBe(0);
  });

  it('drops to multiple choice after three skips in a row', () => {
    // The answer to avoidance is an easier rung, not a nag.
    expect(presentationTier({ item: { ...item, consecutiveSkips: 3 }, maxTier: 3, mode: 'drill' })).toBe(0);
  });

  it('respects the floor', () => {
    expect(presentationTier({ item: { ...item, tier: 0, tierFloor: 1 }, maxTier: 3, mode: 'drill' })).toBe(1);
  });

  it('respects the deck ceiling', () => {
    expect(presentationTier({ item, maxTier: 1, mode: 'drill' })).toBe(1);
  });
});

describe('masking', () => {
  it('works per word, because "first letter" is useless for a phrase', () => {
    // Tier 1: first and last letters. Tier 2: first letter only.
    expect(mask('avoir besoin de', 1)).toBe('a···r b····n de');
    expect(mask('avoir besoin de', 2)).toBe('a···· b····· d·');
  });

  it('reveals short words whole at tier 1 — guessing "de" is noise', () => {
    expect(mask('de', 1)).toBe('de');
    expect(mask('cat', 1)).toBe('cat');
    expect(mask('cats', 1)).toBe('c··s');
  });

  it('shows nothing at the ends of the ladder', () => {
    expect(mask('dopamine', 0)).toBeNull();
    expect(mask('dopamine', 3)).toBeNull();
  });

  it('segments Arabic by grapheme so diacritics stay with their consonant', () => {
    // كَتَبَ is 3 graphemes, not 6 code units. Splitting on code units would
    // orphan the fatha and produce nonsense.
    expect(mask('كَتَبَ', 2, 'ar')).toBe('كَ··');
  });

  it('keeps a French accent attached to its letter', () => {
    expect(mask('élève', 2)).toBe('é····');
  });

  it('counts what it gave away', () => {
    expect(revealedCount('avoir besoin de', 2)).toBe(3);
    expect(revealedCount('avoir besoin de', 1)).toBe(6);
    expect(revealedCount('dopamine', 3)).toBe(0);
  });
});

describe('typing allowance', () => {
  it('charges almost nothing for a click', () => {
    expect(typingAllowanceMs('dopamine', 0, 170)).toBe(250);
  });

  it('charges more for an unfamiliar script', () => {
    const latin = typingAllowanceMs('كتب', 3, 170, 'ar');
    const arabic = typingAllowanceMs('كتب', 3, 320, 'ar');
    expect(arabic).toBeGreaterThan(latin);
  });

  it('charges less when the hint pre-fills letters', () => {
    expect(typingAllowanceMs('dopamine', 1, 170)).toBeLessThan(typingAllowanceMs('dopamine', 3, 170));
  });
});

describe('distractors', () => {
  const make = (id: string, expected: string, factId = id, unitId: string | null = 'u1'): DistractorCandidate => ({
    id,
    factId,
    expected,
    foldKey: expected.toLowerCase(),
    unitId,
  });

  const target = make('t', 'dopamine');
  const pool = [
    make('a', 'serotonin'),
    make('b', 'adrenaline'),
    make('c', 'histamine'),
    make('d', 'acetylcholine'),
    make('e', 'glutamate'),
  ];

  it('never offers a synonym as a wrong answer', () => {
    const synonym = make('syn', 'Dopamine');
    const picked = pickDistractors(target, [...pool, synonym], 0);
    expect(picked.map((p) => p.id)).not.toContain('syn');
  });

  it('never offers another direction of the same fact', () => {
    const sibling = make('rev', 'the reward one', 't');
    const picked = pickDistractors(target, [...pool, sibling], 0);
    expect(picked.map((p) => p.id)).not.toContain('rev');
  });

  it('is reproducible from (item, reps)', () => {
    const a = pickDistractors(target, pool, 3).map((p) => p.id);
    const b = pickDistractors(target, pool, 3).map((p) => p.id);
    expect(a).toEqual(b);
  });

  it('rotates with the seed so the same set is not shown forever', () => {
    const seeds = [0, 1, 2, 3, 4, 5].map((s) => pickDistractors(target, pool, s).map((p) => p.id).join(','));
    expect(new Set(seeds).size).toBeGreaterThan(1);
  });

  it('returns three by default', () => {
    expect(pickDistractors(target, pool, 0)).toHaveLength(3);
  });

  it('puts the answer in a position that is not learnable but is reproducible', () => {
    const choices = arrangeChoices('dopamine', ['serotonin', 'histamine', 'glutamate'], 't', 1);
    expect(choices).toHaveLength(4);
    expect(choices).toContain('dopamine');
    expect(arrangeChoices('dopamine', ['serotonin', 'histamine', 'glutamate'], 't', 1)).toEqual(choices);
  });

  it('does not always put the answer in the same slot', () => {
    const positions = new Set(
      Array.from({ length: 12 }, (_, seed) =>
        arrangeChoices('x', ['a', 'b', 'c'], 'item', seed).indexOf('x'),
      ),
    );
    expect(positions.size).toBeGreaterThan(1);
  });
});

describe('two-stage recognition (Arabic)', () => {
  const base = { tier: 0 as const, tierFloor: 0 as const, tierCeiling: 3 as const, maxTier: 3 as const, verdict: 'correct' as const, attemptIndex: 0, mode: 'drill' as const };
  const config = { ...DEFAULT_PROMOTION, fromChoice: DEFAULT_PROMOTION.fromChoice + 1 };
  it('needs one more clean choice than other scripts, and a miss restarts the stages', () => {
    expect(applyLadder({ ...base, tierStreak: 1, config })).toMatchObject({ tier: 0, tierStreak: 2 });
    expect(applyLadder({ ...base, tierStreak: 2, config })).toMatchObject({ tier: 1, justPromoted: true });
    expect(applyLadder({ ...base, tierStreak: 2, verdict: 'wrong', config })).toMatchObject({ tier: 0, tierStreak: 0 });
  });
});
