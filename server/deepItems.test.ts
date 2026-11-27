import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AttemptSubmission } from '../shared/types.ts';
import { closeDb, getDb, openDb } from './db.ts';
import { answerItem } from './grade/answer.ts';
import { toFsrsGrade } from './grade/fsrsGrade.ts';
import { present, selectSession } from './select/session.ts';
import * as store from './store.ts';

/**
 * Short-answer ("deep") items: locked until what they build on is typed from
 * nothing, marked against key points, never Easy, never in tests.
 */

const judge = vi.hoisted(() => ({ result: null as null | { coreIdeaRight: boolean; covered: number[]; confidence: number } }));
vi.mock('./ai/judge.ts', async (original) => {
  const real = await original<typeof import('./ai/judge.ts')>();
  return {
    ...real,
    judgeExplanation: vi.fn(async () => (judge.result ? { ...judge.result, model: 'haiku', raw: '{}' } : null)),
  };
});

beforeEach(() => {
  openDb(':memory:');
  judge.result = null;
});
afterEach(() => closeDb());

function setup() {
  const deck = store.createDeck({ name: 'Neuro', kind: 'closed', schoolClassId: 'bio' });
  const cleft = store.createFact({ deckId: deck.id, term: 'synaptic cleft', gloss: 'Gap between neurons' });
  const vesicle = store.createFact({ deckId: deck.id, term: 'vesicle', gloss: 'Sac holding neurotransmitter' });
  const question = store.createFact({
    deckId: deck.id,
    kind: 'deep',
    term: 'Calcium entry triggers vesicles to release transmitter into the cleft, where it binds receptors.',
    gloss: 'Explain how a signal crosses a chemical synapse.',
    keyPoints: ['calcium triggers release', 'transmitter crosses the cleft', 'binds receptors'],
    buildsOn: ['Synaptic Cleft', 'vesicle'],
  });
  return { deck, cleft, vesicle, question };
}

const itemOf = (factId: string) => store.getItem((getDb().prepare('SELECT id FROM items WHERE fact_id = ?').get(factId) as { id: string }).id)!;
const setTier = (factId: string, tier: number) => getDb().prepare('UPDATE items SET tier = ? WHERE fact_id = ?').run(tier, factId);

describe('locking', () => {
  it('creates a short-answer item locked, free, and keyed by its question', () => {
    const { question } = setup();
    const item = itemOf(question.fact.id);
    expect(item).toMatchObject({ kind: 'deep', tier: 3, tierFloor: 3, tierCeiling: 3, suspendReason: 'prereq' });
    expect(item.suspendedAt).not.toBeNull();
    expect(question.fact.dedupKey.startsWith('q:')).toBe(true);
    expect(question.fact.keyPoints).toHaveLength(3);
  });

  it('unlocks only when every prerequisite has reached tier 3', () => {
    const { cleft, vesicle, question } = setup();
    setTier(cleft.fact.id, 3);
    store.unlockDependentsOf(cleft.fact.id);
    expect(itemOf(question.fact.id).suspendedAt).not.toBeNull();

    setTier(vesicle.fact.id, 3);
    expect(store.unlockDependentsOf(vesicle.fact.id)).toBe(1);
    const item = itemOf(question.fact.id);
    expect(item.suspendedAt).toBeNull();
    expect(item.suspendReason).toBeNull();
  });

  it('ignores a prerequisite that never became a fact, but never unlocks on nothing', () => {
    const deck = store.createDeck({ name: 'N', kind: 'closed' });
    const axon = store.createFact({ deckId: deck.id, term: 'axon', gloss: 'Fibre carrying signals away' });
    const partly = store.createFact({ deckId: deck.id, kind: 'deep', term: 'm', gloss: 'Why is the axon insulated?', keyPoints: ['k'], buildsOn: ['axon', 'rejected term'] });
    const orphan = store.createFact({ deckId: deck.id, kind: 'deep', term: 'm', gloss: 'Why do glia matter?', keyPoints: ['k'], buildsOn: ['never kept'] });
    setTier(axon.fact.id, 3);
    store.unlockDependentsOf(axon.fact.id);
    expect(itemOf(partly.fact.id).suspendedAt).toBeNull();
    expect(store.unlockDeepFacts([orphan.fact.id])).toBe(0);
  });

  it('unlocks at once when kept after its terms are already mastered', () => {
    const deck = store.createDeck({ name: 'N', kind: 'closed' });
    const axon = store.createFact({ deckId: deck.id, term: 'axon', gloss: 'Fibre' });
    setTier(axon.fact.id, 3);
    const q = store.createFact({ deckId: deck.id, kind: 'deep', term: 'm', gloss: 'Why?', keyPoints: ['k'], buildsOn: ['axon'] });
    expect(itemOf(q.fact.id).suspendedAt).toBeNull();
  });

  it('never unlocks something suspended by hand', () => {
    const { cleft, vesicle, question } = setup();
    const id = itemOf(question.fact.id).id;
    store.setItemSuspended(id, true);
    setTier(cleft.fact.id, 3);
    setTier(vesicle.fact.id, 3);
    store.unlockDependentsOf(vesicle.fact.id);
    expect(itemOf(question.fact.id).suspendedAt).not.toBeNull();
  });

  it('a repeated question merges rather than duplicating', () => {
    const { deck, question } = setup();
    const again = store.upsertFact({ deckId: deck.id, kind: 'deep', term: 'other wording', gloss: 'Explain how a signal crosses a chemical synapse!', buildsOn: ['axon'] });
    expect(again.merged).toBe(true);
    expect(again.fact.id).toBe(question.fact.id);
  });
});

