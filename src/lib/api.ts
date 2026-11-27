import type {
  AppState,
  AttemptResult,
  AttemptSubmission,
  ClassRef,
  Deck,
  Domain,
  DeckSummary,
  Health,
  Item,
  ParseConfirmation,
  ParseJob,
  PresentedItem,
  ScheduledTest,
  SessionScope,
  SessionSummary,
  Settings,
  Test,
  Tier,
  TestResult,
  TriageCandidate,
  Unit,
  UnitSummary,
} from '../../shared/types.ts';

/** The only fetch layer — every component goes through here. */

async function json<T>(response: Response): Promise<T> {
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error((body as { error?: string }).error ?? `Request failed (${response.status})`);
  return body as T;
}

const get = <T>(path: string) => fetch(path).then((r) => json<T>(r));

const send = <T>(path: string, body?: unknown, method = 'POST') =>
  fetch(path, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  }).then((r) => json<T>(r));

/* State and settings */
export const getState = () => get<AppState>('/api/state');
export const getHealth = () => get<Health>('/api/health');
export const saveSettings = (patch: Partial<Settings>) => send<Settings>('/api/settings', patch, 'PUT');

/* Classes */
export const getClasses = () => get<ClassRef[]>('/api/classes');
export const syncClasses = () =>
  send<{ synced: boolean; count?: number; error?: string }>('/api/classes/sync');

/* Decks and items */
export const getDecks = () => get<DeckSummary[]>('/api/decks');
export const getDeck = (id: string) => get<{ deck: Deck; units: UnitSummary[] }>(`/api/decks/${id}`);
export const createDeck = (body: Record<string, unknown>) => send<Deck>('/api/decks', body);
export const updateDeck = (id: string, body: Record<string, unknown>) =>
  send<Deck>(`/api/decks/${id}`, body, 'PATCH');
export const createDomain = (name: string) => send<Domain>('/api/domains', { name });
export const renameDomain = (id: string, name: string) => send<Domain>(`/api/domains/${id}`, { name }, 'PATCH');
export const deleteDomain = (id: string) => send<{ ok: true }>(`/api/domains/${id}`, undefined, 'DELETE');
export const archiveDeck = (id: string) => send<{ ok: true }>(`/api/decks/${id}/archive`);

/* Lessons — a named subset of a deck (a particular book, a term). Practising
 * a lesson alone stays scoped to it; a deck-wide session still spans all of
 * them. A word that recurs across lessons is one entry, not a duplicate —
 * see upsertFact in server/store.ts. */
export const createUnit = (body: { deckId: string; name: string }) => send<Unit>('/api/units', body);
export const renameUnit = (id: string, name: string) => send<{ ok: true }>(`/api/units/${id}`, { name }, 'PATCH');
export const deleteUnit = (id: string) => send<{ ok: true }>(`/api/units/${id}`, undefined, 'DELETE');

export const getItems = (params: Record<string, string | number | undefined>) => {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') query.set(key, String(value));
  }
  return get<Item[]>(`/api/items?${query}`);
};
export const resetItem = (id: string) => send<Item>(`/api/items/${id}/reset`);
export const archiveItem = (id: string) => send<{ ok: true }>(`/api/items/${id}/archive`);
export const updateItem = (id: string, body: Record<string, unknown>) =>
  send<Item>(`/api/items/${id}`, body, 'PATCH');

/* Ingestion */
export interface ImportResult {
  batchId: string;
  candidates: number;
  duplicates: number;
  previouslyRejected: number;
  alreadyPending: number;
  /** Rows folded into another because they share a meaning. */
  merged: number;
  mapping: { term: number; gloss: number; extraGlosses?: number[]; note?: number; aliases?: number };
}
export const importCsv = (body: {
  deckId: string;
  csv: string;
  hasHeader: boolean;
  mergeSameMeaning?: boolean;
  irishNouns?: 'marked' | 'all';
  sourceName?: string | null;
  unitId?: string | null;
  mapping?: { term: number; gloss: number; extraGlosses?: number[]; note?: number; aliases?: number };
}) => send<ImportResult>('/api/imports/csv', body);

