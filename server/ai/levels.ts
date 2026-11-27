import { randomInt } from 'node:crypto';
import { z } from 'zod';

import type {
  CefrLevel, CriterionMark, LevelExamBlueprint, LevelLang, LevelSectionBlueprint,
  LevelTaskBlueprint, PaperSection, PaperTask,
} from '../../shared/levels.ts';
import { isAudioTask } from '../../shared/levels.ts';
import { LANGUAGES, LANGUAGE_NOTES, LEVEL_SCOPE } from '../levels/blueprints.ts';
import { wordCount } from '../levels/mark.ts';
import { PARSE_MODEL, extractJson } from './client.ts';
import { runOnce, type RunOutcome } from './runtime.ts';

/**
 * Every Claude call the Testing Centre makes: writing a paper to a blueprint,
 * and marking what cannot be marked by matching.
 *
 * Papers are written by Opus — a wrong mutation in an Irish answer key is a
 * wrong mark later — one call per paper of the exam, so a failure costs one
 * section and a retry redoes only that. Marking is Sonnet.
 *
 * As everywhere in this app: the JSON shape is asked for in the prompt,
 * recovered with extractJson and validated with Zod, and what the prompt asks
 * for is then enforced in code (item counts, one right option, no duplicate
 * options) rather than trusted.
 */

export const PAPER_MODEL = PARSE_MODEL;
export const MARK_MODEL = 'sonnet';

const PAPER_TIMEOUT_MS = 12 * 60_000;
const MARK_TIMEOUT_MS = 3 * 60_000;

export type Failure = Extract<RunOutcome, { ok: false }>;
export type Written<T> = { ok: true; value: T } | { ok: false; reason: Failure['reason'] | 'invalid'; message: string };

/* ------------------------------------------------------------------ *
 * Writing a paper
 * ------------------------------------------------------------------ */

const itemSchema = z.object({
  doc: z.number().int().min(0).optional().nullable(),
  prompt: z.string().min(1),
  options: z.array(z.string().min(1)).optional().nullable(),
  answer: z.number().int().min(0).optional().nullable(),
  accepted: z.array(z.string().min(1)).optional().nullable(),
});

const taskSchema = z.object({
  id: z.string(),
  instructions: z.string().min(1),
  instructionsEn: z.string().default(''),
  documents: z.array(z.object({ label: z.string().default(''), text: z.string().min(1) })).default([]),
  items: z.array(z.unknown()).default([]),
  prompt: z.string().optional().nullable(),
  turns: z.array(z.string().min(1)).optional().nullable(),
});

const FORMAT_RULES: Record<LevelTaskBlueprint['format'], string> = {
  mcq: '"items": exactly the number asked. Each has "prompt", "options" (3 or 4 as the brief says; for a matching task every item carries the same full option list) and "answer" (the index of the one right option). Exactly one option is defensibly right; the others are plausible to someone who half-understood. "doc" is the index of the document the question is about.',
  short: '"items": exactly the number asked. Each has "prompt" and "accepted": EVERY wording a marker would accept (2 to 6 — synonyms, with and without the article, digits and words for a number). Answers are a word, a number or a short phrase.',
  gap: 'Put the text in "documents" with each gap written as (1) ____ , (2) ____ … "items": one per gap, "prompt" being the sentence containing that gap (with the gap shown as ____), and "accepted" every single word that is right there, correctly spelt and mutated.',
  writing: 'No items. "prompt" is the complete task exactly as printed on the paper: the situation, who you are writing to, the points to cover, and the word count. Any source material the task needs goes in "documents", written out in full.',
  speaking: 'No items. "turns": exactly the number asked — each is what the examiner says or shows at that point, in the exam\'s language, in order. Any card, text or scene the candidate is given goes in "documents" in full. A picture is replaced by a concrete written description of the scene.',
};

