import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { closeDb, openDb, tx } from './db.ts';
import * as store from './store.ts';

let deckId: string;

beforeEach(() => {
  openDb(':memory:');
  deckId = store.createDeck({ name: 'French', kind: 'language', langA: 'en', langB: 'fr' }).id;
});

afterEach(() => closeDb());

describe('transactions compose', () => {
  it('allows a store operation to call another one', () => {
    // promoteCandidate → createFact → createItem → setAnswers are each
    // transactional in their own right. Nesting must not throw.
    expect(() => tx(() => tx(() => store.createFact({ deckId, term: 'eau', gloss: 'water' })))).not.toThrow();
  });

  it('undoes only the failing inner step, so a caller can catch and carry on', () => {
    // A bulk import needs this: one bad row must cost that row, not the batch.
    tx(() => {
      store.createFact({ deckId, term: 'eau', gloss: 'water' });
      try {
        tx(() => {
          store.createFact({ deckId, term: 'pain', gloss: 'bread' });
          throw new Error('bad row');
        });
      } catch {
        // carried on
      }
      store.createFact({ deckId, term: 'lait', gloss: 'milk' });
    });
    expect(store.listItems({ deckId }).map((i) => i.expected).sort()).toEqual(['eau', 'lait']);
  });

  it('still rolls the whole thing back when an inner step throws', () => {
    expect(() =>
      tx(() => {
        store.createFact({ deckId, term: 'eau', gloss: 'water' });
        tx(() => {
          throw new Error('boom');
        });
      }),
    ).toThrow('boom');
    expect(store.listItems({ deckId })).toHaveLength(0);
  });
});

describe('ingest and triage', () => {
  const rows = [
    { term: 'eau', gloss: 'water' },
    { term: 'pain', gloss: 'bread' },
  ];

  it('holds everything as pending — nothing enters rotation unaccepted', () => {
    const result = store.ingest({ deckId, sourceKind: 'csv', candidates: rows });
    expect(result.candidates).toBe(2);
    expect(store.listItems({ deckId })).toHaveLength(0);
    expect(store.listTriage({ deckId })).toHaveLength(2);
  });

  it('promotes a candidate into a real drillable item', () => {
    store.ingest({ deckId, sourceKind: 'csv', candidates: rows });
    const [first] = store.listTriage({ deckId });
    const { itemIds } = store.promoteCandidate(first.id);

    expect(itemIds).toHaveLength(1);
    const item = store.getItem(itemIds[0])!;
    // Production, not recognition: shown the English, type the French.
    expect(item.direction).toBe('produce');
    expect(item.prompt).toBe('water');
    expect(item.expected).toBe('eau');
    expect(item.tier).toBe(0);
    expect(store.listTriage({ deckId })).toHaveLength(1);
  });

  it('applies edits before the fact is created, not after', () => {
    store.ingest({ deckId, sourceKind: 'csv', candidates: [{ term: 'eaux', gloss: 'watr' }] });
    const [candidate] = store.listTriage({ deckId });
    const { itemIds } = store.promoteCandidate(candidate.id, { term: 'eau', gloss: 'water' });
    expect(store.getItem(itemIds[0])!.expected).toBe('eau');
  });

  it('refuses to decide the same candidate twice', () => {
    store.ingest({ deckId, sourceKind: 'csv', candidates: rows });
    const [first] = store.listTriage({ deckId });
    store.promoteCandidate(first.id);
    expect(() => store.promoteCandidate(first.id)).toThrow('Already decided');
  });

  it('never re-offers something already rejected', () => {
    store.ingest({ deckId, sourceKind: 'csv', candidates: rows });
    const [first] = store.listTriage({ deckId });
    store.rejectCandidate(first.id);

    const again = store.ingest({ deckId, sourceKind: 'csv', candidates: rows });
    expect(again.previouslyRejected).toBe(1);
    // The other row is still queued from the first import, which is a
    // different fact about it and is counted separately.
    expect(again.alreadyPending).toBe(1);
    expect(again.candidates).toBe(0);
  });

  it('flags a duplicate of a live fact but still shows it', () => {
    store.createFact({ deckId, term: 'eau', gloss: 'water' });
    const result = store.ingest({ deckId, sourceKind: 'csv', candidates: rows });
    expect(result.duplicates).toBe(1);
    // Shown, not silently dropped — a silent drop looks like data loss.
    expect(store.listTriage({ deckId }).find((c) => c.term === 'eau')?.duplicateOfFactId).toBeTruthy();
  });

  it('collapses accent variants so a re-import cannot double up', () => {
    store.ingest({ deckId, sourceKind: 'csv', candidates: [{ term: 'élève', gloss: 'pupil' }] });
    const result = store.ingest({ deckId, sourceKind: 'csv', candidates: [{ term: 'eleve', gloss: 'pupil' }] });
    expect(result.candidates).toBe(0);
  });

  it('keeps the first of two identical rows in one file', () => {
    const result = store.ingest({
      deckId,
      sourceKind: 'csv',
      candidates: [
        { term: 'eau', gloss: 'water' },
        { term: 'eau', gloss: 'water (again)' },
      ],
    });
    expect(result.candidates).toBe(1);
    expect(result.alreadyPending).toBe(1);
  });
});

