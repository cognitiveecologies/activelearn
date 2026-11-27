import type {
  CefrLevel, CriterionMark, LevelExamBlueprint, LevelLang, LevelTaskBlueprint, PaperContent,
  PaperTask, PlacementBlock, SectionResult, SittingAnswers, SittingResult, TaskResult,
} from '../../shared/levels.ts';

/**
 * Marking a level exam. Everything here is deterministic and pure: objective
 * questions are matched, marks are weighted, the awarding body's pass rule is
 * applied. The two places a model has a say — a short answer worded another
 * way, and a piece of writing or speech — arrive here already decided
 * (`accepted` ids, criterion marks) from server/ai/levels.ts.
 */

const PUNCT = /[\p{P}\p{S}]+/gu;
const MARKS = /\p{M}+/gu;

/** Case, punctuation and spacing never decide an answer. */
export function tidy(text: string, lang: LevelLang): string {
  let out = text.normalize('NFC').toLocaleLowerCase(lang);
  // Arabic is written without its vowels, so they never count; tatweel is decoration.
  if (lang === 'ar') out = out.normalize('NFD').replace(MARKS, '').replace(/ـ/g, '').normalize('NFC');
  return out.replace(/[’‘`]/g, "'").replace(PUNCT, (m) => (m === "'" || m === '-' ? m : ' ')).replace(/\s+/g, ' ').trim();
}

/** For listening and reading answers, where the exams forgive spelling: accents folded too. */
export function loose(text: string, lang: LevelLang): string {
  return tidy(text, lang).normalize('NFD').replace(MARKS, '').replace(/['-]/g, ' ').replace(/\s+/g, ' ').trim();
}

function editDistance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const keep = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = keep;
    }
  }
  return row[b.length];
}

/**
 * gap — the word itself is what is tested, so spelling and accents count.
 * short — "spelling inaccuracies are accepted as long as the words are
 * recognisable" (TEG, WJEC): accents are folded and one slip per ~6 letters
 * is forgiven.
 */
export function matches(given: string, accepted: string[], format: 'short' | 'gap', lang: LevelLang): boolean {
  if (format === 'gap') {
    const g = tidy(given, lang);
    return g !== '' && accepted.some((a) => tidy(a, lang) === g);
  }
  const g = loose(given, lang);
  if (g === '') return false;
  return accepted.some((a) => {
    const want = loose(a, lang);
    if (want === g) return true;
    // Digits are never "nearly" right.
    if (/\d/.test(want) || /\d/.test(g)) return false;
    return want.length >= 5 && editDistance(want, g) <= Math.floor(want.length / 6);
  });
}

export function wordCount(text: string): number {
  return text.trim() === '' ? 0 : text.trim().split(/\s+/u).length;
}

/** What was written or said for a production task: the text, or each speaking turn in order. */
export function responseFor(task: PaperTask, answers: SittingAnswers): string[] {
  if (task.turns && task.turns.length > 0) {
    return task.turns.map((_, i) => String(answers[`${task.id}#${i}`] ?? '').trim());
  }
  return [String(answers[task.id] ?? '').trim()];
}

export interface ObjectiveOutcome {
  result: TaskResult;
  /** Short answers that did not match the key and are worth a second look. */
  doubtful: { itemId: string; prompt: string; accepted: string[]; given: string }[];
}

export function markObjective(
  blueprint: LevelTaskBlueprint, task: PaperTask, answers: SittingAnswers, lang: LevelLang,
  /** Item ids a second marker accepted despite not matching the key. */
  overruled: ReadonlySet<string> = new Set(),
): ObjectiveOutcome {
  const doubtful: ObjectiveOutcome['doubtful'] = [];
  const items = task.items.map((item) => {
    const raw = answers[item.id];
    if (item.options) {
      const chosen = typeof raw === 'number' ? raw : -1;
      return {
        id: item.id, correct: chosen === item.answer,
        given: item.options[chosen] ?? '', right: item.options[item.answer ?? 0] ?? '',
      };
    }
    const given = String(raw ?? '').trim();
    const accepted = item.accepted ?? [];
    let correct = matches(given, accepted, blueprint.format === 'gap' ? 'gap' : 'short', lang);
    if (!correct && overruled.has(item.id)) correct = true;
    if (!correct && given !== '' && blueprint.format === 'short') {
      doubtful.push({ itemId: item.id, prompt: item.prompt, accepted, given });
    }
    return { id: item.id, correct, given, right: accepted[0] ?? '' };
  });
  const right = items.filter((i) => i.correct).length;
  const earned = items.length === 0 ? 0 : (blueprint.marks * right) / items.length;
  return { result: { taskId: task.id, earned, marks: blueprint.marks, items }, doubtful };
}

export function productionResult(blueprint: LevelTaskBlueprint, taskId: string, criteria: CriterionMark[], feedback: string): TaskResult {
  const max = criteria.reduce((sum, c) => sum + c.max, 0);
  const got = criteria.reduce((sum, c) => sum + Math.max(0, Math.min(c.max, c.score)), 0);
  return { taskId, earned: max === 0 ? 0 : (blueprint.marks * got) / max, marks: blueprint.marks, criteria, feedback };
}

const round1 = (n: number) => Math.round(n * 10) / 10;

/** Task marks are relative within a paper; the paper is then scaled to its share of the exam. */
export function sectionResult(blueprint: LevelExamBlueprint, sectionId: string, tasks: TaskResult[]): SectionResult {
  const section = blueprint.sections.find((s) => s.id === sectionId)!;
  const raw = tasks.reduce((sum, t) => sum + t.marks, 0);
  const got = tasks.reduce((sum, t) => sum + (t.unmarked ? 0 : t.earned), 0);
  const earned = raw === 0 ? 0 : round1((section.marks * got) / raw);
  return {
    sectionId, earned, marks: section.marks, tasks,
    belowMinimum: section.minMarks !== undefined && earned < section.minMarks,
  };
}

/** The awarding body's rule: the total, each paper's floor, and (DELE) each group. */
export function examResult(blueprint: LevelExamBlueprint, sections: SectionResult[]): SittingResult {
  const earned = round1(sections.reduce((sum, s) => sum + s.earned, 0));
  const failReasons: string[] = [];
  const title = (id: string) => blueprint.sections.find((s) => s.id === id)?.title ?? id;

  if (earned < blueprint.passMarks) {
    failReasons.push(`${earned} out of ${blueprint.totalMarks} — the pass mark is ${blueprint.passMarks}.`);
  }
  for (const s of sections) {
    const floor = blueprint.sections.find((b) => b.id === s.sectionId)?.minMarks;
    if (floor !== undefined && s.earned < floor) {
      failReasons.push(`${title(s.sectionId)}: ${s.earned} out of ${round1(s.marks)}, below the minimum of ${floor}.`);
    }
  }
  for (const group of blueprint.groups ?? []) {
    const got = round1(sections.filter((s) => group.sectionIds.includes(s.sectionId)).reduce((sum, s) => sum + s.earned, 0));
    if (got < group.minMarks) failReasons.push(`${group.name}: ${got}, below the ${group.minMarks} needed.`);
  }

  const passed = failReasons.length === 0;
  const pct = (earned / blueprint.totalMarks) * 100;
  const band = passed
    ? [...(blueprint.bands ?? [])].sort((a, b) => b.from - a.from).find((b) => pct >= b.from)?.label ?? 'Pass'
    : null;
  return { earned, total: blueprint.totalMarks, passed, band, failReasons, sections };
}

/* ------------------------------------------------------------------ *
 * Placement
 * ------------------------------------------------------------------ */

export const PLACEMENT_HOLD = 0.6;

/**
 * A level is held at 60% of its block, and the ladder is climbed from the
 * bottom: the placement is the last level held before the first one that is
 * not. A lucky run at C1 above a failed B1 places nobody at C1.
 */
export function placementResult(content: PaperContent, answers: SittingAnswers): SittingResult {
  const blocks: PlacementBlock[] = [];
  const sections: SectionResult[] = [];
  for (const section of content.sections) {
    const items = section.tasks.flatMap((t) => t.items);
    const marked = items.map((item) => {
      const chosen = typeof answers[item.id] === 'number' ? (answers[item.id] as number) : -1;
      return {
        id: item.id, correct: chosen === item.answer,
        given: item.options?.[chosen] ?? '', right: item.options?.[item.answer ?? 0] ?? '',
      };
    });
    const correct = marked.filter((m) => m.correct).length;
    blocks.push({ level: section.id as CefrLevel, correct, total: items.length });
    sections.push({
      sectionId: section.id, earned: correct, marks: items.length, belowMinimum: false,
      tasks: section.tasks.map((t) => ({
        taskId: t.id, marks: t.items.length,
        items: marked.filter((m) => t.items.some((i) => i.id === m.id)),
        earned: marked.filter((m) => m.correct && t.items.some((i) => i.id === m.id)).length,
      })),
    });
  }

  let placedLevel: CefrLevel | null = null;
  for (const block of blocks) {
    if (block.total === 0 || block.correct / block.total < PLACEMENT_HOLD) break;
    placedLevel = block.level;
  }
  return {
    earned: blocks.reduce((sum, b) => sum + b.correct, 0),
    total: blocks.reduce((sum, b) => sum + b.total, 0),
    passed: placedLevel !== null, band: null, failReasons: [], sections, blocks, placedLevel,
  };
}

/** The paper as the candidate may see it: no answer keys. */
export function withoutKeys(content: PaperContent): PaperContent {
  return {
    sections: content.sections.map((s) => ({
      ...s,
      tasks: s.tasks.map((t) => ({
        ...t,
        items: t.items.map(({ answer: _answer, accepted: _accepted, ...rest }) => rest),
      })),
    })),
  };
}