describe('where short-answer items never go', () => {
  it('stays out of distractors and tests, and is never shown as multiple choice', () => {
    const { deck, cleft, vesicle, question } = setup();
    for (const id of [cleft.fact.id, vesicle.fact.id]) setTier(id, 3);
    store.unlockDependentsOf(vesicle.fact.id);
    const deep = itemOf(question.fact.id);

    expect(store.distractorPool(itemOf(cleft.fact.id)).some((d) => d.id === deep.id)).toBe(false);
    expect(store.testEligibleItems('bio', 50).some((i) => i.kind === 'deep')).toBe(false);
    expect(store.specItems('bio', { deckIds: [deck.id], unitIds: [], itemCount: 50 }).some((i) => i.kind === 'deep')).toBe(false);

    const shown = present(deep, deck).presented;
    expect(shown).toMatchObject({ kind: 'deep', tier: 3, choices: null, hint: null, graphemeHint: null });
  });

  it('leaves them out of sessions when Claude cannot mark them, and caps their share', () => {
    const { deck, cleft, vesicle } = setup();
    for (const id of [cleft.fact.id, vesicle.fact.id]) setTier(id, 3);
    for (let i = 0; i < 12; i++) {
      store.createFact({ deckId: deck.id, kind: 'deep', term: `m${i}`, gloss: `Question number ${i}?`, keyPoints: ['k'], buildsOn: ['vesicle'] });
    }
    const without = selectSession({ kind: 'deck', id: deck.id }, 10, undefined, { deepAllowed: false });
    expect(without.items.some((s) => s.item.kind === 'deep')).toBe(false);

    const withAi = selectSession({ kind: 'deck', id: deck.id }, 10, undefined, { deepAllowed: true });
    const deepCount = withAi.items.filter((s) => s.item.kind === 'deep').length;
    expect(deepCount).toBeGreaterThan(0);
    expect(deepCount * 75).toBeLessThanOrEqual(600 * 0.4);
  });
});

