import type { Item, Tier, Verdict } from '../../shared/types.ts';
import { graphemes, hash32, splitWords } from './text.ts';

/**
 * The scaffold ladder: how much help an item still comes with, and what moves
 * it. Deliberately a separate axis from the FSRS interval — the tier answers
 * "how much help do you still need?", the interval answers "when should this
 * come back?". Verbio learned this one the hard way: learning a new paradigm
 * and losing your scaffolding in the same step is how people stall.
 */

export const MASK_CHAR = '·';

/* ------------------------------------------------------------------ *
 * Promotion and demotion
 * ------------------------------------------------------------------ */

export interface PromotionConfig {
  /** Clean answers needed to leave tier 0. */
  fromChoice: number;
  /** Clean answers needed for every rung above that. */
  steps: number;
}

export const DEFAULT_PROMOTION: PromotionConfig = { fromChoice: 2, steps: 2 };

/**
 * Clean answers required to leave each tier. Asymmetric on purpose.
 *
 * Tier 0 needs two: one recognition hit can be luck, and the jump from a menu
 * to typing was landing too soon. Every rung above needs two more, so six clean
 * encounters carry an item from introduction to free production. Three at every
 * rung would mean nine — a month of a new word living in recognition mode,
 * which is precisely the passivity this app exists to fix.
 */
export function requiredStreak(tier: Tier, config: PromotionConfig = DEFAULT_PROMOTION): number {
  return tier === 0 ? config.fromChoice : config.steps;
}

/** A first-attempt `correct` in drill mode. An `almost` is not clean. */
export function isClean(verdict: Verdict, attemptIndex: number, mode: 'drill' | 'test'): boolean {
  return verdict === 'correct' && attemptIndex === 0 && mode === 'drill';
}

export interface LadderInput {
  tier: Tier;
  tierStreak: number;
  tierFloor: Tier;
  tierCeiling: Tier;
  maxTier: Tier;
  verdict: Verdict;
  attemptIndex: number;
  mode: 'drill' | 'test';
  config?: PromotionConfig;
}

export interface LadderOutcome {
  tier: Tier;
  tierStreak: number;
  justPromoted: boolean;
  changed: boolean;
}

/**
 * Applies one outcome to the ladder.
 *
 * Test-mode attempts never move the tier: a test must not reshape the thing it
 * is measuring. Practice reps after a miss do not either — otherwise typing the
 * correct answer once would erase the lapse that earned it.
 */
export function applyLadder(input: LadderInput): LadderOutcome {
  const { tier, tierStreak, tierFloor, tierCeiling, maxTier, verdict, attemptIndex, mode } = input;
  const config = input.config ?? DEFAULT_PROMOTION;
  const ceiling = Math.min(tierCeiling, maxTier) as Tier;
  const unchanged: LadderOutcome = { tier, tierStreak, justPromoted: false, changed: false };

  if (mode === 'test' || attemptIndex > 0) return unchanged;

  // A miss costs a rung. Two in a row therefore fall two rungs, with no
  // special case needed.
  if (verdict === 'wrong' || verdict === 'revealed') {
    const next = Math.max(tierFloor, tier - 1) as Tier;
    return { tier: next, tierStreak: 0, justPromoted: false, changed: next !== tier };
  }

  // A skip is missing data. It tells us nothing about the scaffold either.
  if (verdict === 'skip') return unchanged;

  // An `almost` holds the rung but resets the streak: retrievability was
  // demonstrated, orthography was not, and tier 2 → 3 is exactly the gate that
  // should care about orthography.
  if (verdict === 'almost') {
    return { tier, tierStreak: 0, justPromoted: false, changed: false };
  }

  const streak = tierStreak + 1;
  if (tier < ceiling && streak >= requiredStreak(tier, config)) {
    return { tier: (tier + 1) as Tier, tierStreak: 0, justPromoted: true, changed: true };
  }
  return { tier, tierStreak: streak, justPromoted: false, changed: false };
}

/**
 * Whether an item has earned a floor of tier 1 — three clean answers at full
 * free production. Once a word has genuinely been produced from nothing three
 * times, offering it as multiple choice is noise.
 */
