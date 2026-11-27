import { z } from 'zod';

import type { ChunkValue, ParseProposal } from '../../../shared/types.ts';
import { PARSE_MODEL, SURVEY_MODEL, extractJson } from '../client.ts';
import { runOnce } from '../runtime.ts';
import { EDIT_SYSTEM, SURVEY_SYSTEM, SYNTH_SYSTEM, WRITE_SYSTEM } from './prompts.ts';

/**
 * The parser's four Claude calls. Each one: build the prompt, run it on the
 * subscription through runOnce, recover the JSON, and validate it with Zod
 * entry by entry — so one malformed concept or item costs that entry, never
 * the whole chunk.
 */

export type StageFailureReason = 'not_authenticated' | 'rate_limited' | 'timeout' | 'failed' | 'unparseable';

export type StageOutcome<T> = { ok: true; value: T } | { ok: false; reason: StageFailureReason; message: string };

/** Failures that will not fix themselves on a retry: the job pauses instead. */
export const PAUSING: ReadonlySet<StageFailureReason> = new Set(['not_authenticated', 'rate_limited']);

const TIMEOUTS = { survey: 300_000, synthesize: 600_000, write: 600_000, edit: 400_000 } as const;

/** A list validated one entry at a time. */
function each<T>(schema: z.ZodType<T>, value: unknown): T[] {
  if (!Array.isArray(value)) return [];
  const out: T[] = [];
  for (const entry of value) {
    const parsed = schema.safeParse(entry);
    if (parsed.success) out.push(parsed.data);
  }
  return out;
}

const str = z.string().trim();
const importance = z.coerce.number().catch(3).transform((n) => Math.min(5, Math.max(1, Math.round(n))));
const value = z.enum(['high', 'medium', 'low']).catch('medium');

/* ------------------------------------------------------------------ *
 * 1. Survey
 * ------------------------------------------------------------------ */

const conceptSchema = z.object({
  term: str.min(1).max(200),
  kind: str.max(40).catch('vocab'),
  definition: str.max(600).catch(''),
  importance,
  whyItMatters: str.max(300).catch(''),
  span: str.max(600).catch(''),
});
export type SurveyConcept = z.infer<typeof conceptSchema>;

const relationSchema = z.object({ from: str.min(1).max(200), relation: str.max(40), to: str.min(1).max(200) });
const timelineSchema = z.object({ when: str.min(1).max(80), what: str.min(1).max(300) });

export interface Digest {
  title: string;
  summary: string;
  value: ChunkValue;
  valueWhy: string;
  concepts: SurveyConcept[];
  relations: z.infer<typeof relationSchema>[];
  timeline: z.infer<typeof timelineSchema>[];
  domainHints: string[];
}

export function parseDigest(text: string): Digest | null {
  const raw = extractJson<Record<string, unknown>>(text);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  return {
    title: typeof raw.title === 'string' ? raw.title.trim().slice(0, 200) : '',
    summary: typeof raw.summary === 'string' ? raw.summary.trim().slice(0, 1200) : '',
    value: value.parse(raw.value),
    valueWhy: typeof raw.valueWhy === 'string' ? raw.valueWhy.trim().slice(0, 300) : '',
    concepts: each(conceptSchema, raw.concepts).slice(0, 40),
    relations: each(relationSchema, raw.relations).slice(0, 20),
    timeline: each(timelineSchema, raw.timeline).slice(0, 12),
    domainHints: each(str.min(1).max(60), raw.domainHints).slice(0, 8),
  };
}

export async function survey(args: { heading: string | null; text: string; sourceName: string | null }): Promise<StageOutcome<Digest>> {
  const outcome = await runOnce({
    purpose: 'survey',
    model: SURVEY_MODEL,
    timeoutMs: TIMEOUTS.survey,
    systemPrompt: SURVEY_SYSTEM,
    prompt:
      (args.sourceName ? `Document: ${args.sourceName}\n` : '') +
      (args.heading ? `Part heading: ${args.heading}\n` : '') +
      `\nSource:\n<<<\n${args.text}\n>>>`,
  });
  if (!outcome.ok) return outcome;
  const digest = parseDigest(outcome.text);
  return digest ? { ok: true, value: digest } : { ok: false, reason: 'unparseable', message: 'The survey reply was not readable JSON.' };
}

/* ------------------------------------------------------------------ *
 * 2. Synthesis
 * ------------------------------------------------------------------ */

