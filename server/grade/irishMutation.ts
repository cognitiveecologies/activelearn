/**
 * Irish initial mutations (séimhiú, urú, and the t-/h- prefixes) for nouns.
 *
 * Two jobs:
 *   1. `demutate` — a word that arrives already mutated ("bhean", "mbád",
 *      "n-athair", "tsúil", "habhann") is traced back to its dictionary form.
 *   2. `nounForms` — from the dictionary form and the gender, build the three
 *      things worth seeing side by side: the bare noun, the noun after the
 *      article, and the noun after "i" (eclipsis).
 *
 * Sources cross-checked: An Caighdeán Oifigiúil (Gramadach na Gaeilge), ch. 1
 * "The Article" and ch. 10 "Initial Mutations"; Wiktionary's Irish mutations
 * appendix; Wikipedia's Irish initial mutations. Dialect notes are at the end.
 *
 * ── WHAT CAN BE MUTATED ──────────────────────────────────────────────────
 *
 * LENITION (séimhiú) writes an h after the first letter.
 *   Lenites:        b c d f g m p s t      → bh ch dh fh gh mh ph sh th
 *   Never lenites:  l n r (written form does not change), vowels, h,
 *                   j k q v w x y z (loan-word letters)
 *   s is NOT lenited in the clusters sc- sf- sm- sp- st- sv-
 *                   (scoil → an scoil, never *an shcoil)
 *
 * ECLIPSIS (urú) hides the sound under a new one written in front.
 *   b→mb  c→gc  d→nd  f→bhf  g→ng  p→bp  t→dt     vowel→n- (n-athair)
 *   Never eclipsed: l m n r s h (and j k q v w x y z)
 *   (s does become "ts" in a few dialect contexts — see below — but never
 *   after "i", "na", numerals or the plural possessives.)
 *
 * PREFIXES that are not lenition or eclipsis but live in the same place:
 *   t-   masculine nominative singular, vowel-initial, after "an": an t-uisce
 *   ts   feminine nominative singular, s + vowel/l/n/r, after "an": an tsúil
 *   h-   vowel-initial after na (plural, and feminine genitive singular), le,
 *        go, ordinals, "a" (her): na héin, le hAntaine. This is why a word
 *        like "habhann" arrives with an apparently extra h.
 *
 * ── WHAT CAUSES THEM ─────────────────────────────────────────────────────
 *
 * The definite article (singular nominative — the form this module builds):
 *   masculine   an + no change.   Vowels take t-:   an fear, an t-uisce
 *   feminine    an + lenition.    d and t are exempt (an deoch, an teanga);
 *               s → ts before a vowel/l/n/r (an tsúil, an tslat), but sc sf sm
 *               sp st sv stay put (an scoil); vowels, l, n, r are unchanged
 *               (an aimsir, an lámh).
 *   The "d/t/s are not lenited after the article" rule is one case of the
 *   general dental rule: d, t, s are not lenited after a word ending in
 *   d, n, t, l or s (an, den, don, sa…).
 *
 * Other articles, not generated here but recognised when parsing:
 *   masculine genitive sg    an + lenition (barr an chnoic); d/t exempt;
 *                            s → ts (tús an tsaoil)
 *   feminine genitive sg     na + no change; na h- before vowels
 *   plural nominative        na + no change; na h- before vowels
 *   plural genitive          na + eclipsis (na mbád, na n-éan)
 *   after a preposition + an: lenition after den, don, sa (and in Ulster after
 *   all of them); eclipsis after ag an, ar an, as an, chuig an, leis an,
 *   faoin, ón, roimh an, tríd an, thar an in the standard and in
 *   Connacht/Munster (ar an mbord).
 *
 * Eclipsis is caused by:
 *   i / in "in"               i mbád. Written "in" before a vowel, and the
 *                             standard adds no n-: in Éirinn, in eaglais
 *   go "to, until"            go dtí, go gcuirfidh
 *   ár, bhur, a (their)       ár mbád, a mbád
 *   seacht, ocht, naoi, deich seacht mbád
 *   na (gen. plural)          na mbád
 *   ag/ar/as/… + an          dative singular, see above
 *
 * Lenition is also caused by (for reference — only the article is built):
 *   mo, do, a (his); a (vocative); aon, dhá, trí–sé (and lenition-causing
 *   prepositions de, do, faoi, mar, ó, roimh, trí, um, ar, gan, idir, thar);
 *   most prefixes (an-, ró-, mí-, so-, do-, ath-, il-…); the second element of
 *   a compound; adjectives after feminine singular nouns.
 */

