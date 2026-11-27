import type { AttemptResult, AttemptSubmission, Deck, Grader, Item, SessionMode, Verdict } from '../../shared/types.ts';
import {
  MIN_CONFIDENCE,
  MIN_CONFIDENCE_TO_OVERTURN,
  explanationVerdict,
  judgeAnswer,
  judgeExplanation,
} from '../ai/judge.ts';
import { applyScheduleToItem, deferItem } from '../store.ts';
import * as store from '../store.ts';
import { applySchedule, deferredDue } from '../schedule.ts';
import { clampP35, clampP85, toFsrsGrade } from './fsrsGrade.ts';
import { formsNeeded, matchFullSet } from './forms.ts';
import { CLEAN_FREE_ANSWERS_FOR_FLOOR, DEFAULT_PROMOTION, applyLadder, typingAllowanceMs } from './ladder.ts';
import { languageMeta } from './languages.ts';
import { accentGaps, matchAnswer } from './normalizeAnswer.ts';

/**
 * Answering one item, end to end: decide the verdict, move the ladder, advance
 * the schedule, and write the ledger row — in that order, because each step
 * needs the one before it and the attempt row records what every step decided.
 */

export interface AnswerContext {
  item: Item;
  deck: Deck;
  sessionId: string;
  mode: SessionMode;
  submission: AttemptSubmission;
  /** Reconstructed from the stored seed, for a tier-0 attempt. */
  choices: string[] | null;
  choiceSeed: number | null;
  aiJudgeEnabled: boolean;
  strictAccents: boolean;
  /** "I don't know this": a deliberate give-up, graded as a miss (not a skip). */
  gaveUp?: boolean;
}

interface VerdictDecision {
  verdict: Verdict;
  expected: string;
  matched: string | null;
  grader: Grader;
  aiConfidence: number | null;
  aiModel: string | null;
  aiRaw: string | null;
  feedback?: AttemptResult['feedback'];
}

/**
 * A short-answer question, marked against its key points.
 *
 * If the marker is unavailable or unsure, the attempt is left UNMARKED — a
 * skip, so the schedule is deferred rather than graded — and the model answer
 * is shown. A missing marker is missing data, not a wrong answer; and a
 * deterministic string match against a paragraph would mark everything wrong.
 */
async function decideDeepVerdict(context: AnswerContext): Promise<VerdictDecision> {
  const { item, submission } = context;
  const expected = item.expected;
  const keyPoints = store.factKeyPoints(item.factId);
  const none = { aiConfidence: null, aiModel: null, aiRaw: null };

  if (submission.given === null || !submission.given.trim()) {
    return { verdict: 'skip', expected, matched: null, grader: 'exact', ...none, feedback: null };
  }

  const judged = context.aiJudgeEnabled
    ? await judgeExplanation({ question: item.prompt, modelAnswer: expected, keyPoints, given: submission.given })
    : null;

  if (!judged || judged.confidence < MIN_CONFIDENCE) {
    return {
      verdict: 'skip',
      expected,
      matched: null,
      grader: 'ai_fallback',
      aiConfidence: judged?.confidence ?? null,
      aiModel: judged?.model ?? null,
      aiRaw: judged?.raw ?? null,
      feedback: { covered: [], missing: keyPoints, unmarked: true },
    };
  }

  const verdict = explanationVerdict(judged, keyPoints.length);
  const covered = new Set(judged.covered);
  return {
    verdict,
    expected,
    matched: verdict === 'wrong' ? null : submission.given,
    grader: 'ai',
    aiConfidence: judged.confidence,
    aiModel: judged.model,
    aiRaw: judged.raw,
    feedback: {
      covered: keyPoints.filter((_, i) => covered.has(i)),
      missing: keyPoints.filter((_, i) => !covered.has(i)),
    },
  };
}