/** Above this, the index sent to synthesis keeps only the more important concepts. */
export const SYNTH_INPUT_BUDGET = 160_000;

export interface ChunkIndex {
  ord: number;
  heading: string | null;
  digest: Digest;
}

export interface DomainSketch {
  id: string;
  name: string;
  decks: { id: string; name: string; sample: string[] }[];
}

/** The compressed index synthesis reads, trimmed by importance until it fits. */
export function synthesisInput(chunks: ChunkIndex[], domains: DomainSketch[], sourceName: string | null): string {
  const library =
    domains.length === 0
      ? '(the library is empty — suggest a new domain)'
      : domains
          .map(
            (d) =>
              `- domain id=${d.id} "${d.name}"` +
              (d.decks.length
                ? `\n${d.decks.map((k) => `    deck id=${k.id} "${k.name}"${k.sample.length ? ` — e.g. ${k.sample.join(', ')}` : ''}`).join('\n')}`
                : ''),
          )
          .join('\n');

  for (const floor of [1, 3, 4, 5]) {
    const parts = chunks.map((c) => {
      const d = c.digest;
      const concepts = d.concepts
        .filter((k) => k.importance >= floor)
        .map((k) => `  • ${k.term} (${k.kind}, ${k.importance}) — ${k.definition}`)
        .join('\n');
      const relations = floor <= 3 && d.relations.length ? `\n  links: ${d.relations.map((r) => `${r.from} ${r.relation} ${r.to}`).join('; ')}` : '';
      const timeline = d.timeline.length ? `\n  dates: ${d.timeline.map((t) => `${t.when}: ${t.what}`).join('; ')}` : '';
      return (
        `PART ${c.ord}${c.heading ? ` — heading "${c.heading}"` : ''}${d.title ? ` — "${d.title}"` : ''} [${d.value}]\n` +
        `  ${d.summary}\n${concepts}${relations}${timeline}` +
        (d.domainHints.length ? `\n  fields: ${d.domainHints.join(', ')}` : '')
      );
    });
    const input =
      (sourceName ? `Document: ${sourceName}\n` : '') +
      `\nEXISTING LIBRARY\n${library}\n\nDOCUMENT INDEX (${chunks.length} parts)\n${parts.join('\n\n')}`;
    if (input.length <= SYNTH_INPUT_BUDGET || floor === 5) return input;
  }
  return '';
}

const lessonSchema = z.object({
  name: str.min(1).max(200),
  chunkOrds: z.array(z.coerce.number().int().min(0)).min(1),
  value,
  why: str.max(300).catch(''),
});

const canonicalSchema = z.object({
  term: str.min(1).max(200),
  kind: str.max(40).catch('vocab'),
  importance,
  definition: str.max(600).catch(''),
  aliases: z.array(str.max(200)).max(8).catch([]),
});

const themeSchema = z.object({
  name: str.min(1).max(200),
  concepts: z.array(str.max(200)).max(12).catch([]),
  connection: str.max(600).catch(''),
});

/**
 * Reads the proposal and repairs what can be repaired deterministically:
 * lessons must cover every part exactly once and in order, so a part the
 * model forgot becomes its own lesson and a part it listed twice keeps its
 * first lesson. An existing domain or deck id that doesn't exist is treated as
 * no suggestion, never trusted.
 */
export function parseProposal(
  text: string,
  chunks: { ord: number; heading: string | null; title?: string; value?: ChunkValue }[],
  known: { domainIds: Set<string>; deckIds: Set<string> },
): ParseProposal | null {
  const raw = extractJson<Record<string, unknown>>(text);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;

  const domainRaw = (raw.domain ?? {}) as Record<string, unknown>;
  const deckRaw = (raw.deck ?? {}) as Record<string, unknown>;
  const existingDomain = typeof domainRaw.existingId === 'string' && known.domainIds.has(domainRaw.existingId) ? domainRaw.existingId : null;
  const existingDeck = typeof deckRaw.existingId === 'string' && known.deckIds.has(deckRaw.existingId) ? deckRaw.existingId : null;
  const kind = deckRaw.kind === 'language' ? 'language' : 'closed';

  return {
    domain: {
      existingId: existingDomain,
      newName: existingDomain ? null : typeof domainRaw.newName === 'string' && domainRaw.newName.trim() ? domainRaw.newName.trim().slice(0, 80) : null,
      why: typeof domainRaw.why === 'string' ? domainRaw.why.trim().slice(0, 300) : '',
    },
    deck: {
      existingId: existingDeck,
      newName: existingDeck ? null : typeof deckRaw.newName === 'string' && deckRaw.newName.trim() ? deckRaw.newName.trim().slice(0, 120) : null,
      kind,
      answerLanguage:
        kind === 'language' && typeof deckRaw.answerLanguage === 'string' && /^[a-z]{2,3}$/i.test(deckRaw.answerLanguage.trim())
          ? deckRaw.answerLanguage.trim().toLowerCase()
          : null,
    },
    overview: typeof raw.overview === 'string' ? raw.overview.trim().slice(0, 2000) : '',
    lessons: repairLessons(each(lessonSchema, raw.lessons), chunks),
    concepts: each(canonicalSchema, raw.concepts).slice(0, 200),
    themes: each(themeSchema, raw.themes).slice(0, 15),
  };
}

