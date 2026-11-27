import type {
  CefrLevel, LevelCentre, LevelLang, LevelPaper, LevelSitting, LevelStanding, PaperContent,
  PaperSection, SectionResult, SittingBundle, SittingResult, TaskResult,
} from '../../shared/levels.ts';
import { CEFR_LEVELS } from '../../shared/levels.ts';
import { claudeUsable } from '../ai/credentials.ts';
import {
  markProduction, recheckShortAnswers, writePlacementBlock, writeSection, type Written,
} from '../ai/levels.ts';
import * as store from '../store.ts';
import { BLUEPRINT_VERSION, LANGUAGES, LEVEL_LANGS, blueprintFor, nextLevel } from './blueprints.ts';
import {
  examResult, markObjective, placementResult, productionResult, responseFor, sectionResult, withoutKeys,
} from './mark.ts';

/**
 * The Testing Centre's moving parts: writing a paper in the background,
 * marking a sitting, and working out where each language stands.
 */

/* ------------------------------------------------------------------ *
 * Writing papers
 * ------------------------------------------------------------------ */

/** Papers being written right now, so a second click cannot start a second writer. */
const writing = new Set<string>();

/** Opus calls at once. Two keeps a five-paper exam under ten minutes without eating the usage window. */
const CONCURRENCY = 2;

type Job = { id: string; label: string; run: () => Promise<Written<PaperSection>> };

function jobsFor(paper: LevelPaper): Job[] {
  if (paper.kind === 'placement') {
    return LANGUAGES[paper.lang].levels.map((level) => ({
      id: level, label: level, run: () => writePlacementBlock(paper.lang, level),
    }));
  }
  const blueprint = blueprintFor(paper.lang, paper.level!)!;
  // Subjects of this language's recent papers, so two sittings do not share a theme.
  const used = store
    .recentPaperLabels(paper.lang)
    .flatMap((c) => c.sections.flatMap((s) => s.tasks.flatMap((t) => t.documents.map((d) => d.label))))
    .filter((label) => label.length > 12)
    .slice(0, 20);
  return blueprint.sections.map((section) => ({
    id: section.id, label: section.title, run: () => writeSection(blueprint, section, used),
  }));
}

export function startPaper(lang: LevelLang, kind: 'level' | 'placement', level: CefrLevel | null): LevelPaper {
  const existing = store.openLevelPapers(lang).find((p) => p.kind === kind && p.level === level);
  if (existing) {
    if (existing.status === 'failed') void resumePaper(existing.id);
    return store.getLevelPaper(existing.id)!;
  }
  const paper = store.createLevelPaper({ lang, kind, level, blueprintVersion: BLUEPRINT_VERSION });
  void resumePaper(paper.id);
  return store.getLevelPaper(paper.id)!;
}

/** Writes whatever sections the paper still lacks. Safe to call again after a failure. */
export async function resumePaper(id: string): Promise<void> {
  const paper = store.getLevelPaper(id);
  if (!paper || paper.status === 'ready' || writing.has(id)) return;
  writing.add(id);
  try {
    const jobs = jobsFor(paper);
    const content = store.levelPaperContent(id);
    const done = () => content.sections.length;
    const progress = () => `${done()} of ${jobs.length} ${paper.kind === 'placement' ? 'levels' : 'papers'} written`;
    store.updateLevelPaper(id, { status: 'generating', error: null, progress: progress() });

    const queue = jobs.filter((job) => !content.sections.some((s) => s.id === job.id));
    let stop: string | null = null;
    const failed: string[] = [];

    const worker = async () => {
      for (;;) {
        const job = queue.shift();
        if (!job || stop) return;
        let outcome = await job.run();
        // One more try for an unusable reply or a blip. A used-up window or a
        // missing login will not fix itself in a minute, so those stop at once.
        if (!outcome.ok && (outcome.reason === 'invalid' || outcome.reason === 'failed' || outcome.reason === 'timeout')) {
          outcome = await job.run();
        }
        if (outcome.ok) {
          content.sections.push(outcome.value);
          store.updateLevelPaper(id, { content, progress: progress() });
        } else if (outcome.reason === 'rate_limited' || outcome.reason === 'not_authenticated') {
          stop = outcome.message;
        } else {
          failed.push(`${job.label}: ${outcome.message}`);
        }
      }
    };
    await Promise.all(Array.from({ length: CONCURRENCY }, worker));

    if (stop || failed.length > 0) {
      store.updateLevelPaper(id, {
        status: 'failed', progress: progress(),
        error: stop ?? `Could not write ${failed.join(' ')} What was written is kept.`,
      });
      return;
    }
    // Sections finish out of order; the paper is sat in the exam's order.
    const order = jobs.map((j) => j.id);
    content.sections.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
    store.updateLevelPaper(id, { status: 'ready', content, progress: null, error: null });
  } catch (err) {
    store.updateLevelPaper(id, { status: 'failed', error: (err as Error).message });
  } finally {
    writing.delete(id);
  }
}