export interface TriageFilter {
  deckId?: string;
  /** Everything one document-parser job produced. */
  jobId?: string;
  unitId?: string;
  minImportance?: number;
  kind?: 'core' | 'deep';
}

const triageQuery = (filter: TriageFilter, limit?: number) => {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(filter)) if (value !== undefined && value !== '') query.set(key, String(value));
  if (limit) query.set('limit', String(limit));
  return query.toString();
};

export const getTriage = (filter: TriageFilter = {}, limit = 200) =>
  get<TriageCandidate[]>(`/api/triage?${triageQuery(filter, limit)}`);
export const getTriageCount = (filter: TriageFilter = {}) =>
  get<{ count: number }>(`/api/triage/count?${triageQuery(filter)}`);
export const promoteCandidate = (id: string, edits?: Record<string, unknown>) =>
  send<{ factId: string; itemIds: string[] }>(`/api/triage/${id}/promote`, edits ?? {});
export const rejectCandidate = (id: string) => send<{ ok: true }>(`/api/triage/${id}/reject`);
export const bulkTriage = (ids: string[], action: 'promote' | 'reject') =>
  send<{ done: number; failed: unknown[] }>('/api/triage/bulk', { ids, action });
/** Everything still waiting, not just the rows the screen loaded. */
export const bulkTriageAll = (action: 'promote' | 'reject', filter: TriageFilter = {}) =>
  send<{ done: number; failed: unknown[] }>('/api/triage/bulk', { all: true, ...filter, action });

/* Drilling */
export interface StartedSession {
  sessionId: string | null;
  budgetSeconds?: number;
  queue: PresentedItem[];
  message?: string;
}
export const startSession = (scope: SessionScope, budgetMinutes?: number) =>
  send<StartedSession>('/api/sessions', { scope, budgetMinutes });

export const submitAttempt = (sessionId: string, submission: AttemptSubmission) =>
  send<AttemptResult>(`/api/sessions/${sessionId}/attempts`, submission);

export const skipItem = (
  sessionId: string,
  body: { itemId: string; tier: Tier; presentedAt: string; latencyMs: number },
) => send<AttemptResult>(`/api/sessions/${sessionId}/skip`, body);

export const dontKnowItem = (
  sessionId: string,
  body: { itemId: string; tier: Tier; presentedAt: string; latencyMs: number },
) => send<AttemptResult>(`/api/sessions/${sessionId}/dont-know`, body);

export const endSession = (sessionId: string, reason: 'budget' | 'queue_exhausted' | 'abandoned') =>
  send<{ summary: SessionSummary }>(`/api/sessions/${sessionId}/end`, { reason });

/* Tests */
export interface StartedTest {
  testId: string;
  sessionId: string;
  coverage: number;
  eligible: number;
  queue: PresentedItem[];
}
export const startTest = (classId: string, itemCount?: number) =>
  send<StartedTest>('/api/tests', { classId, itemCount });
export type PostedMark = { posted: boolean; gradeEventId?: string | null; error?: string; alreadyPosted?: boolean };
export const submitTest = (testId: string) =>
  send<TestResult & { posted?: PostedMark }>(`/api/tests/${testId}/submit`);

/* Tests set by the optional class app */
export const getScheduledTests = (status?: 'pending' | 'sat' | 'cancelled') =>
  get<ScheduledTest[]>(`/api/scheduled-tests${status ? `?status=${status}` : ''}`);
export const startScheduledTest = (id: string) =>
  send<StartedTest & { title: string }>(`/api/scheduled-tests/${id}/start`);
export const getTestsSat = (limit = 20) => get<Test[]>(`/api/tests?limit=${limit}`);
export const postTestGrade = (testId: string) =>
  send<{ posted: boolean; gradeEventId?: string; error?: string; alreadyPosted?: boolean }>(
    `/api/tests/${testId}/post-grade`,
  );

/* Trends */
export const getTrends = (params: { window?: string; classId?: string; deckId?: string } = {}) => {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value) query.set(key, value);
  return get<import('../../shared/types.ts').Trends>(`/api/trends?${query}`);
};

/**
 * Manual extraction from prose. Only ever called from an explicit button, and
 * the server refuses (503) when Claude isn't connected.
 */