export type Gender = 'm' | 'f';
export type GenderSource = 'marked' | 'article' | 'ending';

const LENITABLE = 'bcdfgmpst';
const ECLIPSIS: Readonly<Record<string, string>> = {
  b: 'mb',
  c: 'gc',
  d: 'nd',
  f: 'bhf',
  g: 'ng',
  p: 'bp',
  t: 'dt',
};
const VOWELS = 'aeiouáéíóú';
/** s is not lenited in these clusters (sc sf sm sp st sv). */
const S_CLUSTER = /^s[cfmpstv]/i;

const isVowel = (ch: string) => ch !== '' && VOWELS.includes(ch.toLowerCase());
const isUpper = (ch: string) => ch !== '' && ch !== ch.toLowerCase();
const lc = (s: string) => s.toLowerCase();

/** The unaffected cases, spelled out so tests can pin the exhaustive list. */
export function canLenite(word: string): boolean {
  const first = lc(word[0] ?? '');
  if (!LENITABLE.includes(first)) return false;
  if (first === 's' && S_CLUSTER.test(word)) return false;
  return true;
}

export function canEclipse(word: string): boolean {
  const first = lc(word[0] ?? '');
  return first in ECLIPSIS || isVowel(first);
}

/** bád → bhád. Case-preserving (Bríd → Bhríd). Unchanged when nothing applies. */
export function lenite(word: string): string {
  return canLenite(word) ? word[0] + 'h' + word.slice(1) : word;
}

/** bád → mbád, athair → n-athair. Unchanged when nothing applies. */
export function eclipse(word: string): string {
  const first = word[0] ?? '';
  const mapped = ECLIPSIS[lc(first)];
  if (mapped) {
    // Keep the capital on the letter that is now second ("Bríd" → "mBríd").
    return isUpper(first) ? mapped[0] + mapped.slice(1).toUpperCase() + word.slice(1) : mapped + word.slice(1);
  }
  if (isVowel(first)) return isUpper(first) ? 'n' + word : 'n-' + word;
  return word;
}

/** Vowel-initial masculine after "an": t-uisce, tÉan when capitalised. */
const tPrefix = (word: string) => (isUpper(word[0]) ? 't' + word : 't-' + word);

/** s + vowel/l/n/r → ts. Clusters (sc sf sm sp st sv) are excluded. */
const sBecomesTs = (word: string) =>
  lc(word[0]) === 's' && !S_CLUSTER.test(word) && (isVowel(lc(word[1] ?? '')) || 'lnr'.includes(lc(word[1] ?? 'x')));

/** The noun as it stands right after "an" (nominative singular). */
export function afterArticle(word: string, gender: Gender): string {
  const first = lc(word[0] ?? '');
  if (gender === 'm') return isVowel(first) ? tPrefix(word) : word;
  // feminine
  if (first === 'd' || first === 't') return word; // never lenited after an
  if (sBecomesTs(word)) return 't' + word;
  return lenite(word); // already unchanged for l n r, vowels, s-clusters, h…
}

/* ------------------------------------------------------------------ *
 * Building the three forms
 * ------------------------------------------------------------------ */

export const FORM_SEPARATOR = ' · ';

export interface NounForms {
  base: string;
  gender: Gender | null;
  /** "bád · an bád · i mbád" — what is asked for and shown. */
  display: string;
  /** Every spelling that counts as right. `display` is NOT included; the
   *  caller keeps it as the canonical answer. */
  accepted: string[];
  /** What the rule line says for this noun, shown after answering. */
  rule: string;
  /** True when at least one mutation applies, so a triplet is worth showing. */
  mutates: boolean;
}

/** "i" before a consonant, "in" before a vowel (standard); no n- after it. */
function afterI(word: string): string {
  return isVowel(lc(word[0] ?? '')) ? 'in ' + word : 'i ' + eclipse(word);
}

const ALSO_ECLIPSED = 'also eclipsed by go, ár/bhur/a (their), seacht–deich, na (gen. pl.)';