export function repairLessons(
  lessons: z.infer<typeof lessonSchema>[],
  chunks: { ord: number; heading: string | null; title?: string; value?: ChunkValue }[],
): ParseProposal['lessons'] {
  const valid = new Set(chunks.map((c) => c.ord));
  const claimed = new Set<number>();
  const out: ParseProposal['lessons'] = [];
  for (const lesson of lessons) {
    const ords = [...new Set(lesson.chunkOrds)].filter((o) => valid.has(o) && !claimed.has(o)).sort((a, b) => a - b);
    if (ords.length === 0) continue;
    ords.forEach((o) => claimed.add(o));
    out.push({ name: lesson.name, chunkOrds: ords, value: lesson.value, why: lesson.why });
  }
  for (const chunk of chunks) {
    if (claimed.has(chunk.ord)) continue;
    out.push({
      name: chunk.title || baseHeading(chunk.heading) || `Part ${chunk.ord + 1}`,
      chunkOrds: [chunk.ord],
      value: chunk.value ?? 'medium',
      why: '',
    });
  }
  return out.sort((a, b) => a.chunkOrds[0] - b.chunkOrds[0]);
}

/** "Synaptic transmission (part 2 of 3)" → "Synaptic transmission". */
export function baseHeading(heading: string | null): string | null {
  return heading ? heading.replace(/\s*\(part \d+ of \d+\)$/, '').trim() || null : null;
}

/**
 * What the checkpoint shows when synthesis could not run: the chapters as
 * lessons, and no guess at a domain — the learner picks it.
 */
export function fallbackProposal(chunks: { ord: number; heading: string | null; digest: Digest | null }[], sourceName: string | null): ParseProposal {
  const lessons: ParseProposal['lessons'] = [];
  for (const chunk of chunks) {
    const name = baseHeading(chunk.heading) ?? chunk.digest?.title ?? `Part ${chunk.ord + 1}`;
    const last = lessons[lessons.length - 1];
    if (last && last.name === name) last.chunkOrds.push(chunk.ord);
    else lessons.push({ name, chunkOrds: [chunk.ord], value: chunk.digest?.value ?? 'medium', why: '' });
  }
  const concepts = new Map<string, ParseProposal['concepts'][number]>();
  for (const chunk of chunks) {
    for (const k of chunk.digest?.concepts ?? []) {
      const key = k.term.toLowerCase();
      if (!concepts.has(key) || (concepts.get(key)!.importance < k.importance)) {
        concepts.set(key, { term: k.term, kind: k.kind, importance: k.importance, definition: k.definition, aliases: [] });
      }
    }
  }
  return {
    domain: { existingId: null, newName: null, why: '' },
    deck: { existingId: null, newName: sourceName?.replace(/\.[a-z0-9]+$/i, '') ?? null, kind: 'closed', answerLanguage: null },
    overview: '',
    lessons,
    concepts: [...concepts.values()].sort((a, b) => b.importance - a.importance).slice(0, 150),
    themes: [],
  };
}

