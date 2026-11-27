/**
 * The domain, imported directly by both `server/` and `src/` — no codegen.
 * Server files reach it at `../shared/types.ts`, client files at
 * `../../shared/types.ts`.
 */

/* ------------------------------------------------------------------ *
 * The ladder
 * ------------------------------------------------------------------ */

/**
 * The scaffold ladder. This is the whole thesis of the app expressed as four
 * numbers: recognition is the weakest evidence of knowing something, free
 * production the strongest, and everything starts at the bottom.
 *
 * Deliberately a separate axis from the FSRS interval. The tier answers "how
 * much help do you still need?"; the interval answers "when should this come
 * back?". Coupling them means a long-interval item you have never actually
 * typed gets thrown at you bare — see `presentationTier`.
 */
export const TIER = {
  /** Pick the answer from four options. */
  CHOICE: 0,
  /** First and last letter of the longer words shown. */
  SKELETON: 1,
  /** First letter of every word shown. */
  INITIAL: 2,
  /** Nothing shown. Type it. */
  FREE: 3,
} as const;

export type Tier = 0 | 1 | 2 | 3;

export const TIER_LABELS: Record<Tier, string> = {
  0: 'choice',
  1: 'initials',
  2: 'skeleton',
  3: 'free',
};

/* ------------------------------------------------------------------ *
 * Grading
 * ------------------------------------------------------------------ */

/**
 * Five outcomes, not two.
 *
 * `almost` exists because being made to retype a whole word over one missing
 * acute accent kills the rhythm the drill is trying to build — but silently
 * accepting it would let the diacritics rot. `skip` and `revealed` are
 * recorded rather than inferred from absence, because "I didn't answer" and
 * "I got it wrong" are different facts about a memory.
 */
export type Verdict = 'correct' | 'almost' | 'wrong' | 'skip' | 'revealed';

/** Which mechanism decided a verdict. Stored so grader drift is visible. */
export type Grader =
  | 'choice'
  | 'exact'
  | 'alias'
  | 'folded'
  | 'ai'
  /** The key was missing or the model unusable; the deterministic path decided. */
  | 'ai_fallback'
  /** The learner overrode a wrong verdict. Never earns Easy — the override is untimed. */
  | 'override';

/** The FSRS grade. `null` means: do not advance the schedule at all. */
export type FsrsGrade = 1 | 2 | 3 | 4;

/** ts-fsrs card states, mirrored so nothing else imports the library. */
export type ItemState = 0 | 1 | 2 | 3; // New | Learning | Review | Relearning

/* ------------------------------------------------------------------ *
 * Content
 * ------------------------------------------------------------------ */

export type Script = 'latin' | 'arabic' | 'cyrillic' | 'other';

/**
 * What kind of answer a deck holds, which decides how it is graded.
 * - `closed`   one right string, deterministic only (a term, a name, a date)
 * - `open`     a short free answer, AI judge with a deterministic fallback
 * - `language` closed, plus direction pairs and language-specific folding
 */
export type DeckKind = 'closed' | 'open' | 'language';

/**
 * Which way a fact is being tested. v1 only ever creates `produce`; the
 * column and its unique constraint exist so the reverse direction slots in
 * later without a migration.
 */
export type Direction = 'produce' | 'recognise';

export type SessionMode = 'drill' | 'test';

export type SourceKind = 'csv' | 'paste' | 'manual' | 'ai_prose';

/**
 * Two kinds of fact.
 * - `core` a ladder item: a term, a name, a mechanism's key word. Starts as
 *   multiple choice and climbs to typed from nothing.
 * - `deep` a short-answer question ("explain how…", "why…", "compare…").
 *   Always presented free, AI-judged against its key points, and locked until
 *   every term it builds on has reached tier 3.
 */
export type FactKind = 'core' | 'deep';

export type TriageStatus = 'pending' | 'promoted' | 'rejected';

export interface ClassRef {
  id: string;
  name: string;
  subject: string | null;
  term: string | null;
  active: boolean;
  syncedAt: string;
}

export interface Deck {
  id: string;
  name: string;
  schoolClassId: string | null;
  /** The domain it lives in; null = unsorted. */
  domainId: string | null;
  kind: DeckKind;
  langA: string | null;
  langB: string | null;
  scriptB: Script | null;
  rtlAnswer: boolean;
  bidirectional: boolean;
  /** Answers are a few shared labels (masculine/feminine): facts dedup on the cue, choices are the distinct labels. */
  labelAnswers: boolean;
  maxTier: Tier;
  createdAt: string;
  archivedAt: string | null;
}

/** What the library screen shows. Note there is no `dueCount` here, by design. */
export interface DeckSummary extends Deck {
  itemCount: number;
  tierHistogram: Record<Tier, number>;
  lastStudiedAt: string | null;
  pendingTriage: number;
}

