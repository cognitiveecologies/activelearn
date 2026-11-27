import type { FsrsGrade, SessionMode, Tier, Verdict } from '../../shared/types.ts';

/**
 * Verdict → FSRS grade.
 *
 * A common design for FSRS apps refuses to let a model's opinion drive the
 * interval, and drives FSRS from the learner's own self-grade instead. Active
 * Learn has no self-grade — every answer is machine-checked —
 * so the replacement principle is:
 *
 *   The grade comes from observable behaviour — was it right, how long did
 *   retrieval take, at what scaffold — never from a model's free-form
 *   judgement.
 *
 * An AI verdict on an open short answer reaches this function flagged as
 * `aiJudged`, and that flag caps the grade at Good: it can never produce Easy.
 */

/** `null` means: do not advance the schedule at all. */
export type GradeDecision = FsrsGrade | null;

export interface GradeInput {
  verdict: Verdict;
  tier: Tier;
  attemptIndex: number;
  mode: SessionMode;
  /** Latency minus the typing allowance — the retrieval signal. */
  thinkingMs: number;
  latencyValid: boolean;
  /** The scaffold came off one rung ago. */
  justPromoted: boolean;
  /** The learner's own 35th/85th percentile thinking time at this tier. */
  p35Ms: number;
  p85Ms: number;
  /** A model decided the verdict (an open answer, a short-answer question).
   *  Caps the grade at Good — a model's opinion is not evidence of ease. */
  aiJudged?: boolean;
}

/**
 * Bounds on the empirical quantiles. A handful of freak attempts early on
 * should not be able to declare that three seconds is fast or that everything
 * is slow.
 */
export const P35_BOUNDS = { min: 1200, max: 4000, fallback: 2500 } as const;
export const P85_BOUNDS = { min: 4000, max: 15_000, fallback: 7000 } as const;

/** Below this many samples at a tier, use the fallback rather than the data. */
export const MIN_SAMPLES_FOR_QUANTILE = 30;

/** However fast the empirical p85 looks, eight seconds of thinking is a struggle. */
const SLOW_FLOOR_MS = 8000;

export function clampP35(value: number | null, samples: number): number {
  if (value === null || samples < MIN_SAMPLES_FOR_QUANTILE) return P35_BOUNDS.fallback;
  return Math.min(P35_BOUNDS.max, Math.max(P35_BOUNDS.min, value));
}

export function clampP85(value: number | null, samples: number): number {
  if (value === null || samples < MIN_SAMPLES_FOR_QUANTILE) return P85_BOUNDS.fallback;
  return Math.min(P85_BOUNDS.max, Math.max(P85_BOUNDS.min, value));
}

export function toFsrsGrade(input: GradeInput): GradeDecision {
  const { verdict, tier, attemptIndex, mode, justPromoted } = input;

  // The retype after a miss is motor practice. Grading it would let a corrected
  // answer erase the lapse it just earned.
  if (attemptIndex > 0) return null;

  // A test measures; it does not teach. This also stops test-day nerves from
  // wrecking a month of intervals.
  if (mode === 'test') return null;

  // Missing data, not a failed recall. The schedule is deferred elsewhere.
  if (verdict === 'skip') return null;

  // Asking to see the answer is a failed retrieval with the honesty made
  // explicit.
  if (verdict === 'revealed') return 1;

  if (verdict === 'wrong') {
    // The scaffold was removed one rung ago: the memory may be intact and only
    // the support gone. Grade 1 here would make every promotion cost an
    // interval reset, which would set the ladder and FSRS actively fighting.
    return justPromoted ? 2 : 1;
  }

  if (verdict === 'almost') {
    // Below tier 2 the accent is usually already given by the hint, so grading
    // it would be grading the scaffold.
    if (tier <= 1) return gradeCorrect(input);
    // Retrievability was demonstrated; orthography was not. Hard still grows
    // stability for a Review card, slowly — so the rhythm survives and the
    // diacritics do not rot.
    return 2;
  }

  const grade = gradeCorrect(input);
  return input.aiJudged ? (Math.min(grade, 3) as FsrsGrade) : grade;
}

function gradeCorrect(input: GradeInput): FsrsGrade {
  const { tier, thinkingMs, latencyValid } = input;

  // No usable timing → Good, never Easy. Missing evidence is not evidence of
  // ease.
  if (!latencyValid) return 3;

  const slowThreshold = Math.max(input.p85Ms, SLOW_FLOOR_MS);
  if (thinkingMs > slowThreshold) {
    // A correct answer that took this long predicts failure at the next
    // review. FSRS only ever sees grades, so this is the sole point at which
    // latency can enter the model at all — deliberately one coarse bucket
    // rather than a continuous fudge factor, because a smooth mapping would be
    // uncalibrated guesswork sitting in front of a model that is calibrated.
    return 2;
  }

  // The rule that encodes the whole thesis of the app: Easy is unreachable
  // below full typed production. A fast multiple-choice hit is recognition,
  // and recognition systematically overestimates later recall. Letting it earn
  // a 4 would balloon the interval on the weakest evidence the app collects.
  if (tier < 3) return 3;

  return thinkingMs <= input.p35Ms ? 4 : 3;
}

/**
 * The grade for a manual "I was right" override. Never 4: the override is
 * untimed, so there is no evidence of ease to act on.
 */
export function overrideGrade(): FsrsGrade {
  return 3;
}
