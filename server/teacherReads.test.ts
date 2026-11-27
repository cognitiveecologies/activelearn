import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { closeDb, getDb, openDb } from './db.ts';
import * as store from './store.ts';
import type { Verdict } from '../shared/types.ts';

/**
 * The two reads the class app uses: what a class keeps missing, and how its
 * tests went. Both are scoped by the deck's school_class_id, which is the whole
 * point — one class's words must never surface in another's answer.
 */

let frenchDeck: string;
let irishDeck: string;
let sessionId: string;

function attempt(itemId: string, deckId: string, verdict: Verdict, opts: { index?: number } = {}) {
  const item = store.getItem(itemId)!;
  const at = new Date().toISOString();
  store.recordAttempt({
    itemId,
    sessionId,
    deckId,
    factId: item.factId,
    tier: 0,
    attemptIndex: opts.index ?? 0,
    given: null,
    presentedAt: at,
    latencyMs: 1000,
    inputMethod: 'typed',
    latencyValid: true,
    mode: 'drill',
    verdict,
    grader: 'exact',
    thinkingMs: 800,
    choices: null,
    choiceSeed: null,
    aiConfidence: null,
    aiModel: null,
    aiRaw: null,
    stateBefore: 0,
    intervalDays: 0,
    stabilityBefore: 0,
    fsrsGrade: null,
    tierBefore: 0,
    tierAfter: 0,
  });
}

function item(deckId: string, term: string, gloss: string): string {
  return store.createFact({ deckId, term, gloss }).itemIds[0]!;
}

beforeEach(() => {
  openDb(':memory:');
  frenchDeck = store.createDeck({ name: 'French', kind: 'language', langA: 'en', langB: 'fr', schoolClassId: 'french' }).id;
  irishDeck = store.createDeck({ name: 'Irish', kind: 'language', langA: 'en', langB: 'ga', schoolClassId: 'irish' }).id;
  sessionId = store.createSession({
    mode: 'drill',
    scope: { kind: 'everything' },
    budgetSeconds: 600,
    estSecondsPerItem: 10,
    plannedItems: 10,
  }).id;
});

afterEach(() => closeDb());

describe('strugglingItems', () => {
  it('lists words missed twice or more, worst first', () => {
    const eau = item(frenchDeck, 'eau', 'water');
    const pain = item(frenchDeck, 'pain', 'bread');
    attempt(eau, frenchDeck, 'wrong');
    attempt(eau, frenchDeck, 'wrong');
    attempt(eau, frenchDeck, 'wrong');
    attempt(pain, frenchDeck, 'wrong');
    attempt(pain, frenchDeck, 'wrong');

    const rows = store.strugglingItems('french');
    expect(rows.map((r) => [r.expected, r.misses])).toEqual([
      ['eau', 3],
      ['pain', 2],
    ]);
  });

  it('ignores a single miss, skips, reveals and retype practice reps', () => {
    const lait = item(frenchDeck, 'lait', 'milk');
    const vin = item(frenchDeck, 'vin', 'wine');
    attempt(lait, frenchDeck, 'wrong');
    attempt(vin, frenchDeck, 'skip');
    attempt(vin, frenchDeck, 'revealed');
    // attempt_index > 0 is the "type it correctly" rep, never a first try.
    attempt(lait, frenchDeck, 'wrong', { index: 1 });

    expect(store.strugglingItems('french')).toEqual([]);
  });

  it("never leaks another class's words", () => {
    const eau = item(frenchDeck, 'eau', 'water');
    const uisce = item(irishDeck, 'uisce', 'water');
    attempt(eau, frenchDeck, 'wrong');
    attempt(eau, frenchDeck, 'wrong');
    attempt(uisce, irishDeck, 'wrong');
    attempt(uisce, irishDeck, 'wrong');

    expect(store.strugglingItems('irish').map((r) => r.expected)).toEqual(['uisce']);
    expect(store.strugglingItems('french').map((r) => r.expected)).toEqual(['eau']);
    expect(store.strugglingItems('biology')).toEqual([]);
  });

  it('forgets a word once its misses are older than 30 days', () => {
    const eau = item(frenchDeck, 'eau', 'water');
    attempt(eau, frenchDeck, 'wrong');
    attempt(eau, frenchDeck, 'wrong');
    // Attempts are append-only in the app, so backdate them the blunt way.
    const old = new Date(Date.now() - 31 * 86_400_000).toISOString();
    getDb().prepare('UPDATE attempts SET answered_at = ?').run(old);
    expect(store.strugglingItems('french')).toEqual([]);
  });

  it('drops suspended items', () => {
    const eau = item(frenchDeck, 'eau', 'water');
    attempt(eau, frenchDeck, 'wrong');
    attempt(eau, frenchDeck, 'wrong');
    store.setItemSuspended(eau, true);
    expect(store.strugglingItems('french')).toEqual([]);
  });
});

describe('listSubmittedTests', () => {
  function sitTest(classId: string, submit: boolean): string {
    const session = store.createSession({
      mode: 'test',
      scope: { kind: 'class', id: classId },
      budgetSeconds: 0,
      estSecondsPerItem: 0,
      plannedItems: 5,
    });
    const id = store.createTest({ sessionId: session.id, classId, itemCount: 5, coverage: 0.5 });
    if (submit) store.submitTest(id);
    return id;
  }

  it('returns only submitted tests, for the class asked about', () => {
    const done = sitTest('french', true);
    sitTest('french', false); // abandoned draft
    sitTest('irish', true);

    const tests = store.listSubmittedTests('french');
    expect(tests.map((t) => t.id)).toEqual([done]);
    expect(tests[0]).toMatchObject({ schoolClassId: 'french', itemCount: 5, coverage: 0.5, postedAt: null });
  });
});
