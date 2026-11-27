import { demutate } from '../grade/irishMutation.ts';
import { taggedForms, type LexEntry } from './lexicon.ts';

/**
 * Recognising which conjugated form of an Irish verb a row was written in.
 *
 * "shnámh" (swam) is the past tense of snámh; "snámhfaidh" is the future;
 * "snámhfainn" the conditional, 1st person singular. The verb's own card shows
 * four forms; anything else the learner imported is kept as a card of its own
 * and labelled, so the tense is something they meet rather than something that
 * was quietly normalised away.
 *
 * BuNaMo lists forms unmutated ("snámh" for the past). The surface past,
 * conditional and past habitual lenite (shnámh) or take d' before a vowel or fh
 * (d'ól, d'fhan), so a written form is matched as-is first, then with that
 * mutation undone — and only the tenses that really mutate may match that way.
 */

export interface IrishFormInfo {
  /** "past tense", "future tense, we (Pl1)". */
  label: string;
  tense: string;
  person: string;
}

/** Tenses whose independent forms take séimhiú / d'. */
const MUTATING = new Set(['Past', 'PastCont', 'Cond']);

const TENSE_NAMES: Record<string, string> = {
  Past: 'past tense',
  PastCont: 'past habitual (used to…)',
  Pres: 'present tense',
  PresCont: 'present tense (habitual)',
  Fut: 'future tense',
  Cond: 'conditional (would…)',
  Imper: 'imperative',
};

const PERSON_NAMES: Record<string, string> = {
  Base: 'with sé/sí or a noun',
  Sg1: 'I (mé)',
  Sg2: 'you (tú)',
  Sg3: 'he/she (sé/sí)',
  Pl1: 'we (muid)',
  Pl2: 'you all (sibh)',
  Pl3: 'they (siad)',
  Auto: 'impersonal (autonomous)',
};

/** The preferred reading when one spelling is several forms: say what is most common first. */
const PREFERENCE = ['PresCont', 'Pres', 'Past', 'Fut', 'Cond', 'PastCont', 'Imper'];

function describe(tense: string, person: string): string {
  const name = TENSE_NAMES[tense] ?? tense;
  return person === 'Base' && tense !== 'Imper' ? `${name}, ${PERSON_NAMES.Base}` : `${name}, ${PERSON_NAMES[person] ?? person}`;
}

export function identifyIrishForm(entry: LexEntry, written: string): IrishFormInfo | null {
  const w = written.trim();
  const lower = w.toLowerCase();
  // Already on the verb's own card: the imperative, verbal noun/adjective, present 3sg.
  // The verbal noun may be mutated ("ghlacadh" after a); the imperative may not, or the
  // lenited past ("shnámh") would be mistaken for the lemma.
  const exact = [entry.lemma, ...entry.verbalNouns, ...entry.verbalAdjs, entry.present3sg ?? ''].map((f) => f.toLowerCase());
  // (A verbal noun spelt like the imperative — snámh, ól — can't excuse a lenited past.)
  const mutable = [...entry.verbalNouns, ...entry.verbalAdjs].map((f) => f.toLowerCase()).filter((f) => f !== entry.lemma.toLowerCase());
  const stripped = [demutate(w).base?.toLowerCase() ?? lower, lower.replace(/^d(?:h)?['’]/, '')];
  if (exact.includes(lower) || exact.includes(`ag ${lower}`) || stripped.some((c) => mutable.includes(c) || mutable.includes(`ag ${c}`))) return null;

  const forms = taggedForms(entry);
  const candidates: { text: string; mutated: boolean }[] = [{ text: lower, mutated: false }];
  const dPrefix = lower.match(/^d(?:h)?['’]\s*(.+)$/);
  if (dPrefix) {
    candidates.push({ text: dPrefix[1], mutated: true });
    const inner = demutate(dPrefix[1]).base?.toLowerCase(); // d'fhan → fhan → fan
    if (inner && inner !== dPrefix[1]) candidates.push({ text: inner, mutated: true });
  }
  const un = demutate(w).base?.toLowerCase();
  if (un && un !== lower) candidates.push({ text: un, mutated: true });

  const hits: { tense: string; person: string; dependency: string }[] = [];
  for (const c of candidates) {
    for (const f of forms) {
      if (f.form.toLowerCase() !== c.text) continue;
      if (c.mutated && !(MUTATING.has(f.tense) && f.dependency === 'Indep')) continue;
      hits.push(f);
    }
    if (hits.length > 0) break; // an exact reading beats a de-mutated one
  }
  if (hits.length === 0) return null;
  const best = [...hits].sort((a, b) => {
    const dep = Number(a.dependency !== 'Indep') - Number(b.dependency !== 'Indep');
    return dep || PREFERENCE.indexOf(a.tense) - PREFERENCE.indexOf(b.tense);
  })[0];
  // "snámh" with no lenition is the lemma, not a past tense form someone chose to learn.
  return { label: describe(best.tense, best.person), tense: best.tense, person: best.person };
}
