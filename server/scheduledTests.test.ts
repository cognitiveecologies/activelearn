import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { closeDb, getDb, openDb } from './db.ts';
import * as store from './store.ts';
import { selectTestFromSpec } from './select/session.ts';

/**
 * Tests set by the class app: a spec narrows the ordinary test pool (tier 2
 * and up), one assignment is one test, and a drill readback never carries
 * accuracy.
 */

let frenchDeck: string;
let irishDeck: string;

function items(deckId: string, n: number, tier: number): void {
  for (let i = 0; i < n; i += 1) {
    const id = store.createFact({ deckId, term: `${deckId}-word-${tier}-${i}`, gloss: `gloss ${deckId} ${tier} ${i}` }).itemIds[0]!;
    getDb().prepare('UPDATE items SET tier = ? WHERE id = ?').run(tier, id);
  }
}

beforeEach(() => {
  openDb(':memory:');
  frenchDeck = store.createDeck({ name: 'French', kind: 'language', langA: 'en', langB: 'fr', schoolClassId: 'french' }).id;
  irishDeck = store.createDeck({ name: 'Irish', kind: 'language', langA: 'en', langB: 'ga', schoolClassId: 'irish' }).id;
  items(frenchDeck, 12, 2);
  items(frenchDeck, 6, 0);
  items(irishDeck, 8, 3);
});
afterEach(() => { closeDb(); });

describe('scheduled tests', () => {
  it("draws only from the class's own decks at tier 2 and above", () => {
    const t = store.scheduleTest({ classId: 'french', assignmentId: 'a1', title: 'Chapter 1', itemCount: 10 });
    expect(t.eligible).toBe(12);
    expect(t.ready).toBe(true);
    const { items: drawn } = selectTestFromSpec('french', t);
    expect(drawn).toHaveLength(10);
    expect(drawn.every((d) => d.item.deckId === frenchDeck)).toBe(true);
  });

  it("lets the 'everything' class's quiz draw on every deck", () => {
    const quiz = store.scheduleTest({ classId: 'everything', title: 'Daily quiz', kind: 'quiz', itemCount: 5 });
    expect(quiz.eligible).toBe(20);
  });

  it('is not ready while too little of what it covers can be produced', () => {
    const t = store.scheduleTest({ classId: 'irish', title: 'Big test', itemCount: 30 });
    expect(t.eligible).toBe(8);
    expect(t.ready).toBe(false);
  });

  it('treats one assignment as one test, and refuses to reset one already sat', () => {
    const first = store.scheduleTest({ classId: 'french', assignmentId: 'a1', title: 'Chapter 1' });
    const again = store.scheduleTest({ classId: 'french', assignmentId: 'a1', title: 'Chapters 1-2', dueDate: '2026-10-09' });
    expect(again.id).toBe(first.id);
    expect(again.title).toBe('Chapters 1-2');
    expect(store.listScheduledTests({ status: 'pending' })).toHaveLength(1);
    store.markScheduledSat(first.id, 'test-1');
    expect(() => store.scheduleTest({ classId: 'french', assignmentId: 'a1', title: 'x' })).toThrow(/already been sat/);
  });

  it('refuses a deck that does not exist', () => {
    expect(() => store.scheduleTest({ classId: 'french', title: 'x', deckIds: ['nope'] })).toThrow(/No deck/);
  });
});

describe('drill readback', () => {
  it('reports when and how much, never how well', () => {
    const before = new Date(Date.now() - 1000).toISOString();
    store.createSession({ mode: 'drill', scope: { kind: 'deck', id: frenchDeck }, budgetSeconds: 600, estSecondsPerItem: 10, plannedItems: 20 });
    const rows = store.drillSessionsSince(before);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.scopeName).toBe('French');
    expect(Object.keys(rows[0]!)).not.toEqual(expect.arrayContaining(['correct']));
    expect(JSON.stringify(rows)).not.toMatch(/correct|accuracy|score|verdict/i);
  });
});