export async function synthesize(args: {
  chunks: ChunkIndex[];
  domains: DomainSketch[];
  sourceName: string | null;
}): Promise<StageOutcome<ParseProposal>> {
  const outcome = await runOnce({
    purpose: 'synthesize',
    model: PARSE_MODEL,
    timeoutMs: TIMEOUTS.synthesize,
    systemPrompt: SYNTH_SYSTEM,
    prompt: synthesisInput(args.chunks, args.domains, args.sourceName),
  });
  if (!outcome.ok) return outcome;
  const proposal = parseProposal(
    outcome.text,
    args.chunks.map((c) => ({ ord: c.ord, heading: c.heading, title: c.digest.title, value: c.digest.value })),
    {
      domainIds: new Set(args.domains.map((d) => d.id)),
      deckIds: new Set(args.domains.flatMap((d) => d.decks.map((k) => k.id))),
    },
  );
  return proposal
    ? { ok: true, value: proposal }
    : { ok: false, reason: 'unparseable', message: 'The plan for the document was not readable JSON.' };
}

/* ------------------------------------------------------------------ *
 * 3. Write
 * ------------------------------------------------------------------ */

const coreDraftSchema = z.object({
  cue: str.min(1).max(1000),
  answer: str.min(1).max(300),
  aliases: z.array(str.max(300)).max(8).catch([]),
  note: str.max(600).nullable().catch(null),
  kind: str.max(40).catch('vocab'),
  importance,
  confidence: z.coerce.number().catch(0.7).transform((n) => Math.min(1, Math.max(0, n))),
  span: str.max(800).catch(''),
});
export type CoreDraft = z.infer<typeof coreDraftSchema>;

const deepDraftSchema = z.object({
  question: str.min(1).max(1000),
  modelAnswer: str.min(1).max(2000),
  keyPoints: z.array(str.min(1).max(400)).min(1).max(8),
  buildsOn: z.array(str.min(1).max(300)).max(10).catch([]),
  form: str.max(40).catch('explain-mechanism'),
  importance,
  span: str.max(800).catch(''),
});
export type DeepDraft = z.infer<typeof deepDraftSchema>;

export interface Drafts {
  core: CoreDraft[];
  deep: DeepDraft[];
  /** Entries the schema refused. */
  invalid: number;
}

export function parseDrafts(text: string): Drafts | null {
  const raw = extractJson<Record<string, unknown>>(text);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const core = each(coreDraftSchema, raw.core);
  const deep = each(deepDraftSchema, raw.deep);
  const total = (Array.isArray(raw.core) ? raw.core.length : 0) + (Array.isArray(raw.deep) ? raw.deep.length : 0);
  return { core, deep, invalid: total - core.length - deep.length };
}

/** How much a part may yield, by how much core knowledge the survey found in it. */
export const DENSITY: Record<ChunkValue, { core: number; deep: number }> = {
  high: { core: 30, deep: 8 },
  medium: { core: 15, deep: 4 },
  low: { core: 6, deep: 2 },
};

const LANGUAGE_NAMES: Record<string, string> = {
  fr: 'French', ga: 'Irish', es: 'Spanish', de: 'German', it: 'Italian', pt: 'Portuguese', ar: 'Arabic',
  cy: 'Welsh', la: 'Latin', el: 'Greek', ru: 'Russian', ja: 'Japanese', zh: 'Chinese',
};

export interface WriteContext {
  overview: string;
  lessonName: string;
  heading: string | null;
  value: ChunkValue;
  focus: string | null;
  /** The whole document's key concepts, so a passing mention isn't re-taught as new. */
  globalConcepts: { term: string; importance: number }[];
  /** This part's own index from the survey. */
  localConcepts: SurveyConcept[];
  themes: ParseProposal['themes'];
  /** Live core terms already in the deck. */
  existingTerms: string[];
  answerLanguage: string | null;
  /** A second pass: write ONLY for these, which the first pass missed. */
  mustCoverOnly?: SurveyConcept[];
  /** Answers the first pass already drafted, not to be repeated. */
  alreadyDrafted?: string[];
}

/**
 * How much a part may yield: the floor by its value, raised to fit the
 * important concepts the survey found in it — a 30k-character part holding two
 * dense chapters needs more than a thin one rated the same.
 */
export function limitsFor(value: ChunkValue, concepts: SurveyConcept[]): { core: number; deep: number } {
  const base = DENSITY[value];
  const important = concepts.filter((c) => c.importance >= 3).length;
  return {
    core: Math.min(45, Math.max(base.core, Math.ceil(important * 1.25))),
    deep: Math.min(12, Math.max(base.deep, Math.ceil(important / 4))),
  };
}

