import { demutate } from '../grade/irishMutation.ts';
import { foldKey } from './fold.ts';
import { lookup, lookupForm, type LexEntry } from './lexicon.ts';

/**
 * Verbs, both sides of the card.
 *
 * The English cue becomes "to swim" however it arrived ("swims", "swimming",
 * "swam"). The answer becomes the target language's citation form: the
 * infinitive for French, Spanish, Italian, Portuguese and German; the
 * imperative singular for Irish, which is how Irish verbs are cited (it has no
 * infinitive — the verbal noun does that job).
 */

/* ------------------------- English side -------------------------- */

const IRREGULAR: Record<string, string> = Object.fromEntries(
  (
    'am:be is:be are:be was:be were:be been:be being:be has:have had:have having:have does:do did:do done:do doing:do ' +
    'goes:go went:go gone:go going:go ate:eat eaten:eat eats:eat began:begin begun:begin bit:bite bitten:bite ' +
    'blew:blow blown:blow broke:break broken:break brought:bring built:build bought:buy caught:catch chose:choose chosen:choose ' +
    'came:come cut:cut dealt:deal drew:draw drawn:draw drank:drink drunk:drink drove:drive driven:drive fell:fall fallen:fall ' +
    'felt:feel fought:fight found:find flew:fly flown:fly forgot:forget forgotten:forget forgave:forgive gave:give given:give ' +
    'grew:grow grown:grow hung:hang heard:hear hid:hide hidden:hide held:hold hurt:hurt kept:keep knew:know known:know ' +
    'laid:lay led:lead left:leave lent:lend lay:lie lit:light lost:lose made:make meant:mean met:meet paid:pay put:put ' +
    'read:read rode:ride ridden:ride rang:ring rung:ring rose:rise risen:rise ran:run said:say saw:see seen:see sold:sell ' +
    'sent:send set:set shook:shake shone:shine shot:shoot showed:show shown:show shut:shut sang:sing sung:sing sank:sink ' +
    'sat:sit slept:sleep spoke:speak spoken:speak spent:spend stood:stand stole:steal stolen:steal swam:swim swum:swim ' +
    'took:take taken:take taught:teach tore:tear torn:tear told:tell thought:think threw:throw thrown:throw understood:understand ' +
    'woke:wake woken:wake wore:wear worn:wear won:win wrote:write written:write'
  )
    .split(' ')
    .map((p) => p.split(':') as [string, string]),
);

export interface EnglishVerb {
  /** "to swim". */
  infinitive: string;
  /** False when the spelling rule had to guess (e-restoration on a longer stem). */
  confident: boolean;
}

function stripInflection(word: string): { base: string; confident: boolean } {
  const w = word.toLowerCase();
  if (IRREGULAR[w]) return { base: IRREGULAR[w], confident: true };

  // third person: studies, passes, goes, swims
  if (/[^aeiou]ies$/.test(w)) return { base: w.length <= 4 ? w.slice(0, -1) : `${w.slice(0, -3)}y`, confident: true };
  if (/(ss|sh|ch|x|z|o)es$/.test(w)) return { base: w.slice(0, -2), confident: true };
  if (/[^s]s$/.test(w) && !/(ous|ius|ss)$/.test(w) && !/ing$|ed$/.test(w)) return { base: w.slice(0, -1), confident: true };

  const suffix = w.endsWith('ing') ? 'ing' : w.endsWith('ed') ? 'ed' : null;
  if (!suffix || w.length <= suffix.length + 2) return { base: w, confident: true };
  let stem = w.slice(0, -suffix.length);

  if (suffix === 'ed' && stem.endsWith('i') && stem.length > 2) return { base: `${stem.slice(0, -1)}y`, confident: true }; // tried
  // swimming, stopped: a doubled final consonant (not ll/ss/zz/ff) was added by -ing/-ed
  if (/([bdgklmnprstvz])\1$/.test(stem) && !/(ll|ss|zz|ff)$/.test(stem)) return { base: stem.slice(0, -1), confident: true };
  // arriving, freezing: English words do not end in v or z
  if (/[vz]$/.test(stem)) return { base: `${stem}e`, confident: true };
  // making, liked: consonant + ONE vowel + consonant means the stem lost an e —
  // unless it is a longer word with a weak last syllable (visiting, opened).
  if (/[^aeiou][aeiou][bcdgklmnprstv]$/.test(stem) && !/[wxy]$/.test(stem)) {
    const syllables = (stem.match(/[aeiouy]+/g) ?? []).length;
    if (syllables === 1) return { base: `${stem}e`, confident: true };
    // visit, travel, open, offer: an unstressed last syllable takes no e
    return { base: stem, confident: /(?:er|el|en|it|et|on|or|ar|ed|op|ap|ip)$/.test(stem) };
  }
  // separated, created: -ate keeps its e (but not repeat/treat, whose vowel pair is part of the stem)
  if (/[^aeiou]at$/.test(stem) && (stem.match(/[aeiouy]+/g) ?? []).length >= 2) return { base: `${stem}e`, confident: true };
  // changing, charged: soft c/g keeps its e
  if (/(nc|rg|ng|dg|rc)$/.test(stem) && /ing$|ed$/.test(w)) {
    stem = /(nc|rg|dg|rc)$/.test(stem) ? `${stem}e` : stem;
    return { base: stem, confident: false };
  }
  return { base: stem, confident: true };
}

