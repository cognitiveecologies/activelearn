/**
 * The Testing Centre's domain: CEFR level exams and placement tests.
 *
 * A BLUEPRINT is the fixed shape of a real exam (DELF B1, DELE A2, TEG B1…):
 * its papers, their tasks, timings, weights and pass rule. A PAPER is one
 * generated instance of a blueprint — fresh texts and questions written to
 * that shape. A SITTING is the learner taking a paper.
 *
 * This is test mode: scores, clocks and pass marks are the point here, and
 * none of it touches the drill, FSRS, or the class app.
 */

export type CefrLevel = 'A1' | 'A2' | 'B1' | 'B2' | 'C1' | 'C2';
export const CEFR_LEVELS: readonly CefrLevel[] = ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'];

export type LevelLang = 'fr' | 'es' | 'ga' | 'cy' | 'ar';

export type LevelSkill = 'listening' | 'reading' | 'writing' | 'speaking' | 'use';

/**
 * mcq — pick one option (also covers matching: every item shares one option list).
 * short — a word, number or phrase, matched against accepted answers.
 * gap — one word in a gap; spelling counts.
 * writing / speaking — produced language, marked against criteria.
 */
export type LevelTaskFormat = 'mcq' | 'short' | 'gap' | 'writing' | 'speaking';

export interface LevelTaskBlueprint {
  id: string;
  title: string;
  /** What the real task is. Shown on the blueprint page and given to the paper writer. */
  brief: string;
  format: LevelTaskFormat;
  /** Questions (objective formats) or examiner turns (speaking). 1 for a writing task. */
  items: number;
  /** Raw marks, relative within the section. */
  marks: number;
  /** Expected length of a written or spoken answer, in words. */
  words?: [number, number];
  /** Preparation time the real exam allows before speaking. */
  prepSeconds?: number;
}

export interface LevelSectionBlueprint {
  id: string;
  skill: LevelSkill;
  title: string;
  /** The paper's name in the exam's own language. */
  nativeTitle: string;
  minutes: number;
  /** This paper's share of the exam total. */
  marks: number;
  /** A mark below this fails the exam whatever the total. */
  minMarks?: number;
  /** Listening only: how many times each recording is heard in the real exam. */
  plays?: number;
  tasks: LevelTaskBlueprint[];
}

export interface LevelExamBlueprint {
  lang: LevelLang;
  level: CefrLevel;
  /** "DELF B1" */
  exam: string;
  /** "France Éducation international" */
  body: string;
  totalMarks: number;
  passMarks: number;
  /** DELE's two groups: each must be passed on its own. */
  groups?: { name: string; sectionIds: string[]; minMarks: number }[];
  /** The pass rule in a sentence, as the awarding body states it. */
  passRule: string;
  /** Grade bands above a pass, where the exam has them. */
  bands?: { label: string; from: number }[];
  /** Where this sitting cannot be the real thing. Shown before starting. */
  caveats: string[];
  sections: LevelSectionBlueprint[];
}

export interface LevelLanguageInfo {
  lang: LevelLang;
  name: string;
  /** The exam family used for this language. */
  family: string;
  body: string;
  levels: CefrLevel[];
  /** BCP-47 tag for speech synthesis and recognition. */
  speechLang: string;
  rtl: boolean;
  /** How listening audio is produced: the system's voices, or the server (abair.ie). */
  audio: 'browser' | 'server' | 'none';
}

/* ------------------------------------------------------------------ *
 * Papers
 * ------------------------------------------------------------------ */

export interface PaperDocument {
  label: string;
  /** A reading text, or the script of a recording (never rendered for listening). */
  text: string;
}

export interface PaperItem {
  id: string;
  /** Index into the task's documents this question is about. */
  doc?: number;
  prompt: string;
  options?: string[];
  /** mcq: index of the right option. Withheld from the client until marked. */
  answer?: number;
  /** short/gap: every answer that is right. Withheld until marked. */
  accepted?: string[];
}

export interface PaperTask {
  id: string;
  /** In the exam's language, as on the real paper. */
  instructions: string;
  instructionsEn: string;
  documents: PaperDocument[];
  items: PaperItem[];
  /** writing/speaking: the subject. */
  prompt?: string;
  /** speaking: the examiner's questions, answered one at a time. */
  turns?: string[];
}

export interface PaperSection {
  id: string;
  tasks: PaperTask[];
}

