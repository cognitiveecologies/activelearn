import { foldKey } from './fold.ts';
import type { LexGender } from './lexicon.ts';

/**
 * Definite articles, per language. Pure functions: a noun, its gender, and the
 * sound it starts with decide the article — no dictionary needed beyond the
 * gender itself (and, for French, whether an h is aspirated).
 *
 * Irish is not here: its article never changes with gender, the *mutation*
 * does, and that lives in `grade/irishMutation.ts`.
 */

export interface Articled {
  /** "la maison", "l'homme", "el agua". */
  text: string;
  /** One line for the note when the article hides or bends the gender. */
  note: string | null;
}

export const ARTICLE_LANGS = ['fr', 'es', 'it', 'pt', 'de'] as const;
export type ArticleLang = (typeof ARTICLE_LANGS)[number];

export function articleLang(code: string | null | undefined): ArticleLang | null {
  const base = (code ?? '').toLowerCase().split(/[-_]/)[0];
  return (ARTICLE_LANGS as readonly string[]).includes(base) ? (base as ArticleLang) : null;
}

const VOWEL = /^[aeiouàâäáéèêëíîïóôöúùûüœæ]/i;

/* ---------------------------- French ---------------------------- */

/**
 * h aspiré blocks elision (le héros, not l'héros). Nothing in the spelling
 * predicts it — it is etymology (mostly Germanic) — so this is a list, topped
 * up from the dictionary's own flag when the lexicon has one.
 */
const FRENCH_H_ASPIRE = new Set(
  (
    'hache haie haillon haine hall halo halte hamac hamburger hameau hamster hanche handicap hangar ' +
    'hanneton hardes hareng haricot harpe harpon hasard hâte hausse haut hauteur havre hérisson héron ' +
    'héros hêtre heurt hibou hideux hiérarchie hockey hollandais homard honte hoquet horde hors-d\'œuvre ' +
    'hotte houblon houle housse huit hublot huée hurlement husky hutte hyène hurler harem harceler ' +
    'hardiesse harnais haschisch hasard hérissé hobby hooligan hurluberlu'
  ).split(/\s+/),
);

export function frenchAspirated(word: string, flagged = false): boolean {
  return flagged || FRENCH_H_ASPIRE.has(word.toLowerCase());
}

function french(word: string, gender: LexGender, aspirated: boolean): Articled {
  const folded = foldKey(word);
  const elides = VOWEL.test(word) || (folded.startsWith('h') && !aspirated);
  if (elides) {
    return {
      text: `l'${word}`,
      note: `${gender === 'f' ? 'feminine' : 'masculine'} (${gender === 'f' ? 'la' : 'le'} ${word}) — l' hides it`,
    };
  }
  return { text: `${gender === 'f' ? 'la' : 'le'} ${word}`, note: null };
}

/* ---------------------------- Spanish --------------------------- */

/** Vowel groups, counting a weak+strong or weak+weak pair as one (agua, aula, cuida). */
function spanishSyllables(word: string): number {
  const w = word.toLowerCase().normalize('NFC');
  const strong = 'aeoáéóàè';
  const weak = 'iuü';
  let count = 0;
  let prev: 'strong' | 'weak' | 'accweak' | null = null;
  for (const ch of w) {
    const isStrong = strong.includes(ch);
    const isAccWeak = 'íú'.includes(ch);
    const isWeak = weak.includes(ch);
    if (!isStrong && !isWeak && !isAccWeak) {
      prev = null;
      continue;
    }
    if (isAccWeak) {
      count += 1; // an accented weak vowel breaks the diphthong (día, país)
      prev = 'accweak';
    } else if (isStrong) {
      if (prev === 'weak') {
        // weak + strong: same syllable already counted
      } else count += 1;
      prev = 'strong';
    } else {
      if (prev === 'strong' || prev === 'weak') {
        // strong + weak, weak + weak: diphthong
      } else count += 1;
      prev = 'weak';
    }
  }
  return count;
}

/**
 * Does a feminine singular noun take "el"? Only when the FIRST syllable is
 * stressed and begins with a/ha: el agua, el águila, el hambre, el hacha — but
 * la amiga, la hamaca. Stress is read off the spelling: a written accent on the
 * first vowel, or an unaccented two-syllable word ending in a vowel/n/s.
 */
export function spanishStressedA(word: string): boolean {
  const w = word.toLowerCase();
  if (!/^h?[aáà]/.test(w)) return false;
  if (/^h?á/.test(w)) return true;
  if (/[éíóúü]/.test(w) && !/^h?a/.test(w)) return false;
  if (/[áéíóú]/.test(w)) return false; // the accent falls elsewhere
  return spanishSyllables(w) === 2 && /[aeiouns]$/.test(w);
}

