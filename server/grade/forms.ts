import type { Item, Tier } from '../../shared/types.ts';
import type { LanguageMeta } from './languages.ts';
import { matchAnswer, type MatchResult } from './normalizeAnswer.ts';

/**
 * Answers with several forms: an Irish noun is `bád · an bád · i mbád`, an Irish
 * verb `snámh · ag snámh · snámhta · snámhann sé`. Producing the whole set is the
 * real task, but asking for it the first time you ever type a word is too much,
 * so it is staged:
 *
 *   tier 1, first clean answer   any ONE form is enough
 *   tier 1, second               the full set (still with first-and-last letters)
 *   tier 2 and 3, tests          the full set
 */

const SEPARATOR = '·';

/** The forms of a multi-form answer, or null for an ordinary single answer. */
export function splitForms(expected: string): string[] | null {
  if (!expected.includes(SEPARATOR)) return null;
  const parts = expected.split(SEPARATOR).map((p) => p.trim()).filter(Boolean);
  return parts.length > 1 ? parts : null;
}

export type FormsNeeded = 'one' | 'all';

/** What an item's typed answer must contain right now; null for single-form answers and choices. */
export function formsNeeded(
  item: Pick<Item, 'expected' | 'tier' | 'tierStreak' | 'kind'>,
  presentedTier: Tier,
  mode: 'drill' | 'test',
): FormsNeeded | null {
  if (item.kind === 'deep' || presentedTier === 0 || !splitForms(item.expected)) return null;
  if (mode === 'test' || presentedTier >= 2) return 'all';
  // Tier 1: the streak counts clean answers at the item's own rung. If anti-avoidance
  // or a floor put it here from elsewhere, treat it as the first time.
  return item.tier === presentedTier && item.tierStreak >= 1 ? 'all' : 'one';
}

/**
 * Matches a typed set against the canonical forms, in order. The separator may be
 * ·, a comma, a semicolon, a slash or a bar, so nobody has to find a middle dot.
 * Returns correct when every form is right, almost when every form is right
 * but for accents, wrong otherwise (including a missing form).
 */
export function matchFullSet(given: string, expected: string, meta: LanguageMeta, strictAccents = false): MatchResult {
  const forms = splitForms(expected);
  if (!forms) return matchAnswer(given, [expected], meta, strictAccents);

  const typed = given.split(/\s*[·,;|/]\s*/).map((p) => p.trim()).filter(Boolean);
  const wrong: MatchResult = { verdict: 'wrong', expected, matched: null, how: null };
  if (typed.length !== forms.length) return wrong;

  let almost = false;
  for (const [i, form] of forms.entries()) {
    const one = matchAnswer(typed[i], [form], meta, strictAccents);
    if (one.verdict === 'wrong') return wrong;
    if (one.verdict === 'almost') almost = true;
  }
  return almost
    ? { verdict: 'almost', expected, matched: expected, how: 'folded' }
    : { verdict: 'correct', expected, matched: expected, how: 'exact' };
}