export function recoverLevelPapersOnBoot(): number {
  return store.failInterruptedLevelPapers();
}

/* ------------------------------------------------------------------ *
 * Sitting and marking
 * ------------------------------------------------------------------ */

export function bundleFor(sitting: LevelSitting): SittingBundle {
  const content = store.levelPaperContent(sitting.paperId);
  return {
    sitting,
    language: LANGUAGES[sitting.lang],
    blueprint: sitting.level && sitting.kind === 'level' ? blueprintFor(sitting.lang, sitting.level) : null,
    // The key is released with the marks, not before.
    content: sitting.status === 'in_progress' ? withoutKeys(content) : content,
  };
}

const MARKERS_AT_ONCE = 3;

/**
 * Marks a sitting. Objective questions are matched at once; writing and
 * speaking go to the marker. A production the marker could not be reached for
 * stays UNMARKED — the sitting is left "submitted" and can be marked again
 * later — because a zero for a letter nobody read would be a wrong result.
 * Tasks already marked on an earlier pass are kept as they were.
 */
export async function markSitting(id: string): Promise<LevelSitting> {
  const sitting = store.getLevelSitting(id);
  if (!sitting) throw new Error('No such sitting');
  if (sitting.status === 'marked') return sitting;

  const content = store.levelPaperContent(sitting.paperId);
  if (sitting.kind === 'placement') {
    store.recordSittingResult(id, placementResult(content, sitting.answers), true);
    return store.getLevelSitting(id)!;
  }

  const blueprint = blueprintFor(sitting.lang, sitting.level!)!;
  const earlier = new Map<string, TaskResult>();
  for (const s of sitting.result?.sections ?? []) for (const t of s.tasks) if (!t.unmarked) earlier.set(t.taskId, t);

  // Pass 1: everything that can be matched, collecting short answers worth a second look.
  const doubtful: Parameters<typeof recheckShortAnswers>[1] = [];
  const objective = (overruled: ReadonlySet<string>) => {
    const out = new Map<string, TaskResult>();
    for (const section of blueprint.sections) {
      const paperSection = content.sections.find((s) => s.id === section.id);
      for (const task of section.tasks) {
        const paperTask = paperSection?.tasks.find((t) => t.id === task.id);
        if (!paperTask || task.format === 'writing' || task.format === 'speaking') continue;
        const outcome = markObjective(task, paperTask, sitting.answers, sitting.lang, overruled);
        out.set(task.id, outcome.result);
        if (overruled.size === 0) doubtful.push(...outcome.doubtful);
      }
    }
    return out;
  };
  let results = objective(new Set());
  if (!sitting.result && doubtful.length > 0 && claudeUsable()) {
    const accept = await recheckShortAnswers(sitting.lang, doubtful);
    if (accept.size > 0) results = objective(accept);
  } else if (sitting.result) {
    // A re-mark only chases unmarked productions; objective marks stand as first given.
    for (const [taskId, result] of earlier) if (result.items) results.set(taskId, result);
  }

  // Pass 2: productions.
  const pending: (() => Promise<void>)[] = [];
  for (const section of blueprint.sections) {
    const paperSection = content.sections.find((s) => s.id === section.id);
    for (const task of section.tasks) {
      const paperTask = paperSection?.tasks.find((t) => t.id === task.id);
      if (!paperTask || (task.format !== 'writing' && task.format !== 'speaking')) continue;
      const kept = earlier.get(task.id);
      if (kept) { results.set(task.id, kept); continue; }
      const responses = responseFor(paperTask, sitting.answers);
      if (responses.every((r) => r === '')) {
        results.set(task.id, { taskId: task.id, earned: 0, marks: task.marks, feedback: 'Not attempted.' });
        continue;
      }
      pending.push(async () => {
        const marked = claudeUsable() ? await markProduction({ blueprint, section, task, paper: paperTask, responses }) : null;
        results.set(task.id, marked
          ? productionResult(task, task.id, marked.criteria, marked.feedback)
          : { taskId: task.id, earned: 0, marks: task.marks, unmarked: true });
      });
    }
  }
  const worker = async () => { for (let job = pending.shift(); job; job = pending.shift()) await job(); };
  await Promise.all(Array.from({ length: MARKERS_AT_ONCE }, worker));

  const sections: SectionResult[] = blueprint.sections.map((section) =>
    sectionResult(blueprint, section.id, section.tasks.map((t) => results.get(t.id) ?? { taskId: t.id, earned: 0, marks: t.marks })));
  const result: SittingResult = examResult(blueprint, sections);
  const fullyMarked = !sections.some((s) => s.tasks.some((t) => t.unmarked));
  store.recordSittingResult(id, result, fullyMarked);
  return store.getLevelSitting(id)!;
}

