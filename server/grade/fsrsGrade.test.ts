import { describe, expect, it } from 'vitest';

import { clampP35, clampP85, toFsrsGrade, type GradeInput } from './fsrsGrade.ts';
import type { Tier } from '../../shared/types.ts';

const base: GradeInput = {
  verdict: 'correct',
  tier: 3,
  attemptIndex: 0,
  mode: 'drill',
  thinkingMs: 1000,
  latencyValid: true,
  justPromoted: false,
  p35Ms: 2500,
  p85Ms: 7000,
};

const at = (over: Partial<GradeInput>) => toFsrsGrade({ ...base, ...over });

describe('what never touches the schedule', () => {
  it('ignores the retype after a miss', () => {
    expect(at({ attemptIndex: 1 })).toBeNull();
    expect(at({ attemptIndex: 1, verdict: 'wrong' })).toBeNull();
  });

  it('ignores every test-mode attempt — a test measures, it does not teach', () => {
    expect(at({ mode: 'test' })).toBeNull();
    expect(at({ mode: 'test', verdict: 'wrong' })).toBeNull();
  });

  it('ignores a skip: missing data is not a failed recall', () => {
    expect(at({ verdict: 'skip' })).toBeNull();
  });
});

describe('misses', () => {
  it('grades a plain wrong as Again', () => {
    expect(at({ verdict: 'wrong' })).toBe(1);
  });

  it('softens a wrong to Hard when the scaffold came off one rung ago', () => {
    expect(at({ verdict: 'wrong', justPromoted: true })).toBe(2);
  });

  it('treats asking to be told as a failed retrieval', () => {
    expect(at({ verdict: 'revealed' })).toBe(1);
    // Even when freshly promoted — this one is unambiguous.
    expect(at({ verdict: 'revealed', justPromoted: true })).toBe(1);
  });
});

describe('almost', () => {
  it('is Hard at the tiers where orthography is actually being tested', () => {
    expect(at({ verdict: 'almost', tier: 2 })).toBe(2);
    expect(at({ verdict: 'almost', tier: 3 })).toBe(2);
  });

  it('is treated as correct where the hint already gave the accent away', () => {
    expect(at({ verdict: 'almost', tier: 0 })).toBe(3);
    expect(at({ verdict: 'almost', tier: 1 })).toBe(3);
  });
});

describe('Easy is unreachable below free production', () => {
  it.each<Tier>([0, 1, 2])('caps a fast correct answer at Good for tier %i', (tier) => {
    expect(at({ tier, thinkingMs: 10 })).toBe(3);
  });

  it('awards Easy only for a fast, unaided, fully typed answer', () => {
    expect(at({ tier: 3, thinkingMs: 900 })).toBe(4);
  });

  it('gives Good for a correct but unhurried free answer', () => {
    expect(at({ tier: 3, thinkingMs: 4000 })).toBe(3);
  });
});

describe('latency', () => {
  it('drops a slow correct answer to Hard', () => {
    expect(at({ tier: 3, thinkingMs: 9000 })).toBe(2);
  });

  it('honours an eight-second floor even when the measured p85 is faster', () => {
    // p85 of 4s, but 5s of thinking is not yet a struggle.
    expect(at({ tier: 3, thinkingMs: 5000, p85Ms: 4000 })).toBe(3);
    expect(at({ tier: 3, thinkingMs: 8500, p85Ms: 4000 })).toBe(2);
  });

  it('never awards Easy without usable timing', () => {
    expect(at({ tier: 3, thinkingMs: 10, latencyValid: false })).toBe(3);
  });
});

describe('quantile clamping', () => {
  it('falls back below the sample threshold', () => {
    expect(clampP35(300, 5)).toBe(2500);
    expect(clampP85(60_000, 5)).toBe(7000);
  });

  it('bounds an implausible measured value', () => {
    expect(clampP35(50, 500)).toBe(1200);
    expect(clampP35(99_000, 500)).toBe(4000);
    expect(clampP85(10, 500)).toBe(4000);
    expect(clampP85(99_000, 500)).toBe(15_000);
  });

  it('passes a plausible measured value through', () => {
    expect(clampP35(2000, 500)).toBe(2000);
    expect(clampP85(6000, 500)).toBe(6000);
  });
});