const NOT_A_VERB_PIECE = /^(?:but|also|and|or|etc|especially|usually|esp\.|i\.e\.|e\.g\.|\()/i;

function infinitivePiece(piece: string): { text: string; confident: boolean } {
  let trimmed = piece.trim();
  if (!trimmed || /^to\s+\S/i.test(trimmed) || NOT_A_VERB_PIECE.test(trimmed)) return { text: trimmed, confident: true };
  // "I would swim", "will swim", "used to swim": the tense words are not the verb.
  trimmed = trimmed
    .replace(/^(?:i|you|he|she|it|we|they)\s+(?=\S)/i, '')
    .replace(/^(?:will|would|shall|should|can|could|did|does|do|used to)\s+(?=\S)/i, '')
    .replace(/^(?:am|is|are|was|were|been)\s+(?=\S+ing\b)/i, '');
  const [first, ...rest] = trimmed.split(/\s+/);
  const { base, confident } = stripInflection(first.replace(/[.,]$/, ''));
  return { text: ['to', base, ...rest].join(' '), confident };
}

/**
 * "swims" / "swimming" / "to swim" → "to swim". Phrases keep their tail
 * ("swims in the sea" → "to swim in the sea") and every listed meaning gets its
 * own "to" ("sow; intersperse, scatter" → "to sow; to intersperse, to scatter").
 */
export function englishInfinitive(gloss: string): EnglishVerb {
  const meanings = gloss.split(/\s*;\s*/).filter(Boolean);
  let allConfident = true;
  const out = meanings.map((m) =>
    m
      .split(/\s*,\s*/)
      .map((piece) => {
        const r = infinitivePiece(piece);
        if (!r.confident) allConfident = false;
        return r.text;
      })
      .filter(Boolean)
      .join(', '),
  );
  return { infinitive: meanings.length ? out.join('; ') : gloss, confident: allConfident };
}

/**
 * Is this English plausibly a conjugated verb rather than a noun? "he moved",
 * "it slows down", "rushed", "falling" yes; "falls", "thing" no — a bare -s is
 * as likely to be a plural, and a plural noun must not be read as a verb form.
 */
export function looksConjugated(gloss: string): boolean {
  const first = gloss.trim().split(/[\s;,]+/)[0]?.toLowerCase().replace(/[^a-z']/g, '') ?? '';
  if (/^(?:i|you|he|she|it|we|they|one)\s/i.test(gloss.trim()) || /^to\s/i.test(gloss.trim())) return true;
  if (IRREGULAR[first] && IRREGULAR[first] !== first && !first.endsWith('s')) return true;
  return /(?:ing|ed)$/.test(first) && first.length > 4;
}

export function startsAsInfinitive(gloss: string): boolean {
  return /^to\s+\S/i.test(gloss.trim());
}

/* ------------------------- Target side --------------------------- */

export interface TargetVerb {
  lemma: string;
  entry: LexEntry;
  /** The word as given was an inflected form, not the citation form. */
  changed: boolean;
  /** More than one verb claimed this form and the meaning had to choose. */
  ambiguous: boolean;
}

function tokens(text: string): Set<string> {
  return new Set(
    foldKey(text)
      .split(/[^a-z]+/)
      .filter((t) => t.length > 2 && !['the', 'and', 'something', 'someone'].includes(t)),
  );
}

/** How well an entry's English glosses overlap the row's meaning. */
export function glossOverlap(entry: LexEntry, gloss: string): number {
  const want = tokens(gloss);
  let best = 0;
  for (const g of entry.glosses) {
    const have = tokens(g);
    if (have.size === 0) continue;
    let hits = 0;
    for (const t of have) if (want.has(t)) hits += 1;
    best = Math.max(best, hits / Math.min(have.size, want.size || 1));
  }
  return best;
}

/** "se laver" but "s'agir": the pronoun elides before a vowel or mute h. */
function reflexiveLemma(prefix: string, lemma: string, reflexive: boolean): string {
  if (!reflexive) return lemma;
  return /^h?[aeiouàâäéèêëîïôöûùüœ]/i.test(foldKey(lemma)) && /^se /.test(prefix) ? `s'${lemma}` : prefix + lemma;
}

/**
 * Finds the citation form of a (possibly conjugated) target-language verb.
 * Reflexive "se laver" keeps its pronoun. Irish tries the mutated-back form too
 * (shnámh → snámh).
 */
export function targetVerb(lang: string, rawTerm: string, gloss: string): TargetVerb | null {
  let term = rawTerm.trim();
  let prefix = '';
  let pendingElision = false;
  const reflexive = term.match(/^(se|s['’])\s*(.+)$/i);
  if (reflexive && lang.startsWith('fr')) {
    prefix = /^s['’]/i.test(reflexive[1]) ? 'se ' : `${reflexive[1].toLowerCase()} `;
    pendingElision = true;
    term = reflexive[2];
  }
  if (/\s/.test(term)) return null;

  const candidates = [term];
  if (lang.startsWith('ga')) {
    const base = demutate(term).base;
    if (base && base !== term) candidates.push(base);
    // Past tense before a vowel or fh-: d'ól, d'fhan.
    const dropped = term.match(/^d(?:h)?['’](.+)$/i);
    if (dropped) candidates.push(dropped[1], demutate(dropped[1]).base || dropped[1]);
  }

  // Spanish/Portuguese/Italian pronominal verbs (romperse, lavarse) are cited with their -se.
  if (/^(es|pt|it)/.test(lang) && /(?:ar|er|ir|ír|ear|arre|erre|irre)se$/i.test(term) && lookup(lang, term.slice(0, -2), 'v').length > 0) {
    const entry = lookup(lang, term.slice(0, -2), 'v')[0];
    return { lemma: term, entry, changed: false, ambiguous: false };
  }
  for (const candidate of candidates) {
    const asLemma = lookup(lang, candidate, 'v');
    if (asLemma.length > 0) {
      const entry = [...asLemma].sort((a, b) => glossOverlap(b, gloss) - glossOverlap(a, gloss))[0];
      return { lemma: reflexiveLemma(prefix, entry.lemma, pendingElision), entry, changed: entry.lemma !== rawTerm.trim(), ambiguous: asLemma.length > 1 };
    }
  }
  for (const candidate of candidates) {
    const viaForm = lookupForm(lang, candidate);
    if (viaForm.length === 0) continue;
    const ranked = [...viaForm].sort((a, b) => glossOverlap(b, gloss) - glossOverlap(a, gloss));
    const ambiguous = viaForm.length > 1 && glossOverlap(ranked[0], gloss) === glossOverlap(ranked[1], gloss);
    return { lemma: reflexiveLemma(prefix, ranked[0].lemma, pendingElision), entry: ranked[0], changed: true, ambiguous };
  }
  return null;
}

/** "to swim" from the dictionary's own gloss for that sense, when it has one. */
export function dictionaryInfinitive(entry: LexEntry, gloss: string): string | null {
  const want = tokens(gloss);
  for (const g of entry.glosses) {
    if (!startsAsInfinitive(g)) continue;
    const have = tokens(g);
    for (const t of have) if (want.has(t)) return g.replace(/\s*\(.*?\)\s*/g, ' ').replace(/\s+/g, ' ').trim();
  }
  return null;
}