export const CLEAN_FREE_ANSWERS_FOR_FLOOR = 3;

/* ------------------------------------------------------------------ *
 * Which tier to actually present
 * ------------------------------------------------------------------ */

export interface PresentationInput {
  item: Pick<Item, 'tier' | 'tierFloor' | 'tierCeiling' | 'state' | 'reps' | 'consecutiveSkips'> & {
    kind?: Item['kind'];
  };
  maxTier: Tier;
  mode: 'drill' | 'test';
}

/** Three skips in a row and the item comes back as something answerable. */
export const SKIPS_BEFORE_CHOICE = 3;

/**
 * The tier an item is shown at right now, which is not always `item.tier`.
 *
 * The "everything starts as multiple choice" rule is implemented here, once, at
 * presentation — rather than by initialising a column and hoping nothing else
 * ever writes it.
 */
export function presentationTier({ item, maxTier, mode }: PresentationInput): Tier {
  // A short-answer question has no ladder: "explain how…" cannot be multiple
  // choice or a masked word. It is free from the first sight — it only unlocks
  // once everything it builds on has been typed from nothing.
  if (item.kind === 'deep') return 3;

  // The very first sight of anything is a recognition question.
  if (item.state === 0 && item.reps === 0) return 0;

  // Anti-avoidance. The answer to "I keep skipping this" is an easier rung, not
  // a nag — multiple choice is always answerable, so the loop breaks on
  // something the learner can actually do.
  if (item.consecutiveSkips >= SKIPS_BEFORE_CHOICE) return 0;

  // A test measures the item as it stands.
  if (mode === 'test') return Math.min(item.tier, maxTier) as Tier;

  const ceiling = Math.min(item.tierCeiling, maxTier);
  return Math.min(Math.max(item.tier, item.tierFloor), ceiling) as Tier;
}

/* ------------------------------------------------------------------ *
 * Masking
 * ------------------------------------------------------------------ */

/** Words of this length or shorter are revealed whole at tier 1. */
const SHORT_WORD = 3;

/**
 * The hint shown at tiers 1 and 2, or null at 0 and 3.
 *
 * Masking works per WORD, not per string, because "the first letter" is close
 * to useless for `avoir besoin de`. Showing the word count and each word's
 * length is itself part of the scaffold — and it is the part that fades next.
 *
 *   tier 1  a···r b····n de     first and last letters (short words whole)
 *   tier 2  a···· b····· d·     first letter only
 */
export function mask(expected: string, tier: Tier, lang = 'en'): string | null {
  if (tier === 0 || tier >= 3) return null;

  return splitWords(expected)
    .map(({ text, isGap }) => {
      if (isGap) return text;
      return maskWord(text, tier, lang);
    })
    .join('');
}

function maskWord(word: string, tier: Tier, lang: string): string {
  const chars = graphemes(word, lang);
  const n = chars.length;
  if (n === 0) return word;
  if (n === 1) return chars[0];

  if (tier === 2) {
    return chars[0] + MASK_CHAR.repeat(n - 1);
  }

  // Tier 1. Making someone guess `de` is noise, not recall — the content words
  // carry the test.
  if (n <= SHORT_WORD) return word;
  return chars[0] + MASK_CHAR.repeat(n - 2) + chars[n - 1];
}

/** How many graphemes the mask gives away, for the typing allowance. */
export function revealedCount(expected: string, tier: Tier, lang = 'en'): number {
  if (tier === 0) return graphemes(expected, lang).length;
  if (tier >= 3) return 0;

  let revealed = 0;
  for (const { text, isGap } of splitWords(expected)) {
    if (isGap) continue;
    const n = graphemes(text, lang).length;
    if (n <= 1) {
      revealed += n;
    } else if (tier === 2) {
      revealed += 1;
    } else {
      revealed += n <= SHORT_WORD ? n : 2;
    }
  }
  return revealed;
}

/* ------------------------------------------------------------------ *
 * Multiple-choice distractors
 * ------------------------------------------------------------------ */

export interface DistractorCandidate {
  id: string;
  factId: string;
  expected: string;
  foldKey: string;
  unitId: string | null;
}

