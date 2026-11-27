import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { closeDb, openDb } from './db.ts';
import { matchAnswer } from './grade/normalizeAnswer.ts';
import { languageMeta } from './grade/languages.ts';
import * as store from './store.ts';

let deckId: string;

beforeEach(() => {
  openDb(':memory:');
  deckId = store.createDeck({ name: 'Irish', kind: 'language', langA: 'en', langB: 'ga' }).id;
});
afterEach(() => closeDb());

const promoteAll = () => store.listTriage({ deckId }).map((c) => store.promoteCandidate(c.id));

describe('Irish nouns at import', () => {
  it('lands the triplet in triage, and any form is then accepted', () => {
    store.ingest({ deckId, sourceKind: 'manual', candidates: [{ term: 'bean', gloss: 'woman (nf)' }] });
    const [candidate] = store.listTriage({ deckId });
    expect(candidate.term).toBe('bean · an bhean · i mbean');
    expect(candidate.gloss).toBe('woman');
    expect(candidate.note).toContain('fem.');

    const [{ itemIds }] = promoteAll();
    const answers = store.answersFor(itemIds[0]);
    const meta = languageMeta('ga');
    for (const typed of ['bean', 'bhean', 'mbean', 'an bhean', 'i mbean', 'Bean · an bhean · i mbean']) {
      expect(matchAnswer(typed, answers, meta).verdict).toBe('correct');
    }
    expect(matchAnswer('bád', answers, meta).verdict).toBe('wrong');
  });

  it('one word however it was dressed is one fact', () => {
    store.ingest({
      deckId,
      sourceKind: 'manual',
      candidates: [
        { term: 'bád', gloss: 'boat (nm)' },
        { term: 'mbád', gloss: 'boat (nm)' },
        { term: 'an bád', gloss: 'boat (nm)' },
      ],
    });
    expect(store.listTriage({ deckId })).toHaveLength(1);
  });

  it('a word that arrived lenited is stored under its dictionary form', () => {
    store.ingest({ deckId, sourceKind: 'manual', candidates: [{ term: 'bhád', gloss: 'boat nm' }] });
    expect(store.listTriage({ deckId })[0].term).toBe('bád · an bád · i mbád');
  });

  it('leaves untagged rows alone unless asked', () => {
    store.ingest({ deckId, sourceKind: 'manual', candidates: [{ term: 'ith', gloss: 'eat' }] });
    expect(store.listTriage({ deckId })[0].term).toBe('ith');
  });

  it('does nothing to other languages', () => {
    const fr = store.createDeck({ name: 'French', kind: 'language', langA: 'en', langB: 'fr' }).id;
    store.ingest({ deckId: fr, sourceKind: 'manual', candidates: [{ term: 'bateau', gloss: 'boat (nm)' }] });
    expect(store.listTriage({ deckId: fr })[0].term).toBe('bateau');
  });
});
