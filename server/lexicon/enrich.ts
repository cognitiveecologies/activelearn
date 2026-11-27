import { FORM_SEPARATOR, demutate, takeMarker } from '../grade/irishMutation.ts';
import type { CandidateInput } from '../store.ts';
import { GRAMMAR_MAX_ROWS, askClaude, type AskWord, type GrammarAnswer } from './ai.ts';
import { ARTICLE_LANGS, articleLang, stripArticle, withArticle, type ArticleLang } from './articles.ts';
import { identifyIrishForm } from './irishForms.ts';
import { foldKey } from './fold.ts';
import { endingGuess } from './gender.ts';
import { hasLexicon, lookup, type LexEntry, type LexGender } from './lexicon.ts';
import { dictionaryInfinitive, englishInfinitive, glossOverlap, looksConjugated, startsAsInfinitive, targetVerb } from './verbs.ts';

/**
 * The grammar pass over a vocabulary import.
 *
 *   noun  →  the definite article, with the gender decided and double-checked
 *   verb  →  the infinitive on both sides of the card ("swims" → "to swim" /
 *            "nager"); Irish uses the imperative singular
 *
 * Runs between parsing and `store.ingest`, on CSV imports and on rows sent
 * in over the API. Decisions come from, in order: what the row itself says (a tag,
 * an article already there, "to …"), the offline dictionary, Claude (one batched
 * call for what is left), and last of all an ending rule that is always flagged.
 * Anything not settled is left exactly as it came and marked for a look in
 * triage — never silently guessed.
 *
 * Irish nouns are finished in `store.ingest` (`expandIrishNoun`) because their
 * forms are mutations, not articles; this pass only supplies the gender.
 */

export type GrammarMode = 'auto' | 'marked' | 'off';

export interface GrammarOptions {
  /** auto: dictionary decides unmarked rows. marked: only rows that say what they are. */
  mode?: GrammarMode;
  /** Let Claude settle what the dictionary cannot. Default true. */
  claude?: boolean;
  /** Most words sent to Claude in one pass. Default 300; the retrofit raises it. */
  maxAsk?: number;
}

export interface GrammarSummary {
  nouns: number;
  verbs: number;
  /** Extra cards made for a conjugated form that was imported (Irish). */
  forms: number;
  /** Rows given a low confidence so triage shows them for a check. */
  flagged: number;
  askedClaude: number;
}

/** Below this a row is shown in triage with its confidence; the retrofit leaves such a card untouched. */
const FLAG = 0.55;

/* ------------------------------ tags ------------------------------ */

interface Tags {
  other: boolean;
  verb: boolean;
  noun: boolean;
  gender: LexGender | null;
}

const NOUN_TAGS: { re: RegExp; gender: LexGender | null }[] = [
  { re: /(?:^|[\s(\[,])nm\.?(?=$|[\s)\],;])/i, gender: 'm' },
  { re: /(?:^|[\s(\[,])nf\.?(?=$|[\s)\],;])/i, gender: 'f' },
  { re: /(?:^|[\s(\[,])nn\.?(?=$|[\s)\],;])/i, gender: 'n' },
  { re: /(?:^|[\s(\[,])nmf\.?(?=$|[\s)\],;])/i, gender: null },
  { re: /[(\[]\s*m\s*[)\]]/i, gender: 'm' },
  { re: /[(\[]\s*f\s*[)\]]/i, gender: 'f' },
  { re: /[(\[]\s*n\s*[)\]]/i, gender: 'n' },
  { re: /\bmasc(?:uline)?\.?(?=$|[\s)\],;])/i, gender: 'm' },
  { re: /\bfem(?:inine)?\.?(?=$|[\s)\],;])/i, gender: 'f' },
  { re: /\bneut(?:er)?\.?(?=$|[\s)\],;])/i, gender: 'n' },
  { re: /^\s*noun(?:\s+(?=\S)|\s*$)|[(\[]\s*noun\s*[)\]]/i, gender: null },
  // LingQ-style part-of-speech prefixes: "n. attempt", "m. hall".
  { re: /(?:^|\s)m\.(?=\s|$)/i, gender: 'm' },
  { re: /(?:^|\s)f\.(?=\s|$)/i, gender: 'f' },
  { re: /(?:^|\s)n\.(?=\s|$)/i, gender: null },
];
/** Not a noun or a verb: leave the row exactly as it came. ("adj/pp. given", "adv. hardly") */
const OTHER_TAG = /^\s*(?:adj|adv|conj|prep|pron|interj|det|pp|part|art|num)(?:\/\w+)*\.(?=\s|$)/i;
const VERB_TAG = /[(\[]\s*v(?:erb|b|t|i|tr|r|pr)?\.?\s*[)\]]|(?:^|[\s,;])(?:vb|vt|vi|vtr|vr)\.?(?=$|[\s)\],;])|^\s*verb\s+(?=\S)|(?:^|\s)v\.(?=\s|$)/i;