async function decideVerdict(context: AnswerContext, accepted: string[]): Promise<VerdictDecision> {
  const { item, deck, submission } = context;
  const expected = item.expected;
  const none = { aiConfidence: null, aiModel: null, aiRaw: null };

  // Not knowing it is an answer. It costs a rung and counts as Again, unlike a
  // skip, which says nothing and leaves the item exactly where it was.
  if (context.gaveUp) {
    return { verdict: 'revealed', expected, matched: null, grader: 'exact', ...none, feedback: null };
  }

  if (item.kind === 'deep') return decideDeepVerdict(context);

  if (submission.given === null) {
    return { verdict: 'skip', expected, matched: null, grader: 'exact', ...none };
  }

  // Tier 0: the answer was clicked, so there is nothing to parse — compare the
  // text that was clicked. Deliberately NOT by re-deriving the options from the
  // click's index: the options are shuffled with a random seed, so after a
  // server restart mid-session the rebuilt list would differ from the one on
  // screen and a right click could be marked wrong.
  if (submission.tier === 0) {
    const correct = submission.given === expected;
    return {
      verdict: correct ? 'correct' : 'wrong',
      expected,
      matched: correct ? expected : null,
      grader: 'choice',
      ...none,
    };
  }

  const meta = languageMeta(item.answerLang);
  // A multi-form answer (an Irish noun's triplet) asks for one form the first
  // time it is typed and the whole set after that; see forms.ts.
  const needed = formsNeeded(item, submission.tier, context.mode);
  const deterministic =
    needed === 'all'
      ? matchFullSet(submission.given, expected, meta, context.strictAccents)
      : matchAnswer(submission.given, accepted, meta, context.strictAccents);
  const graderFor = (how: typeof deterministic.how): Grader =>
    how === 'exact' ? 'exact' : how === 'alias' ? 'alias' : how === 'folded' ? 'folded' : 'exact';

  // A closed item's string IS the knowledge. Asking a model would add latency
  // and drift for nothing.
  if (deck.kind !== 'open' || !context.aiJudgeEnabled || deterministic.verdict === 'correct') {
    return {
      verdict: deterministic.verdict,
      expected: deterministic.expected,
      matched: deterministic.matched,
      grader: graderFor(deterministic.how),
      ...none,
    };
  }

  const judged = await judgeAnswer({
    prompt: item.prompt,
    expected,
    aliases: accepted.slice(1),
    given: submission.given,
  });

  if (!judged || judged.confidence < MIN_CONFIDENCE) {
    // No key, the model was unusable, or it genuinely could not tell. The
    // deterministic verdict stands, and the ledger records that it was a
    // fallback rather than a real judgement.
    return {
      verdict: deterministic.verdict,
      expected: deterministic.expected,
      matched: deterministic.matched,
      grader: judged ? 'ai_fallback' : graderFor(deterministic.how),
      aiConfidence: judged?.confidence ?? null,
      aiModel: judged?.model ?? null,
      aiRaw: judged?.raw ?? null,
    };
  }

  // Overturning "wrong" into "correct" is the consequential direction, so it
  // costs more confidence than confirming one.
  if (judged.correct && judged.confidence < MIN_CONFIDENCE_TO_OVERTURN) {
    return {
      verdict: deterministic.verdict,
      expected: deterministic.expected,
      matched: deterministic.matched,
      grader: 'ai_fallback',
      aiConfidence: judged.confidence,
      aiModel: judged.model,
      aiRaw: judged.raw,
    };
  }

  return {
    verdict: judged.correct ? 'correct' : 'wrong',
    expected,
    matched: judged.correct ? submission.given : null,
    grader: 'ai',
    aiConfidence: judged.confidence,
    aiModel: judged.model,
    aiRaw: judged.raw,
  };
}

