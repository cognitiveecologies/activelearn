/**
 * Shared pieces for every Claude call. The calls themselves go through
 * runtime.ts, which runs them on the subscription via the Agent SDK.
 *
 * Models are the CLI's aliases rather than pinned ids, so a retired model
 * never strands the app — 'sonnet' and 'haiku' always mean the current ones.
 */

/** Drafting questions from prose: quality matters, and it is manual and rare. */
export const EXTRACT_MODEL = 'sonnet';

/**
 * Judging an open answer runs while the learner is sitting there with their
 * hands on the keys, so it is the cheap, quick one.
 */
export const JUDGE_MODEL = 'haiku';

/**
 * The document parser. Skimming every chapter is many calls and needs only a
 * faithful index, so it is Sonnet; deciding the domain, writing the questions
 * and editing them is where quality comes from, so those are Opus.
 */
export const SURVEY_MODEL = 'sonnet';
export const PARSE_MODEL = 'opus';

/**
 * Pulls the first JSON value out of a model reply.
 *
 * The Agent SDK has no structured-output mode, so the shape is requested in the
 * prompt and recovered here. Tolerates a code fence and trailing prose — both
 * common model habits — by walking from the first brace to its match rather
 * than parsing the whole string.
 */
export function extractJson<T>(text: string): T | null {
  const trimmed = text.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1] : trimmed;
  const start = candidate.search(/[[{]/);
  if (start === -1) return null;

  const open = candidate[start];
  const close = open === '{' ? '}' : ']';
  let depth = 0;
  let inString = false;
  let escaped = false;
  let end = -1;

  for (let i = start; i < candidate.length; i++) {
    const char = candidate[i];
    // Braces inside a string ("a {b}") must not move the depth.
    if (inString) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === open) depth++;
    else if (char === close) {
      depth--;
      if (depth === 0) {
        end = i;
        break;
      }
    }
  }
  if (end === -1) return null;

  try {
    return JSON.parse(candidate.slice(start, end + 1)) as T;
  } catch {
    return null;
  }
}