function strip(text: string, re: RegExp): string {
  return text
    .replace(re, ' ')
    .replace(/[([]\s*[)\]]/g, '')
    .replace(/\s*[,;]\s*(?=$|[)\]])/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Reads and (outside Irish, where `takeMarker` still needs them) removes the row's own tags. */
function readTags(row: CandidateInput, irish: boolean): { tags: Tags; term: string; gloss: string; note: string | null } {
  let { term, gloss } = row;
  let note = row.note ?? null;
  const tags: Tags = { other: false, verb: false, noun: false, gender: null };

  for (const field of ['term', 'gloss', 'note'] as const) {
    let text = field === 'term' ? term : field === 'gloss' ? gloss : (note ?? '');
    if (!text) continue;
    if (field === 'gloss' && OTHER_TAG.test(text)) tags.other = true;
    if (VERB_TAG.test(text)) {
      tags.verb = true;
      text = strip(text, VERB_TAG);
    }
    if (irish) {
      // Leave noun tags in place for expandIrishNoun; just read them.
      const m = takeMarker(text);
      if (m.noun) {
        tags.noun = true;
        tags.gender = tags.gender ?? m.gender;
      }
    } else {
      // Every tag present is read and removed ("(m) n. spiral" carries two).
      for (const { re, gender } of NOUN_TAGS) {
        if (re.test(text)) {
          tags.noun = true;
          tags.gender = tags.gender ?? gender;
          text = strip(text, re);
        }
      }
    }
    if (field === 'term') term = text;
    else if (field === 'gloss') gloss = text;
    else note = text || null;
  }
  return { tags, term, gloss, note };
}

/* ------------------------------ plan ------------------------------ */

type Plan =
  | { kind: 'none' }
  | { kind: 'done'; candidate: CandidateInput; noun?: boolean; verb?: boolean; extra?: CandidateInput[] }
  | { kind: 'ask'; word: AskWord; finish: (answer: GrammarAnswer | null) => Plan & { kind: 'none' | 'done' } };