export function nounForms(base: string, gender: Gender | null, guessed = false): NounForms {
  const [head, ...restWords] = base.split(/\s+/);
  const tail = restWords.length ? ' ' + restWords.join(' ') : '';
  const withTail = (w: string) => w + tail;

  const lenited = lenite(head);
  const eclipsed = eclipse(head);
  const eclipsable = canEclipse(head);
  const article = gender ? afterArticle(head, gender) : null;
  const articleChanges = article !== null && article !== head;

  const mutates = eclipsable || articleChanges;
  const parts = [base];
  if (article !== null) parts.push('an ' + withTail(article));
  if (eclipsable) parts.push(withTail(afterI(head)));

  const accepted = new Set<string>([base]);
  if (canLenite(head)) accepted.add(withTail(lenited));
  if (eclipsable) {
    accepted.add(withTail(eclipsed));
    if (isVowel(lc(head[0]))) accepted.add(withTail('i ' + eclipsed)); // pre-standard "i n-athair"
  }
  if (article !== null) accepted.add('an ' + withTail(article));
  if (eclipsable) accepted.add(withTail(afterI(head)));

  return {
    base,
    gender,
    display: parts.join(FORM_SEPARATOR),
    accepted: [...accepted],
    rule: ruleLine(head, gender, guessed, eclipsable),
    mutates,
  };
}

function ruleLine(head: string, gender: Gender | null, guessed: boolean, eclipsable: boolean): string {
  const first = lc(head[0] ?? '');
  const bits: string[] = [];

  if (gender === 'm') {
    bits.push(isVowel(first) ? 'masc. — an adds t-' : 'masc. — an: no change');
  } else if (gender === 'f') {
    if (first === 'd' || first === 't') bits.push('fem. — an: lenites, but never d or t');
    else if (sBecomesTs(head)) bits.push('fem. — an: s → ts');
    else if (canLenite(head)) bits.push(`fem. — an: lenition (${first} → ${first}h)`);
    else bits.push('fem. — an: no change');
  } else {
    bits.push('gender not known — add nm or nf to see the article form');
  }
  if (guessed) bits[0] += ' (guessed from the ending — check)';

  if (eclipsable) {
    const e = ECLIPSIS[first];
    bits.push(
      e
        ? `i: eclipsis (${first} → ${e}); ${ALSO_ECLIPSED}`
        : `in + vowel: no n- after in; n- after na (gen. pl.), ár, seacht…`,
    );
  } else {
    bits.push('not eclipsed');
  }
  return bits.join(' · ');
}

/* ------------------------------------------------------------------ *
 * Demutation: recovering the dictionary form
 * ------------------------------------------------------------------ */

export interface Demutated {
  base: string;
  /** What was undone, for the triage note. null when the word was already base. */
  was: 'lenition' | 'eclipsis' | 't-prefix' | 'h-prefix' | 'ts' | null;
  /** A gender the mutation itself gives away. */
  genderHint: Gender | null;
  genderSource: GenderSource | null;
}

/**
 * Leading words that carry a mutation and are not part of the noun:
 *   article an/na, i/in, and the preposition + article contractions.
 * Only a single trailing word (or a head word + tail) after them is accepted.
 */
const PROCLITICS = new Set([
  'an', 'na', 'i', 'in', 'sa', 'san', 'sna', 'den', 'don', 'faoin', 'ón', 'tríd',
  'ar', 'ag', 'as', 'chuig', 'leis', 'roimh', 'thar', 'go', 'ár', 'bhur', 'seacht', 'ocht', 'naoi', 'deich',
]);

/** Dictionary words that genuinely begin with an h + vowel (never a prefix). */
const NATIVE_H_WORDS = new Set([
  'hata', 'hocaí', 'héileacaptar', 'hamstar', 'hiéana', 'haca', 'hipitéis', 'hidrigin',
]);
/** Words that genuinely begin with a lenited-looking pair. */
const NATIVE_LENITED_LOOKING = new Set(['shampú', 'shalóin', 'chiaróscuro']);

const LENITED_PAIR = /^([bcdfgmpst])h(.+)$/i;
const ECLIPSED_PAIR = /^(mb|gc|nd|ng|bp|dt|bhf)(.+)$/i;
const UNDO_ECLIPSIS: Readonly<Record<string, string>> = { mb: 'b', gc: 'c', nd: 'd', ng: 'g', bp: 'p', dt: 't', bhf: 'f' };

