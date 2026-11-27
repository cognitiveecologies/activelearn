/**
 * Grapheme-aware text helpers.
 *
 * Everything here uses Intl.Segmenter rather than string indexing, and that is
 * not pedantry: splitting Arabic on code units detaches shadda and harakat from
 * their consonants and produces a hint that is nonsense, and `.length` on a
 * word with combining accents counts characters the reader cannot see.
 */

const segmenters = new Map<string, Intl.Segmenter>();

function segmenter(lang: string): Intl.Segmenter {
  let found = segmenters.get(lang);
  if (!found) {
    found = new Intl.Segmenter(lang, { granularity: 'grapheme' });
    segmenters.set(lang, found);
  }
  return found;
}

export function graphemes(input: string, lang = 'en'): string[] {
  return Array.from(segmenter(lang).segment(input), (s) => s.segment);
}

export function graphemeCount(input: string, lang = 'en'): number {
  return graphemes(input, lang).length;
}

/** Splits on whitespace, keeping the separators so a mask can rebuild the string. */
export function splitWords(input: string): { text: string; isGap: boolean }[] {
  return input
    .split(/(\s+)/)
    .filter((part) => part.length > 0)
    .map((part) => ({ text: part, isGap: /^\s+$/.test(part) }));
}

/** A stable 32-bit hash. Used for reproducible shuffling, never for security. */
export function hash32(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