/** The top of the library — French, Biology, History. Decks live inside one. */
export interface Domain {
  id: string;
  name: string;
  ord: number;
  /** The class-app class this domain belongs to; decks inside inherit it. */
  schoolClassId: string | null;
  createdAt: string;
}

/** Like a deck summary, rolled up over the decks inside. No due count here either. */
export interface DomainSummary extends Domain {
  deckCount: number;
  itemCount: number;
  tierHistogram: Record<Tier, number>;
  lastStudiedAt: string | null;
  pendingTriage: number;
}

export interface Unit {
  id: string;
  deckId: string;
  name: string;
  ord: number;
  createdAt: string;
}

/** A lesson as shown in the library: how much is in it and what's still waiting. */
export interface UnitSummary extends Unit {
  /** Items whose home is this lesson, PLUS items linked in from elsewhere
   *  because the same word recurred here (see fact_units in the schema). */
  itemCount: number;
  pendingTriage: number;
}

/** The knowledge atom. One fact can yield several items, one per direction. */
export interface Fact {
  id: string;
  deckId: string;
  unitId: string | null;
  term: string;
  gloss: string;
  note: string | null;
  /** Romanisation of the answer, shown small beneath it. Display only. */
  translit: string | null;
  dedupKey: string;
  kind: FactKind;
  /** Deep facts only: what a marker ticks off. */
  keyPoints: string[];
  createdAt: string;
  updatedAt: string;
  archivedAt: string | null;
}

export type AnswerKind = 'canonical' | 'alias' | 'tolerated';

export interface ItemAnswer {
  itemId: string;
  ord: number;
  text: string;
  kind: AnswerKind;
  foldKey: string;
}

/** One testable direction of a fact, carrying both a ladder and a schedule. */
export interface Item {
  id: string;
  factId: string;
  deckId: string;
  unitId: string | null;
  direction: Direction;
  kind: FactKind;
  prompt: string;
  expected: string;
  answerLang: string | null;
  answerScript: Script;

  // The ladder.
  tier: Tier;
  tierStreak: number;
  tierFloor: Tier;
  tierCeiling: Tier;
  tierChangedAt: string | null;
  /** The next presentation is the first at a freshly promoted tier. */
  justPromoted: boolean;

  // FSRS state. Field names mirror ts-fsrs' Card so the mapping stays obvious.
  due: string;
  stability: number;
  difficulty: number;
  elapsedDays: number;
  scheduledDays: number;
  learningSteps: number;
  reps: number;
  lapses: number;
  state: ItemState;
  lastReview: string | null;

  /** Arms the anti-avoidance rule. Never displayed. */
  consecutiveSkips: number;
  suspendedAt: string | null;
  /** 'prereq' = a deep item waiting for its terms to reach tier 3. */
  suspendReason: string | null;
  archivedAt: string | null;
  createdAt: string;
}

/* ------------------------------------------------------------------ *
 * Ingestion
 * ------------------------------------------------------------------ */

export interface IngestBatch {
  id: string;
  deckId: string;
  unitId: string | null;
  sourceKind: SourceKind;
  sourceName: string | null;
  aiModel: string | null;
  aiPromptVersion: string | null;
  createdAt: string;
}

export interface TriageCandidate {
  id: string;
  batchId: string;
  deckId: string;
  unitId: string | null;
  ord: number;
  term: string;
  gloss: string;
  note: string | null;
  translit: string | null;
  aliases: string[];
  dedupKey: string;
  /** Set at ingest when this already exists. Shown, not hidden — a silent
   *  drop looks like data loss. */
  duplicateOfFactId: string | null;
  aiConfidence: number | null;
  aiRationale: string | null;
  aiSpan: string | null;
  kind: FactKind;
  /** Deep candidates: the points a marker ticks off. */
  keyPoints: string[];
  /** Deep candidates: the core terms it unlocks after. */
  buildsOn: string[];
  /** 1–5, from the document parser. Null for every other import. */
  importance: number | null;
  /** vocab, mechanism, process… or a deep question's form. */
  category: string | null;
  status: TriageStatus;
  decidedAt: string | null;
  factId: string | null;
  createdAt: string;
}

/* ------------------------------------------------------------------ *
 * Sessions
 * ------------------------------------------------------------------ */

export type ScopeKind = 'everything' | 'class' | 'domain' | 'deck' | 'unit';

export interface SessionScope {
  kind: ScopeKind;
  id?: string;
  /** Only what is actually due; never top up with early items. */
  strictDue?: boolean;
  /** Leave short-answer questions out — set when Claude can't mark them. */
  coreOnly?: boolean;
}