function spanish(word: string, gender: LexGender): Articled {
  if (gender === 'f' && spanishStressedA(word)) {
    return { text: `el ${word}`, note: `feminine — "el" only because the first "a" is stressed (las ${plural(word)})` };
  }
  return { text: `${gender === 'f' ? 'la' : 'el'} ${word}`, note: null };
}

function plural(word: string): string {
  return /[aeiou]$/i.test(word) ? `${word}s` : `${word}es`;
}

/* ---------------------------- Italian --------------------------- */

const IT_LO = /^(z|gn|pn|ps|x|y|s[^aeiouàèéìòù\s])/i;

function italian(word: string, gender: LexGender): Articled {
  const vowel = VOWEL.test(word);
  if (gender === 'f') {
    return vowel
      ? { text: `l'${word}`, note: `feminine (la ${word}) — l' hides it` }
      : { text: `la ${word}`, note: null };
  }
  if (vowel) return { text: `l'${word}`, note: `masculine (lo ${word}) — l' hides it` };
  if (IT_LO.test(word)) return { text: `lo ${word}`, note: 'masculine — "lo", not "il", before z, gn, ps, x or s + consonant' };
  return { text: `il ${word}`, note: null };
}

/* -------------------- Portuguese and German --------------------- */

function portuguese(word: string, gender: LexGender): Articled {
  return { text: `${gender === 'f' ? 'a' : 'o'} ${word}`, note: null };
}

function german(word: string, gender: LexGender): Articled {
  const article = gender === 'f' ? 'die' : gender === 'n' ? 'das' : 'der';
  return { text: `${article} ${word}`, note: null };
}

/** The noun with its singular definite article, or null where the language has none here. */
export function withArticle(
  lang: ArticleLang,
  word: string,
  gender: LexGender,
  opts: { aspirated?: boolean } = {},
): Articled {
  switch (lang) {
    case 'fr':
      return french(word, gender === 'n' ? 'm' : gender, frenchAspirated(word, opts.aspirated));
    case 'es':
      return spanish(word, gender === 'n' ? 'm' : gender);
    case 'it':
      return italian(word, gender === 'n' ? 'm' : gender);
    case 'pt':
      return portuguese(word, gender === 'n' ? 'm' : gender);
    case 'de':
      return german(word, gender);
  }
}

/* ------------------- Reading an article already there ------------------- */

const LEADING: Record<ArticleLang, { re: RegExp; gender: (a: string) => LexGender | null }> = {
  fr: { re: /^(le|la|l['’]|un|une)\s*(?=\S)/i, gender: (a) => (/^(le|un)$/i.test(a.trim()) ? 'm' : /^(la|une)$/i.test(a.trim()) ? 'f' : null) },
  es: { re: /^(el|la|un|una)\s+/i, gender: (a) => (/^(el|un)$/i.test(a.trim()) ? 'm' : 'f') },
  it: { re: /^(il|lo|la|l['’]|un|uno|una|un['’])\s*(?=\S)/i, gender: (a) => (/^(il|lo|un|uno)$/i.test(a.trim()) ? 'm' : /^(la|una)$/i.test(a.trim()) ? 'f' : null) },
  pt: { re: /^(o|a|um|uma)\s+/i, gender: (a) => (/^(o|um)$/i.test(a.trim()) ? 'm' : 'f') },
  de: { re: /^(der|die|das|ein|eine)\s+/i, gender: (a) => (/^(der|ein)$/i.test(a.trim()) ? 'm' : /^(die|eine)$/i.test(a.trim()) ? 'f' : /^das$/i.test(a.trim()) ? 'n' : null) },
};

/**
 * Removes a leading article from a term and reports what it implied. `el` is
 * only a weak hint for Spanish (el agua is feminine) and German `die` is also
 * the plural, so `hint` is advice for the cross-check, never the verdict.
 */
export function stripArticle(lang: ArticleLang, term: string): { bare: string; hint: LexGender | null } | null {
  const m = term.trim().match(LEADING[lang].re);
  if (!m) return null;
  const bare = term.trim().slice(m[0].length).trim();
  if (!bare || /\s/.test(bare)) return null; // "la même chose" is a phrase, not article + noun
  return { bare, hint: LEADING[lang].gender(m[1]) };
}

/** Dedup form: a bare noun and the same noun with its article are one fact. */
export function dedupBare(lang: string | null | undefined, term: string): string {
  const l = articleLang(lang);
  return (l && stripArticle(l, term)?.bare) || term;
}