describe('deck summaries', () => {
  it('report a tier histogram and no due count', () => {
    store.createFact({ deckId, term: 'eau', gloss: 'water' });
    const [summary] = store.deckSummaries();
    expect(summary.itemCount).toBe(1);
    expect(summary.tierHistogram[0]).toBe(1);
    expect(summary).not.toHaveProperty('dueCount');
  });
});

describe('lessons (units) within a domain', () => {
  it('creates them scoped to a deck, in order', () => {
    const a = store.createUnit(deckId, 'Book 1');
    const b = store.createUnit(deckId, 'Book 2');
    expect(store.listUnits(deckId).map((u) => u.name)).toEqual(['Book 1', 'Book 2']);
    expect(a.ord).toBeLessThan(b.ord);
  });

  it('summarises item counts and pending triage per lesson', () => {
    const book1 = store.createUnit(deckId, 'Book 1');
    store.createFact({ deckId, unitId: book1.id, term: 'eau', gloss: 'water' });
    store.ingest({ deckId, unitId: book1.id, sourceKind: 'csv', candidates: [{ term: 'pain', gloss: 'bread' }] });

    const [summary] = store.unitSummaries(deckId);
    expect(summary.itemCount).toBe(1);
    expect(summary.pendingTriage).toBe(1);
  });

  it('deleting a lesson leaves its items in the deck, just unassigned', () => {
    const book1 = store.createUnit(deckId, 'Book 1');
    const { itemIds } = store.createFact({ deckId, unitId: book1.id, term: 'eau', gloss: 'water' });
    store.deleteUnit(book1.id);
    expect(store.getItem(itemIds[0])?.unitId).toBeNull();
    expect(store.listItems({ deckId })).toHaveLength(1);
  });
});

