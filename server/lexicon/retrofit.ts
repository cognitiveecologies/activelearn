import * as store from '../store.ts';
import { enrichEach } from './enrich.ts';

/**
 * The grammar pass over cards that already exist (the import pass only sees new
 * rows). Same decisions the import would make — dictionary first, Claude to
 * confirm what the dictionary can't (Irish has no English glosses to check
 * against) — applied in place. Scheduling, tier and history are never touched.
 *
 * - A card the pass is unsure of is left alone and reported, never guessed at.
 * - An Irish card that was imported as a conjugated form (`shnámh` "swam") is
 *   *converted* into the labelled form card, keeping its history, and the verb
 *   it belongs to is created (or found) as the main card.
 * - If the corrected wording is a card the deck already has (`rempli` and
 *   `remplir`), they are one word: the unreviewed one is archived (recoverable).
 */

export interface RetrofitRow {
  deck: string;
  lang: string;
  reps: number;
  action: 'rewritten' | 'form-card' | 'merged' | 'unchanged' | 'collision' | 'flagged';
  before: string;
  after: string;
  created?: string;
  flag?: string;
}

/** Cards below this confidence are reported, not rewritten. */
const APPLY_FROM = 0.75;

const same = (a: string | null | undefined, b: string | null | undefined) =>
  (a ?? '').replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim() === (b ?? '').replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim();

export async function retrofit(options: {
  apply: boolean;
  langs?: string[];
  claude?: boolean;
  onProgress?: (message: string) => void;
}): Promise<RetrofitRow[]> {
  const langs = options.langs ?? ['ga', 'fr', 'es'];
  const out: RetrofitRow[] = [];
  const all = store.listLanguageFacts(langs);
  const archived = new Set<string>();

  for (const lang of langs) {
    const facts = all.filter((f) => f.lang.toLowerCase().startsWith(lang));
    options.onProgress?.(`${lang}: ${facts.length} cards`);
    const rows = facts.map((f) => ({ term: f.term, gloss: f.gloss, note: f.note, aliases: f.aliases }));
    const { each, summary } = await enrichEach(lang, rows, { mode: 'auto', claude: options.claude ?? true, maxAsk: 10_000 });
    options.onProgress?.(`${lang}: asked Claude about ${summary.askedClaude} words`);

    facts.forEach((fact, i) => {
      if (archived.has(fact.factId)) return;
      const report = (r: Omit<RetrofitRow, 'deck' | 'lang' | 'reps'>) =>
        out.push({ deck: fact.deckName, lang, reps: fact.reps, ...r });
      const before = `${fact.term} | ${fact.gloss}`;

      let [main, form] = each[i];
      if (lang === 'ga' && main.partOfSpeech !== 'verb') main = store.applyIrishNoun(main, false);
      const target = form ?? main;
      const confidence = target.aiConfidence ?? 1;
      const flag = target.aiConfidence != null && target.aiConfidence < 0.8 ? (target.aiRationale ?? 'check') : undefined;
      const after = `${target.term} | ${target.gloss}`;

      if (!form && same(target.term, fact.term) && same(target.gloss, fact.gloss) && same(target.note, fact.note)) {
        report({ action: 'unchanged', before, after: before });
        return;
      }
      if (confidence < APPLY_FROM && !form) {
        report({ action: 'flagged', before, after, flag });
        return;
      }
      const created = form ? `${main.term} | ${main.gloss}` : undefined;
      if (!options.apply) {
        report({ action: form ? 'form-card' : 'rewritten', before, after, created, flag });
        return;
      }

      if (form) {
        // The verb first, so the form card can be held behind something that exists.
        store.upsertFact({
          deckId: fact.deckId,
          unitId: fact.unitId,
          term: main.term,
          gloss: main.gloss,
          note: main.note ?? null,
          aliases: main.aliases ?? [],
        });
      }
      const next = {
        term: target.term,
        gloss: target.gloss,
        note: target.note ?? null,
        aliases: [...new Set([...(target.aliases ?? []), ...fact.aliases])],
      };
      let result = store.rewriteFact(fact.factId, next);
      if (typeof result === 'object') {
        const other = result.collidesWith;
        if (fact.reps === 0) {
          store.appendFactNote(other, fact.note);
          store.archiveFact(fact.factId);
          archived.add(fact.factId);
          report({ action: 'merged', before, after, flag: 'same word as a card already in the deck — this unreviewed copy was archived' });
          return;
        }
        if (store.factReps(other) === 0) {
          store.appendFactNote(fact.factId, store.getFactNote(other));
          store.archiveFact(other);
          archived.add(other);
          result = store.rewriteFact(fact.factId, next);
        }
        if (typeof result === 'object') {
          report({ action: 'collision', before, after, flag: 'both cards have been reviewed — left as they are' });
          return;
        }
      }
      if (form?.buildsOn?.length) store.holdFactBehind(fact.factId, form.buildsOn);
      report({ action: form ? 'form-card' : 'rewritten', before, after, created, flag });
    });
  }
  return out;
}
