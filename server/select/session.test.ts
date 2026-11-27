import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { closeDb, openDb } from '../db.ts';
import { answerItem } from '../grade/answer.ts';
import * as store from '../store.ts';
import { MAX_ITEMS, present, selectSession } from './session.ts';
import type { AttemptSubmission, Deck, Tier } from '../../shared/types.ts';

/**
 * The loop end to end, against a real in-memory database. These are the tests
 * that would actually catch a regression in how the app feels.
 */

let deck: Deck;

function seedDeck(name: string, words: [string, string][], kind: 'closed' | 'language' = 'language'): Deck {
  const created = store.createDeck({ name, kind, langA: 'en', langB: 'fr' });
  for (const [gloss, term] of words) {
    store.createFact({ deckId: created.id, term, gloss });
  }
  return created;
}

const FRENCH: [string, string][] = [
  ['water', 'eau'],
  ['bread', 'pain'],
  ['cheese', 'fromage'],
  ['window', 'fenetre'],
  ['garden', 'jardin'],
  ['morning', 'matin'],
  ['evening', 'soir'],
  ['book', 'livre'],
];

function submit(over: Partial<AttemptSubmission> & { itemId: string; tier: Tier }): AttemptSubmission {
  return {
    attemptIndex: 0,
    given: null,
    choiceIndex: null,
    presentedAt: new Date().toISOString(),
    latencyMs: 2000,
    inputMethod: 'typed',
    latencyValid: true,
    ...over,
  };
}

beforeEach(() => {
  openDb(':memory:');
  deck = seedDeck('French vocabulary', FRENCH);
});

afterEach(() => closeDb());

describe('a new item is always a recognition question', () => {
  it('presents every brand-new item as multiple choice', () => {
    const { items } = selectSession({ kind: 'everything' }, 10);
    expect(items.length).toBeGreaterThan(0);
    for (const chosen of items) {
      expect(chosen.presented.tier).toBe(0);
      expect(chosen.presented.choices).toHaveLength(4);
      expect(chosen.presented.choices).toContain(chosen.item.expected);
    }
  });

  it('falls back to typing when there are too few siblings for a real choice', () => {
    openDb(':memory:');
    const tiny = seedDeck('Tiny', [['water', 'eau'], ['bread', 'pain']]);
    const item = store.listItems({ deckId: tiny.id })[0];
    // Two options is not a multiple-choice question.
    expect(present(item, tiny).presented.tier).toBe(1);
    expect(present(item, tiny).presented.choices).toBeNull();
  });
});