const SINGLE_TOKEN = /^[\p{L}][\p{L}'’-]*$/u;

function join(...parts: (string | null | undefined)[]): string | null {
  const text = parts.filter(Boolean).join(' — ');
  return text || null;
}

function flagged(c: CandidateInput, confidence: number, why: string): CandidateInput {
  return { ...c, aiConfidence: confidence, aiRationale: join(c.aiRationale, why) };
}

function distinct<T>(items: T[]): T[] {
  return [...new Set(items)];
}

interface GenderVerdict {
  gender: LexGender | null;
  confidence: number | null; // null = clean dictionary hit, nothing to flag
  why: string | null;
  aspirated: boolean;
}

/** Dictionary, then the row's own hint, then Claude, then an ending rule. Cross-checked at every step. */
function decideGender(
  lang: ArticleLang | 'ga',
  bare: string,
  gloss: string,
  hint: LexGender | null,
  ai: GrammarAnswer | null,
): GenderVerdict {
  const entries = lookup(lang, bare, 'n');
  const guess = lang === 'ga' ? null : endingGuess(lang, bare);
  const aspirated = entries.some((e) => e.flags.has('h')) || ai?.aspirated_h === true;
  const weakHint = lang === 'es' && hint === 'm' ? spanishMayHideF(bare) : false;

  if (entries.length > 0) {
    let pool: LexEntry[] = entries;
    if (distinct(entries.flatMap((e) => e.genders)).length > 1) {
      const ranked = [...entries].sort((a, b) => glossOverlap(b, gloss) - glossOverlap(a, gloss));
      if (glossOverlap(ranked[0], gloss) - glossOverlap(ranked[ranked.length - 1], gloss) >= 0.34) pool = [ranked[0]];
    }
    const genders = distinct(pool.flatMap((e) => e.genders));
    if (genders.length === 1) {
      const gender = genders[0];
      if (hint && hint !== gender && !weakHint) {
        return { gender, confidence: 0.5, why: `You wrote ${name(hint)}; the dictionary says ${name(gender)}`, aspirated };
      }
      return { gender, confidence: null, why: null, aspirated };
    }
    if (hint && genders.includes(hint)) {
      return { gender: hint, confidence: 0.85, why: `Both genders exist (${describe(entries)}); kept the one you wrote`, aspirated };
    }
    return { gender: null, confidence: 0.3, why: `Both genders exist — ${describe(entries)}. Pick one`, aspirated };
  }

  // Not in the dictionary.
  if (hint && !weakHint) {
    const clash = guess && guess.gender !== hint ? `; the ending ${guess.rule} usually means ${name(guess.gender)}` : '';
    return { gender: hint, confidence: clash ? 0.6 : 0.8, why: `Gender from your row; word not in the dictionary${clash}`, aspirated };
  }
  if (ai && ai.gender && ai.confidence >= 0.6) {
    const clash = guess && guess.gender !== ai.gender ? `; unusual for the ending ${guess.rule}` : '';
    return {
      gender: ai.gender,
      confidence: Math.min(ai.confidence, clash ? 0.7 : 0.85),
      why: `Claude: ${name(ai.gender)}${ai.reason ? ` (${ai.reason})` : ''}${clash}`,
      aspirated,
    };
  }
  if (guess) {
    return { gender: guess.gender, confidence: 0.4, why: `Guessed from the ending ${guess.rule} — check`, aspirated };
  }
  return { gender: null, confidence: 0.3, why: 'Gender unknown — not in the dictionary', aspirated };
}

function spanishMayHideF(bare: string): boolean {
  return /^h?[aá]/i.test(bare);
}

function name(g: LexGender): string {
  return g === 'm' ? 'masculine' : g === 'f' ? 'feminine' : 'neuter';
}

function describe(entries: LexEntry[]): string {
  return entries
    .map((e) => `${e.genders.map((g) => g.toUpperCase()).join('/')}: ${e.glosses[0] ?? e.lemma}`)
    .slice(0, 3)
    .join(' · ');
}

/** A finished noun row. Irish rows are handed on with the gender attached as a tag. */
function nounPlan(
  lang: ArticleLang | 'ga',
  row: CandidateInput,
  parts: { term: string; gloss: string; note: string | null },
  hint: LexGender | null,
  ai: GrammarAnswer | null,
): Plan & { kind: 'none' | 'done' } {
  const stripped = lang === 'ga' ? null : stripArticle(lang, parts.term);
  const bare = ai?.lemma && ai.pos === 'noun' ? ai.lemma : (stripped?.bare ?? (lang === 'ga' ? takeMarker(parts.term).text : parts.term));
  const lookupBare = lang === 'ga' ? demutate(bare).base || bare : bare;
  const verdict = decideGender(lang, lookupBare, parts.gloss, hint ?? stripped?.hint ?? null, ai);
  const base: CandidateInput = { ...row, gloss: parts.gloss, note: parts.note };

  if (lang === 'ga') {
    // expandIrishNoun builds the triplet; it reads gender from a tag in the term.
    if (!verdict.gender || verdict.gender === 'n') return { kind: 'none' };
    const tagged = `${bare} ${verdict.gender === 'f' ? 'nf' : 'nm'}`;
    const c: CandidateInput = { ...base, term: tagged };
    return { kind: 'done', noun: true, candidate: verdict.confidence !== null ? flagged(c, verdict.confidence, verdict.why ?? '') : c };
  }

  if (!verdict.gender) {
    // Never invent an article. Keep the word as written and say why.
    return { kind: 'done', candidate: flagged({ ...base, term: bare }, verdict.confidence ?? 0.3, verdict.why ?? 'Gender unresolved') };
  }
  const articled = withArticle(lang, bare, verdict.gender, { aspirated: verdict.aspirated });
  // Keep the learner's apostrophe (l’aventure stays curly).
  if (/’/.test(parts.term)) articled.text = articled.text.replace(/'/g, '’');
  const candidate: CandidateInput = { ...base, term: articled.text, note: join(parts.note, articled.note) };
  return {
    kind: 'done',
    noun: true,
    candidate: verdict.confidence !== null ? flagged(candidate, verdict.confidence, verdict.why ?? '') : candidate,
  };
}

/**
 * An Irish verb is four things to know: the imperative (its dictionary form,
 * standing in for the infinitive), the verbal noun (`ag` + it is the
 * progressive: ag snámh), the verbal adjective (snámhta), and the present tense in the third person singular
 * (snámhann) so you can see what conjugating it looks like. Same shape as the
 * noun triplet; every part alone is also accepted. A part the dictionary lacks
 * is simply left out rather than invented.
 */
function irishVerbTriplet(imperative: string, entry: LexEntry | null, note: string | null): Partial<CandidateInput> {
  const vn = entry?.verbalNouns[0];
  const va = entry?.verbalAdjs[0];
  const present = entry?.present3sg;
  const parts = [imperative, vn ? `ag ${vn}` : null, va ?? null, present ? `${present} sé` : null].filter((p): p is string => !!p);
  const aliases = [...parts, ...(present ? [present, `${present} sí`] : []), ...(entry?.verbalNouns.slice(1).map((n) => `ag ${n}`) ?? []), ...(entry?.verbalNouns ?? []), ...(entry?.verbalAdjs ?? [])];
  const labels = ['imperative (the dictionary form)', vn ? 'verbal noun (progressive with ag)' : null, va ? 'verbal adjective' : null, present ? `present, 3rd person singular (${present} sé/sí)` : null].filter(Boolean);
  return {
    term: parts.join(FORM_SEPARATOR),
    aliases: [...new Set(aliases)].filter((a) => a !== parts.join(FORM_SEPARATOR)),
    note: join(note, `${labels.join(' · ')}${vn || va ? '' : ' — verbal noun not in the dictionary, add it'}`),
  };
}

function verbPlan(
  lang: string,
  row: CandidateInput,
  parts: { term: string; gloss: string; note: string | null },
  ai: GrammarAnswer | null,
): Plan & { kind: 'none' | 'done' } {
  const aiVerb = ai?.pos === 'verb' && ai.confidence >= 0.6 ? ai : null;
  const found = targetVerb(lang, parts.term, parts.gloss) ?? (aiVerb ? targetVerb(lang, aiVerb.lemma, parts.gloss) : null);
  const english = englishInfinitive(aiVerb?.infinitive_gloss ?? parts.gloss);
  const fromDictionary = found ? dictionaryInfinitive(found.entry, parts.gloss) : null;

  const term = found?.lemma ?? aiVerb?.lemma ?? parts.term;
  // The learner's own English first ("he pulled out" → "to pull out"); the dictionary's sense only when that can't be parsed.
  const gloss = startsAsInfinitive(parts.gloss) ? parts.gloss : english.confident ? english.infinitive : (fromDictionary ?? english.infinitive);
  const irish = lang.startsWith('ga');
  const candidate: CandidateInput = { ...row, term, gloss, note: parts.note, partOfSpeech: 'verb' };
  if (irish) Object.assign(candidate, irishVerbTriplet(term, found?.entry ?? null, parts.note));

  const reasons: string[] = [];
  let confidence: number | null = null;
  if (!found && !aiVerb) {
    reasons.push('Verb not in the dictionary — check the answer is the infinitive');
    confidence = 0.5;
  } else if (!found && aiVerb) {
    reasons.push(`Claude: ${aiVerb.lemma}${aiVerb.reason ? ` (${aiVerb.reason})` : ''}`);
    confidence = Math.min(aiVerb.confidence, 0.85);
  } else if (found?.ambiguous) {
    reasons.push('More than one verb has this form — check which one');
    confidence = 0.6;
  }
  if (/(?:^|\s)\S*=|\S-(?:\s|$)|\bPS\b/.test(parts.gloss)) {
    reasons.push('The English looks garbled (stray symbols) — retype it');
    confidence = Math.min(confidence ?? 1, 0.6);
  }
  if (!fromDictionary && !english.confident && !startsAsInfinitive(parts.gloss)) {
    reasons.push(`English guessed as "${english.infinitive}" — check spelling`);
    confidence = Math.min(confidence ?? 1, 0.79); // soft: the word itself is settled
  }
  // Irish: a conjugated form that was imported keeps a labelled card of its own,
  // hidden until the verb itself is past recognition (see FORM_UNLOCK_TIER).
  const extra: CandidateInput[] = [];
  const info = irish && found ? identifyIrishForm(found.entry, parts.term) : null;
  if (info && found) {
    extra.push({
      ...row,
      term: parts.term,
      gloss: startsAsInfinitive(parts.gloss) ? `${parts.gloss} (${info.label})` : parts.gloss,
      note: join(parts.note, `${info.label} — a form of ${found.entry.lemma}`),
      buildsOn: [found.entry.lemma],
      partOfSpeech: 'verb',
    });
  }
  return {
    kind: 'done',
    verb: true,
    extra,
    candidate: confidence !== null ? flagged(candidate, confidence, reasons.join('; ')) : candidate,
  };
}

function plan(lang: string, id: number, row: CandidateInput, opts: Required<GrammarOptions>): Plan {
  if ((row.kind ?? 'core') !== 'core' || opts.mode === 'off') return { kind: 'none' };
  const base = lang.toLowerCase().split(/[-_]/)[0];
  const irish = base === 'ga';
  const art = articleLang(base);
  if (!irish && !art) return { kind: 'none' };
  const target = (irish ? 'ga' : art) as ArticleLang | 'ga';

  const { tags, term, gloss, note } = readTags(row, irish);
  const parts = { term: term.trim(), gloss: gloss.trim(), note };
  if (!parts.term || !parts.gloss) return { kind: 'none' };

  if (tags.other) return { kind: 'none' };
  // "une écharpe" / "a scarf": an indefinite article is the learner's choice — leave it.
  if (!irish && /^(?:un|une|uno|una|um|uma|ein|eine|un['’])\s*\S/i.test(parts.term)) return { kind: 'none' };
  const stripped = irish ? null : stripArticle(art!, parts.term);
  const explicitVerb = tags.verb || startsAsInfinitive(parts.gloss);
  const explicitNoun = tags.noun || stripped !== null;

  if (explicitVerb && !(explicitNoun && !tags.verb && !startsAsInfinitive(parts.gloss))) {
    return finishOrAsk(lang, id, row, parts, 'verb', opts, () => verbPlan(base, row, parts, null), (a) => verbPlan(base, row, parts, a));
  }
  if (explicitNoun) {
    const hint = tags.gender;
    return finishOrAsk(lang, id, row, parts, 'noun', opts, () => nounPlan(target, row, parts, hint, null), (a) => nounPlan(target, row, parts, hint, a));
  }
  if (opts.mode === 'marked') return { kind: 'none' };

  // Irish "ag lonrú": the progressive is the verbal noun, so the verb is lonraigh.
  const progressive = irish ? parts.term.match(/^ag\s+(\S+)$/i) : null;
  if (progressive && targetVerb(base, progressive[1], parts.gloss)) {
    return { kind: 'done', ...unwrap(verbPlan(base, row, { ...parts, term: progressive[1] }, null)) };
  }

  // Unmarked: the dictionary decides — but only when it is unambiguous.
  const bareWord = parts.term;
  if (!SINGLE_TOKEN.test(bareWord)) return { kind: 'none' };
  const entries = lookup(base, bareWord);
  const asNoun = entries.filter((e) => e.pos === 'n');
  const asVerb = entries.filter((e) => e.pos === 'v');
  const asOther = entries.filter((e) => e.pos === 'a' || e.pos === 'o');
  // An inflected spelling is only read as a verb form if the English reads like one:
  // "chutes / falls" is a plural noun, "bougea / it moved" is a verb.
  const rawVia = asVerb.length === 0 ? targetVerb(base, bareWord, parts.gloss) : null;
  const plainS = /^[a-z]+s$/i.test(parts.gloss.trim().split(/[\s;,]+/)[0] ?? '');
  const viaForm = rawVia && (looksConjugated(parts.gloss) || (plainS && !isPluralOfNoun(base, bareWord))) ? rawVia : null;
  const verbish = asVerb.length > 0 || viaForm !== null;

  const ask = (finish: (answer: GrammarAnswer | null) => Plan & { kind: 'none' | 'done' }): Plan =>
    opts.claude ? { kind: 'ask', word: { id, word: bareWord, meaning: parts.gloss }, finish } : { kind: 'none' };

  if (entries.length === 0 && !verbish) {
    // The dictionary has never heard of it (or there is no dictionary): Claude's call.
    return ask((answer) => {
      if (!answer || answer.confidence < 0.6 || answer.pos === 'other') return { kind: 'none' };
      if (answer.pos === 'verb') return verbPlan(base, row, parts, answer);
      // A plural or inflected noun ("chevilles") has no card of its own here.
      return sameWord(answer.lemma, bareWord) ? nounPlan(target, row, parts, null, answer) : { kind: 'none' };
    });
  }

  const present = [asNoun.length > 0, verbish, asOther.length > 0].filter(Boolean).length;
  let pick: 'noun' | 'verb' | null = null;
  if (present === 1) {
    pick = asNoun.length ? 'noun' : verbish ? 'verb' : null; // adjective/adverb only: not ours
  } else {
    // More than one reading: the learner's English decides, and only when it is clear.
    const score = (list: LexEntry[]) => Math.max(0, ...list.map((e) => glossOverlap(e, parts.gloss)));
    const n = asNoun.length ? score(asNoun) : -1;
    const v = verbish ? score(viaForm ? [viaForm.entry, ...asVerb] : asVerb) : -1;
    const o = asOther.length ? score(asOther) : -1;
    if (n > 0 && n - Math.max(v, o) >= 0.34) pick = 'noun';
    else if (v > 0 && v - Math.max(n, o) >= 0.34) pick = 'verb';
  }
  if (!pick) return { kind: 'none' };

  const decided = (answer: GrammarAnswer | null = null): Plan & { kind: 'none' | 'done' } =>
    pick === 'noun' ? nounPlan(target, row, parts, null, null) : verbPlan(base, row, parts, answer);
  // A dictionary with no English glosses (Irish) can't confirm the reading against the
  // learner's meaning, so Claude does; without Claude the row is left alone.
  if (![...entries, ...(viaForm ? [viaForm.entry] : [])].some((e) => e.glosses.length > 0)) {
    return ask((answer) => {
      if (!answer || answer.confidence < 0.8 || answer.pos !== pick) return { kind: 'none' };
      if (pick === 'noun' && !sameWord(answer.lemma, bareWord)) return { kind: 'none' };
      const result = decided(answer);
      const known = distinct(asNoun.flatMap((e) => e.genders));
      if (pick === 'noun' && result.kind === 'done' && answer.gender && known.length === 1 && known[0] !== answer.gender) {
        return {
          ...result,
          candidate: flagged(result.candidate, 0.5, `Claude says ${name(answer.gender)}; the dictionary says ${name(known[0])}`),
        };
      }
      return result;
    });
  }
  return { kind: 'done', ...unwrap(decided()) };
}

/** "chutes" is the plural of the noun "chute", whatever else it could be. */
function isPluralOfNoun(lang: string, word: string): boolean {
  const stems = [word.slice(0, -1), word.endsWith('es') ? word.slice(0, -2) : ''].filter((w) => w.length > 2);
  return /[sx]$/i.test(word) && stems.some((w) => lookup(lang, w, 'n').length > 0);
}

/** Same word once case, accents on a typed word and Irish mutation are set aside. */
function sameWord(a: string, b: string): boolean {
  const norm = (w: string) => foldKey(demutate(w.trim()).base || w.trim());
  return norm(a) === norm(b);
}

function unwrap(
  p: Plan & { kind: 'none' | 'done' },
): { candidate: CandidateInput; noun?: boolean; verb?: boolean; extra?: CandidateInput[] } {
  return p.kind === 'done' ? p : { candidate: { term: '', gloss: '' } };
}

/**
 * A row that says what it is gets the dictionary first; when that leaves it
 * unresolved (unknown word, both genders) it is queued for Claude.
 */
function finishOrAsk(
  lang: string,
  id: number,
  _row: CandidateInput,
  parts: { term: string; gloss: string },
  what: 'noun' | 'verb',
  opts: Required<GrammarOptions>,
  first: () => Plan & { kind: 'none' | 'done' },
  second: (a: GrammarAnswer | null) => Plan & { kind: 'none' | 'done' },
): Plan {
  const result = first();
  const needsAsk =
    opts.claude &&
    result.kind === 'done' &&
    result.candidate.aiConfidence != null &&
    result.candidate.aiConfidence < FLAG + 0.1 &&
    SINGLE_TOKEN.test(parts.term.replace(/^(?:l['’]|\S+\s)/, '')) &&
    (what === 'noun' || !targetVerb(lang, parts.term, parts.gloss));
  if (!needsAsk) return result.kind === 'none' ? { kind: 'none' } : result;
  return {
    kind: 'ask',
    word: { id, word: parts.term, meaning: parts.gloss },
    finish: (answer) => {
      if (!answer) return result;
      const next = second(answer);
      // Claude may only improve on a flagged row, never replace a better one.
      const was = result.kind === 'done' ? (result.candidate.aiConfidence ?? 1) : 0;
      const now = next.kind === 'done' ? (next.candidate.aiConfidence ?? 1) : 0;
      return now > was ? next : result;
    },
  };
}

/* ---------------------------- public API ---------------------------- */

export function grammarApplies(langCode: string | null | undefined): boolean {
  const base = (langCode ?? '').toLowerCase().split(/[-_]/)[0];
  return base === 'ga' || (ARTICLE_LANGS as readonly string[]).includes(base);
}

interface Resolved {
  /** One entry per input row: the row itself first, then any extra card it produced. */
  each: CandidateInput[][];
  summary: GrammarSummary;
}

function emptySummary(): GrammarSummary {
  return { nouns: 0, verbs: 0, forms: 0, flagged: 0, askedClaude: 0 };
}

/** Dictionary-only, synchronous: what the pass can decide without Claude. Used by tests and previews. */
export function enrichSync(
  langCode: string | null,
  candidates: CandidateInput[],
  options: GrammarOptions = {},
): { candidates: CandidateInput[]; summary: GrammarSummary } {
  const opts = { mode: options.mode ?? 'auto', claude: false, maxAsk: 0 } as Required<GrammarOptions>;
  const { each, summary } = run(langCode, candidates, opts, new Map());
  return { candidates: each.flat(), summary };
}

/** Like `enrichCandidates` but keeps each row's results together (a row can become two cards). */
export async function enrichEach(
  langCode: string | null,
  candidates: CandidateInput[],
  options: GrammarOptions = {},
): Promise<Resolved> {
  const opts: Required<GrammarOptions> = {
    mode: options.mode ?? 'auto',
    claude: options.claude ?? true,
    maxAsk: options.maxAsk ?? GRAMMAR_MAX_ROWS,
  };
  if (!langCode || !grammarApplies(langCode) || opts.mode === 'off') {
    return { each: candidates.map((c) => [c]), summary: emptySummary() };
  }
  const lang = langCode.toLowerCase().split(/[-_]/)[0];
  // First pass finds what needs Claude; one batched call per 50 words answers all of it.
  const asks: AskWord[] = [];
  candidates.forEach((row, i) => {
    const p = plan(lang, i, row, opts);
    if (p.kind === 'ask' && asks.length < opts.maxAsk) asks.push(p.word);
  });
  const answers = opts.claude && asks.length > 0 ? await askClaude(lang, asks) : new Map<number, GrammarAnswer>();
  const out = run(lang, candidates, opts, answers);
  out.summary.askedClaude = asks.length;
  return out;
}

export async function enrichCandidates(
  langCode: string | null,
  candidates: CandidateInput[],
  options: GrammarOptions = {},
): Promise<{ candidates: CandidateInput[]; summary: GrammarSummary }> {
  const { each, summary } = await enrichEach(langCode, candidates, options);
  return { candidates: each.flat(), summary };
}

function run(
  langCode: string | null,
  candidates: CandidateInput[],
  opts: Required<GrammarOptions>,
  answers: Map<number, GrammarAnswer>,
): Resolved {
  const summary = emptySummary();
  if (!langCode || !grammarApplies(langCode)) return { each: candidates.map((c) => [c]), summary };
  const lang = langCode.toLowerCase().split(/[-_]/)[0];
  const each = candidates.map((row, i): CandidateInput[] => {
    let p = plan(lang, i, row, opts);
    if (p.kind === 'ask') p = p.finish(answers.get(i) ?? null);
    if (p.kind !== 'done' || !p.candidate.term) return [row];
    if (p.noun) summary.nouns += 1;
    if (p.verb) summary.verbs += 1;
    if (p.candidate.aiConfidence != null && p.candidate.aiConfidence < 0.8) summary.flagged += 1;
    summary.forms += p.extra?.length ?? 0;
    return [p.candidate, ...(p.extra ?? [])];
  });
  return { each, summary };
}

/** Whether a language has its dictionary installed — surfaced on /api/health. */
export function lexiconStatus(): Record<string, boolean> {
  return Object.fromEntries([...ARTICLE_LANGS, 'ga'].map((l) => [l, hasLexicon(l)]));
}
