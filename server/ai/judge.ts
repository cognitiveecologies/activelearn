import { z } from 'zod';

import { JUDGE_MODEL, extractJson } from './client.ts';
import { claudeUsable } from './credentials.ts';
import { runOnce } from './runtime.ts';

/**
 * Semantic judging for open short answers.
 *
 * Only `open` decks reach this. A closed item — a word, a name, a term — is
 * graded deterministically, because for those the string IS the knowledge and a
 * model's opinion would only add latency and drift.
 *
 * Runs on the subscription. It has a hard timeout and returns null on any
 * failure, and the caller falls back to the deterministic verdict, so a slow or
 * absent Claude costs a moment of latency and never a wrong-feeling grade.
 */

const judgeSchema = z.object({
  correct: z.boolean(),
  confidence: z.number().min(0).max(1),
  reason: z.string().max(200),
});

export type JudgeResult = z.infer<typeof judgeSchema>;

const SYSTEM = `You are marking a short-answer recall question. The learner typed an answer from memory.

Mark on MEANING, not wording. "Chemical that carries signals across a synapse" and "a synaptic signalling molecule" are the same answer. Spelling slips and missing articles are not errors.

Mark WRONG when the answer names a different thing, is so vague it would fit a dozen other answers, or merely restates the question.

Be decisive but honest about confidence: below 0.6 your verdict is discarded and strict string comparison is used instead, which is the right outcome when you genuinely cannot tell.

Reply with strict JSON only — no prose, no code fence:
{"correct": true or false, "confidence": a number from 0 to 1, "reason": "one short clause"}`;

export const MIN_CONFIDENCE = 0.6;
export const MIN_CONFIDENCE_TO_OVERTURN = 0.75;

/** Long enough for a cold subprocess, short enough that a hang never stalls a drill. */
const TIMEOUT_MS = 25_000;

export interface JudgeInput {
  prompt: string;
  expected: string;
  aliases: string[];
  given: string;
}

export async function judgeAnswer(input: JudgeInput): Promise<(JudgeResult & { model: string; raw: string }) | null> {
  if (!claudeUsable()) return null;

  const outcome = await runOnce({
    purpose: 'judge',
    model: JUDGE_MODEL,
    timeoutMs: TIMEOUT_MS,
    systemPrompt: SYSTEM,
    prompt:
      `Question: ${input.prompt}\n` +
      `Expected answer: ${input.expected}\n` +
      (input.aliases.length > 0 ? `Also acceptable: ${input.aliases.join('; ')}\n` : '') +
      `\nLearner's answer: ${input.given}`,
  });
  if (!outcome.ok) return null;

  const parsed = judgeSchema.safeParse(extractJson<unknown>(outcome.text));
  if (!parsed.success) return null;
  return { ...parsed.data, model: JUDGE_MODEL, raw: JSON.stringify(parsed.data) };
}

/* ------------------------------------------------------------------ *
 * Short-answer questions: marked against key points
 * ------------------------------------------------------------------ */

const explanationSchema = z.object({
  coreIdeaRight: z.boolean(),
  covered: z.array(z.number().int().min(0)).max(10),
  confidence: z.number().min(0).max(1),
});

export type ExplanationJudgement = z.infer<typeof explanationSchema>;

const EXPLAIN_SYSTEM = `You are marking a short-answer question. The learner wrote an answer from memory.

You are given the question, a model answer, and numbered KEY POINTS. Decide, for each key point, whether the learner's answer expresses it — in any wording. Mark on MEANING: synonyms, paraphrase, different order, informal phrasing and spelling slips all count. A key point only counts if it is actually stated or unmistakably implied, not if it is merely compatible with a vague answer.

Also decide whether the learner has the CORE IDEA right: the central mechanism, relationship or claim the question is about. An answer that states something false about the core idea does not have it, however many words it shares with the model answer.

Be honest about confidence: below 0.6 your marking is discarded and the question is left unmarked, which is the right outcome when you genuinely cannot tell.

Reply with strict JSON only — no prose, no code fence:
{"coreIdeaRight": true or false, "covered": [indices of key points expressed, from 0], "confidence": a number from 0 to 1}`;

export interface ExplanationInput {
  question: string;
  modelAnswer: string;
  keyPoints: string[];
  given: string;
}

export async function judgeExplanation(
  input: ExplanationInput,
): Promise<(ExplanationJudgement & { model: string; raw: string }) | null> {
  if (!claudeUsable()) return null;

  const outcome = await runOnce({
    purpose: 'judge',
    model: JUDGE_MODEL,
    timeoutMs: TIMEOUT_MS,
    systemPrompt: EXPLAIN_SYSTEM,
    prompt:
      `Question: ${input.question}\n` +
      `Model answer: ${input.modelAnswer}\n` +
      `Key points:\n${input.keyPoints.map((p, i) => `${i}. ${p}`).join('\n')}\n` +
      `\nLearner's answer: ${input.given}`,
  });
  if (!outcome.ok) return null;

  const parsed = explanationSchema.safeParse(extractJson<unknown>(outcome.text));
  if (!parsed.success) return null;
  const covered = [...new Set(parsed.data.covered)].filter((i) => i < input.keyPoints.length);
  const data = { ...parsed.data, covered };
  return { ...data, model: JUDGE_MODEL, raw: JSON.stringify(data) };
}

/**
 * The verdict comes from counting key points, not from the model's overall
 * opinion — the model only says which points are there and whether the core
 * idea is right. Most points (at least ⌈60%⌉) with the core idea → correct;
 * the core idea but fewer points → almost (FSRS Hard); otherwise wrong.
 */
export function explanationVerdict(judgement: Pick<ExplanationJudgement, 'coreIdeaRight' | 'covered'>, pointCount: number): 'correct' | 'almost' | 'wrong' {
  if (!judgement.coreIdeaRight) return 'wrong';
  const needed = Math.max(1, Math.ceil(pointCount * 0.6));
  return judgement.covered.length >= needed ? 'correct' : 'almost';
}