describe('the ladder as it is actually felt', () => {
  it('climbs choice → first-and-last letters after two correct answers, and shows a hint', async () => {
    const first = selectSession({ kind: 'everything' }, 10).items[0];
    const session = store.createSession({
      mode: 'drill',
      scope: { kind: 'everything' },
      budgetSeconds: 600,
      estSecondsPerItem: 9,
      plannedItems: 1,
    });

    const correctIndex = first.presented.choices!.indexOf(first.item.expected);
    const result = await answerItem({
      item: first.item,
      deck,
      sessionId: session.id,
      mode: 'drill',
      submission: submit({ itemId: first.item.id, tier: 0, given: first.item.expected, choiceIndex: correctIndex }),
      choices: first.presented.choices,
      choiceSeed: first.choiceSeed,
      aiJudgeEnabled: false,
      strictAccents: false,
    });

    expect(result.verdict).toBe('correct');
    expect(result.tierAfter).toBe(0); // one recognition is not enough

    const again = present(store.getItem(first.item.id)!, deck);
    expect(again.presented.tier).toBe(0);
    const secondIndex = again.presented.choices!.indexOf(first.item.expected);
    const second = await answerItem({
      item: store.getItem(first.item.id)!,
      deck,
      sessionId: session.id,
      mode: 'drill',
      submission: submit({ itemId: first.item.id, tier: 0, given: first.item.expected, choiceIndex: secondIndex }),
      choices: again.presented.choices,
      choiceSeed: again.choiceSeed,
      aiJudgeEnabled: false,
      strictAccents: false,
    });
    expect(second.tierAfter).toBe(1);

    const reloaded = store.getItem(first.item.id)!;
    const next = present(reloaded, deck);
    expect(next.presented.tier).toBe(1);
    expect(next.presented.hint).toBeTruthy(); // short words are shown whole at this rung
    expect(next.presented.choices).toBeNull();
  });

  it('falls back down a rung on a miss', async () => {
    const first = selectSession({ kind: 'everything' }, 10).items[0];
    const session = store.createSession({
      mode: 'drill',
      scope: { kind: 'everything' },
      budgetSeconds: 600,
      estSecondsPerItem: 9,
      plannedItems: 1,
    });
    const ctx = {
      deck,
      sessionId: session.id,
      mode: 'drill' as const,
      aiJudgeEnabled: false,
      strictAccents: false,
    };

    // Two clean recognitions to reach tier 1.
    for (let i = 0; i < 2; i++) {
      const shown = present(store.getItem(first.item.id)!, deck);
      await answerItem({
        ...ctx,
        item: store.getItem(first.item.id)!,
        submission: submit({
          itemId: first.item.id,
          tier: 0,
          given: first.item.expected,
          choiceIndex: shown.presented.choices!.indexOf(first.item.expected),
        }),
        choices: shown.presented.choices,
        choiceSeed: shown.choiceSeed,
      });
    }

    const atTierOne = store.getItem(first.item.id)!;
    expect(atTierOne.tier).toBe(1);

    const missed = await answerItem({
      ...ctx,
      item: atTierOne,
      submission: submit({ itemId: atTierOne.id, tier: 1, given: 'definitely wrong' }),
      choices: null,
      choiceSeed: null,
    });

    expect(missed.verdict).toBe('wrong');
    expect(missed.tierAfter).toBe(0);
    expect(store.getItem(first.item.id)!.tier).toBe(0);
  });

  it("\"I don't know this\" drops a rung and requires a retype, unlike a skip", async () => {
    const fact = store.createFact({ deckId: deck.id, term: 'maison', gloss: 'house' });
    const id = fact.itemIds[0];
    store.applyLadderToItem(id, { tier: 2, tierStreak: 1, justPromoted: false, changed: true });
    const session = store.createSession({
      mode: 'drill',
      scope: { kind: 'everything' },
      budgetSeconds: 600,
      estSecondsPerItem: 9,
      plannedItems: 1,
    });
    const item = store.getItem(id)!;
    const result = await answerItem({
      item,
      deck,
      sessionId: session.id,
      mode: 'drill',
      submission: submit({ itemId: id, tier: 2, given: null as unknown as string }),
      choices: null,
      choiceSeed: null,
      aiJudgeEnabled: false,
      strictAccents: false,
      gaveUp: true,
    });
    expect(result.verdict).toBe('revealed');
    expect(result.tierAfter).toBe(1);
    expect(result.requireRetype).toBe(true);
    expect(store.getItem(id)!.tier).toBe(1);
  });

  it('asks for a retype after an accent-only miss, and does not demote for it', async () => {
    const accented = store.createFact({ deckId: deck.id, term: 'élève', gloss: 'pupil' });
    const item = store.getItem(accented.itemIds[0])!;
    // Put it at tier 2, where orthography is what is being tested.
    store.applyLadderToItem(item.id, { tier: 2, tierStreak: 0, justPromoted: false, changed: true });

    const session = store.createSession({
      mode: 'drill',
      scope: { kind: 'everything' },
      budgetSeconds: 600,
      estSecondsPerItem: 9,
      plannedItems: 1,
    });

    const result = await answerItem({
      item: store.getItem(item.id)!,
      deck,
      sessionId: session.id,
      mode: 'drill',
      submission: submit({ itemId: item.id, tier: 2, given: 'eleve' }),
      choices: null,
      choiceSeed: null,
      aiJudgeEnabled: false,
      strictAccents: false,
    });

    expect(result.verdict).toBe('almost');
    expect(result.requireRetype).toBe(true);
    expect(result.tierAfter).toBe(2);
    expect(result.accentGaps.length).toBeGreaterThan(0);
  });
});