function sectionPrompt(blueprint: LevelExamBlueprint, section: LevelSectionBlueprint, avoid: string): string {
  const language = LANGUAGES[blueprint.lang];
  const tasks = section.tasks
    .map((t) =>
      `- id "${t.id}" — ${t.title} — format ${t.format}, ${t.format === 'speaking' ? `${t.items} examiner turn(s)` : t.format === 'writing' ? `one task${t.words ? `, ${t.words[0]}–${t.words[1]} words expected` : ''}` : `${t.items} questions`}.\n  ${t.brief}`)
    .join('\n');
  const heard = section.tasks.filter((_, i) => isAudioTask(section, i));
  const audioRule = heard.length === 0 ? '' :
    `- LISTENING${heard.length === section.tasks.length ? '' : ` (tasks ${heard.map((t) => `"${t.id}"`).join(', ')} only)`}: each document is the SCRIPT of a recording and will be spoken aloud by a speech synthesiser, never shown. Write it for the ear: natural spoken language, no headings, no stage directions, no brackets. A conversation is written one turn per line as "Name: what they say". Questions follow the order of the recording and never quote it word for word.\n`;
  const formats = [...new Set(section.tasks.map((t) => t.format))].map((f) => `${f}: ${FORMAT_RULES[f]}`).join('\n');

  return `Write the "${section.nativeTitle}" (${section.title}) paper of a ${blueprint.exam} examination in ${language.name}.

LEVEL ${blueprint.level} — ${LEVEL_SCOPE[blueprint.level]}

LANGUAGE — ${LANGUAGE_NOTES[blueprint.lang]}

The real paper lasts ${section.minutes} minutes. Its tasks, which you must follow exactly:
${tasks}

RULES
- Pitch everything at ${blueprint.level}: texts, questions and options must be what ${blueprint.body} would set at this level — not easier, and never needing language from a higher level to understand the question itself.
- Text lengths as the real exam: follow the brief; where it gives none, write what a candidate could handle in the time.
- Fresh, specific, realistic content: named people, places, times, prices. Vary the themes across tasks.${avoid}
- Exactly one option or accepted answer set is correct. Before answering, test each option against the question and reject any item where a second option is also defensible (gender or number agreement with an unspecified subject, two synonyms, two valid tenses).
- A question must be answerable only from its document, never from general knowledge or from the wording of the options.
${audioRule}- "instructions" is the rubric in ${language.name} as printed on the real paper; "instructionsEn" is the same in English, one sentence.
- The language must be flawless. Reread every sentence, option and accepted answer for grammar and spelling before you answer.

FORMATS
${formats}

Reply with strict JSON only — no prose, no code fence:
{"tasks":[{"id":"…","instructions":"…","instructionsEn":"…","documents":[{"label":"…","text":"…"}],"items":[{"doc":0,"prompt":"…","options":["…"],"answer":0,"accepted":["…"]}],"prompt":"…","turns":["…"]}]}
Include only the fields a task's format uses. One entry in "tasks" per task above, same ids, same order.`;
}