export const CHOICE_COUNT = 4;

/**
 * Picks distractors deterministically, at drill time, with no AI call.
 *
 * Latency is the point of this app, so the multiple-choice screen cannot wait
 * on a network round trip. A sort over the unit's items is sub-millisecond and
 * good enough: plausibility comes from matching shape (word count, length) and
 * from sharing a first letter, because near-misses are harder than random ones.
 *
 * Seeded by the item's rep count, so the same item shows a different plausible
 * set each time it recurs while staying fully reproducible from (id, reps).
 */
export function pickDistractors(
  target: DistractorCandidate,
  pool: DistractorCandidate[],
  seed: number,
  count = CHOICE_COUNT - 1,
  lang = 'en',
): DistractorCandidate[] {
  const targetWords = splitWords(target.expected).filter((p) => !p.isGap).length;
  const targetLen = graphemes(target.expected, lang).length;

  const eligible = pool.filter(
    (c) =>
      c.id !== target.id &&
      // Never offer another direction of the same fact as a wrong answer.
      c.factId !== target.factId &&
      // Never offer a synonym as a wrong answer. It isn't wrong.
      c.foldKey !== target.foldKey,
  );

  const scored = eligible.map((c) => {
    const words = splitWords(c.expected).filter((p) => !p.isGap).length;
    const chars = graphemes(c.expected, lang);
    let cost = 0;
    // A phrase among single words (or the reverse) gives the answer away, so
    // word count is a hard-ish requirement...
    cost += 6 * Math.abs(words - targetWords);
    // ...length is only a mild nudge...
    cost += 0.6 * Math.min(4, Math.abs(chars.length - targetLen));
    if (c.unitId !== null && c.unitId === target.unitId) cost -= 1;
    // ...and everything else is chance. There is deliberately NO preference for
    // sharing the answer's first letter. That used to be here ("near-misses are
    // harder") and on an alphabetical word list it made every wrong answer
    // start with the same letter as the right one, so the options read as an
    // alphabetical run. The jitter is larger than the length nudge, so among
    // words of the right shape the choice is effectively random, but it is a
    // pure function of (candidate, seed) so a shown screen can be rebuilt.
    cost += 3 * ((hash32(`${c.id}:${seed}`) % 10000) / 10000);
    return { candidate: c, cost };
  });

  scored.sort((a, b) => a.cost - b.cost);
  // Two wrong options that are the same answer are one option.
  const seen = new Set<string>();
  const out: DistractorCandidate[] = [];
  for (const { candidate } of scored) {
    if (seen.has(candidate.foldKey)) continue;
    seen.add(candidate.foldKey);
    out.push(candidate);
    if (out.length === count) break;
  }
  return out;
}

/**
 * Puts the options in a random order — all of them, not just the right answer's
 * slot. Ordering the wrong answers by how good a distractor each is would leave
 * a pattern, and so would leaving them in whatever order they were found.
 * Reproducible from the stored seed, so a past screen can be reconstructed.
 */
export function arrangeChoices(correct: string, distractors: string[], itemId: string, seed: number): string[] {
  return [correct, ...distractors]
    .map((text) => ({ text, key: hash32(`${itemId}:${seed}:${text}`) }))
    .sort((a, b) => a.key - b.key)
    .map((o) => o.text);
}

/* ------------------------------------------------------------------ *
 * Typing allowance
 * ------------------------------------------------------------------ */

/**
 * How long the typing itself should take, so it can be subtracted from raw
 * latency to leave the retrieval signal.
 *
 * Without this, a long or non-Latin answer never earns Easy and Arabic looks
 * like permanent struggle — 320ms/grapheme reflects an unfamiliar keyboard, not
 * slower recall.
 */
export function typingAllowanceMs(
  expected: string,
  tier: Tier,
  msPerGrapheme: number,
  lang = 'en',
): number {
  if (tier === 0) return 250; // one click
  const total = graphemes(expected, lang).length;
  const revealed = revealedCount(expected, tier, lang);
  return 400 + Math.max(0, total - revealed) * msPerGrapheme;
}