describe('session construction', () => {
  it('never puts two directions of the same fact in one session', () => {
    const { items } = selectSession({ kind: 'everything' }, 30);
    const facts = items.map((i) => i.item.factId);
    expect(new Set(facts).size).toBe(facts.length);
  });

  it('does not shut a deck out, however it was imported', () => {
    // New words used to be taken oldest-first, so whichever deck was imported
    // first filled a short session and later decks never appeared. Now they are
    // drawn at random across all decks, in proportion to how much each holds.
    const words = (prefix: string) =>
      Array.from({ length: 40 }, (_, i): [string, string] => [`${prefix} gloss ${i}`, `${prefix}${i}`]);
    const neuro = seedDeck('Neurotransmitters', words('n'), 'closed');
    const art = seedDeck('Art movements', words('a'), 'closed');

    const seen = new Set<string>();
    for (let run = 0; run < 8; run++) {
      for (const i of selectSession({ kind: 'everything' }, 1).items) seen.add(i.item.deckId);
    }
    expect(seen.has(neuro.id)).toBe(true);
    expect(seen.has(art.id)).toBe(true);
    expect(seen.has(deck.id)).toBe(true);
  });

  it('respects the time budget rather than an item count', () => {
    // The budget only binds when there is more material than time — with a
    // deck of eight, a one-minute session honestly contains all of it.
    for (let i = 0; i < 40; i++) {
      store.createFact({ deckId: deck.id, term: `mot${i}`, gloss: `word ${i}` });
    }
    const short = selectSession({ kind: 'everything' }, 1);
    const long = selectSession({ kind: 'everything' }, 20);
    expect(short.items.length).toBeLessThan(long.items.length);
    expect(long.items.length).toBeLessThanOrEqual(MAX_ITEMS);
  });

  it('never returns a stub of a session, even on a one-minute budget', () => {
    for (let i = 0; i < 40; i++) {
      store.createFact({ deckId: deck.id, term: `mot${i}`, gloss: `word ${i}` });
    }
    expect(selectSession({ kind: 'everything' }, 1).items.length).toBeGreaterThanOrEqual(5);
  });

  it('has only a safety ceiling on items, never a small cap', () => {
    for (let i = 0; i < 300; i++) {
      store.createFact({ deckId: deck.id, term: `mot${i}`, gloss: `word ${i}` });
    }
    const { items } = selectSession({ kind: 'everything' }, 600, new Date().toISOString());
    expect(items.length).toBeLessThanOrEqual(MAX_ITEMS);
    // A ten-minute session of fast answers is far more than the old cap of 18.
    expect(selectSession({ kind: 'everything' }, 10).items.length).toBeGreaterThan(18);
  });

  it('does not let unseen items masquerade as overdue reviews', () => {
    // Every fresh import is "due now"; ranking them as overdue would push every
    // real review out of every session.
    const dueBefore = store.dueItems({ kind: 'everything' }, new Date(Date.now() + 5 * 86_400_000).toISOString(), 50);
    expect(dueBefore).toHaveLength(0);
  });

  describe('reviews, new material and early items', () => {
    /** Answer `count` items once so they exist as reviews, then look a day ahead. */
    async function makeReviews(count: number) {
      const session = store.createSession({
        mode: 'drill',
        scope: { kind: 'everything' },
        budgetSeconds: 600,
        estSecondsPerItem: 9,
        plannedItems: count,
      });
      for (const chosen of selectSession({ kind: 'everything' }, 60).items.slice(0, count)) {
        const index = chosen.presented.choices!.indexOf(chosen.item.expected);
        await answerItem({
          item: chosen.item,
          deck,
          sessionId: session.id,
          mode: 'drill',
          submission: submit({ itemId: chosen.item.id, tier: 0, given: chosen.item.expected, choiceIndex: index }),
          choices: chosen.presented.choices,
          choiceSeed: chosen.choiceSeed,
          aiJudgeEnabled: false,
          strictAccents: false,
        });
      }
      return new Date(Date.now() + 86_400_000).toISOString();
    }

    const addWords = (n: number) => {
      for (let i = 0; i < n; i++) store.createFact({ deckId: deck.id, term: `mot${i}`, gloss: `word ${i}` });
    };

    it('keeps new items out entirely when reviews already fill the session', async () => {
      addWords(40);
      const tomorrow = await makeReviews(30);
      // One minute is room for about a dozen; thirty reviews are waiting.
      const { items } = selectSession({ kind: 'everything' }, 1, tomorrow);
      expect(items.length).toBeGreaterThan(0);
      expect(items.every((i) => i.item.reps > 0)).toBe(true);
    });

    it('spends leftover time on words never seen, not on pulling revision forward', async () => {
      addWords(60);
      const tomorrow = await makeReviews(8);
      const { items } = selectSession({ kind: 'everything' }, 10, tomorrow);
      const fresh = items.filter((i) => i.item.reps === 0).length;
      // Some due reviews, then a great many new words to fill the ten minutes.
      expect(items.filter((i) => i.item.reps > 0).length).toBeGreaterThan(0);
      expect(fresh).toBeGreaterThan(20);
    });

    it('lets new items fill the whole budget when nothing is due', () => {
      addWords(40);
      const { items } = selectSession({ kind: 'everything' }, 10);
      expect(items.length).toBeGreaterThan(20);
      expect(items.every((i) => i.item.reps === 0)).toBe(true);
    });

    it('pulls revision forward only once there is nothing unseen left', async () => {
      const tomorrow = await makeReviews(8); // the whole deck, now all reviewed
      const { items } = selectSession({ kind: 'everything' }, 10, new Date(Date.now() + 2 * 3600_000).toISOString());
      void tomorrow;
      expect(items.length).toBeGreaterThan(0);
      expect(items.every((i) => i.item.reps > 0)).toBe(true);
    });
  });

  it('still builds a session when nothing is due, by pulling items forward', async () => {
    // Answer everything so nothing is due.
    const session = store.createSession({
      mode: 'drill',
      scope: { kind: 'everything' },
      budgetSeconds: 600,
      estSecondsPerItem: 9,
      plannedItems: 8,
    });
    for (const chosen of selectSession({ kind: 'everything' }, 60).items) {
      const index = chosen.presented.choices!.indexOf(chosen.item.expected);
      await answerItem({
        item: chosen.item,
        deck,
        sessionId: session.id,
        mode: 'drill',
        submission: submit({ itemId: chosen.item.id, tier: 0, given: chosen.item.expected, choiceIndex: index }),
        choices: chosen.presented.choices,
        choiceSeed: chosen.choiceSeed,
        aiJudgeEnabled: false,
        strictAccents: false,
      });
    }

    const ahead = selectSession({ kind: 'everything' }, 10);
    expect(ahead.items.length).toBeGreaterThan(0);

    // ...but strictDue means strictly due.
    const strict = selectSession({ kind: 'everything', strictDue: true }, 10);
    expect(strict.items).toHaveLength(0);
  });
});