export type EndedReason = 'budget' | 'queue_exhausted' | 'abandoned';

export interface Session {
  id: string;
  mode: SessionMode;
  scopeKind: ScopeKind;
  scopeId: string | null;
  budgetSeconds: number;
  estSecondsPerItem: number;
  plannedItems: number;
  servedItems: number;
  startedAt: string;
  endedAt: string | null;
  endedReason: EndedReason | null;
}

/**
 * One item as it goes to the client. Note what is absent: the expected answer
 * (above tier 0, where the choices necessarily contain it), the due date, the
 * interval, and any position-in-queue. The drill UI cannot render a progress
 * bar because it is never told enough to draw one.
 */
export interface PresentedItem {
  itemId: string;
  /** `deep` = a short-answer question: a text area, judged on meaning. */
  kind: FactKind;
  prompt: string;
  tier: Tier;
  /** The mask, at tiers 1–2. `a···r b····n de` */
  hint: string | null;
  /** Tier 0 only. Contains the answer, by nature. */
  choices: string[] | null;
  /** Romanisation per choice (keyed by the choice text), when the deck has any. */
  choiceTranslit: Record<string, string> | null;
  answerLang: string | null;
  answerScript: Script;
  rtl: boolean;
  /** Answer length in graphemes at tiers 1–2, so the input can size itself. */
  graphemeHint: number | null;
  /** A multi-form answer (an Irish noun): one form is enough, or the whole set. Null otherwise. */
  formsNeeded: 'one' | 'all' | null;
  note: string | null;
}

export type InputMethod = 'typed' | 'pasted' | 'clicked';

export interface AttemptSubmission {
  itemId: string;
  tier: Tier;
  attemptIndex: number;
  given: string | null;
  choiceIndex?: number | null;
  presentedAt: string;
  latencyMs: number;
  inputMethod: InputMethod;
  latencyValid: boolean;
}

/** The answer to an attempt. No next-due, no interval, no running score. */
export interface AttemptResult {
  verdict: Verdict;
  expected: string;
  matched: string | null;
  /** Character positions in `expected` carrying a diacritic the answer missed. */
  accentGaps: number[];
  note: string | null;
  translit: string | null;
  grader: Grader;
  tierAfter: Tier;
  /** Re-present later in this session (a miss at tier 0 cannot demote). */
  requeue: boolean;
  /** Type the correct form before continuing — an `almost` must not slide by. */
  requireRetype: boolean;
  /** Short-answer questions: which key points the answer covered and missed.
   *  A list, never a score. Null for everything else, or when unmarked. */
  feedback: { covered: string[]; missing: string[]; unmarked?: boolean } | null;
}

export interface SessionSummaryRow {
  prompt: string;
  expected: string;
  verdict: Verdict;
}

/** What you saw, in order. Deliberately not a score — see CLAUDE.md. */
export interface SessionSummary {
  items: SessionSummaryRow[];
}

/* ------------------------------------------------------------------ *
 * Tests — the one place a number is the point
 * ------------------------------------------------------------------ */

export interface Test {
  id: string;
  sessionId: string;
  schoolClassId: string;
  itemCount: number;
  correctCount: number;
  score: number | null;
  /** Share of the class's eligible items this test sampled. A mark from 12 of
   *  400 words means something different from a mark from 12 of 15. */
  coverage: number | null;
  submittedAt: string | null;
  postedAt: string | null;
  gradeEventId: string | null;
  postError: string | null;
  createdAt: string;
  /** The class-app test this sitting was for, if any. */
  scheduledTestId: string | null;
}

/**
 * What a test draws from. Empty deckIds means the class's own decks — or,
 * for the 'everything' class, every deck.
 */
export interface TestSpec {
  deckIds: string[];
  unitIds: string[];
  itemCount: number;
}

export type ScheduledTestStatus = 'pending' | 'sat' | 'cancelled';

/** A test set by the optional class app, sat here. */
export interface ScheduledTest extends TestSpec {
  id: string;
  schoolClassId: string;
  schoolAssignmentId: string | null;
  title: string;
  kind: 'test' | 'quiz';
  dueDate: string | null;
  note: string | null;
  status: ScheduledTestStatus;
  testId: string | null;
  createdAt: string;
  updatedAt: string;
  /** How many items the spec can draw from right now (tier 2 and above). */
  eligible: number;
  /** Whether that is enough to sit it yet. */
  ready: boolean;
  /** The mark, once sat. */
  score: number | null;
}

export interface TestResult {
  score: number;
  correct: number;
  total: number;
  coverage: number;
  perDeck: { deckId: string; deckName: string; correct: number; total: number }[];
}

