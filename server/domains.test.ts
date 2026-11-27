import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { closeDb, getDb, openDb } from './db.ts';
import { selectSession } from './select/session.ts';
import * as store from './store.ts';

beforeEach(() => openDb(':memory:'));
afterEach(() => closeDb());

function deckWith(name: string, domainId: string | null, words: [string, string][]) {
  const deck = store.createDeck({ name, kind: 'language', langA: 'en', langB: 'ga', domainId });
  for (const [gloss, term] of words) store.createFact({ deckId: deck.id, term, gloss });
  return deck;
}

describe('domains', () => {
  it('decks inherit their domain\'s class, but an explicit class is never overwritten', () => {
    const biology = store.createDomain('Biology');
    const bare = store.createDeck({ name: 'Bare', kind: 'language', domainId: biology.id });
    const logic = store.createDeck({ name: 'Logic', kind: 'closed', domainId: biology.id, schoolClassId: 'elective-logic' });
    const loose = store.createDeck({ name: 'Loose', kind: 'closed' });

    const result = store.setDomainClass(biology.id, 'biology')!;
    expect(result.linked).toBe(1);
    expect(result.kept.map((d) => d.name)).toEqual(['Logic']);
    expect(store.getDeck(bare.id)!.schoolClassId).toBe('biology');
    expect(store.getDeck(logic.id)!.schoolClassId).toBe('elective-logic');
    expect(store.getDeck(loose.id)!.schoolClassId).toBeNull();

    // New and moved decks take it too.
    expect(store.createDeck({ name: 'New', kind: 'closed', domainId: biology.id }).schoolClassId).toBe('biology');
    expect(store.updateDeck(loose.id, { domainId: biology.id })!.schoolClassId).toBe('biology');
  });

  it('rolls decks up, and keeps unsorted decks out of every domain', () => {
    const irish = store.createDomain('Irish');
    deckWith('Lynx', irish.id, [['river', 'abhainn'], ['house', 'teach']]);
    deckWith('Raven', irish.id, [['bird', 'éan']]);
    deckWith('Loose', null, [['sea', 'farraige']]);

    const [summary] = store.domainSummaries();
    expect(summary.deckCount).toBe(2);
    expect(summary.itemCount).toBe(3);
    expect(store.deckSummaries().filter((d) => !d.domainId).map((d) => d.name)).toEqual(['Loose']);
  });

  it('revising a domain spans its decks and nothing outside it', () => {
    const irish = store.createDomain('Irish');
    const a = deckWith('Lynx', irish.id, [['river', 'abhainn'], ['house', 'teach']]);
    const b = deckWith('Raven', irish.id, [['bird', 'éan']]);
    const other = deckWith('Loose', null, [['sea', 'farraige']]);

    const { items } = selectSession({ kind: 'domain', id: irish.id }, 10);
    const decks = new Set(items.map((i) => i.item.deckId));
    expect(decks).toEqual(new Set([a.id, b.id]));
    expect(decks.has(other.id)).toBe(false);
  });

  it('deleting a domain un-sorts its decks instead of removing them', () => {
    const irish = store.createDomain('Irish');
    const deck = deckWith('Lynx', irish.id, [['river', 'abhainn']]);
    store.deleteDomain(irish.id);
    expect(store.getDeck(deck.id)?.domainId).toBeNull();
    expect(store.deckSummaries()[0].itemCount).toBe(1);
  });

  it('a domain session can be recorded (sessions CHECK accepts "domain")', () => {
    const irish = store.createDomain('Irish');
    const session = store.createSession({
      mode: 'drill', scope: { kind: 'domain', id: irish.id }, budgetSeconds: 600, estSecondsPerItem: 8, plannedItems: 1,
    });
    expect(session.scopeKind).toBe('domain');
    expect(store.drillSessionsSince('2000-01-01')[0].scopeName).toBe('Irish');
    expect(() => getDb().prepare("UPDATE sessions SET scope_kind = 'bogus'").run()).toThrow();
  });
});