/**
 * Strips leading proclitics ("an t-uisce", "i mbád", "ar an mbord") and returns
 * what is left plus what the article tells us about gender.
 */
function stripProclitics(term: string): { rest: string; sawAn: boolean } {
  const words = term.trim().split(/\s+/);
  let i = 0;
  let sawAn = false;
  while (i < words.length - 1 && PROCLITICS.has(lc(words[i]))) {
    if (lc(words[i]) === 'an') sawAn = true;
    i += 1;
  }
  return { rest: words.slice(i).join(' '), sawAn };
}

export function demutate(term: string): Demutated {
  const { rest, sawAn } = stripProclitics(term);
  const [head, ...tailWords] = rest.split(/\s+/);
  const tail = tailWords.length ? ' ' + tailWords.join(' ') : '';
  const done = (base: string, was: Demutated['was'], hint: Gender | null = null): Demutated => ({
    base: base + tail,
    was,
    genderHint: hint,
    genderSource: hint ? 'article' : null,
  });
  const keep = (): Demutated => done(head, null);

  if (!head) return { base: rest, was: null, genderHint: null, genderSource: null };
  const lower = lc(head);

  // t-prefix: "t-uisce", "tUisce". A bare "tuisce" is just a word.
  const t = head.match(/^t-([aeiouáéíóú].*)$/i) ?? head.match(/^t([AEIOUÁÉÍÓÚ].*)$/);
  if (t) return done(t[1], 't-prefix', sawAn ? 'm' : null);

  // ts + vowel/l/n/r: "tsúil", "tslat" (a fem. nominative after an).
  const ts = head.match(/^ts([aeiouáéíóúlnr].*)$/i);
  if (ts) return done('s' + ts[1], 'ts', 'f');

  // n- eclipsis on a vowel: "n-athair", "nAthair". Bare "nathair" is a snake.
  const n = head.match(/^n-([aeiouáéíóú].*)$/i) ?? head.match(/^n([AEIOUÁÉÍÓÚ].*)$/);
  if (n) return done(n[1], 'eclipsis');

  // h-prefix on a vowel: "h-athair", "hÉirinn", "habhann". Native h-words excepted.
  const h = head.match(/^h-([aeiouáéíóú].*)$/i) ?? head.match(/^h([aeiouáéíóú].*)$/i);
  if (h && !NATIVE_H_WORDS.has(lower)) return done(h[1], 'h-prefix');

  const e = head.match(ECLIPSED_PAIR);
  if (e) return done(UNDO_ECLIPSIS[lc(e[1])] + e[2], 'eclipsis');

  const l = head.match(LENITED_PAIR);
  if (l && !NATIVE_LENITED_LOOKING.has(lower)) {
    // After an, a lenited consonant (not d/t) marks a feminine nominative.
    const hint: Gender | null = sawAn && !'dt'.includes(lc(l[1])) ? 'f' : null;
    return done(l[1] + l[2], 'lenition', hint);
  }
  return keep();
}

/* ------------------------------------------------------------------ *
 * Gender
 * ------------------------------------------------------------------ */

/**
 * Gender and noun-ness marked in the import. Dictionary-style tags only:
 * nm / nf (optionally with a declension digit: nf2), "noun, masculine",
 * (m) (f) [m] [f], masc. / fem., firinscneach / baininscneach.
 */
const MARKERS: { re: RegExp; gender: Gender | null }[] = [
  // Not "bain." / "fir." — those are ordinary Irish words (to take; men).
  { re: /\b(?:ainm(?:fhocal)?\.?\s*)?baininscneach\b/i, gender: 'f' },
  { re: /\b(?:ainm(?:fhocal)?\.?\s*)?firinscneach\b/i, gender: 'm' },
  { re: /\bnf\s?[1-5]?\b/i, gender: 'f' },
  { re: /\bnm\s?[1-5]?\b/i, gender: 'm' },
  { re: /\bn\.\s?f\.?/i, gender: 'f' },
  { re: /\bn\.\s?m\.?/i, gender: 'm' },
  { re: /\b(?:noun,?\s*)?fem(?:inine)?\.?(?=\W|$)/i, gender: 'f' },
  { re: /\b(?:noun,?\s*)?masc(?:uline)?\.?(?=\W|$)/i, gender: 'm' },
  { re: /[([]\s*f\s*[)\]]/i, gender: 'f' },
  { re: /[([]\s*m\s*[)\]]/i, gender: 'm' },
];
const NOUN_ONLY = /(?:\(|\[|\b)\s*(?:noun|ainmfhocal)\s*(?:\)|\]|\b)/i;

