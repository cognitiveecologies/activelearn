import { z } from 'zod';

import type { CandidateInput } from '../store.ts';
import { EXTRACT_MODEL, extractJson } from './client.ts';
import { claudeUsable } from './credentials.ts';
import { runOnce } from './runtime.ts';

/**
 * Pulling drillable items out of pasted prose.
 *
 * This runs ONLY when the learner presses the button — never on paste, never in the
 * background — and only when Claude is available (Claude Code signed in, or an API key). It runs on
 * the subscription, so there is no key and no per-call billing. Everything it returns lands
 * in triage as pending candidates; nothing becomes drillable without an
 * explicit keep. So a bad extraction costs one click on "Drop", not months of
 * scheduling.
 *
 * Unlike the judge, there is no deterministic fallback: without Claude there is
 * nothing sensible to extract, so the feature is simply unavailable and the
 * route says so rather than guessing.
 */

export const PROMPT_VERSION = 'extract-v2-subscription';

/** Hard cap on input, so one paste cannot become an unbounded bill. */
export const MAX_INPUT_CHARS = 40_000;
export const MAX_CANDIDATES = 40;

const candidateSchema = z.object({
  cue: z
    .string()
    .describe(
      'The question or prompt shown to the learner. Must NOT contain the answer or any distinctive word from it.',
    ),
  answer: z
    .string()
    .describe('The answer to be typed from memory. One word up to a short phrase — never a sentence.'),
  aliases: z
    .array(z.string())
    .max(4)
    .describe('Other wordings that would be equally correct. Usually empty.'),
  note: z
    .string()
    .nullable()
    .describe('One short line of context shown AFTER answering. Null if there is nothing worth adding.'),
  span: z.string().describe('The sentence from the source this came from, verbatim.'),
  confidence: z
    .number()
    .min(0)
    .max(1)
    .describe('How sure you are this is a fact worth memorising and that the answer is unambiguous.'),
});

const JSON_SHAPE = `Reply with strict JSON only — no prose, no code fence:
{"items": [
  {"cue": "the question shown to the learner",
   "answer": "the short answer to be typed",
   "aliases": ["other equally correct wordings — usually []"],
   "note": "one short line shown AFTER answering, or null",
   "span": "the sentence from the source this came from, verbatim",
   "confidence": 0.0 to 1.0}
]}`;

/**
 * Parses the model's reply one item at a time, so a single malformed item
 * costs that item rather than the whole batch.
 */
export function parseItems(text: string): { items: ExtractedItem[]; invalid: number } | null {
  const raw = extractJson<{ items?: unknown }>(text);
  if (!raw || !Array.isArray(raw.items)) return null;

  const items: ExtractedItem[] = [];
  let invalid = 0;
  for (const entry of raw.items) {
    const parsed = candidateSchema.safeParse(entry);
    if (parsed.success) items.push(parsed.data);
    else invalid += 1;
  }
  return { items, invalid };
}

export type ExtractedItem = z.infer<typeof candidateSchema>;

const SYSTEM = `You turn source material into active-recall questions.

Each item is a cue and a SHORT typed answer — one word up to a brief phrase. The learner will first see it as multiple choice and later have to type the answer from nothing, so the answer must be a single, checkable thing.

Good items: a term for a definition, a name for a description, a category for an example, a mechanism's key word.
Do NOT write items whose answer is a sentence, an opinion, a list, or "it depends".

Rules:
- The cue must not contain the answer or a give-away fragment of it.
- Prefer facts that would be embarrassing to forget over trivia.
- Stay faithful to the source. Never add outside facts. Quote the supporting sentence in "span".
- One fact per item. Do not produce near-duplicates.
- Fewer good items beat many weak ones. Return an empty list if the text has nothing worth drilling.

${JSON_SHAPE}`;

export type ExtractFailure = 'unavailable' | 'not_authenticated' | 'rate_limited' | 'timeout' | 'too_long' | 'failed';

export type ExtractResult =
  | { ok: true; candidates: CandidateInput[]; model: string; dropped: number }
  | { ok: false; reason: ExtractFailure; message: string };

/**
 * Cleans the model's output. Pure, so it is testable without a network.
 * The model is asked not to leak the answer into the cue, but asking is not
 * enforcing — a leaked answer makes the multiple-choice rung trivial.
 */
export function cleanItems(items: ExtractedItem[]): { candidates: CandidateInput[]; dropped: number } {
  const seen = new Set<string>();
  const candidates: CandidateInput[] = [];
  let dropped = 0;

  for (const item of items) {
    const cue = item.cue.trim();
    const answer = item.answer.trim();
    const key = answer.toLowerCase();

    const words = answer.split(/\s+/).filter(Boolean).length;
    const leaks =
      answer.length >= 4 && cue.toLowerCase().includes(key);

    if (!cue || !answer || words > 8 || leaks || seen.has(key)) {
      dropped += 1;
      continue;
    }
    seen.add(key);

    candidates.push({
      term: answer,
      gloss: cue,
      note: item.note?.trim() || null,
      aliases: item.aliases.map((a) => a.trim()).filter((a) => a && a.toLowerCase() !== key),
      aiConfidence: Math.min(1, Math.max(0, item.confidence)),
      aiSpan: item.span.trim() || null,
    });
  }

  return { candidates: candidates.slice(0, MAX_CANDIDATES), dropped };
}

/** Long output plus a cold subprocess: generous, but never unbounded. */
const TIMEOUT_MS = 240_000;

export async function extractFromProse(args: {
  text: string;
  deckName: string;
  focus?: string | null;
}): Promise<ExtractResult> {
  if (!claudeUsable()) {
    return {
      ok: false,
      reason: 'unavailable',
      message: "Claude isn't available. Sign in to Claude Code (run `claude` once) or set ANTHROPIC_API_KEY in .env, then try again.",
    };
  }

  const text = args.text.trim();
  if (text.length > MAX_INPUT_CHARS) {
    return {
      ok: false,
      reason: 'too_long',
      message: `That's ${text.length.toLocaleString()} characters; the limit is ${MAX_INPUT_CHARS.toLocaleString()}. Paste a chapter at a time.`,
    };
  }

  const outcome = await runOnce({
    purpose: 'extract',
    model: EXTRACT_MODEL,
    timeoutMs: TIMEOUT_MS,
    systemPrompt: SYSTEM,
    prompt:
      `Deck: ${args.deckName}\n` +
      (args.focus ? `Focus on: ${args.focus}\n` : '') +
      `\nSource:\n${text}`,
  });

  if (!outcome.ok) return { ok: false, reason: outcome.reason, message: outcome.message };

  const parsed = parseItems(outcome.text);
  if (!parsed) {
    return { ok: false, reason: 'failed', message: 'Claude replied, but not in a shape I could read. Try again.' };
  }

  const { candidates, dropped } = cleanItems(parsed.items);
  return { ok: true, candidates, model: EXTRACT_MODEL, dropped: dropped + parsed.invalid };
}
