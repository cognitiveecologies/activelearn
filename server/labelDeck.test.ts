import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { closeDb, openDb } from './db.ts';
import { present } from './select/session.ts';
import * as store from './store.ts';

beforeEach(() => openDb(':memory:'));
afterEach(() => closeDb());

describe('label decks (answers are a few shared labels)', () => {
  const make = () => store.createDeck({ name: 'Gender', kind: 'closed', langA: 'ga', langB: 'en', labelAnswers: true });

  it('keeps many cues that share one answer as separate facts', () => {
    const deck = make();
    for (const [gloss, term] of [['an bhean', 'feminine'], ['an bhó', 'feminine'], ['an bád', 'masculine']]) {
      store.upsertFact({ deckId: deck.id, term, gloss });
    }
    expect(store.listItems({ deckId: deck.id })).toHaveLength(3);
    // The same cue again is still one fact.
    expect(store.upsertFact({ deckId: deck.id, term: 'feminine', gloss: 'an bhean' }).merged).toBe(true);
  });

  it('offers a two-way choice of distinct labels', () => {
    const deck = make();
    const ids: string[] = [];
    for (let i = 0; i < 6; i++) {
      ids.push(...store.upsertFact({ deckId: deck.id, term: i % 2 ? 'feminine' : 'masculine', gloss: `cue ${i}` }).itemIds);
    }
    const item = store.getItem(ids[0])!;
    const shown = present(item, deck);
    expect(shown.presented.choices).not.toBeNull();
    expect([...shown.presented.choices!].sort()).toEqual(['feminine', 'masculine']);
  });

  it('is always a pick, never typed, with the labels in a fixed order', () => {
    const deck = make();
    expect(deck.maxTier).toBe(0);
    const items = [];
    for (let i = 0; i < 8; i++) {
      items.push(store.upsertFact({ deckId: deck.id, term: i % 2 ? 'feminine' : 'masculine', gloss: `cue ${i}` }).itemIds[0]);
    }
    for (const id of items) {
      // Even an item that has climbed is still shown as a pick.
      store.applyLadderToItem(id, { tier: 3, tierStreak: 0, justPromoted: false, changed: true });
      const shown = present(store.getItem(id)!, deck);
      expect(shown.presented.tier).toBe(0);
      expect(shown.presented.choices).toEqual(['masculine', 'feminine']);
    }
  });
});