export interface Marked {
  text: string;
  gender: Gender | null;
  noun: boolean;
}

/** Finds and removes a gender/noun marker from one cell of text. */
export function takeMarker(text: string): Marked {
  for (const { re, gender } of MARKERS) {
    const m = text.match(re);
    if (m) {
      const cleaned = text
        .replace(re, ' ')
        .replace(/[([]\s*[)\]]/g, '')
        .replace(/\s*[,;]\s*(?=$|[)\]])/g, '')
        .replace(/\s+/g, ' ')
        .replace(/\s+([,.;])/g, '$1')
        .trim();
      return { text: cleaned, gender, noun: true };
    }
  }
  const noun = NOUN_ONLY.test(text);
  return { text: noun ? text.replace(NOUN_ONLY, ' ').replace(/\s+/g, ' ').trim() : text, gender: null, noun };
}

/**
 * Endings whose gender is reliable enough to guess from. Deliberately short:
 * "broad consonant = masculine, slender = feminine" has too many exceptions to
 * teach from, so anything not on this list is left unknown rather than guessed.
 */
const FEMININE_ENDINGS = /(?:acht|íocht|lann|óg|eog|áil|úil|int|ís|ailt)$/i;
const MASCULINE_ENDINGS = /(?:ín|án|óir|eoir|úir|aire|ire|adh|ach)$/i;

export function guessGender(base: string): Gender | null {
  const head = base.split(/\s+/)[0];
  if (FEMININE_ENDINGS.test(head)) return 'f';
  if (MASCULINE_ENDINGS.test(head)) return 'm';
  return null;
}

/* ------------------------------------------------------------------ *
 * The entry point used by import
 * ------------------------------------------------------------------ */

export interface NounEntry {
  /** The canonical answer: the triplet, or the plain base when nothing mutates. */
  term: string;
  base: string;
  gloss: string;
  aliases: string[];
  /** Rule line for the note, or null when there is nothing to teach. */
  note: string | null;
  gender: Gender | null;
  /** What was undone on the way in, if the word arrived mutated. */
  demutated: Demutated['was'];
}

/**
 * Turns one imported Irish row into a noun entry — or null when it should be
 * left exactly as it came.
 *
 * `all` treats rows with no marker as nouns too (an import-wide switch); the
 * default only acts on rows that say they are nouns, because a verb or an
 * adverb run through this would be given article forms it does not have.
 */
export function expandIrishNoun(
  row: { term: string; gloss: string; note?: string | null },
  options: { all?: boolean } = {},
): NounEntry | null {
  const fromTerm = takeMarker(row.term);
  const fromGloss = takeMarker(row.gloss);
  const fromNote = row.note ? takeMarker(row.note) : { text: '', gender: null, noun: false };

  const markedGender = fromTerm.gender ?? fromGloss.gender ?? fromNote.gender;
  const marked = fromTerm.noun || fromGloss.noun || fromNote.noun;
  if (!marked && !options.all) return null;

  const un = demutate(fromTerm.text);
  if (!un.base) return null;

  let gender: Gender | null = markedGender;
  let guessed = false;
  if (!gender) gender = un.genderHint;
  if (!gender) {
    gender = guessGender(un.base);
    guessed = gender !== null;
  }

  const forms = nounForms(un.base, gender, guessed);
  const aliases = forms.accepted.filter((a) => a !== forms.display);
  // The term as it arrived is accepted too, whatever shape it was in.
  if (fromTerm.text !== un.base && !aliases.includes(fromTerm.text)) aliases.push(fromTerm.text);

  const term = forms.mutates ? forms.display : un.base;
  return {
    term,
    base: un.base,
    gloss: fromGloss.text || row.gloss,
    aliases: aliases.filter((a) => a !== term),
    note: forms.mutates ? forms.rule : null,
    gender,
    demutated: un.was,
  };
}

/**
 * The dedup key must not care how the word was dressed: "bád · an bád · i mbád"
 * and "bád" are one fact. Takes the first segment of a triplet.
 */
export function baseOfTerm(term: string): string {
  const i = term.indexOf(FORM_SEPARATOR);
  return i < 0 ? term : term.slice(0, i);
}
