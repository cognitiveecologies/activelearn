import type { Script } from '../../shared/types.ts';

/**
 * Per-language grading configuration.
 *
 * Every field here exists because some language broke a naive implementation.
 * `protect` is the one to read first: in Spanish "ñ" decomposes to n + combining
 * tilde under NFD, so a naive diacritic strip folds "anos" into "años" and
 * cheerfully tells you a genuinely different word was almost right.
 */
export interface LanguageMeta {
  code: string;
  script: Script;
  rtl: boolean;
  /** Characters shielded from diacritic folding — folding them changes the word. */
  protect: readonly string[];
  /** Written form → the form it is compared as. Applied before folding. */
  equivalents: readonly (readonly [string, string])[];
  /**
   * When true, the FOLDED comparison is the primary one and a bare answer
   * grades `correct` rather than `almost`.
   *
   * This inverts the Spanish policy, and it has to. Arabic is conventionally
   * written undiacritized: marking كتب wrong — or even "almost" — for lacking
   * harakat would be marking correct Arabic as an error. In Spanish the accent
   * is part of the standard spelling and dropping it is a real, if small, miss.
   */
  diacriticsOptional: boolean;
  /**
   * Clean multiple-choice answers needed to leave tier 0, where the language
   * has a transliteration crutch to wean off. Stage one shows the
   * romanisation under each option; the last stage shows none. Unset = 1.
   * The stage is read off `tier_streak`, so a miss drops back to the first.
   */
  choiceStages?: number;
  /**
   * Milliseconds per grapheme allowed for typing before the remainder counts as
   * thinking time. Higher for scripts typed on an unfamiliar keyboard layout —
   * this is a measure of motor cost, not of recall.
   */
  msPerGrapheme: number;
}

const LATIN_DEFAULTS = {
  script: 'latin' as const,
  rtl: false,
  diacriticsOptional: false,
  msPerGrapheme: 170, // ~60wpm
};

export const LANGUAGES: Record<string, LanguageMeta> = {
  en: { code: 'en', ...LATIN_DEFAULTS, protect: [], equivalents: [] },
  fr: { code: 'fr', ...LATIN_DEFAULTS, protect: ['ç'], equivalents: [['œ', 'oe']] },
  es: {
    code: 'es',
    ...LATIN_DEFAULTS,
    // The canonical example. Without this, "anos" is "almost años".
    protect: ['ñ'],
    equivalents: [],
  },
  ga: {
    code: 'ga',
    ...LATIN_DEFAULTS,
    protect: [],
    // The síneadh fada is the only diacritic in Irish and it is meaningful
    // (`sean` old, `seán` a name), so nothing is folded away silently.
    equivalents: [],
  },
  ar: {
    code: 'ar',
    script: 'arabic',
    rtl: true,
    // Tā' marbūṭa must not fold to hā': they end genuinely different words.
    protect: ['ة'],
    equivalents: [
      ['أ', 'ا'],
      ['إ', 'ا'],
      ['آ', 'ا'],
      ['ى', 'ي'],
      ['ـ', ''], // tatweel is decoration, never part of a word
    ],
    diacriticsOptional: true,
    choiceStages: 2,
    // An unfamiliar keyboard layout, not slower recall.
    msPerGrapheme: 320,
  },
};

const FALLBACK: LanguageMeta = {
  code: 'und',
  script: 'latin',
  rtl: false,
  protect: [],
  equivalents: [],
  diacriticsOptional: false,
  msPerGrapheme: 170,
};

export function languageMeta(code: string | null | undefined): LanguageMeta {
  if (!code) return FALLBACK;
  return LANGUAGES[code.toLowerCase().split('-')[0]] ?? FALLBACK;
}

export function msPerGraphemeFor(script: Script): number {
  switch (script) {
    case 'arabic':
      return 320;
    case 'cyrillic':
      return 240;
    default:
      return 170;
  }
}
