import type { CandidateInput } from '../../store.ts';
import type { CoreDraft, DeepDraft, Drafts } from './stages.ts';

/**
 * The last gate before triage: deterministic, pure, and tested. The writer is
 * asked not to leak answers, not to cite "this chapter", not to ask for
 * incidental numbers — and the editor checks — but asking is not enforcing.
 * Everything here is enforced.
 *
 * It also works across the whole job, which no single call can: the same term
 * written up in chapter 2 and again in chapter 9 is kept once (the more
 * important version, with both sets of aliases), and every short-answer
 * question's prerequisites are resolved to core terms that will actually exist.
 */

export interface GateChunk {
  ord: number;
  unitId: string | null;
  drafts: Drafts;
}

export interface GateOptions {
  /** The deck's own dedup folding (`dedupKeyFor(term, lang)`). */
  keyFor: (term: string) => string;
  /** Whether a live fact with this key is already in the deck. */
  deckHasKey: (key: string) => boolean;
  /** A language deck: cue and answer are in different languages, so stem checks don't apply. */
  languageDeck: boolean;
}

export interface GateResult {
  /** Candidates per lesson (unit id), core first, most important first. */
  byUnit: Map<string | null, CandidateInput[]>;
  core: number;
  deep: number;
  dropped: number;
  reasons: Record<string, number>;
}

export const MAX_ANSWER_WORDS = 6;
export const MAX_MODEL_ANSWER_WORDS = 90;
export const MAX_KEY_POINTS = 5;
export const MIN_CONFIDENCE = 0.35;