export const extractFromProse = (body: {
  deckId: string;
  text: string;
  focus?: string | null;
  sourceName?: string | null;
  unitId?: string | null;
}) => send<ImportResult & { dropped: number }>('/api/imports/paste', body);

/** Quick add: draft from pasted text (writes nothing), then save the reviewed list into the deck. */
export interface QuickEntry {
  term: string;
  gloss: string;
  note?: string | null;
  aliases?: string[];
}
export const draftQuickAdd = (body: { deckId: string; text: string }) =>
  send<{ items: QuickEntry[]; source: 'list' | 'claude' }>('/api/imports/quick/draft', body);
export const saveQuickAdd = (body: { deckId: string; unitId?: string | null; items: QuickEntry[] }) =>
  send<{ saved: number; merged: number; skipped: number }>('/api/imports/quick', body);

/* The document parser — a whole book in, through a checkpoint, into triage.
 * Every step that spends Claude usage is its own explicit call. */
export type PreparedJob = ParseJob & { dropped: string[] };
export const prepareText = (text: string, sourceName: string | null) =>
  send<PreparedJob>('/api/parse-jobs', { text, sourceName });
export const uploadDocument = (file: File) =>
  fetch(`/api/parse-jobs/upload?name=${encodeURIComponent(file.name)}`, {
    method: 'POST',
    headers: { 'content-type': 'application/octet-stream' },
    body: file,
  }).then((r) => json<PreparedJob>(r));
export const getParseJobs = () => get<ParseJob[]>('/api/parse-jobs');
export const getParseJob = (id: string) => get<ParseJob>(`/api/parse-jobs/${id}`);
export const startParseJob = (id: string) => send<ParseJob>(`/api/parse-jobs/${id}/start`);
export const resumeParseJob = (id: string) => send<ParseJob>(`/api/parse-jobs/${id}/resume`);
export const cancelParseJob = (id: string) => send<ParseJob>(`/api/parse-jobs/${id}/cancel`);
export const confirmParseJob = (id: string, confirmation: ParseConfirmation) =>
  send<ParseJob>(`/api/parse-jobs/${id}/confirm`, confirmation);

/* The Testing Centre — CEFR level exams and placement tests. */
import type {
  CefrLevel, LevelCentre, LevelExamBlueprint, LevelLang, LevelPaper, SittingAnswers, SittingBundle,
} from '../../shared/levels.ts';

export const getLevelCentre = () => get<LevelCentre>('/api/levels');
export const getLevelBlueprint = (lang: LevelLang, level: CefrLevel) =>
  get<LevelExamBlueprint>(`/api/levels/blueprints/${lang}/${level}`);
/** Starts a paper being written; it appears in the centre when ready. Spends Claude usage. */
export const prepareLevelPaper = (lang: LevelLang, kind: 'level' | 'placement', level: CefrLevel | null) =>
  send<LevelPaper>('/api/levels/papers', { lang, kind, level });
export const retryLevelPaper = (id: string) => send<LevelPaper>(`/api/levels/papers/${id}/retry`);
export const discardLevelPaper = (id: string) => send<{ ok: true }>(`/api/levels/papers/${id}`, undefined, 'DELETE');
export const sitLevelPaper = (id: string) => send<{ sittingId: string }>(`/api/levels/papers/${id}/sit`);
export const getLevelSitting = (id: string) => get<SittingBundle>(`/api/levels/sittings/${id}`);
export const saveLevelAnswers = (id: string, answers: SittingAnswers) =>
  send<{ ok: true }>(`/api/levels/sittings/${id}`, { answers }, 'PATCH');
export const submitLevelSitting = (id: string, answers: SittingAnswers = {}) =>
  send<SittingBundle>(`/api/levels/sittings/${id}/submit`, { answers });
export const abandonLevelSitting = (id: string) =>
  send<{ ok: true }>(`/api/levels/sittings/${id}`, undefined, 'DELETE');
/** Irish only: the server has abair.ie speak the text. */
export const fetchSpeech = (text: string, voice: number) =>
  fetch('/api/levels/tts', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ lang: 'ga', text, voice }),
  }).then(async (r) => {
    if (!r.ok) throw new Error(((await r.json().catch(() => ({}))) as { error?: string }).error ?? 'No audio');
    return r.blob();
  });