describe('upsertFact: a repeated word is mapped onto the existing entry', () => {
  it('creates a fresh fact when nothing matches', () => {
    const { merged, itemIds } = store.upsertFact({ deckId, term: 'eau', gloss: 'water' });
    expect(merged).toBe(false);
    expect(itemIds).toHaveLength(1);
  });

  it('reuses the live fact instead of creating a second one', () => {
    const first = store.upsertFact({ deckId, term: 'eau', gloss: 'water' });
    const second = store.upsertFact({ deckId, term: 'eau', gloss: 'water, once more' });
    expect(second.merged).toBe(true);
    expect(second.fact.id).toBe(first.fact.id);
    expect(second.itemIds).toEqual(first.itemIds);
    expect(store.listItems({ deckId })).toHaveLength(1);
  });

  it('never touches the existing item\'s progress', () => {
    const { itemIds } = store.upsertFact({ deckId, term: 'eau', gloss: 'water' });
    store.applyLadderToItem(itemIds[0], { tier: 3, tierStreak: 2, justPromoted: false, changed: true });
    const before = store.getItem(itemIds[0])!;

    store.upsertFact({ deckId, term: 'eau', gloss: 'water again' });
    const after = store.getItem(itemIds[0])!;

    expect(after.tier).toBe(before.tier);
    expect(after.due).toBe(before.due);
    expect(after.reps).toBe(before.reps);
    expect(after.stability).toBe(before.stability);
  });

  it('adopts a lesson as home when the fact had none yet', () => {
    const { fact, itemIds } = store.upsertFact({ deckId, term: 'eau', gloss: 'water' });
    expect(fact.unitId).toBeNull();

    const book1 = store.createUnit(deckId, 'Book 1');
    const { fact: updated } = store.upsertFact({ deckId, unitId: book1.id, term: 'eau', gloss: 'water' });
    expect(updated.unitId).toBe(book1.id);
    expect(store.getItem(itemIds[0])?.unitId).toBe(book1.id);
  });

  it('links, rather than re-homes, a word repeating in a SECOND lesson', () => {
    const book1 = store.createUnit(deckId, 'Book 1');
    const book2 = store.createUnit(deckId, 'Book 2');
    const { itemIds } = store.upsertFact({ deckId, unitId: book1.id, term: 'eau', gloss: 'water' });

    store.upsertFact({ deckId, unitId: book2.id, term: 'eau', gloss: 'water (again)' });

    // Home lesson is unchanged — the fact does not move to whichever lesson
    // imported it most recently — but both lessons now count it, because it
    // is drillable under either. See the session-scope tests for what that
    // means for an actual practice session.
    expect(store.getItem(itemIds[0])?.unitId).toBe(book1.id);
    expect(store.listItems({ deckId })).toHaveLength(1);
    const summaries = new Map(store.unitSummaries(deckId).map((u) => [u.id, u.itemCount]));
    expect(summaries.get(book1.id)).toBe(1);
    expect(summaries.get(book2.id)).toBe(1);
  });

  it('merges aliases without overwriting the canonical answer', () => {
    const { itemIds } = store.upsertFact({ deckId, term: 'eau', gloss: 'water' });
    store.upsertFact({ deckId, term: 'eau', gloss: 'water', aliases: ["l'eau"] });
    expect(store.answersFor(itemIds[0])).toEqual(['eau', "l'eau"]);
  });

  it('keeps a diacritic/case variant of the term as an alias, not the canonical form', () => {
    const { itemIds } = store.upsertFact({ deckId, term: 'élève', gloss: 'pupil' });
    store.upsertFact({ deckId, term: 'eleve', gloss: 'pupil, again' });
    const answers = store.answersFor(itemIds[0]);
    expect(answers[0]).toBe('élève'); // canonical untouched
    expect(answers).toContain('eleve');
  });

  it('appends a new note rather than replacing or repeating it', () => {
    const { fact } = store.upsertFact({ deckId, term: 'eau', gloss: 'water', note: 'de l’eau fraîche' });
    const again = store.upsertFact({ deckId, term: 'eau', gloss: 'water', note: 'un verre d’eau' });
    expect(again.fact.note).toBe(`${fact.note} — un verre d’eau`);

    const repeat = store.upsertFact({ deckId, term: 'eau', gloss: 'water', note: 'un verre d’eau' });
    expect(repeat.fact.note).toBe(again.fact.note); // not appended twice
  });
});

describe('promoting a duplicate merges instead of throwing', () => {
  it('merges when the SAME term is imported into a different lesson', () => {
    const book1 = store.createUnit(deckId, 'Book 1');
    const book2 = store.createUnit(deckId, 'Book 2');

    store.ingest({ deckId, unitId: book1.id, sourceKind: 'csv', candidates: [{ term: 'eau', gloss: 'water' }] });
    const first = store.promoteCandidate(store.listTriage({ deckId })[0].id);
    expect(first.merged).toBe(false);

    // Promoting the first removes it from the pending list, so this is
    // unambiguously the book2 candidate.
    store.ingest({ deckId, unitId: book2.id, sourceKind: 'csv', candidates: [{ term: 'eau', gloss: 'water (bk2)' }] });
    const second = store.promoteCandidate(store.listTriage({ deckId })[0].id);

    expect(second.merged).toBe(true);
    expect(second.factId).toBe(first.factId);
    expect(store.listItems({ deckId })).toHaveLength(1);
  });

  it('merges even when an EDIT at promote time is what causes the match, not the import-time flag', () => {
    store.upsertFact({ deckId, term: 'eau', gloss: 'water' });
    store.ingest({ deckId, sourceKind: 'csv', candidates: [{ term: 'aue', gloss: 'water, typo' }] });
    const [candidate] = store.listTriage({ deckId });

    // Not flagged as a duplicate at import time (different term) — but the
    // edit applied here makes it one, and promotion must still catch it.
    const result = store.promoteCandidate(candidate.id, { term: 'eau' });
    expect(result.merged).toBe(true);
    expect(store.listItems({ deckId })).toHaveLength(1);
  });
});