function shuffled<T>(list: T[]): T[] {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** Models favour a position for the right answer; the order is redrawn here. */
function redraw(options: string[], answer: number): { options: string[]; answer: number } {
  // A matching task repeats one long option list on every item: reordering it
  // per item would make the paper unreadable, and its key is not positional.
  if (options.length > 4) return { options, answer };
  const order = shuffled(options.map((_, i) => i));
  return { options: order.map((i) => options[i]), answer: order.indexOf(answer) };
}

/**
 * Enforces a task's shape. Returns null when what came back cannot be used:
 * too few usable questions, a missing prompt, too few turns.
 */
export function cleanTask(blueprint: LevelTaskBlueprint, raw: z.infer<typeof taskSchema>): PaperTask | null {
  const base: PaperTask = {
    id: blueprint.id,
    instructions: raw.instructions.trim(),
    instructionsEn: raw.instructionsEn.trim(),
    documents: raw.documents.map((d) => ({ label: d.label.trim(), text: d.text.trim() })),
    items: [],
  };

  if (blueprint.format === 'writing') {
    if (!raw.prompt || raw.prompt.trim().length < 20) return null;
    return { ...base, prompt: raw.prompt.trim() };
  }
  if (blueprint.format === 'speaking') {
    const turns = (raw.turns ?? []).map((t) => t.trim()).filter(Boolean).slice(0, blueprint.items);
    if (turns.length < Math.max(1, Math.ceil(blueprint.items * 0.6))) return null;
    return { ...base, prompt: raw.prompt?.trim() || undefined, turns };
  }

  const items: PaperTask['items'] = [];
  for (const candidate of raw.items) {
    const parsed = itemSchema.safeParse(candidate);
    if (!parsed.success) continue;
    const item = parsed.data;
    const doc = typeof item.doc === 'number' && item.doc < base.documents.length ? item.doc : undefined;
    if (blueprint.format === 'mcq') {
      const options = (item.options ?? []).map((o) => o.trim());
      const distinct = new Set(options.map((o) => o.toLocaleLowerCase())).size === options.length;
      if (options.length < 2 || !distinct || typeof item.answer !== 'number' || item.answer >= options.length) continue;
      items.push({ id: '', doc, prompt: item.prompt.trim(), ...redraw(options, item.answer) });
    } else {
      const accepted = [...new Set((item.accepted ?? []).map((a) => a.trim()).filter(Boolean))];
      if (accepted.length === 0) continue;
      items.push({ id: '', doc, prompt: item.prompt.trim(), accepted });
    }
  }
  const kept = items.slice(0, blueprint.items).map((item, i) => ({ ...item, id: `${blueprint.id}.q${i + 1}` }));
  // A few lost questions are survivable — marks are shared over those kept —
  // but a task missing a third of its questions is not the task.
  if (kept.length < Math.ceil(blueprint.items * 0.7)) return null;
  return { ...base, items: kept };
}

export async function writeSection(
  blueprint: LevelExamBlueprint, section: LevelSectionBlueprint, avoidThemes: string[] = [],
): Promise<Written<PaperSection>> {
  const avoid = avoidThemes.length > 0 ? ` Do not reuse these subjects from earlier papers: ${avoidThemes.join('; ')}.` : '';
  const outcome = await runOnce({
    purpose: 'write',
    model: PAPER_MODEL,
    timeoutMs: PAPER_TIMEOUT_MS,
    systemPrompt:
      `You are a senior item writer for ${blueprint.body}, setting official ${blueprint.exam} papers. ` +
      'You write complete, publishable examination papers with exact answer keys, and you reply with JSON only.',
    prompt: sectionPrompt(blueprint, section, avoid),
  });
  if (!outcome.ok) return outcome;

  const parsed = z.object({ tasks: z.array(z.unknown()) }).safeParse(extractJson<unknown>(outcome.text));
  if (!parsed.success) return { ok: false, reason: 'invalid', message: 'The paper came back in a shape that could not be read.' };

  const tasks: PaperTask[] = [];
  for (const wanted of section.tasks) {
    const raw = parsed.data.tasks
      .map((t) => taskSchema.safeParse(t))
      .find((t) => t.success && t.data.id === wanted.id);
    const clean = raw?.success ? cleanTask(wanted, raw.data) : null;
    if (!clean) return { ok: false, reason: 'invalid', message: `"${wanted.title}" came back incomplete.` };
    tasks.push(clean);
  }
  return { ok: true, value: { id: section.id, tasks } };
}

/* ------------------------------------------------------------------ *
 * Placement
 * ------------------------------------------------------------------ */

export const PLACEMENT_ITEMS_PER_LEVEL = 10;

export async function writePlacementBlock(lang: LevelLang, level: CefrLevel): Promise<Written<PaperSection>> {
  const language = LANGUAGES[lang];
  const n = PLACEMENT_ITEMS_PER_LEVEL;
  const outcome = await runOnce({
    purpose: 'write',
    model: PAPER_MODEL,
    timeoutMs: PAPER_TIMEOUT_MS,
    systemPrompt:
      `You write placement tests for ${language.name} language schools, calibrated to the CEFR. You reply with JSON only.`,
    prompt: `Write the ${level} block of a ${language.name} placement test: ${n} four-option multiple-choice questions that a learner who has completed ${level} answers correctly and a learner one level below mostly cannot.

LEVEL ${level} — ${LEVEL_SCOPE[level]}

LANGUAGE — ${LANGUAGE_NOTES[lang]}

The mix, in this order:
- 4 grammar questions: a sentence with a gap (____) and four forms to choose from, each testing a structure first mastered at ${level}.
- 3 vocabulary questions: a sentence with a gap where only one word fits the meaning and collocation, using ${level} vocabulary.
- 3 reading questions: a text of ${level === 'A1' ? 'one or two' : level === 'A2' ? 'two or three' : 'three to five'} sentences in the prompt itself, followed by a question on what it means or implies.

RULES
- Everything is in ${language.name}: sentences, questions and options. No English.
- Exactly one option is right — test each against the sentence and drop any item where two work (e.g. gender agreement with an unspecified speaker); the three others are real forms or words that a weaker learner would plausibly pick.
- No question may be answerable by a learner two levels below, and none may need language above ${level} to understand.
- The language must be flawless. Check every option.

Reply with strict JSON only — no prose, no code fence:
{"items":[{"prompt":"…","options":["…","…","…","…"],"answer":0}]}`,
  });
  if (!outcome.ok) return outcome;

  const parsed = z.object({ items: z.array(z.unknown()) }).safeParse(extractJson<unknown>(outcome.text));
  if (!parsed.success) return { ok: false, reason: 'invalid', message: 'The block came back in a shape that could not be read.' };
  const task = cleanTask(
    { id: `${level}.1`, title: level, brief: '', format: 'mcq', items: n, marks: n },
    { id: `${level}.1`, instructions: level, instructionsEn: '', documents: [], items: parsed.data.items },
  );
  if (!task) return { ok: false, reason: 'invalid', message: `The ${level} block came back incomplete.` };
  return { ok: true, value: { id: level, tasks: [task] } };
}

/**
 * One more try after a blip (a timeout, an unreadable subprocess exit). A used
 * up window or a missing login will not fix itself in a moment, so those
 * return at once.
 */
async function withOneRetry(call: () => Promise<RunOutcome>): Promise<RunOutcome> {
  const first = await call();
  if (first.ok || first.reason === 'rate_limited' || first.reason === 'not_authenticated') return first;
  return call();
}

/* ------------------------------------------------------------------ *
 * Marking writing and speaking
 * ------------------------------------------------------------------ */

const WRITING_CRITERIA = ['Task fulfilment', 'Coherence and organisation', 'Range of vocabulary', 'Grammatical accuracy', 'Spelling and mechanics'];
const SPEAKING_CRITERIA = ['Task fulfilment', 'Development and interaction', 'Range of vocabulary', 'Grammatical accuracy'];
const CRITERION_MAX = 5;

const markSchema = z.object({
  scores: z.array(z.number().min(0).max(CRITERION_MAX)),
  feedback: z.string().max(1500),
});

export interface ProductionInput {
  blueprint: LevelExamBlueprint;
  section: LevelSectionBlueprint;
  task: LevelTaskBlueprint;
  paper: PaperTask;
  /** One entry for writing; one per examiner turn for speaking. */
  responses: string[];
}

/**
 * Marks one piece of writing or speech. The model scores each criterion 0–5
 * against the level's standard; the mark is counted from those scores, not
 * taken from an overall impression. null = could not be marked (Claude
 * unavailable or an unreadable reply), which the caller records as unmarked —
 * never as zero.
 */
export async function markProduction(input: ProductionInput): Promise<{ criteria: CriterionMark[]; feedback: string } | null> {
  const { blueprint, section, task, paper, responses } = input;
  const speaking = task.format === 'speaking';
  const names = speaking ? SPEAKING_CRITERIA : WRITING_CRITERIA;
  const language = LANGUAGES[blueprint.lang];
  const words = wordCount(responses.join(' '));

  const material = paper.documents.map((d) => `[${d.label || 'Document'}]\n${d.text}`).join('\n\n');
  const response = speaking && paper.turns
    ? paper.turns.map((turn, i) => `EXAMINER: ${turn}\nCANDIDATE: ${responses[i] || '(no answer)'}`).join('\n\n')
    : responses[0];

  const outcome = await withOneRetry(() => runOnce({
    purpose: 'judge',
    model: MARK_MODEL,
    timeoutMs: MARK_TIMEOUT_MS,
    systemPrompt:
      `You are a trained, standardised examiner for ${blueprint.exam} (${blueprint.body}). You mark strictly to the level: neither generous nor harsh. You reply with JSON only.`,
    prompt: `Mark this candidate's ${speaking ? 'speaking' : 'writing'} for ${blueprint.exam}, paper "${section.nativeTitle}", task "${task.title}".

THE TASK: ${task.brief}
${paper.prompt ? `AS PRINTED: ${paper.prompt}\n` : ''}${material ? `MATERIAL GIVEN TO THE CANDIDATE:\n${material}\n` : ''}
LEVEL ${blueprint.level} — ${LEVEL_SCOPE[blueprint.level]}

THE CANDIDATE'S ${speaking ? 'ANSWERS' : 'TEXT'} (${words} words${task.words ? `; ${task.words[0]}–${task.words[1]} expected` : ''}):
${response}

Score each criterion from 0 to ${CRITERION_MAX}, in this order: ${names.map((n, i) => `${i}. ${n}`).join('; ')}.
- 5: fully what examiners expect of a secure ${blueprint.level} candidate. 3: the pass standard at ${blueprint.level}, with noticeable weaknesses. 1: well below the level. 0: nothing creditable, off-task, or not in ${language.name}.
- Judge against ${blueprint.level}, not against a native speaker: errors in structures above the level cost little; errors in structures the level requires cost a lot.
- ${task.words ? `Under ${Math.round(task.words[0] * 0.6)} words, Task fulfilment cannot exceed 2.` : 'A one-word answer to a question that invites more cannot score above 2 for development.'}
${speaking ? '- These answers were dictated or typed: ignore punctuation, capitalisation and likely speech-recognition slips. Pronunciation and fluency are not being marked.\n' : ''}- Text copied from the material given earns nothing.

"feedback": 3 to 5 sentences in English for the candidate — what worked, then the specific errors that cost marks, quoting up to three of them with the correction.

Reply with strict JSON only — no prose, no code fence:
{"scores":[${names.map(() => 'n').join(',')}],"feedback":"…"}`,
  }));
  if (!outcome.ok) return null;

  const parsed = markSchema.safeParse(extractJson<unknown>(outcome.text));
  if (!parsed.success || parsed.data.scores.length !== names.length) return null;
  return {
    criteria: names.map((name, i) => ({ name, score: parsed.data.scores[i], max: CRITERION_MAX })),
    feedback: parsed.data.feedback.trim(),
  };
}

/* ------------------------------------------------------------------ *
 * A second look at short answers
 * ------------------------------------------------------------------ */

/**
 * Short answers that missed the key, checked once, in one call: "an tsiopa"
 * for "siopa" is right, and no key lists every wording. Returns the ids to
 * accept. On any failure nothing is overturned — the key stands.
 */
export async function recheckShortAnswers(
  lang: LevelLang,
  doubtful: { itemId: string; prompt: string; accepted: string[]; given: string }[],
): Promise<Set<string>> {
  if (doubtful.length === 0) return new Set();
  const outcome = await runOnce({
    purpose: 'judge',
    model: MARK_MODEL,
    timeoutMs: MARK_TIMEOUT_MS,
    systemPrompt: `You are marking short answers in a ${LANGUAGES[lang].name} comprehension paper. You reply with JSON only.`,
    prompt: `Each answer below did not match the answer key exactly. Decide whether a marker would still accept it: same meaning as an accepted answer, in ${LANGUAGES[lang].name}, with spelling slips forgiven as long as the words are recognisable. An answer in another language, a different fact, or a vaguer answer is not acceptable.

${doubtful.map((d, i) => `${i}. Question: ${d.prompt}\n   Accepted: ${d.accepted.join(' | ')}\n   Candidate: ${d.given}`).join('\n')}

Reply with strict JSON only: {"acceptable":[indices of the answers to accept]}`,
  });
  if (!outcome.ok) return new Set();
  const parsed = z.object({ acceptable: z.array(z.number().int().min(0)) }).safeParse(extractJson<unknown>(outcome.text));
  if (!parsed.success) return new Set();
  return new Set(parsed.data.acceptable.filter((i) => i < doubtful.length).map((i) => doubtful[i].itemId));
}