export interface PaperContent {
  sections: PaperSection[];
}

export type PaperKind = 'level' | 'placement';
export type PaperStatus = 'generating' | 'ready' | 'failed';

export interface LevelPaper {
  id: string;
  lang: LevelLang;
  kind: PaperKind;
  /** null for a placement paper, which spans every level. */
  level: CefrLevel | null;
  status: PaperStatus;
  /** "3 of 5 papers written" while generating. */
  progress: string | null;
  error: string | null;
  createdAt: string;
}

/* ------------------------------------------------------------------ *
 * Sittings
 * ------------------------------------------------------------------ */

/** itemId → chosen option index (mcq) or typed text. Task id → text for productions; `${taskId}#${n}` per speaking turn. */
export type SittingAnswers = Record<string, string | number>;

export type SittingStatus = 'in_progress' | 'submitted' | 'marked';

export interface CriterionMark {
  name: string;
  score: number;
  max: number;
}

export interface TaskResult {
  taskId: string;
  earned: number;
  marks: number;
  /** Productions only. */
  criteria?: CriterionMark[];
  feedback?: string;
  /** A production the marker could not be reached for: not yet counted. */
  unmarked?: boolean;
  items?: { id: string; correct: boolean; given: string; right: string }[];
}

export interface SectionResult {
  sectionId: string;
  earned: number;
  marks: number;
  belowMinimum: boolean;
  tasks: TaskResult[];
}

export interface PlacementBlock {
  level: CefrLevel;
  correct: number;
  total: number;
}

export interface SittingResult {
  earned: number;
  total: number;
  passed: boolean;
  band: string | null;
  /** Why it failed despite the total, if it did. */
  failReasons: string[];
  sections: SectionResult[];
  /** Placement only. */
  blocks?: PlacementBlock[];
  placedLevel?: CefrLevel | null;
}

export interface LevelSitting {
  id: string;
  paperId: string;
  lang: LevelLang;
  kind: PaperKind;
  level: CefrLevel | null;
  status: SittingStatus;
  startedAt: string;
  submittedAt: string | null;
  answers: SittingAnswers;
  result: SittingResult | null;
  /** Productions still waiting for the marker. */
  pendingMarking: boolean;
}

/** One row of the centre's front page. */
export interface LevelStanding {
  language: LevelLanguageInfo;
  /** Highest level exam passed. */
  certified: CefrLevel | null;
  /** Latest placement estimate. */
  placed: CefrLevel | null;
  placedAt: string | null;
  /** The exam to sit next. null = top of the ladder reached. */
  next: CefrLevel | null;
  papers: LevelPaper[];
  openSittings: Pick<LevelSitting, 'id' | 'kind' | 'level' | 'status' | 'startedAt' | 'pendingMarking'>[];
  history: Pick<LevelSitting, 'id' | 'kind' | 'level' | 'submittedAt' | 'result'>[];
}

export interface LevelCentre {
  aiAvailable: boolean;
  standings: LevelStanding[];
}

/** What the sitting screen loads: the paper with every answer key removed. */
export interface SittingBundle {
  sitting: LevelSitting;
  language: LevelLanguageInfo;
  /** null for placement. */
  blueprint: LevelExamBlueprint | null;
  content: PaperContent;
}

/** Which tasks of a paper are heard rather than read. */
export function isAudioTask(section: LevelSectionBlueprint, taskIndex: number): boolean {
  if (section.skill === 'listening') return true;
  if (/\(audio\)/i.test(section.tasks[taskIndex]?.title ?? '')) return true;
  // DALF C2: the first speaking task reports on a recording.
  return section.plays !== undefined && section.skill === 'speaking' && taskIndex === 0;
}

const WELSH_NAMES: Partial<Record<CefrLevel, string>> = { A1: 'Mynediad', A2: 'Sylfaen', B1: 'Canolradd', B2: 'Uwch' };

/** The exam's own name at a level — the same string as its blueprint's `exam`. */
export function examName(lang: LevelLang, level: CefrLevel): string {
  switch (lang) {
    case 'fr': return `${level === 'C1' || level === 'C2' ? 'DALF' : 'DELF'} ${level}`;
    case 'es': return `DELE ${level}`;
    case 'ga': return `TEG ${level}`;
    case 'cy': return `${WELSH_NAMES[level] ?? 'Cymraeg'} (${level})`;
    case 'ar': return `CIMA — ${level}`;
  }
}
