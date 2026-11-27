import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { z } from 'zod';

import { EXTRACT_MODEL, extractJson } from '../ai/client.ts';
import { claudeUsable } from '../ai/credentials.ts';
import { runOnce } from '../ai/runtime.ts';
import { lexiconDir } from './lexicon.ts';

/**
 * The fallback for what the dictionary cannot settle: a word it has never seen,
 * a word whose two genders both fit, or any single-word row when a language has
 * no dictionary installed yet.
 *
 * One call per batch of words, never one per word. Runs on the subscription,
 * validates item by item (one bad row costs that row), and returns an empty
 * map on any failure — the caller leaves those rows exactly as they came.
 * Billed under the `extract` purpose: the runs table's CHECK constraint is
 * append-only and this is the same kind of call.
 */

export const GRAMMAR_PROMPT_VERSION = 'grammar-v1';
export const GRAMMAR_BATCH = 30;
const CONCURRENCY = 4;
export const GRAMMAR_MAX_ROWS = 300;
const TIMEOUT_MS = 120_000;

export interface AskWord {
  id: number;
  word: string;
  meaning: string;
}

const answerSchema = z.object({
  id: z.number().int(),
  pos: z.enum(['noun', 'verb', 'other']),
  lemma: z.string().min(1).max(80),
  gender: z.enum(['m', 'f', 'n']).nullable().optional(),
  aspirated_h: z.boolean().nullable().optional(),
  infinitive_gloss: z.string().max(120).nullable().optional(),
  confidence: z.number().min(0).max(1),
  reason: z.string().max(400).optional(),
});

export type GrammarAnswer = z.infer<typeof answerSchema>;

const LANGUAGE_NAMES: Record<string, string> = {
  fr: 'French',
  es: 'Spanish',
  it: 'Italian',
  pt: 'Portuguese',
  de: 'German',
  ga: 'Irish (Gaeilge)',
};

function systemPrompt(lang: string): string {
  const name = LANGUAGE_NAMES[lang] ?? lang;
  const verbForm =
    lang === 'ga'
      ? 'the imperative singular (Irish has no infinitive; verbs are cited by their imperative, e.g. snámh, ól, bris)'
      : 'the infinitive (e.g. nager, comer, schwimmen)';
  return `You are a careful ${name} lexicographer helping a learner build flashcards. For each numbered word you are given the word as the learner wrote it and its English meaning.

Decide:
- pos: "noun", "verb" or "other" (adjective, adverb, phrase, anything else). Use the English meaning to choose when the word could be either.
- lemma: the dictionary form. For a noun, the singular without article and without mutation. For a verb, ${verbForm}. If the word was given inflected ("nage", "swims", "bhád"), undo it.
- gender: "m", "f" or "n" for a noun, else null. Gender is NOT predictable from endings — know it, do not guess from the ending. If a noun is genuinely both (le/la poêle with different meanings), choose the gender that fits the English meaning. If you do not know, set gender null and a low confidence.
- aspirated_h: French nouns only — true for h aspiré (le héros), false otherwise.
- infinitive_gloss: for a verb, the English meaning rewritten as "to <verb>" ("swims" → "to swim"); else null.
- confidence 0–1: how sure you are of pos, lemma AND gender together. Be honest: below 0.6 the row is left for a human.
- reason: one short clause.

Reply with a strict JSON array, one object per input id, no prose, no code fence:
[{"id":1,"pos":"noun","lemma":"maison","gender":"f","aspirated_h":false,"infinitive_gloss":null,"confidence":0.97,"reason":"la maison"}]`;
}

/**
 * Answers are remembered on disk (word + meaning + language): the same word is
 * never paid for twice, whether it is re-imported, retried after a rate limit,
 * or checked again by the retrofit.
 */
type Cache = Record<string, Omit<GrammarAnswer, 'id'>>;
let cache: Cache | null = null;
const cacheFile = () => path.join(lexiconDir(), 'claude-cache.json');
const cacheKey = (lang: string, w: AskWord) => `${lang}\t${w.word}\t${w.meaning}`;

function loadCache(): Cache {
  if (cache) return cache;
  try {
    cache = existsSync(cacheFile()) ? (JSON.parse(readFileSync(cacheFile(), 'utf8')) as Cache) : {};
  } catch {
    cache = {};
  }
  return cache;
}

function saveCache(): void {
  try {
    mkdirSync(lexiconDir(), { recursive: true });
    writeFileSync(cacheFile(), JSON.stringify(cache));
  } catch {
    /* a cache that can't be written is just a cache that misses */
  }
}

export function resetGrammarCache(): void {
  cache = null;
}

function request(lang: string, batch: AskWord[]) {
  return {
    purpose: 'extract' as const,
    model: EXTRACT_MODEL,
    timeoutMs: TIMEOUT_MS,
    systemPrompt: systemPrompt(lang),
    prompt: batch.map((w) => `${w.id}. ${w.word} — ${w.meaning}`).join('\n'),
  };
}

export async function askClaude(lang: string, wanted: AskWord[]): Promise<Map<number, GrammarAnswer>> {
  const answers = new Map<number, GrammarAnswer>();
  const known = loadCache();
  const words: AskWord[] = [];
  for (const w of wanted) {
    const hit = known[cacheKey(lang, w)];
    if (hit) answers.set(w.id, { ...hit, id: w.id });
    else words.push(w);
  }
  if (words.length === 0 || !claudeUsable()) return answers;

  const batches: AskWord[][] = [];
  for (let i = 0; i < words.length; i += GRAMMAR_BATCH) batches.push(words.slice(i, i + GRAMMAR_BATCH));
  let stop = false;

  // Each call is a cold CLI subprocess (~30s+), so a few run side by side.
  const work = async (batch: AskWord[]): Promise<void> => {
    if (stop) return;
    // A stray failure (the CLI occasionally answers "max turns") costs one retry, not the rest of the list;
    // only being logged out or rate limited ends the run.
    let outcome = await runOnce(request(lang, batch));
    if (!outcome.ok && outcome.reason !== 'rate_limited' && outcome.reason !== 'not_authenticated') {
      outcome = await runOnce(request(lang, batch));
    }
    if (!outcome.ok) {
      if (outcome.reason === 'rate_limited' || outcome.reason === 'not_authenticated') stop = true;
      return;
    }
    const parsed = extractJson<unknown[]>(outcome.text);
    if (!Array.isArray(parsed)) return;
    const ids = new Set(batch.map((w) => w.id));
    for (const raw of parsed) {
      const item = answerSchema.safeParse(raw);
      if (item.success && ids.has(item.data.id)) {
        answers.set(item.data.id, item.data);
        const asked = batch.find((w) => w.id === item.data.id)!;
        known[cacheKey(lang, asked)] = item.data;
      }
    }
    saveCache();
  };
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, batches.length) }, async () => {
      while (next < batches.length && !stop) await work(batches[next++]);
    }),
  );
  return answers;
}
