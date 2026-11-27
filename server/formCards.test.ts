import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { closeDb, getDb, openDb } from './db.ts';
import * as store from './store.ts';

/** A conjugated-form card waits for its verb to leave multiple choice, then appears. */

beforeEach(() => openDb(':memory:'));
afterEach(() => closeDb());

const itemOf = (factId: string) =>
  store.getItem((getDb().prepare('SELECT id FROM items WHERE fact_id = ?').get(factId) as { id: string }).id)!;

function setup() {
  const deck = store.createDeck({ name: 'Irish', kind: 'language', langA: 'en', langB: 'ga' } as never);
  const verb = store.createFact({ deckId: deck.id, term: 'snámh · ag snámh · snáfa · snámhann sé', gloss: 'to swim' });
  const form = store.createFact({ deckId: deck.id, term: 'shnámh', gloss: 'swam', buildsOn: ['snámh'] });
  return { deck, verb, form };
}

describe('form cards', () => {
  it('starts locked behind its verb, as a core card', () => {
    const { form } = setup();
    expect(form.fact.kind).toBe('core');
    expect(itemOf(form.fact.id).suspendReason).toBe('prereq');
  });
  it('unlocks when the verb reaches tier 2, not before', () => {
    const { verb, form } = setup();
    getDb().prepare('UPDATE items SET tier = 1 WHERE fact_id = ?').run(verb.fact.id);
    expect(store.unlockDependentsOf(verb.fact.id)).toBe(0);
    getDb().prepare('UPDATE items SET tier = 2 WHERE fact_id = ?').run(verb.fact.id);
    expect(store.unlockDependentsOf(verb.fact.id)).toBe(1);
    expect(itemOf(form.fact.id).suspendedAt).toBeNull();
  });
  it('is released at once if its verb was never kept', () => {
    const deck = store.createDeck({ name: 'Irish', kind: 'language', langA: 'en', langB: 'ga' } as never);
    const form = store.createFact({ deckId: deck.id, term: 'shnámh', gloss: 'swam', buildsOn: ['snámh'] });
    expect(itemOf(form.fact.id).suspendedAt).toBeNull();
  });
  it('survives the triage round trip (buildsOn kept on a core candidate)', () => {
    const deck = store.createDeck({ name: 'Irish', kind: 'language', langA: 'en', langB: 'ga' } as never);
    store.ingest({ deckId: deck.id, sourceKind: 'csv', candidates: [{ term: 'shnámh', gloss: 'swam', buildsOn: ['snámh'], partOfSpeech: 'verb' }] });
    const [candidate] = store.listTriage({ deckId: deck.id });
    expect(candidate.buildsOn).toEqual(['snámh']);
  });
});