describe('nothing is served in list order', () => {
  /** 60 words whose import order is alphabetical, like a real LingQ export. */
  const alphabetical = Array.from({ length: 60 }, (_, i): [string, string] => {
    const term = `${String.fromCharCode(97 + Math.floor(i / 3))}mot${String(i).padStart(2, '0')}`;
    return [`meaning ${i}`, term];
  });

  beforeEach(() => {
    openDb(':memory:');
    deck = seedDeck('Alphabetical', alphabetical);
  });

  const isAscending = (xs: string[]) => xs.every((x, i) => i === 0 || xs[i - 1] <= x);

  it('does not present a session in alphabetical order', () => {
    for (let run = 0; run < 5; run++) {
      const { items } = selectSession({ kind: 'everything' }, 10);
      expect(items.length).toBeGreaterThan(20);
      expect(isAscending(items.map((i) => i.item.expected))).toBe(false);
    }
  });

  it('gives a different order each time', () => {
    const orders = new Set(
      Array.from({ length: 6 }, () => selectSession({ kind: 'everything' }, 10).items.map((i) => i.item.expected).join(',')),
    );
    expect(orders.size).toBeGreaterThan(1);
  });

  it('picks its new words from across the whole list, not the first few alphabetically', () => {
    // A one-minute session holds about a dozen of the sixty. Taking the oldest
    // rows would always be a...–d..., and never anything later.
    const firstLetters = new Set<string>();
    for (let run = 0; run < 12; run++) {
      for (const i of selectSession({ kind: 'everything' }, 1).items) firstLetters.add(i.item.expected[0]);
    }
    expect(firstLetters.size).toBeGreaterThan(8);
    expect([...firstLetters].some((c) => c > 'k')).toBe(true);
  });

  it("does not fill a question's options with words that share its first letter", () => {
    // 'amot00' sits among 'amot01', 'amot02', 'bmot03'...: a first-letter
    // preference would make nearly every wrong option start with 'a' too.
    const target = store.listItems({ deckId: deck.id }).find((i) => i.expected === 'gmot18')!;
    let sameLetter = 0;
    let total = 0;
    for (let run = 0; run < 40; run++) {
      const chosen = present(target, deck);
      for (const c of chosen.presented.choices!) {
        if (c === target.expected) continue;
        total += 1;
        if (c[0] === 'g') sameLetter += 1;
      }
    }
    // Three other words share the letter out of 59: about 5% by chance.
    expect(sameLetter / total).toBeLessThan(0.25);
  });

  it('shows a different set of wrong answers each time the same word comes round', () => {
    const target = store.listItems({ deckId: deck.id })[0];
    const sets = new Set(
      Array.from({ length: 10 }, () => present(target, deck).presented.choices!.slice().sort().join('|')),
    );
    expect(sets.size).toBeGreaterThan(3);
  });

  it('does not list the options alphabetically or put the answer in one slot', () => {
    const target = store.listItems({ deckId: deck.id })[0];
    const slots = new Set<number>();
    let sorted = 0;
    for (let run = 0; run < 40; run++) {
      const choices = present(target, deck).presented.choices!;
      slots.add(choices.indexOf(target.expected));
      if (isAscending(choices)) sorted += 1;
    }
    expect(slots.size).toBeGreaterThan(2);
    // 1 in 24 orderings is ascending by chance.
    expect(sorted).toBeLessThan(10);
  });
});

