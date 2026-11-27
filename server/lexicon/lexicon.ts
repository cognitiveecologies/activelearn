import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { foldKey } from './fold.ts';

/**
 * The offline dictionary. Everything the import pipeline needs to know about a
 * word — what part of speech it is, its gender, its infinitive, which English
 * meaning each sense carries — is looked up here, in memory, for free.
 *
 * One tab-separated file per language under `<data dir>/lexicon/<lang>.tsv`,
 * written by `scripts/build-lexicon.ts` from Wiktionary extracts. Each line:
 *
 *   lemma \t pos(n|v|a|o) \t gender(m|f|n|mf|'') \t flags \t glosses(' ; ') \t forms('|') \t verbalNoun('|') \t verbalAdj('|') \t present3sg \t tagged('|' of form:Tense:Dep:Person)
 *
 * `flags`: `h` = aspirated h (French), `pl` = plural-only noun.
 * `forms`: inflected forms, verbs only — the reverse index that turns "nage"
 * back into "nager". For Irish the lemma IS the imperative singular, which is
 * the dictionary form Irish verbs are cited in.
 *
 * Irish verbs also carry the verbal noun (`ag` + it is the progressive) and the
 * verbal adjective (snámhta) and the base of the present tense (ólann, as in
 * "ólann sé" — the third person singular); the last three columns, empty elsewhere.
 *
 * A missing file is not an error: that language simply has no dictionary and
 * the pipeline falls back to marks, rules and (for the leftovers) Claude.
 */

export type LexGender = 'm' | 'f' | 'n';
/** n noun, v verb, a adjective, o anything else (adverb, preposition, conjunction…). The last two exist only so a word that is *also* one of those is not mistaken for a plain noun. */
export type LexPos = 'n' | 'v' | 'a' | 'o';

export interface LexEntry {
  lemma: string;
  pos: LexPos;
  /** 'mf' nouns (le/la touriste) appear as two genders. */
  genders: LexGender[];
  flags: ReadonlySet<string>;
  glosses: string[];
  forms: string[];
  /** Irish: verbal noun(s), first is the main one. */
  verbalNouns: string[];
  /** Irish: verbal adjective(s). */
  verbalAdjs: string[];
  /** Irish: present tense, 3rd person singular (ólann). */
  present3sg: string | null;
  /** Irish: every conjugated form with its tense, as written by `build-lexicon-bunamo.ts`. */
  taggedRaw: string;
}

interface Lexicon {
  byLemma: Map<string, LexEntry[]>;
  /** Folded inflected form → verb entries that list it. */
  byForm: Map<string, LexEntry[]>;
}

const loaded = new Map<string, Lexicon | null>();

export interface TaggedForm {
  form: string;
  tense: string;
  dependency: string;
  person: string;
}

export function taggedForms(entry: LexEntry): TaggedForm[] {
  return entry.taggedRaw
    .split('|')
    .filter(Boolean)
    .map((t) => {
      const [form, tense, dependency, person] = t.split(':');
      return { form, tense, dependency, person };
    });
}

export function lexiconDir(): string {
  if (process.env.ACTIVELEARN_LEXICON) return process.env.ACTIVELEARN_LEXICON;
  // Beside the database, so every copy using that database shares one dictionary.
  const db = process.env.ACTIVELEARN_DB;
  const dataDir = db && db !== ':memory:' ? path.dirname(db) : 'data';
  return path.join(dataDir, 'lexicon');
}

function baseLang(code: string | null | undefined): string {
  return (code ?? '').toLowerCase().split(/[-_]/)[0];
}

export function parseLexicon(text: string): Lexicon {
  const byLemma = new Map<string, LexEntry[]>();
  const byForm = new Map<string, LexEntry[]>();
  for (const line of text.split('\n')) {
    if (!line || line.startsWith('#')) continue;
    const [lemma, pos, gender, flags, glosses, forms, vn, va, present, tagged] = line.split('\t');
    if (!lemma || (pos !== 'n' && pos !== 'v' && pos !== 'a' && pos !== 'o')) continue;
    const genders: LexGender[] = [];
    if (gender === 'mf') genders.push('m', 'f');
    else if (gender === 'm' || gender === 'f' || gender === 'n') genders.push(gender);
    const entry: LexEntry = {
      lemma,
      pos,
      genders,
      flags: new Set((flags ?? '').split(',').filter(Boolean)),
      glosses: (glosses ?? '').split(' ; ').filter(Boolean),
      forms: (forms ?? '').split('|').filter(Boolean),
      verbalNouns: (vn ?? '').split('|').filter(Boolean),
      verbalAdjs: (va ?? '').split('|').filter(Boolean),
      present3sg: present || null,
      taggedRaw: tagged ?? '',
    };
    const key = foldKey(lemma);
    const list = byLemma.get(key);
    if (list) list.push(entry);
    else byLemma.set(key, [entry]);
    if (pos === 'v') {
      // Irish verbal nouns and adjectives are forms too: "tosú" finds tosaigh.
      for (const form of [...entry.forms, ...entry.verbalNouns, ...entry.verbalAdjs]) {
        const fk = foldKey(form);
        const forms = byForm.get(fk);
        if (forms) {
          if (!forms.includes(entry)) forms.push(entry);
        } else byForm.set(fk, [entry]);
      }
    }
  }
  return { byLemma, byForm };
}

function load(lang: string): Lexicon | null {
  const code = baseLang(lang);
  if (loaded.has(code)) return loaded.get(code) ?? null;
  const file = path.join(lexiconDir(), `${code}.tsv`);
  let lexicon: Lexicon | null = null;
  try {
    if (existsSync(file)) lexicon = parseLexicon(readFileSync(file, 'utf8'));
  } catch {
    lexicon = null;
  }
  loaded.set(code, lexicon);
  return lexicon;
}

export function hasLexicon(lang: string | null | undefined): boolean {
  return !!lang && load(lang) !== null;
}

/** Entries whose lemma is this word. Exact spelling ranks above accent-folded. */
export function lookup(lang: string, word: string, pos?: LexPos): LexEntry[] {
  const found = load(lang)?.byLemma.get(foldKey(word)) ?? [];
  const wanted = found.filter((e) => !pos || e.pos === pos);
  const exact = wanted.filter((e) => e.lemma.toLowerCase() === word.toLowerCase());
  if (exact.length > 0) return exact;
  // An accent that was typed is meaningful (téann is not teann): only an
  // unaccented spelling is allowed to match its accented dictionary form.
  return hasMarks(word) ? [] : wanted;
}

function hasMarks(word: string): boolean {
  return /\p{M}/u.test(word.normalize('NFD').replace(/n\u0303|c\u0327/gi, ''));
}

/** Verbs that list this word among their inflected forms ("nage" → nager). */
export function lookupForm(lang: string, form: string): LexEntry[] {
  const found = load(lang)?.byForm.get(foldKey(form)) ?? [];
  const exact = found.filter((e) => e.forms.some((f) => f.toLowerCase() === form.toLowerCase()));
  if (exact.length > 0) return exact;
  return hasMarks(form) ? [] : found;
}

/** Tests and one-off tools: install a dictionary without a file. */
export function setLexiconText(lang: string, text: string | null): void {
  loaded.set(baseLang(lang), text === null ? null : parseLexicon(text));
}

export function resetLexicons(): void {
  loaded.clear();
}
