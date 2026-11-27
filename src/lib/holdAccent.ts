/**
 * Hold-to-accent, ported from Verbio (src/drill/holdAccent.ts): press and hold a
 * vowel while typing an answer to get its accented form, instead of reaching for
 * a key combo. Keyed by the item's `answerLang`.
 *
 * Spanish and Irish have exactly one vowel diacritic (the acute), so a hold has
 * nothing to disambiguate. Spanish also gets ñ on a held n and ¿ ¡ on a held ? !.
 * ñ is a letter in its own right — scoring never folds it into n (es protect
 * list); this is only about typing it.
 *
 * French has up to four results per vowel (é è ê ë), so a hold steps through the
 * variants instead. Each cycle starts and ends on the bare letter, so you are
 * never stuck one option away from what you wanted.
 *
 * Other languages (Arabic included) have no entry and type normally.
 */

const ACUTE: Record<string, string> = {
  a: 'á', e: 'é', i: 'í', o: 'ó', u: 'ú',
  A: 'Á', E: 'É', I: 'Í', O: 'Ó', U: 'Ú',
};

const SPANISH: Record<string, string> = { ...ACUTE, n: 'ñ', N: 'Ñ', '?': '¿', '!': '¡' };

const HOLD_ACCENT: Record<string, Record<string, string>> = {
  es: SPANISH,
  ga: ACUTE,
};

const FRENCH_CYCLES: Record<string, string[]> = {
  e: ['e', 'é', 'è', 'ê', 'ë'],
  E: ['E', 'É', 'È', 'Ê', 'Ë'],
  a: ['a', 'à', 'â'],
  A: ['A', 'À', 'Â'],
  u: ['u', 'ù', 'û'],
  U: ['U', 'Ù', 'Û'],
  i: ['i', 'î', 'ï'],
  I: ['I', 'Î', 'Ï'],
  o: ['o', 'ô'],
  O: ['O', 'Ô'],
  c: ['c', 'ç'],
  C: ['C', 'Ç'],
};

const HOLD_CYCLE: Record<string, Record<string, string[]>> = {
  fr: FRENCH_CYCLES,
};

/** The held form of `key` in this language, if it has a single one. */
export function holdAccentFor(lang: string | null | undefined, key: string): string | undefined {
  return lang ? HOLD_ACCENT[lang]?.[key] : undefined;
}

/** The ordered diacritic cycle for `key` in this language, if it has one. */
export function holdCycleFor(lang: string | null | undefined, key: string): string[] | undefined {
  return lang ? HOLD_CYCLE[lang]?.[key] : undefined;
}