describe('a clicked answer is graded by its text', () => {
  it('is marked right after a restart even though the options are rebuilt differently', async () => {
    const chosen = selectSession({ kind: 'everything' }, 10).items[0];
    const session = store.createSession({
      mode: 'drill',
      scope: { kind: 'everything' },
      budgetSeconds: 600,
      estSecondsPerItem: 9,
      plannedItems: 1,
    });
    // After a server restart the server no longer has the list it showed, and a
    // rebuilt one is shuffled differently. The click must still count.
    const result = await answerItem({
      item: chosen.item,
      deck,
      sessionId: session.id,
      mode: 'drill',
      submission: submit({ itemId: chosen.item.id, tier: 0, given: chosen.item.expected, choiceIndex: 3 }),
      choices: null,
      choiceSeed: null,
      aiJudgeEnabled: false,
      strictAccents: false,
    });
    expect(result.verdict).toBe('correct');
  });
});

describe('lessons: a named slice of a deck', () => {
  it('a unit-scoped session only draws from that lesson', () => {
    const book1 = store.createUnit(deck.id, 'Book 1');
    const book2 = store.createUnit(deck.id, 'Book 2');
    store.createFact({ deckId: deck.id, unitId: book1.id, term: 'chien', gloss: 'dog' });
    store.createFact({ deckId: deck.id, unitId: book2.id, term: 'chat', gloss: 'cat' });

    const { items } = selectSession({ kind: 'unit', id: book1.id }, 10);
    expect(items.length).toBeGreaterThan(0);
    expect(items.every((i) => i.item.expected === 'chien')).toBe(true);
  });

  it('a deck-scoped session still spans every lesson', () => {
    const book1 = store.createUnit(deck.id, 'Book 1');
    const book2 = store.createUnit(deck.id, 'Book 2');
    store.createFact({ deckId: deck.id, unitId: book1.id, term: 'chien', gloss: 'dog' });
    store.createFact({ deckId: deck.id, unitId: book2.id, term: 'chat', gloss: 'cat' });

    const { items } = selectSession({ kind: 'deck', id: deck.id }, 10);
    const answers = new Set(items.map((i) => i.item.expected));
    expect(answers.has('chien')).toBe(true);
    expect(answers.has('chat')).toBe(true);
  });

  it('a word repeating across lessons is one item, drillable from either', () => {
    const book1 = store.createUnit(deck.id, 'Book 1');
    const book2 = store.createUnit(deck.id, 'Book 2');
    const { itemIds } = store.upsertFact({ deckId: deck.id, unitId: book1.id, term: 'chien', gloss: 'dog' });
    const again = store.upsertFact({ deckId: deck.id, unitId: book2.id, term: 'chien', gloss: 'dog (again)' });
    expect(again.merged).toBe(true);
    expect(again.itemIds).toEqual(itemIds);

    for (const unit of [book1, book2]) {
      const { items } = selectSession({ kind: 'unit', id: unit.id }, 10);
      expect(items.map((i) => i.item.id)).toContain(itemIds[0]);
    }

    // And it must not appear twice in a deck-wide (or class-wide, via 'deck')
    // session just because two lessons both claim it.
    const { items } = selectSession({ kind: 'deck', id: deck.id }, 10);
    expect(items.filter((i) => i.item.id === itemIds[0])).toHaveLength(1);
  });

  it('practising Book 2 never surfaces a word that only ever lived in Book 1', () => {
    const book1 = store.createUnit(deck.id, 'Book 1');
    const book2 = store.createUnit(deck.id, 'Book 2');
    store.createFact({ deckId: deck.id, unitId: book1.id, term: 'chien', gloss: 'dog' });
    store.createUnit(deck.id, 'unused'); // a lesson with nothing in it changes nothing

    const { items } = selectSession({ kind: 'unit', id: book2.id }, 10);
    expect(items).toHaveLength(0);
  });
});

describe('the summary is a list, not a score', () => {
  it('reports what was seen with verdicts and no total', async () => {
    const session = store.createSession({
      mode: 'drill',
      scope: { kind: 'everything' },
      budgetSeconds: 600,
      estSecondsPerItem: 9,
      plannedItems: 2,
    });
    const picks = selectSession({ kind: 'everything' }, 10).items.slice(0, 2);
    for (const chosen of picks) {
      const index = chosen.presented.choices!.indexOf(chosen.item.expected);
      await answerItem({
        item: chosen.item,
        deck,
        sessionId: session.id,
        mode: 'drill',
        submission: submit({ itemId: chosen.item.id, tier: 0, given: chosen.item.expected, choiceIndex: index }),
        choices: chosen.presented.choices,
        choiceSeed: chosen.choiceSeed,
        aiJudgeEnabled: false,
        strictAccents: false,
      });
    }

    const summary = store.sessionSummary(session.id);
    expect(summary.items).toHaveLength(2);
    expect(summary.items[0]).toHaveProperty('verdict');
    expect(summary).not.toHaveProperty('score');
    expect(summary).not.toHaveProperty('correct');
  });
});