/* ------------------------------------------------------------------ *
 * Standings
 * ------------------------------------------------------------------ */

const rank = (level: CefrLevel | null) => (level ? CEFR_LEVELS.indexOf(level) : -1);

export function standingFor(lang: LevelLang): LevelStanding {
  const language = LANGUAGES[lang];
  const sittings = store.levelSittings(lang);
  const marked = sittings.filter((s) => s.status === 'marked');

  const certified = marked
    .filter((s) => s.kind === 'level' && s.result?.passed && s.level)
    .map((s) => s.level!)
    .sort((a, b) => rank(b) - rank(a))[0] ?? null;

  const placement = marked.find((s) => s.kind === 'placement') ?? null;
  const placed = placement?.result?.placedLevel ?? null;

  // A pass moves you to the level above it. With no pass yet, the exam to sit
  // is the one the placement points at — a placement is an estimate to be
  // confirmed, not a certificate — and failing both, the first rung.
  let next: CefrLevel | null;
  if (certified && rank(certified) >= rank(placed)) next = nextLevel(lang, certified);
  else if (placed) next = language.levels.includes(placed) ? placed : language.levels[language.levels.length - 1];
  else next = language.levels[0];

  return {
    language, certified, placed, placedAt: placement?.submittedAt ?? null, next,
    papers: store.openLevelPapers(lang),
    openSittings: sittings
      .filter((s) => s.status !== 'marked')
      .map(({ id, kind, level, status, startedAt, pendingMarking }) => ({ id, kind, level, status, startedAt, pendingMarking })),
    history: marked.slice(0, 12).map(({ id, kind, level, submittedAt, result }) => ({
      id, kind, level, submittedAt,
      // The front page needs the outcome, not every question.
      result: result ? { ...result, sections: result.sections.map((s) => ({ ...s, tasks: [] })) } : null,
    })),
  };
}

export function centre(): LevelCentre {
  return { aiAvailable: claudeUsable(), standings: LEVEL_LANGS.map(standingFor) };
}

export function emptyContent(): PaperContent {
  return { sections: [] };
}