/* ------------------------------------------------------------------ *
 * Trends — the one place progress is visible
 * ------------------------------------------------------------------ */

export interface Trends {
  latencyByTier: { tier: Tier; medianThinkingMs: number; p35: number; p85: number; n: number }[];
  accuracyByTier: { tier: Tier; correct: number; almost: number; wrong: number; n: number }[];
  /** First-try correct rate among Review-state attempts, by interval bucket. */
  retentionByWeek: { week: string; intervalBucket: string; firstTryCorrectRate: number; n: number }[];
  tierDistribution: { tier: Tier; items: number }[];
  attemptsByWeek: { week: string; attempts: number; minutes: number }[];
}

/* ------------------------------------------------------------------ *
 * Settings and app state
 * ------------------------------------------------------------------ */

export interface Settings {
  budgetMinutes: number;
  /** Clean answers needed to leave tier 0. One: choice teaches that the form
   *  exists, it is not something to practise. */
  promoteFromChoice: number;
  /** Clean answers needed for every rung above that. */
  promoteSteps: number;
  strictAccents: boolean;
  aiJudge: boolean;
  /** Show `(3 words)` at tier 3. Off by default — it is still a scaffold. */
  showShapeAtFree: boolean;
  minTestPool: number;
}

export interface AppState {
  settings: Settings;
  decks: DeckSummary[];
  domains: DomainSummary[];
  classes: ClassRef[];
  /** Whether the optional class app is configured (SCHOOL_ORIGIN). Off hides the Tests screens. */
  classApp: boolean;
  /** A to-do count, not a drill count. Lives in the library view only. */
  triagePending: number;
}

export interface Health {
  ok: boolean;
  /** Whether a Claude call is worth attempting right now. */
  aiAvailable: boolean;
  /** Is Claude Code logged in on this machine. 'unknown' off macOS. */
  claude: 'connected' | 'not_logged_in' | 'unknown';
  /** Calls made on each credential. `api` should stay 0 — that is the point. */
  runs: { subscription: number; api: number };
  /** Whether the optional class app is configured at all. */
  classApp: boolean;
  schoolReachable: boolean;
  itemCount: number;
}

/* ------------------------------------------------------------------ *
 * The document parser
 * ------------------------------------------------------------------ */

export type ParseSourceKind = 'paste' | 'pdf' | 'docx' | 'txt' | 'md' | 'epub';

export type ParseJobStatus =
  | 'prepared'
  | 'surveying'
  | 'synthesizing'
  | 'awaiting_review'
  | 'writing'
  | 'done'
  | 'paused'
  | 'failed'
  | 'cancelled';

export type ChunkValue = 'high' | 'medium' | 'low';

export interface ParseLessonProposal {
  name: string;
  chunkOrds: number[];
  value: ChunkValue;
  why: string;
}

/** What the synthesis suggests. Every field is the learner's to change at the checkpoint. */
export interface ParseProposal {
  domain: { existingId: string | null; newName: string | null; why: string };
  deck: { existingId: string | null; newName: string | null; kind: DeckKind; answerLanguage: string | null };
  overview: string;
  lessons: ParseLessonProposal[];
  concepts: { term: string; kind: string; importance: number; definition: string; aliases: string[] }[];
  themes: { name: string; concepts: string[]; connection: string }[];
}

export interface ParseChunkSummary {
  ord: number;
  heading: string | null;
  chars: number;
  surveyStatus: 'pending' | 'done' | 'failed';
  writeStatus: 'pending' | 'done' | 'failed';
  value: ChunkValue | null;
  summary: string | null;
  lessonOrd: number | null;
  keep: boolean;
}

export interface ParseJobResult {
  core: number;
  deep: number;
  dropped: number;
  duplicates: number;
  batchIds: string[];
  /** Why drafts were discarded, by reason. */
  reasons?: Record<string, number>;
}

export interface ParseJob {
  id: string;
  sourceName: string | null;
  sourceKind: ParseSourceKind;
  status: ParseJobStatus;
  /** The stage a paused job will pick up at. */
  resumeStatus: ParseJobStatus | null;
  pauseReason: string | null;
  error: string | null;
  focus: string | null;
  charCount: number;
  proposal: ParseProposal | null;
  domainId: string | null;
  deckId: string | null;
  result: ParseJobResult | null;
  chunks: ParseChunkSummary[];
  createdAt: string;
  updatedAt: string;
}

/** The checkpoint: the learner's decisions on the proposal. */
export interface ParseConfirmation {
  domain: { id: string } | { newName: string };
  deck: { id: string } | { newName: string; kind: DeckKind; answerLanguage: string | null };
  lessons: { name: string; chunkOrds: number[]; keep: boolean }[];
  focus: string | null;
}