export function writeInput(context: WriteContext, text: string): string {
  const limit = limitsFor(context.value, context.localConcepts);
  if (context.mustCoverOnly && context.mustCoverOnly.length > 0) {
    return [
      context.overview ? `DOCUMENT OVERVIEW\n${context.overview}` : '',
      `LESSON: ${context.lessonName}`,
      `SECOND PASS. A first pass over this part left out these important concepts. Write core items ONLY for these (one each, unless it truly fails the expert test), and at most 3 short-answer questions that connect them to the rest:\n${context.mustCoverOnly
        .map((c) => `- ${c.term} (${c.kind}, ${c.importance}) — ${c.definition}`)
        .join('\n')}`,
      context.answerLanguage ? `ANSWERS are typed in ${LANGUAGE_NAMES[context.answerLanguage] ?? context.answerLanguage}; cues are in English.` : '',
      `ALREADY DRAFTED OR IN THE DECK — do not repeat these answers (they may appear in buildsOn):\n${[...(context.alreadyDrafted ?? []), ...context.existingTerms].join('; ')}`,
      `SOURCE\n<<<\n${text}\n>>>`,
    ]
      .filter(Boolean)
      .join('\n\n');
  }
  const mustCover = context.localConcepts.filter((c) => c.importance >= 4);
  const lines = [
    context.overview ? `DOCUMENT OVERVIEW\n${context.overview}` : '',
    `LESSON: ${context.lessonName}${context.heading ? `\nPART: ${context.heading}` : ''}`,
    `This part is rated ${context.value}: write AT MOST ${limit.core} core items and ${limit.deep} short-answer questions (fewer is fine).`,
    context.focus ? `THE LEARNER'S FOCUS (prioritise this, and skip what it excludes): ${context.focus}` : '',
    context.answerLanguage
      ? `ANSWERS are typed in ${LANGUAGE_NAMES[context.answerLanguage] ?? context.answerLanguage}; cues are in English. Short-answer questions and their model answers are in English.`
      : '',
    context.globalConcepts.length
      ? `KEY CONCEPTS OF THE WHOLE DOCUMENT (global importance) — when one of these is the answer, use exactly this term:\n${context.globalConcepts
          .map((c) => `${c.term} [${c.importance}]`)
          .join('; ')}`
      : '',
    mustCover.length
      ? `MUST COVER — the most important concepts in this part, from an index of it (one core item each, unless already in the deck):\n${mustCover
          .map((c) => `- ${c.term} (${c.kind}, ${c.importance}) — ${c.definition}`)
          .join('\n')}`
      : '',
    context.localConcepts.some((c) => c.importance < 4)
      ? `ALSO IN THIS PART (lesser; include only if they pass the expert test and the limit allows):\n${context.localConcepts
          .filter((c) => c.importance < 4)
          .map((c) => `- ${c.term} (${c.kind}, ${c.importance}) — ${c.definition}`)
          .join('\n')}`
      : '',
    context.themes.length
      ? `THREADS RUNNING THROUGH THE DOCUMENT (good material for short-answer questions when this part touches them):\n${context.themes
          .map((t) => `- ${t.name}: ${t.connection}${t.concepts.length ? ` (${t.concepts.join(', ')})` : ''}`)
          .join('\n')}`
      : '',
    context.existingTerms.length
      ? `ALREADY IN THE LEARNER'S DECK — do NOT write core items with these answers (they may appear in buildsOn):\n${context.existingTerms.join('; ')}`
      : '',
    `SOURCE\n<<<\n${text}\n>>>`,
  ];
  return lines.filter(Boolean).join('\n\n');
}

export async function write(context: WriteContext, text: string): Promise<StageOutcome<Drafts>> {
  const outcome = await runOnce({
    purpose: 'write',
    model: PARSE_MODEL,
    timeoutMs: TIMEOUTS.write,
    systemPrompt: WRITE_SYSTEM,
    prompt: writeInput(context, text),
  });
  if (!outcome.ok) return outcome;
  const drafts = parseDrafts(outcome.text);
  return drafts ? { ok: true, value: drafts } : { ok: false, reason: 'unparseable', message: 'The drafted items were not readable JSON.' };
}

/* ------------------------------------------------------------------ *
 * 4. Edit
 * ------------------------------------------------------------------ */

const verdictSchema = z.object({
  id: str.regex(/^[cd]\d+$/),
  action: z.enum(['keep', 'fix', 'drop']),
  fields: z.record(z.string(), z.unknown()).catch({}).optional(),
  reason: str.max(400).catch('').optional(),
});
export type EditVerdict = z.infer<typeof verdictSchema>;