describe('marking', () => {
  function answer(given: string | null) {
    const { deck, cleft, vesicle, question } = setup();
    for (const id of [cleft.fact.id, vesicle.fact.id]) setTier(id, 3);
    store.unlockDependentsOf(vesicle.fact.id);
    const session = store.createSession({ mode: 'drill', scope: { kind: 'deck', id: deck.id }, budgetSeconds: 600, estSecondsPerItem: 10, plannedItems: 5 });
    const item = itemOf(question.fact.id);
    const submission: AttemptSubmission = {
      itemId: item.id,
      tier: 3,
      attemptIndex: 0,
      given,
      presentedAt: new Date().toISOString(),
      latencyMs: 2000,
      inputMethod: 'typed',
      latencyValid: true,
    };
    return {
      item,
      run: () =>
        answerItem({ item, deck, sessionId: session.id, mode: 'drill', submission, choices: null, choiceSeed: null, aiJudgeEnabled: true, strictAccents: false }),
    };
  }

  it('counts key points: most of them with the core idea is correct, and lists what was missed', async () => {
    judge.result = { coreIdeaRight: true, covered: [0, 1], confidence: 0.9 };
    const { item, run } = answer('Calcium comes in and the transmitter goes across the gap.');
    const result = await run();
    expect(result.verdict).toBe('correct');
    expect(result.feedback).toEqual({ covered: ['calcium triggers release', 'transmitter crosses the cleft'], missing: ['binds receptors'] });
    expect(result.requireRetype).toBe(false);
    expect(result.tierAfter).toBe(3);
    const after = store.getItem(item.id)!;
    expect(after.tier).toBe(3);
    expect(after.reps).toBe(1);
  });

  it('the core idea with too few points is almost; the wrong idea is wrong', async () => {
    judge.result = { coreIdeaRight: true, covered: [0], confidence: 0.9 };
    expect((await answer('calcium').run()).verdict).toBe('almost');
    closeDb();
    openDb(':memory:');
    judge.result = { coreIdeaRight: false, covered: [0, 1, 2], confidence: 0.9 };
    expect((await answer('electrical gap junction').run()).verdict).toBe('wrong');
  });

  it('an unavailable or unsure marker leaves it unmarked: deferred, not graded', async () => {
    judge.result = { coreIdeaRight: true, covered: [0, 1, 2], confidence: 0.3 };
    const { item, run } = answer('something');
    const result = await run();
    expect(result.verdict).toBe('skip');
    expect(result.feedback?.unmarked).toBe(true);
    expect(store.getItem(item.id)!.reps).toBe(0);
  });

  it('an AI verdict never earns Easy, however fast', () => {
    const base = { verdict: 'correct' as const, tier: 3 as const, attemptIndex: 0, mode: 'drill' as const, thinkingMs: 100, latencyValid: true, justPromoted: false, p35Ms: 2500, p85Ms: 7000 };
    expect(toFsrsGrade(base)).toBe(4);
    expect(toFsrsGrade({ ...base, aiJudged: true })).toBe(3);
  });
});

describe('reaching free recall graduates a term', () => {
  it('unlocks the questions built on it when a core item climbs to tier 3', async () => {
    const { deck, cleft, vesicle, question } = setup();
    setTier(cleft.fact.id, 3);
    getDb().prepare('UPDATE items SET tier = 2, tier_streak = 1, reps = 3, state = 2 WHERE fact_id = ?').run(vesicle.fact.id);
    const item = itemOf(vesicle.fact.id);
    const session = store.createSession({ mode: 'drill', scope: { kind: 'deck', id: deck.id }, budgetSeconds: 600, estSecondsPerItem: 10, plannedItems: 5 });
    const result = await answerItem({
      item,
      deck,
      sessionId: session.id,
      mode: 'drill',
      submission: { itemId: item.id, tier: 2, attemptIndex: 0, given: 'vesicle', presentedAt: new Date().toISOString(), latencyMs: 3000, inputMethod: 'typed', latencyValid: true },
      choices: null,
      choiceSeed: null,
      aiJudgeEnabled: false,
      strictAccents: false,
    });
    expect(result.tierAfter).toBe(3);
    expect(itemOf(question.fact.id).suspendedAt).toBeNull();
  });
});

describe('triage carries the parser fields through promotion', () => {
  it('a deep candidate becomes a locked deep fact with its key points and prerequisites', () => {
    const deck = store.createDeck({ name: 'N', kind: 'closed' });
    store.ingest({
      deckId: deck.id,
      sourceKind: 'ai_prose',
      candidates: [
        { term: 'axon', gloss: 'Fibre carrying signals away', kind: 'core', importance: 5, category: 'structure' },
        { term: 'Because myelin…', gloss: 'Why does myelin speed conduction?', kind: 'deep', keyPoints: ['saltatory'], buildsOn: ['axon'], importance: 4 },
      ],
    });
    const pending = store.listTriage({ deckId: deck.id, minImportance: 4 });
    expect(pending.map((c) => c.kind)).toEqual(['core', 'deep']);
    const deepCandidate = pending.find((c) => c.kind === 'deep')!;
    expect(deepCandidate.keyPoints).toEqual(['saltatory']);
    expect(deepCandidate.buildsOn).toEqual(['axon']);

    for (const id of store.pendingTriageIds({ deckId: deck.id })) store.promoteCandidate(id);
    const deepFactId = (getDb().prepare("SELECT id FROM facts WHERE kind = 'deep'").get() as { id: string }).id;
    const item = itemOf(deepFactId);
    expect(item.kind).toBe('deep');
    expect(item.suspendReason).toBe('prereq');
    expect(store.factKeyPoints(deepFactId)).toEqual(['saltatory']);
    expect(store.prereqTerms(deepFactId)).toEqual([{ term: 'axon', tier: 0 }]);
  });
});
