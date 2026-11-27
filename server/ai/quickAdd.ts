import { z } from 'zod';

import type { CandidateInput } from '../store.ts';
import { EXTRACT_MODEL, extractJson } from './client.ts';
import { claudeUsable } from './credentials.ts';
import { runOnce } from './runtime.ts';

/**
 * Quick add, the Claude path: pasted web text that isn't already a tidy list
 * (a dictionary entry, a glossary page, an article paragraph, a bare word) is
 * turned into term + meaning pairs for one deck. Runs only on an explicit press
 * and only drafts; nothing is saved until the user confirms the preview.
 */

export const MAX_QUICK_CHARS = 20_000;
const MAX_TERMS = 60;

const entrySchema = z.object({
  term: z.string(),
  gloss: z.string(),
  note: z.string().nullable().optional(),
  aliases: z.array(z.string()).max(4).optional(),
});

const SYSTEM = `You turn text pasted from a web page into flashcard entries for ONE deck.

Each entry has a "term" (the thing to be recalled, typed from memory later) and a "gloss" (the cue shown to the learner: a meaning, definition or description).

Rules:
- Decide which side is the term from the deck's name and languages: in a language deck the term is the word in the language being learned and the gloss is its meaning in the other language.
- If the paste is a bare word or phrase with no meaning, supply a short, accurate gloss yourself.
- Keep only what the text actually teaches. Ignore navigation, ads, cookie banners, citations and page chrome.
- Terms are short (a word up to a brief phrase). Glosses are one line. Never put the term inside its gloss.
- One entry per term, no duplicates. "note" is an optional single short line of context (example, usage), else null.
- If nothing is worth saving, return an empty list.

Reply with strict JSON only, no prose, no code fence:
{"items":[{"term":"...","gloss":"...","note":null,"aliases":[]}]}`;

export type QuickDraft =
  | { ok: true; items: CandidateInput[] }
  | { ok: false; reason: 'unavailable' | 'failed' | 'too_long'; message: string };

export function parseQuickItems(text: string): CandidateInput[] | null {
  const raw = extractJson<{ items?: unknown }>(text);
  if (!raw || !Array.isArray(raw.items)) return null;
  const seen = new Set<string>();
  const out: CandidateInput[] = [];
  for (const entry of raw.items) {
    const parsed = entrySchema.safeParse(entry);
    if (!parsed.success) continue;
    const term = parsed.data.term.trim();
    const gloss = parsed.data.gloss.trim();
    if (!term || !gloss || term.length > 200 || gloss.length > 500 || seen.has(term.toLowerCase())) continue;
    seen.add(term.toLowerCase());
    out.push({
      term,
      gloss,
      note: parsed.data.note?.trim() || null,
      aliases: (parsed.data.aliases ?? []).map((a) => a.trim()).filter(Boolean),
    });
  }
  return out.slice(0, MAX_TERMS);
}

export async function draftQuickAdd(args: {
  text: string;
  deckName: string;
  langA: string | null;
  langB: string | null;
}): Promise<QuickDraft> {
  if (!claudeUsable()) {
    return {
      ok: false,
      reason: 'unavailable',
      message:
        "That isn't a simple list, and Claude isn't available to read it. Paste one 'term – meaning' per line, or run `claude` once and sign in.",
    };
  }
  const text = args.text.trim();
  if (text.length > MAX_QUICK_CHARS) {
    return {
      ok: false,
      reason: 'too_long',
      message: `That's ${text.length.toLocaleString()} characters; quick add takes up to ${MAX_QUICK_CHARS.toLocaleString()}.`,
    };
  }

  const outcome = await runOnce({
    purpose: 'extract',
    model: EXTRACT_MODEL,
    timeoutMs: 120_000,
    systemPrompt: SYSTEM,
    prompt:
      `Deck: ${args.deckName}\n` +
      (args.langB ? `Terms are in: ${args.langB}\n` : '') +
      (args.langA ? `Meanings are in: ${args.langA}\n` : '') +
      `\nPasted text:\n${text}`,
  });
  if (!outcome.ok) return { ok: false, reason: 'failed', message: outcome.message };

  const items = parseQuickItems(outcome.text);
  if (!items) return { ok: false, reason: 'failed', message: 'Claude replied, but not in a shape I could read. Try again.' };
  return { ok: true, items };
}