export async function answerItem(context: AnswerContext): Promise<AttemptResult> {
  const { item, deck, submission, mode } = context;
  const accepted = store.answersFor(item.id);
  const decision = await decideVerdict(context, accepted.length > 0 ? accepted : [item.expected]);

  const meta = languageMeta(item.answerLang);
  const lang = item.answerLang ?? 'en';

  // Raw latency is not the retrieval signal: a fourteen-grapheme Arabic answer
  // takes four seconds to type even when it is known cold.
  const allowance = typingAllowanceMs(item.expected, submission.tier, meta.msPerGrapheme, lang);
  const thinkingMs = Math.max(0, submission.latencyMs - allowance);

  // Pasting is not recall, and neither is a latency measured across an
  // alt-tab. Either one disqualifies the timing rather than the answer.
  // A short-answer question's time is mostly composing sentences, not
  // retrieval: it would read as "slow" every time, and it would pollute the
  // tier-3 quantiles that decide Easy for ordinary items. Never timed.
  const deep = item.kind === 'deep';
  const latencyValid = submission.latencyValid && submission.inputMethod !== 'pasted' && !deep;

  const quantiles = store.thinkingQuantiles(submission.tier);
  const fsrsGrade = toFsrsGrade({
    verdict: decision.verdict,
    tier: submission.tier,
    attemptIndex: submission.attemptIndex,
    mode,
    thinkingMs,
    latencyValid,
    justPromoted: item.justPromoted,
    p35Ms: clampP35(quantiles.p35, quantiles.samples),
    p85Ms: clampP85(quantiles.p85, quantiles.samples),
    aiJudged: decision.grader === 'ai',
  });

  const climbed = applyLadder({
    tier: item.tier,
    tierStreak: item.tierStreak,
    tierFloor: item.tierFloor,
    tierCeiling: item.tierCeiling,
    maxTier: deck.maxTier,
    verdict: decision.verdict,
    attemptIndex: submission.attemptIndex,
    mode,
    // Arabic recognition has an extra rung: with transliteration, then without.
    config: {
      ...DEFAULT_PROMOTION,
      fromChoice: DEFAULT_PROMOTION.fromChoice + (languageMeta(item.answerLang).choiceStages ?? 1) - 1,
    },
  });
  // A short-answer question has no ladder to climb: it stays free.
  const ladder = deep ? { tier: item.tier, tierStreak: item.tierStreak, justPromoted: false, changed: false } : climbed;

  // Snapshot before anything advances — retention-by-interval cannot be
  // reconstructed after the fact.
  const stateBefore = item.state;
  const intervalDays = item.scheduledDays;
  const stabilityBefore = item.stability;

  if (mode === 'drill' && submission.attemptIndex === 0) {
    if (decision.verdict === 'skip') {
      deferItem(item.id, deferredDue());
    } else {
      if (fsrsGrade !== null) applyScheduleToItem(item.id, applySchedule(item, fsrsGrade));
      store.applyLadderToItem(item.id, ladder);
      if (!deep && ladder.tier === 3 && decision.verdict === 'correct') {
        store.maybeRaiseFloor(item.id, store.countCleanFreeAnswers(item.id) + 1);
      }
      // Reaching free recall is what graduates a term onto the short-answer
      // questions and conjugated forms built on it (each waits for its own tier).
      if (!deep && ladder.tier >= store.FORM_UNLOCK_TIER && ladder.tier > item.tier) {
        store.unlockDependentsOf(item.factId);
      }
    }
  }

  store.recordAttempt({
    ...submission,
    sessionId: context.sessionId,
    deckId: item.deckId,
    factId: item.factId,
    mode,
    verdict: decision.verdict,
    grader: decision.grader,
    thinkingMs,
    latencyValid,
    choices: context.choices,
    choiceSeed: context.choiceSeed,
    aiConfidence: decision.aiConfidence,
    aiModel: decision.aiModel,
    aiRaw: decision.aiRaw,
    stateBefore,
    intervalDays,
    stabilityBefore,
    fsrsGrade,
    tierBefore: item.tier,
    tierAfter: ladder.tier,
  });

  const wrongAtBottom =
    (decision.verdict === 'wrong' || decision.verdict === 'revealed') &&
    submission.tier === 0 &&
    submission.attemptIndex === 0 &&
    mode === 'drill';

  return {
    verdict: decision.verdict,
    expected: decision.expected,
    matched: decision.matched,
    accentGaps:
      !deep && decision.verdict === 'almost' && submission.given
        ? accentGaps(submission.given, decision.expected)
        : [],
    // The note is a reward for having answered, never a hint before it.
    note: decision.verdict === 'skip' ? null : store.noteForItem(item.id),
    translit: decision.verdict === 'skip' ? null : store.translitForItem(item.id),
    grader: decision.grader,
    tierAfter: ladder.tier,
    // A miss at tier 0 cannot demote — there is nowhere lower — so it comes
    // back later in this same session instead.
    requeue: wrongAtBottom,
    // An `almost` must not slide by: retype it, and the retype is ungraded.
    // Not for a short-answer question — retyping a paragraph teaches nothing;
    // the covered/missed key points do that job.
    requireRetype:
      !deep &&
      submission.attemptIndex === 0 &&
      submission.tier > 0 &&
      (decision.verdict === 'almost' || decision.verdict === 'wrong' || decision.verdict === 'revealed'),
    feedback: decision.feedback ?? null,
  };
}

export { CLEAN_FREE_ANSWERS_FOR_FLOOR };
