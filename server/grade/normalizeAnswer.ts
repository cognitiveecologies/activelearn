import type { Verdict } from '../../shared/types.ts';
import type { LanguageMeta } from './languages.ts';

/**
 * Grading a typed answer. Adapted from verbio/src/drill/normalizeAnswer.ts,
 * moved server-side and given a diacritics-optional mode for Arabic.
 *
 * Three verdicts, not two. "Almost" exists because being made to retype a whole
 * word over one missing acute accent kills the rhythm the drill is trying to
 * build — but silently accepting it would let the diacritics rot. So an
 * accent-only miss counts separately and is shown to you anyway.
 */

export interface MatchResult {
  verdict: Extract<Verdict, 'correct' | 'almost' | 'wrong'>;
  /** The canonical spelling, for display. */
  expected: string;
  /** Which of the accepted alternatives the answer matched, if any. */
  matched: string | null;
  /** How the match was reached, for the attempts ledger. */
  how: 'exact' | 'alias' | 'folded' | null;
}

/** Private-use code points — no real text contains these. */
const SHIELD_BASE = 0xe000;

export function stripDiacritics(input: string, protect: readonly string[] = []): string {
  // Shield protected characters so NFD can't decompose them, fold, then restore.
  let shielded = input;
  protect.forEach((ch, i) => {
    shielded = shielded.split(ch).join(String.fromCodePoint(SHIELD_BASE + i));
  });

  let folded = shielded.normalize('NFD').replace(/\p{Diacritic}/gu, '');

  protect.forEach((ch, i) => {
    folded = folded.split(String.fromCodePoint(SHIELD_BASE + i)).join(ch);
  });

  return folded;
}

/** Whitespace, case and punctuation normalisation applied to both sides. */
function baseNormalize(input: string): string {
  return input
    .normalize('NFC')
    .toLowerCase()
    .replace(/[’`´]/g, "'")
    .replace(/[¡!¿?.,;:]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The comparison key for an exact match: everything but the diacritics. */
export function exactKey(input: string, meta: LanguageMeta): string {
  let s = baseNormalize(input);
  for (const [written, accepted] of meta.equivalents) {
    s = s.split(written).join(accepted);
  }
  return s;
}

/** The comparison key for an accent-forgiven match. */
export function foldedKey(input: string, meta: LanguageMeta): string {
  return stripDiacritics(exactKey(input, meta), meta.protect);
}

/**
 * The key stored on `item_answers.fold_key` and `facts.dedup_key`. Always the
 * folded form, so an import cannot land "élève" beside "eleve".
 */
export function dedupKey(input: string, meta: LanguageMeta): string {
  return foldedKey(input, meta);
}

/**
 * Grades an answer against every acceptable form.
 *
 * `strictAccents` turns the "almost" tier off, so a missing accent is wrong.
 * `meta.diacriticsOptional` does the opposite and stronger thing: it makes the
 * folded comparison primary, so an undiacritized Arabic answer is simply
 * correct.
 */
export function matchAnswer(
  answer: string,
  accepted: readonly string[],
  meta: LanguageMeta,
  strictAccents = false,
): MatchResult {
  const expected = accepted[0] ?? '';
  const given = exactKey(answer, meta);

  if (!given) return { verdict: 'wrong', expected, matched: null, how: null };

  for (const [index, form] of accepted.entries()) {
    if (exactKey(form, meta) === given) {
      return {
        verdict: 'correct',
        expected,
        matched: form,
        how: index === 0 ? 'exact' : 'alias',
      };
    }
  }

  const givenFolded = stripDiacritics(given, meta.protect);
  for (const form of accepted) {
    if (foldedKey(form, meta) === givenFolded) {
      // Arabic: undiacritized is the normal way to write it, so this is right,
      // not nearly right. Spanish: the accent is part of the spelling.
      if (meta.diacriticsOptional) {
        return { verdict: 'correct', expected, matched: form, how: 'folded' };
      }
      if (!strictAccents) {
        return { verdict: 'almost', expected: form, matched: form, how: 'folded' };
      }
    }
  }

  return { verdict: 'wrong', expected, matched: null, how: null };
}

/**
 * Character positions in `expected` that carry a diacritic the answer missed,
 * so an "almost" can point at exactly what was dropped rather than just saying
 * "accents". Safe to compare position by position because an "almost" match
 * differs only in diacritics.
 */
export function accentGaps(answer: string, expected: string): number[] {
  const a = baseNormalize(answer);
  const e = baseNormalize(expected);
  const gaps: number[] = [];

  if (a.length !== e.length) return gaps;
  for (let i = 0; i < e.length; i++) {
    if (a[i] !== e[i]) gaps.push(i);
  }
  return gaps;
}