/** A cue or question that only makes sense with the book open. */
const BOOK_BOUND =
  /\b(?:this|the following|the above|the previous|the next) (?:chapter|section|passage|text|book|excerpt|reading|figure|table|study|example)\b|\b(?:chapter|fig(?:ure)?\.?|table) \d|\bthe author(?:s|'s)?\b|\baccording to the (?:text|author|passage|book|reading)\b|\bas (?:discussed|described|mentioned) (?:above|earlier|here)\b/i;

/** An answer that is only a number (a count, a statistic, a page). */
const BARE_NUMBER = /^[\d\s.,%–\-:/~≈]+$/;
/** Kinds where a bare number IS the knowledge: a year, an era, a constant. */
const NUMBER_KINDS = new Set(['period', 'event', 'principle']);

const words = (text: string): string[] => text.trim().split(/\s+/).filter(Boolean);

const letters = (word: string) => word.toLowerCase().replace(/[^a-zà-ÿ0-9]/g, '');

const commonPrefix = (a: string, b: string): number => {
  let n = 0;
  while (n < a.length && n < b.length && a[n] === b[n]) n++;
  return n;
};

/**
 * Whether one answer word is given away by a cue word: the same word, or the
 * same stem ("synaptic" gives away "synapse") — a shared prefix of at least
 * five letters that is most (70%) of the answer word. "transmitter" does not
 * give away "transporters": they share only "trans".
 */
function stemShown(answerWord: string, cueWords: string[]): boolean {
  if (answerWord.length < 4) return false;
  return cueWords.some((w) => w === answerWord || commonPrefix(w, answerWord) >= Math.max(5, Math.ceil(answerWord.length * 0.7)));
}

/**
 * Whether the cue gives the answer away: the answer itself, or — outside
 * language decks, where cognates are legitimate — its stems. A multi-word
 * answer leaks only if EVERY content word is shown: a cue saying "a receptor
 * that…" does not give away "ionotropic receptor"; the word that has to be
 * recalled is "ionotropic".
 */
export function leaks(cue: string, answer: string, languageDeck: boolean): boolean {
  const c = cue.toLowerCase();
  const a = answer.toLowerCase().trim();
  if (languageDeck) return c.trim() === a;
  if (a.length >= 4 && c.includes(a)) return true;
  const cueWords = words(c).map(letters).filter(Boolean);
  const content = words(a).map(letters).filter((w) => w.length >= 4);
  return content.length > 0 && content.every((w) => stemShown(w, cueWords));
}

/**
 * Concepts the survey rated important that no drafted core item covers — by
 * answer or alias, either containing the other once folded, so "axon hillock"
 * covers "axon hillock threshold" and "SSRI" covers "SSRI (selective…)".
 */
export function uncovered<T extends { term: string; importance: number }>(
  concepts: T[],
  drafts: Pick<Drafts, 'core'>,
  keyFor: (term: string) => string,
  minImportance = 4,
): T[] {
  const answers = drafts.core.flatMap((c) => [c.answer, ...c.aliases]).map((t) => keyFor(t)).filter((k) => k.length >= 2);
  return concepts.filter((concept) => {
    if (concept.importance < minImportance) return false;
    const names = concept.term
      .split(/\s*[/(),]\s*/)
      .map((t) => t.trim())
      .filter((t) => t.length >= 2)
      .map((t) => keyFor(t));
    return !names.some((name) => answers.some((answer) => answer === name || answer.includes(name) || name.includes(answer)));
  });
}

function coreProblem(item: CoreDraft, languageDeck: boolean): string | null {
  const answer = item.answer.trim();
  const cue = item.cue.trim();
  if (!answer || !cue) return 'empty';
  if (words(answer).length > MAX_ANSWER_WORDS) return 'answer too long';
  if (BOOK_BOUND.test(cue)) return 'needs the book';
  if (leaks(cue, answer, languageDeck)) return 'cue gives the answer away';
  if (BARE_NUMBER.test(answer) && !NUMBER_KINDS.has(item.kind)) return 'incidental number';
  if (item.confidence < MIN_CONFIDENCE) return 'low confidence';
  return null;
}

function deepProblem(item: DeepDraft): string | null {
  if (!item.question.trim() || !item.modelAnswer.trim()) return 'empty';
  if (BOOK_BOUND.test(item.question)) return 'needs the book';
  if (words(item.modelAnswer).length > MAX_MODEL_ANSWER_WORDS) return 'model answer too long';
  if (item.keyPoints.filter((p) => p.trim()).length === 0) return 'no key points';
  return null;
}

/** Kept core terms (by answer or alias) that appear as whole words in a text. */
function mentionedTerms(text: string, canonical: Map<string, string>): string[] {
  const haystack = ` ${text.toLowerCase().replace(/[^a-zà-ÿ0-9]+/g, ' ')} `;
  const found = new Set<string>();
  for (const answer of new Set(canonical.values())) {
    const needle = answer.toLowerCase().replace(/[^a-zà-ÿ0-9]+/g, ' ').trim();
    if (needle.length >= 3 && haystack.includes(` ${needle} `)) found.add(answer);
  }
  return [...found].slice(0, 6);
}

const questionKey = (question: string): string =>
  question.toLowerCase().replace(/[^a-z0-9à-ÿ]+/g, ' ').trim();

export function gate(chunks: GateChunk[], options: GateOptions): GateResult {
  const reasons: Record<string, number> = {};
  const drop = (reason: string) => {
    reasons[reason] = (reasons[reason] ?? 0) + 1;
  };

  // 1. Core items: per-item checks, then one per answer across the whole job.
  const cores = new Map<string, { item: CoreDraft; unitId: string | null; aliases: Set<string> }>();
  for (const chunk of chunks) {
    for (const item of chunk.drafts.core) {
      const problem = coreProblem(item, options.languageDeck);
      if (problem) {
        drop(problem);
        continue;
      }
      const key = options.keyFor(item.answer.trim());
      const existing = cores.get(key);
      if (!existing) {
        cores.set(key, { item, unitId: chunk.unitId, aliases: new Set(item.aliases) });
        continue;
      }
      drop('same term twice');
      const better =
        item.importance > existing.item.importance ||
        (item.importance === existing.item.importance && item.confidence > existing.item.confidence);
      const aliases = new Set([...existing.aliases, ...item.aliases]);
      cores.set(key, better ? { item, unitId: chunk.unitId, aliases } : { ...existing, aliases });
    }
  }

  // Any wording of a kept core term (its answer or an alias) → its canonical answer.
  const canonical = new Map<string, string>();
  for (const { item, aliases } of cores.values()) {
    canonical.set(options.keyFor(item.answer.trim()), item.answer.trim());
    for (const alias of aliases) {
      const k = options.keyFor(alias);
      if (!canonical.has(k)) canonical.set(k, item.answer.trim());
    }
  }

  // 2. Short-answer questions: checks, then prerequisites must resolve.
  const deeps = new Map<string, { item: DeepDraft; unitId: string | null; buildsOn: string[] }>();
  for (const chunk of chunks) {
    for (const item of chunk.drafts.deep) {
      const problem = deepProblem(item);
      if (problem) {
        drop(problem);
        continue;
      }
      let buildsOn = [
        ...new Set(
          item.buildsOn
            .map((term) => {
              const key = options.keyFor(term.trim());
              return canonical.get(key) ?? (options.deckHasKey(key) ? term.trim() : null);
            })
            .filter((t): t is string => t !== null),
        ),
      ];
      // The writer named nothing (or nothing that survived): infer it from the
      // kept core terms the question and its model answer actually mention.
      if (buildsOn.length === 0) buildsOn = mentionedTerms(`${item.question} ${item.modelAnswer}`, canonical);
      // It must build on something the learner will actually have learned.
      if (buildsOn.length === 0) {
        drop('builds on nothing kept');
        continue;
      }
      const key = questionKey(item.question);
      const existing = deeps.get(key);
      if (existing) {
        drop('same question twice');
        if (existing.item.importance >= item.importance) continue;
      }
      deeps.set(key, { item, unitId: chunk.unitId, buildsOn });
    }
  }

  // 3. Into lessons: core first, most important first, then the questions.
  const byUnit = new Map<string | null, CandidateInput[]>();
  const push = (unitId: string | null, candidate: CandidateInput) => {
    const list = byUnit.get(unitId) ?? [];
    list.push(candidate);
    byUnit.set(unitId, list);
  };
  const sortedCores = [...cores.values()].sort((a, b) => b.item.importance - a.item.importance);
  for (const { item, unitId, aliases } of sortedCores) {
    const answer = item.answer.trim();
    push(unitId, {
      term: answer,
      gloss: item.cue.trim(),
      note: item.note?.trim() || null,
      aliases: [...aliases].map((a) => a.trim()).filter((a) => a && options.keyFor(a) !== options.keyFor(answer)),
      aiConfidence: item.confidence,
      aiSpan: item.span || null,
      kind: 'core',
      importance: item.importance,
      category: item.kind,
    });
  }
  const sortedDeeps = [...deeps.values()].sort((a, b) => b.item.importance - a.item.importance);
  for (const { item, unitId, buildsOn } of sortedDeeps) {
    push(unitId, {
      term: item.modelAnswer.trim(),
      gloss: item.question.trim(),
      note: null,
      aliases: [],
      aiConfidence: null,
      aiSpan: item.span || null,
      kind: 'deep',
      keyPoints: item.keyPoints.map((p) => p.trim()).filter(Boolean).slice(0, MAX_KEY_POINTS),
      buildsOn,
      importance: item.importance,
      category: item.form,
    });
  }

  const dropped = Object.values(reasons).reduce((n, v) => n + v, 0);
  return { byUnit, core: cores.size, deep: deeps.size, dropped, reasons };
}