export function editInput(drafts: Drafts, context: Pick<WriteContext, 'overview' | 'lessonName' | 'existingTerms'>): string {
  const core = drafts.core.map(
    (c, i) =>
      `c${i}. cue: ${c.cue} | answer: ${c.answer}${c.aliases.length ? ` | aliases: ${c.aliases.join('; ')}` : ''}` +
      `${c.note ? ` | note: ${c.note}` : ''} | kind: ${c.kind} | span: "${c.span}"`,
  );
  const deep = drafts.deep.map(
    (d, i) =>
      `d${i}. question: ${d.question} | model answer: ${d.modelAnswer} | key points: ${d.keyPoints
        .map((p, n) => `${n + 1}) ${p}`)
        .join(' ')} | builds on: ${d.buildsOn.join('; ')} | span: "${d.span}"`,
  );
  return [
    context.overview ? `DOCUMENT OVERVIEW\n${context.overview}` : '',
    `LESSON: ${context.lessonName}`,
    context.existingTerms.length ? `TERMS ALREADY IN THE DECK (valid for builds on): ${context.existingTerms.join('; ')}` : '',
    `CORE ITEMS\n${core.join('\n') || '(none)'}`,
    `SHORT-ANSWER QUESTIONS\n${deep.join('\n') || '(none)'}`,
  ]
    .filter(Boolean)
    .join('\n\n');
}

export function parseVerdicts(text: string): EditVerdict[] | null {
  const raw = extractJson<Record<string, unknown>>(text);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  return each(verdictSchema, raw.verdicts);
}

const coreFix = coreDraftSchema.pick({ cue: true, answer: true, aliases: true, note: true }).partial();
const deepFix = deepDraftSchema.pick({ question: true, modelAnswer: true, keyPoints: true, buildsOn: true }).partial();

/** Applies the editor's verdicts. A fix whose fields don't validate is ignored, not applied half-way. */
export function applyVerdicts(drafts: Drafts, verdicts: EditVerdict[]): { drafts: Drafts; fixed: number; dropped: number } {
  const core = drafts.core.map((c) => ({ ...c })) as (CoreDraft | null)[];
  const deep = drafts.deep.map((d) => ({ ...d, keyPoints: [...d.keyPoints], buildsOn: [...d.buildsOn] })) as (DeepDraft | null)[];
  let fixed = 0;
  let dropped = 0;
  for (const verdict of verdicts) {
    const list = verdict.id[0] === 'c' ? core : deep;
    const index = Number(verdict.id.slice(1));
    if (!list[index]) continue;
    if (verdict.action === 'drop') {
      list[index] = null;
      dropped += 1;
    } else if (verdict.action === 'fix') {
      const parsed = (verdict.id[0] === 'c' ? coreFix : deepFix).safeParse(verdict.fields ?? {});
      if (!parsed.success) continue;
      const patch = Object.fromEntries(Object.entries(parsed.data).filter(([, v]) => v !== undefined));
      if (Object.keys(patch).length === 0) continue;
      list[index] = { ...(list[index] as object), ...patch } as never;
      fixed += 1;
    }
  }
  return {
    drafts: {
      core: core.filter((c): c is CoreDraft => c !== null),
      deep: deep.filter((d): d is DeepDraft => d !== null),
      invalid: drafts.invalid,
    },
    fixed,
    dropped,
  };
}

export async function edit(
  drafts: Drafts,
  context: Pick<WriteContext, 'overview' | 'lessonName' | 'existingTerms'>,
): Promise<StageOutcome<{ drafts: Drafts; fixed: number; dropped: number }>> {
  if (drafts.core.length === 0 && drafts.deep.length === 0) return { ok: true, value: { drafts, fixed: 0, dropped: 0 } };
  const outcome = await runOnce({
    purpose: 'edit',
    model: PARSE_MODEL,
    timeoutMs: TIMEOUTS.edit,
    systemPrompt: EDIT_SYSTEM,
    prompt: editInput(drafts, context),
  });
  if (!outcome.ok) return outcome;
  const verdicts = parseVerdicts(outcome.text);
  if (!verdicts) return { ok: false, reason: 'unparseable', message: "The editor's reply was not readable JSON." };
  return { ok: true, value: applyVerdicts(drafts, verdicts) };
}
