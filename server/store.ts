import type {
  AnswerKind,
  AttemptSubmission,
  ClassRef,
  Deck,
  DeckKind,
  DeckSummary,
  Domain,
  DomainSummary,
  Direction,
  EndedReason,
  Fact,
  FactKind,
  FsrsGrade,
  Grader,
  Item,
  ItemState,
  ParseChunkSummary,
  ParseJob,
  ParseJobResult,
  ParseJobStatus,
  ParseProposal,
  ParseSourceKind,
  Script,
  Session,
  SessionMode,
  SessionScope,
  SessionSummary,
  ScheduledTest,
  ScheduledTestStatus,
  Settings,
  SourceKind,
  Test,
  TestSpec,
  Tier,
  TriageCandidate,
  Unit,
  UnitSummary,
  Verdict,
} from '../shared/types.ts';
import type {
  CefrLevel, LevelLang, LevelPaper, LevelSitting, PaperContent, PaperKind, PaperStatus,
  SittingAnswers, SittingResult, SittingStatus,
} from '../shared/levels.ts';
import { DEFAULT_SETTINGS, getDb, newId, now, plain, plainAll, tx } from './db.ts';

/** For routes that need to compose several store calls atomically. */
export const inTransaction = tx;
import { languageMeta } from './grade/languages.ts';
import { dedupBare } from './lexicon/articles.ts';
import { baseOfTerm, expandIrishNoun, takeMarker } from './grade/irishMutation.ts';
import { dedupKey as foldDedupKey } from './grade/normalizeAnswer.ts';
import type { ScheduleFields } from './schedule.ts';
import { newSchedule } from './schedule.ts';

/**
 * All SQL and row↔domain mapping. Routes never touch SQLite; `db.ts` never
 * knows what a deck is.
 */

const bool = (value: unknown): boolean => value === 1 || value === true;
const flag = (value: boolean): number => (value ? 1 : 0);

/* ------------------------------------------------------------------ *
 * Settings
 * ------------------------------------------------------------------ */

export function getSettings(): Settings {
  const rows = getDb().prepare('SELECT key, value FROM settings').all() as { key: string; value: string }[];
  const merged: Record<string, unknown> = { ...DEFAULT_SETTINGS };
  for (const row of rows) {
    try {
      merged[row.key] = JSON.parse(row.value);
    } catch {
      // A corrupt value falls back to the default rather than taking the app down.
    }
  }
  return merged as unknown as Settings;
}

export function updateSettings(patch: Partial<Settings>): Settings {
  const statement = getDb().prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  );
  const at = now();
  tx(() => {
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined) continue;
      statement.run(key, JSON.stringify(value), at);
    }
  });
  return getSettings();
}

/* ------------------------------------------------------------------ *
 * Classes — a cache of the optional class app, never a source of truth
 * ------------------------------------------------------------------ */

function toClass(row: Record<string, unknown>): ClassRef {
  return {
    id: row.id as string,
    name: row.name as string,
    subject: (row.subject as string) ?? null,
    term: (row.term as string) ?? null,
    active: bool(row.active),
    syncedAt: row.synced_at as string,
  };
}

export function listClasses(): ClassRef[] {
  const rows = getDb().prepare('SELECT * FROM classes ORDER BY name').all();
  return plainAll<Record<string, unknown>>(rows).map(toClass);
}

/** Wipe and rewrite. The class app owns this data; we only mirror it. */
export function replaceClasses(classes: Omit<ClassRef, 'syncedAt'>[]): number {
  const at = now();
  return tx(() => {
    getDb().exec('DELETE FROM classes');
    const statement = getDb().prepare(
      'INSERT INTO classes (id, name, subject, term, active, synced_at) VALUES (?, ?, ?, ?, ?, ?)',
    );
    for (const item of classes) {
      statement.run(item.id, item.name, item.subject, item.term, flag(item.active), at);
    }
    return classes.length;
  });
}

/* ------------------------------------------------------------------ *
 * Decks and units
 * ------------------------------------------------------------------ */

function toDeck(row: Record<string, unknown>): Deck {
  return {
    id: row.id as string,
    name: row.name as string,
    schoolClassId: (row.school_class_id as string) ?? null,
    domainId: (row.domain_id as string) ?? null,
    kind: row.kind as DeckKind,
    langA: (row.lang_a as string) ?? null,
    langB: (row.lang_b as string) ?? null,
    scriptB: (row.script_b as Script) ?? null,
    rtlAnswer: bool(row.rtl_answer),
    bidirectional: bool(row.bidirectional),
    labelAnswers: bool(row.label_answers),
    maxTier: row.max_tier as Tier,
    createdAt: row.created_at as string,
    archivedAt: (row.archived_at as string) ?? null,
  };
}

export interface DeckInput {
  name: string;
  schoolClassId?: string | null;
  domainId?: string | null;
  kind: DeckKind;
  langA?: string | null;
  langB?: string | null;
  scriptB?: Script | null;
  rtlAnswer?: boolean;
  bidirectional?: boolean;
  labelAnswers?: boolean;
  maxTier?: Tier;
}

export function createDeck(input: DeckInput): Deck {
  const id = newId();
  const at = now();
  // RTL follows the answer-side language unless explicitly overridden, so a
  // deck of Arabic vocabulary types right-to-left without being told twice.
  const meta = languageMeta(input.langB);
  getDb()
    .prepare(
      `INSERT INTO decks (id, name, school_class_id, domain_id, kind, lang_a, lang_b, script_b,
                          rtl_answer, bidirectional, max_tier, created_at, label_answers)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      input.name,
      // A deck made inside a domain takes the domain's class unless told otherwise.
      input.schoolClassId ?? (input.domainId ? (getDomain(input.domainId)?.schoolClassId ?? null) : null),
      input.domainId ?? null,
      input.kind,
      input.langA ?? null,
      input.langB ?? null,
      input.scriptB ?? (input.langB ? meta.script : null),
      flag(input.rtlAnswer ?? (input.langB ? meta.rtl : false)),
      flag(input.bidirectional ?? false),
      // A label deck is only ever picked from, never typed: recognition is the whole task.
      input.maxTier ?? (input.labelAnswers ? 0 : 3),
      at,
      flag(input.labelAnswers ?? false),
    );
  return getDeck(id)!;
}

export function getDeck(id: string): Deck | null {
  const row = getDb().prepare('SELECT * FROM decks WHERE id = ?').get(id);
  return row ? toDeck(plain<Record<string, unknown>>(row)) : null;
}

export function listDecks(includeArchived = false): Deck[] {
  const rows = getDb()
    .prepare(
      `SELECT * FROM decks ${includeArchived ? '' : 'WHERE archived_at IS NULL'} ORDER BY name`,
    )
    .all();
  return plainAll<Record<string, unknown>>(rows).map(toDeck);
}

const DECK_PATCH_COLUMNS: Record<string, string> = {
  name: 'name',
  schoolClassId: 'school_class_id',
  domainId: 'domain_id',
  kind: 'kind',
  langA: 'lang_a',
  langB: 'lang_b',
  scriptB: 'script_b',
  rtlAnswer: 'rtl_answer',
  bidirectional: 'bidirectional',
  maxTier: 'max_tier',
};

export function updateDeck(id: string, patch: Partial<DeckInput>): Deck | null {
  const sets: string[] = [];
  const values: unknown[] = [];
  for (const [key, column] of Object.entries(DECK_PATCH_COLUMNS)) {
    const value = (patch as Record<string, unknown>)[key];
    if (value === undefined) continue;
    sets.push(`${column} = ?`);
    values.push(typeof value === 'boolean' ? flag(value) : value);
  }
  if (sets.length > 0) {
    getDb().prepare(`UPDATE decks SET ${sets.join(', ')} WHERE id = ?`).run(...(values as never[]), id);
  }
  // Moved into a domain that has a class, with no class of its own and none
  // given in this patch: take the domain's. An explicit class is never overwritten.
  if (patch.domainId && patch.schoolClassId === undefined) {
    const classId = getDomain(patch.domainId)?.schoolClassId;
    if (classId) getDb().prepare('UPDATE decks SET school_class_id = ? WHERE id = ? AND school_class_id IS NULL').run(classId, id);
  }
  return getDeck(id);
}

export function archiveDeck(id: string): void {
  getDb().prepare('UPDATE decks SET archived_at = ? WHERE id = ?').run(now(), id);
}

function toUnit(row: Record<string, unknown>): Unit {
  return {
    id: row.id as string,
    deckId: row.deck_id as string,
    name: row.name as string,
    ord: row.ord as number,
    createdAt: row.created_at as string,
  };
}

export function listUnits(deckId: string): Unit[] {
  const rows = getDb().prepare('SELECT * FROM units WHERE deck_id = ? ORDER BY ord').all(deckId);
  return plainAll<Record<string, unknown>>(rows).map(toUnit);
}

export function createUnit(deckId: string, name: string, ord?: number): Unit {
  const id = newId();
  const nextOrd =
    ord ??
    (((getDb().prepare('SELECT COALESCE(MAX(ord), -1) AS m FROM units WHERE deck_id = ?').get(deckId) as {
      m: number;
    }).m ?? -1) +
      1);
  getDb()
    .prepare('INSERT INTO units (id, deck_id, name, ord, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(id, deckId, name, nextOrd, now());
  return toUnit(plain<Record<string, unknown>>(getDb().prepare('SELECT * FROM units WHERE id = ?').get(id)));
}

export function renameUnit(id: string, name: string): void {
  getDb().prepare('UPDATE units SET name = ? WHERE id = ?').run(name, id);
}

export function deleteUnit(id: string): void {
  // fact_units rows for this unit cascade away with it; items themselves are
  // untouched (their own unit_id FK is ON DELETE SET NULL) — a lesson going
  // away un-organises its words, it doesn't remove them from the domain.
  getDb().prepare('DELETE FROM units WHERE id = ?').run(id);
}

/** The per-lesson list shown inside a deck: how much is in each, and what's waiting. */
export function unitSummaries(deckId: string): UnitSummary[] {
  const units = listUnits(deckId);
  const counts = getDb()
    .prepare(
      `SELECT u.id AS unit_id, COUNT(*) AS n FROM units u
       JOIN items i ON i.archived_at IS NULL AND i.suspended_at IS NULL
         AND (i.unit_id = u.id OR EXISTS (
           SELECT 1 FROM fact_units fu WHERE fu.fact_id = i.fact_id AND fu.unit_id = u.id
         ))
       WHERE u.deck_id = ?
       GROUP BY u.id`,
    )
    .all(deckId) as { unit_id: string; n: number }[];
  const pending = getDb()
    .prepare("SELECT unit_id, COUNT(*) AS n FROM triage_candidates WHERE status = 'pending' AND unit_id IN (SELECT id FROM units WHERE deck_id = ?) GROUP BY unit_id")
    .all(deckId) as { unit_id: string; n: number }[];

  return units.map((unit) => ({
    ...unit,
    itemCount: counts.find((c) => c.unit_id === unit.id)?.n ?? 0,
    pendingTriage: pending.find((p) => p.unit_id === unit.id)?.n ?? 0,
  }));
}

/** The library screen. Note the absence of a due count — that is deliberate. */
export function deckSummaries(): DeckSummary[] {
  const decks = listDecks();
  const counts = getDb()
    .prepare(
      `SELECT deck_id, tier, COUNT(*) AS n FROM items
       WHERE archived_at IS NULL AND suspended_at IS NULL GROUP BY deck_id, tier`,
    )
    .all() as { deck_id: string; tier: number; n: number }[];
  const studied = getDb()
    .prepare('SELECT deck_id, MAX(answered_at) AS last FROM attempts GROUP BY deck_id')
    .all() as { deck_id: string; last: string }[];
  const pending = getDb()
    .prepare("SELECT deck_id, COUNT(*) AS n FROM triage_candidates WHERE status = 'pending' GROUP BY deck_id")
    .all() as { deck_id: string; n: number }[];

  return decks.map((deck) => {
    const histogram: Record<Tier, number> = { 0: 0, 1: 0, 2: 0, 3: 0 };
    let itemCount = 0;
    for (const row of counts) {
      if (row.deck_id !== deck.id) continue;
      histogram[row.tier as Tier] = row.n;
      itemCount += row.n;
    }
    return {
      ...deck,
      itemCount,
      tierHistogram: histogram,
      lastStudiedAt: studied.find((s) => s.deck_id === deck.id)?.last ?? null,
      pendingTriage: pending.find((p) => p.deck_id === deck.id)?.n ?? 0,
    };
  });
}

/* ------------------------------------------------------------------ *
 * Domains — the top of the library
 * ------------------------------------------------------------------ */

function toDomain(row: Record<string, unknown>): Domain {
  return {
    id: row.id as string,
    name: row.name as string,
    ord: row.ord as number,
    schoolClassId: (row.school_class_id as string) ?? null,
    createdAt: row.created_at as string,
  };
}

export function listDomains(): Domain[] {
  const rows = getDb().prepare('SELECT * FROM domains WHERE archived_at IS NULL ORDER BY ord, name').all();
  return plainAll<Record<string, unknown>>(rows).map(toDomain);
}

export function getDomain(id: string): Domain | null {
  const row = getDb().prepare('SELECT * FROM domains WHERE id = ? AND archived_at IS NULL').get(id);
  return row ? toDomain(plain<Record<string, unknown>>(row)) : null;
}

export function createDomain(name: string): Domain {
  const id = newId();
  const next =
    ((getDb().prepare('SELECT COALESCE(MAX(ord), -1) AS m FROM domains').get() as { m: number }).m ?? -1) + 1;
  getDb()
    .prepare('INSERT INTO domains (id, name, ord, created_at) VALUES (?, ?, ?, ?)')
    .run(id, name, next, now());
  return getDomain(id)!;
}

export function renameDomain(id: string, name: string): Domain | null {
  getDb().prepare('UPDATE domains SET name = ? WHERE id = ?').run(name, id);
  return getDomain(id);
}

/**
 * Link a domain to its class (or unlink with null). Decks inside that have no
 * class yet take it; a deck already linked elsewhere (Organic Chemistry inside
 * Biology) is a deliberate override and is left alone — its id is
 * returned so the caller can say so. Unlinking changes no deck.
 */
export function setDomainClass(
  id: string,
  classId: string | null,
): { domain: Domain; linked: number; kept: { id: string; name: string; schoolClassId: string }[] } | null {
  if (!getDomain(id)) return null;
  return tx(() => {
    getDb().prepare('UPDATE domains SET school_class_id = ? WHERE id = ?').run(classId, id);
    let linked = 0;
    let kept: { id: string; name: string; schoolClassId: string }[] = [];
    if (classId) {
      linked = Number(
        getDb()
          .prepare('UPDATE decks SET school_class_id = ? WHERE domain_id = ? AND school_class_id IS NULL AND archived_at IS NULL')
          .run(classId, id).changes,
      );
      kept = plainAll<{ id: string; name: string; schoolClassId: string }>(
        getDb()
          .prepare(
            `SELECT id, name, school_class_id AS schoolClassId FROM decks
              WHERE domain_id = ? AND school_class_id != ? AND archived_at IS NULL`,
          )
          .all(id, classId),
      );
    }
    return { domain: getDomain(id)!, linked, kept };
  });
}

/** Its decks are un-sorted, never removed — they reappear under "Unsorted". */
export function deleteDomain(id: string): void {
  tx(() => {
    getDb().prepare('UPDATE decks SET domain_id = NULL WHERE domain_id = ?').run(id);
    getDb().prepare('DELETE FROM domains WHERE id = ?').run(id);
  });
}

/** Each domain rolled up over its decks. Derived from deckSummaries so the two can't disagree. */
export function domainSummaries(decks: DeckSummary[] = deckSummaries()): DomainSummary[] {
  return listDomains().map((domain) => {
    const inside = decks.filter((deck) => deck.domainId === domain.id);
    const histogram: Record<Tier, number> = { 0: 0, 1: 0, 2: 0, 3: 0 };
    for (const deck of inside) for (const tier of [0, 1, 2, 3] as Tier[]) histogram[tier] += deck.tierHistogram[tier] ?? 0;
    return {
      ...domain,
      deckCount: inside.length,
      itemCount: inside.reduce((sum, deck) => sum + deck.itemCount, 0),
      tierHistogram: histogram,
      lastStudiedAt: inside.reduce<string | null>(
        (latest, deck) => (deck.lastStudiedAt && (!latest || deck.lastStudiedAt > latest) ? deck.lastStudiedAt : latest),
        null,
      ),
      pendingTriage: inside.reduce((sum, deck) => sum + deck.pendingTriage, 0),
    };
  });
}

/* ------------------------------------------------------------------ *
 * Facts, items and answers
 * ------------------------------------------------------------------ */

function toFact(row: Record<string, unknown>): Fact {
  return {
    id: row.id as string,
    deckId: row.deck_id as string,
    unitId: (row.unit_id as string) ?? null,
    term: row.term as string,
    gloss: row.gloss as string,
    note: (row.note as string) ?? null,
    translit: (row.translit as string) ?? null,
    dedupKey: row.dedup_key as string,
    kind: ((row.kind as FactKind) ?? 'core'),
    keyPoints: parseStrings(row.key_points_json),
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
    archivedAt: (row.archived_at as string) ?? null,
  };
}

/** A JSON string-array column, tolerating NULL and anything malformed. */
function parseStrings(value: unknown): string[] {
  if (typeof value !== 'string' || !value) return [];
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

const jsonOrNull = (values: string[] | undefined): string | null =>
  values && values.length > 0 ? JSON.stringify(values) : null;

function toItem(row: Record<string, unknown>): Item {
  return {
    id: row.id as string,
    factId: row.fact_id as string,
    deckId: row.deck_id as string,
    unitId: (row.unit_id as string) ?? null,
    direction: row.direction as Direction,
    kind: ((row.kind as FactKind) ?? 'core'),
    prompt: row.prompt as string,
    expected: row.expected as string,
    answerLang: (row.answer_lang as string) ?? null,
    answerScript: row.answer_script as Script,

    tier: row.tier as Tier,
    tierStreak: row.tier_streak as number,
    tierFloor: row.tier_floor as Tier,
    tierCeiling: row.tier_ceiling as Tier,
    tierChangedAt: (row.tier_changed_at as string) ?? null,
    justPromoted: bool(row.just_promoted),

    due: row.due as string,
    stability: row.stability as number,
    difficulty: row.difficulty as number,
    elapsedDays: row.elapsed_days as number,
    scheduledDays: row.scheduled_days as number,
    learningSteps: row.learning_steps as number,
    reps: row.reps as number,
    lapses: row.lapses as number,
    state: row.state as ItemState,
    lastReview: (row.last_review as string) ?? null,

    consecutiveSkips: row.consecutive_skips as number,
    suspendedAt: (row.suspended_at as string) ?? null,
    suspendReason: (row.suspend_reason as string) ?? null,
    archivedAt: (row.archived_at as string) ?? null,
    createdAt: row.created_at as string,
  };
}

export function getItem(id: string): Item | null {
  const row = getDb().prepare('SELECT * FROM items WHERE id = ?').get(id);
  return row ? toItem(plain<Record<string, unknown>>(row)) : null;
}

/** Every string that counts as right, canonical first. */
export function answersFor(itemId: string): string[] {
  const rows = getDb()
    .prepare('SELECT text FROM item_answers WHERE item_id = ? ORDER BY ord')
    .all(itemId) as { text: string }[];
  return rows.map((r) => r.text);
}

export function dedupKeyFor(term: string, langCode: string | null): string {
  // An Irish noun is stored as "bád · an bád · i mbád"; the key is the bare noun.
  // French/Spanish/Italian/Portuguese/German nouns carry their article ("la maison");
  // the key is the bare noun, so a re-import without the article is the same fact.
  const keyed = langCode?.toLowerCase().startsWith('ga') ? baseOfTerm(term) : dedupBare(langCode, term);
  return foldDedupKey(keyed, languageMeta(langCode));
}

/**
 * A short-answer question is identified by its QUESTION, not its answer: two
 * questions can share a model answer's wording, and one question reworded in
 * its answer is still one question. Prefixed so it can never collide with a
 * core term's key in the same deck.
 */
export function deepDedupKey(question: string): string {
  return `q:${foldDedupKey(question, languageMeta('en'))}`;
}

function factDedupKey(
  kind: FactKind,
  term: string,
  gloss: string,
  langCode: string | null,
  labelAnswers = false,
): string {
  if (kind === 'deep') return deepDedupKey(gloss);
  // A label deck's answer is shared by many cues, so the cue is the identity.
  if (labelAnswers) return `c:${foldDedupKey(gloss, languageMeta(null))}`;
  return dedupKeyFor(term, langCode);
}

export interface FactInput {
  deckId: string;
  unitId?: string | null;
  term: string;
  gloss: string;
  note?: string | null;
  translit?: string | null;
  aliases?: string[];
  /** Default 'core'. A 'deep' fact's term is the model answer, its gloss the question. */
  kind?: FactKind;
  keyPoints?: string[];
  /** Deep only: the core terms it unlocks after, matched by dedup key. */
  buildsOn?: string[];
}

/**
 * Creates a fact and the items that test it.
 *
 * v1 only ever creates the `produce` direction — being shown the English and
 * having to type the French. The recognition direction is the easier one and
 * would halve how often each item is seen; the column and its unique
 * constraint are already in place for when it is wanted.
 */
export function createFact(input: FactInput): { fact: Fact; itemIds: string[] } {
  const deck = getDeck(input.deckId);
  if (!deck) throw new Error('No such deck');

  return tx(() => {
    const at = now();
    const factId = newId();
    const kind = input.kind ?? 'core';
    const lang = deck.langB ?? deck.langA;
    const key = factDedupKey(kind, input.term, input.gloss, lang, deck.labelAnswers);

    getDb()
      .prepare(
        `INSERT INTO facts (id, deck_id, unit_id, term, gloss, note, translit, dedup_key, kind, key_points_json,
                            created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        factId, deck.id, input.unitId ?? null, input.term, input.gloss, input.note ?? null, input.translit ?? null, key, kind,
        kind === 'deep' ? jsonOrNull(input.keyPoints) : null, at, at,
      );

    // A short-answer question — or a conjugated-form card — waits for the terms it builds on.
    const waits = kind === 'deep' || (input.buildsOn ?? []).length > 0;
    if (waits) addPrereqs(factId, input.buildsOn ?? [], lang);

    const itemId = createItem({
      locked: waits,
      factId,
      deck,
      unitId: input.unitId ?? null,
      direction: 'produce',
      kind,
      at,
      aliases: input.aliases ?? [],
    });

    // Kept after its terms were already mastered: nothing to wait for.
    if (waits) unlockDeepFacts([factId]);

    const fact = toFact(plain<Record<string, unknown>>(getDb().prepare('SELECT * FROM facts WHERE id = ?').get(factId)));
    return { fact, itemIds: [itemId] };
  });
}

function addPrereqs(factId: string, terms: string[], lang: string | null): void {
  const statement = getDb().prepare(
    'INSERT INTO fact_prereqs (fact_id, requires_key) VALUES (?, ?) ON CONFLICT DO NOTHING',
  );
  for (const term of terms) {
    if (term.trim()) statement.run(factId, dedupKeyFor(term.trim(), lang));
  }
}

/* ------------------------------------------------------------------ *
 * Locking: a short-answer question waits for the terms it builds on
 * ------------------------------------------------------------------ */

/** The tier every prerequisite must reach: typed from nothing. */
export const DEEP_UNLOCK_TIER = 3;
/**
 * A conjugated-form card (a core fact that builds on its verb) waits for less:
 * the verb only has to be past pure recognition, so you meet "shnámh" soon
 * after "snámh" rather than months later.
 */
export const FORM_UNLOCK_TIER = 2;

/**
 * Unlocks any of these deep facts whose prerequisites are all mastered.
 *
 * The rule: every prerequisite that exists as a live fact in the deck has an
 * item at tier ≥ 3, AND at least one exists. A prerequisite that was rejected
 * in triage (so never became a fact) is ignored rather than blocking forever —
 * but a question whose every prerequisite is missing stays locked, because it
 * would otherwise unlock on nothing at all.
 *
 * Only items locked for this reason ('prereq') are ever touched: something
 * the learner suspended by hand stays suspended.
 */
export function unlockDeepFacts(factIds: string[]): number {
  let unlocked = 0;
  for (const factId of factIds) {
    const fact = getDb().prepare('SELECT deck_id, kind FROM facts WHERE id = ?').get(factId) as
      | { deck_id: string; kind: string }
      | undefined;
    if (!fact) continue;
    const prereqs = getDb()
      .prepare(
        `SELECT p.requires_key,
                (SELECT MAX(i.tier) FROM facts f JOIN items i ON i.fact_id = f.id
                  WHERE f.deck_id = ? AND f.dedup_key = p.requires_key
                    AND f.archived_at IS NULL AND i.archived_at IS NULL) AS best_tier
         FROM fact_prereqs p WHERE p.fact_id = ?`,
      )
      .all(fact.deck_id, factId) as { requires_key: string; best_tier: number | null }[];
    const live = prereqs.filter((p) => p.best_tier !== null);
    const needed = fact.kind === 'deep' ? DEEP_UNLOCK_TIER : FORM_UNLOCK_TIER;
    // A question with no live prerequisite stays locked (it would unlock on nothing); a form
    // card whose verb was rejected in triage is simply a card, so it is released.
    if (live.length === 0 && fact.kind === 'deep') continue;
    if (live.some((p) => (p.best_tier as number) < needed)) continue;

    const result = getDb()
      .prepare(
        `UPDATE items SET suspended_at = NULL, suspend_reason = NULL, due = ?
         WHERE fact_id = ? AND suspend_reason = 'prereq' AND suspended_at IS NOT NULL`,
      )
      .run(now(), factId);
    unlocked += Number(result.changes);
  }
  return unlocked;
}

/** After a core fact climbs: the locked questions that build on it get a look. */
export function unlockDependentsOf(coreFactId: string): number {
  const rows = getDb()
    .prepare(
      `SELECT DISTINCT p.fact_id FROM fact_prereqs p
       JOIN facts core ON core.id = ? AND core.dedup_key = p.requires_key
       JOIN facts deep ON deep.id = p.fact_id AND deep.deck_id = core.deck_id
       JOIN items i ON i.fact_id = deep.id AND i.suspend_reason = 'prereq'`,
    )
    .all(coreFactId) as { fact_id: string }[];
  return unlockDeepFacts(rows.map((r) => r.fact_id));
}

/** The terms a deep fact is still waiting on, for display. */
export function prereqTerms(factId: string): { term: string; tier: number | null }[] {
  const rows = getDb()
    .prepare(
      `SELECT p.requires_key, f.term, (SELECT MAX(i.tier) FROM items i WHERE i.fact_id = f.id) AS tier
       FROM fact_prereqs p
       JOIN facts deep ON deep.id = p.fact_id
       LEFT JOIN facts f ON f.deck_id = deep.deck_id AND f.dedup_key = p.requires_key AND f.archived_at IS NULL
       WHERE p.fact_id = ?`,
    )
    .all(factId) as { requires_key: string; term: string | null; tier: number | null }[];
  return rows.map((r) => ({ term: r.term ?? r.requires_key, tier: r.tier }));
}

export function factKeyPoints(factId: string): string[] {
  const row = getDb().prepare('SELECT key_points_json FROM facts WHERE id = ?').get(factId) as
    | { key_points_json: string | null }
    | undefined;
  return parseStrings(row?.key_points_json);
}

function liveFactByDedupKey(deckId: string, key: string): Fact | null {
  const row = getDb()
    .prepare('SELECT * FROM facts WHERE deck_id = ? AND dedup_key = ? AND archived_at IS NULL')
    .get(deckId, key);
  return row ? toFact(plain<Record<string, unknown>>(row)) : null;
}

/** Records that a fact also turns up in `unitId`, beyond its home lesson. */
function linkFactToUnit(factId: string, unitId: string): void {
  getDb()
    .prepare('INSERT INTO fact_units (fact_id, unit_id, created_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING')
    .run(factId, unitId, now());
}

/** Appends new text to a note, skipping it if it's already said (case-insensitively). */
function appendNote(existing: string | null, addition: string | null | undefined): string | null {
  const add = (addition ?? '').trim();
  if (!add) return existing;
  if (!existing) return add;
  if (existing.toLowerCase().includes(add.toLowerCase())) return existing;
  return `${existing} — ${add}`;
}

/**
 * Creates a fact, UNLESS its term already exists live in this deck — in which
 * case the existing fact is reused instead of a second one being created.
 *
 * This is the guarantee behind lessons: importing "eau" into a Book 2 lesson
 * when it already exists (in Book 1, or anywhere else in the deck) must not
 * spawn a duplicate with its own fresh schedule. The existing item's tier,
 * FSRS state and reps are left completely untouched — only its accepted
 * answers, note, and lesson membership can grow.
 *
 * - If the existing fact has no home lesson yet, this lesson BECOMES its home.
 * - Otherwise, if this is a different lesson, the fact is additionally linked
 *   to it via `fact_units`, so unit-scoped practice for either lesson finds it.
 * - The candidate's term is kept as an alias if it differs from the canonical
 *   spelling already on record (e.g. an accent variant) — the canonical
 *   answer and the item's prompt/expected are never rewritten by a merge.
 */
export function upsertFact(input: FactInput): { fact: Fact; itemIds: string[]; merged: boolean } {
  const deck = getDeck(input.deckId);
  if (!deck) throw new Error('No such deck');

  return tx(() => {
    const kind = input.kind ?? 'core';
    const key = factDedupKey(kind, input.term, input.gloss, deck.langB ?? deck.langA, deck.labelAnswers);
    const existing = liveFactByDedupKey(deck.id, key);
    if (!existing) {
      const { fact, itemIds } = createFact(input);
      return { fact, itemIds, merged: false };
    }

    if (kind === 'deep') {
      // The same question again: it may build on more terms now, nothing else
      // changes — its model answer and schedule stay as they are.
      addPrereqs(existing.id, input.buildsOn ?? [], deck.langB ?? deck.langA);
      if (input.unitId && input.unitId !== existing.unitId) linkFactToUnit(existing.id, input.unitId);
      const items = getDb().prepare('SELECT id FROM items WHERE fact_id = ?').all(existing.id) as { id: string }[];
      return { fact: existing, itemIds: items.map((i) => i.id), merged: true };
    }

    if (existing.unitId === null && input.unitId) {
      // Homeless until now — adopt this lesson rather than merely linking it.
      getDb().prepare('UPDATE facts SET unit_id = ? WHERE id = ?').run(input.unitId, existing.id);
      getDb().prepare('UPDATE items SET unit_id = ? WHERE fact_id = ?').run(input.unitId, existing.id);
    } else if (input.unitId && input.unitId !== existing.unitId) {
      linkFactToUnit(existing.id, input.unitId);
    }

    const items = getDb().prepare('SELECT id FROM items WHERE fact_id = ?').all(existing.id) as { id: string }[];
    const lang = deck.langB ?? deck.langA;
    const canonicalFold = dedupKeyFor(existing.term, lang);
    const termIsVariant = dedupKeyFor(input.term, lang) === canonicalFold && input.term !== existing.term;

    for (const { id: itemId } of items) {
      const current = answersFor(itemId); // [canonical, ...aliases]
      const merged = new Set(current.map((a) => a));
      if (termIsVariant) merged.add(input.term);
      for (const alias of input.aliases ?? []) merged.add(alias);
      if (merged.size !== current.length) {
        setAnswers(itemId, current[0], [...merged].filter((a) => a !== current[0]), deck.langB ?? deck.langA);
      }
    }

    if (!existing.translit && input.translit) {
      getDb().prepare('UPDATE facts SET translit = ?, updated_at = ? WHERE id = ?').run(input.translit, now(), existing.id);
    }

    const note = appendNote(existing.note, input.note);
    if (note !== existing.note) {
      getDb().prepare('UPDATE facts SET note = ?, updated_at = ? WHERE id = ?').run(note, now(), existing.id);
    }

    const fact = toFact(
      plain<Record<string, unknown>>(getDb().prepare('SELECT * FROM facts WHERE id = ?').get(existing.id)),
    );
    return { fact, itemIds: items.map((i) => i.id), merged: true };
  });
}

function createItem(args: {
  /** Starts suspended ('prereq') until the terms it builds on are learned. */
  locked: boolean;
  factId: string;
  deck: Deck;
  unitId: string | null;
  direction: Direction;
  kind: FactKind;
  at: string;
  aliases: string[];
}): string {
  const { factId, deck, unitId, direction, kind, at, aliases, locked } = args;
  const fact = toFact(
    plain<Record<string, unknown>>(getDb().prepare('SELECT * FROM facts WHERE id = ?').get(factId)),
  );

  // `produce` shows the gloss and asks for the term; `recognise` is the
  // mirror. Denormalised onto the row so the drill query needs no join.
  const prompt = direction === 'produce' ? fact.gloss : fact.term;
  const expected = direction === 'produce' ? fact.term : fact.gloss;
  const answerLang = direction === 'produce' ? deck.langB ?? deck.langA : deck.langA;
  const answerScript: Script = direction === 'produce' ? deck.scriptB ?? 'latin' : 'latin';

  const id = newId();
  const schedule = newSchedule(new Date(at));
  // A short-answer question has no ladder: it is free from the start (floor =
  // ceiling = 3), and it waits, suspended, until its terms are mastered.
  const deep = kind === 'deep';
  getDb()
    .prepare(
      `INSERT INTO items (id, fact_id, deck_id, unit_id, direction, kind, prompt, expected,
                          answer_lang, answer_script, tier, tier_streak, tier_floor, tier_ceiling,
                          due, stability, difficulty, elapsed_days, scheduled_days, learning_steps,
                          reps, lapses, state, last_review, created_at, suspended_at, suspend_reason)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      factId,
      deck.id,
      unitId,
      direction,
      kind,
      prompt,
      expected,
      deep ? 'en' : answerLang,
      deep ? 'latin' : answerScript,
      deep ? 3 : 0,
      deep ? 3 : 0,
      deep ? 3 : deck.maxTier,
      schedule.due,
      schedule.stability,
      schedule.difficulty,
      schedule.elapsedDays,
      schedule.scheduledDays,
      schedule.learningSteps,
      schedule.reps,
      schedule.lapses,
      schedule.state,
      schedule.lastReview,
      at,
      locked ? at : null,
      locked ? 'prereq' : null,
    );

  setAnswers(id, expected, aliases, deep ? 'en' : answerLang);
  return id;
}

/** Replaces the accepted-answer list. ord 0 is canonical and matches `expected`. */
export function setAnswers(
  itemId: string,
  canonical: string,
  aliases: string[],
  langCode: string | null,
  kinds: Record<string, AnswerKind> = {},
): void {
  const meta = languageMeta(langCode);
  getDb().prepare('DELETE FROM item_answers WHERE item_id = ?').run(itemId);
  const statement = getDb().prepare(
    'INSERT INTO item_answers (item_id, ord, text, kind, fold_key) VALUES (?, ?, ?, ?, ?)',
  );
  const all = [canonical, ...aliases.filter((a) => a.trim().length > 0 && a !== canonical)];
  all.forEach((text, ord) => {
    statement.run(itemId, ord, text, ord === 0 ? 'canonical' : kinds[text] ?? 'alias', foldDedupKey(text, meta));
  });
}

export interface ItemFilter {
  deckId?: string;
  unitId?: string;
  tier?: Tier;
  query?: string;
  limit?: number;
  offset?: number;
}

export function listItems(filter: ItemFilter = {}): Item[] {
  const where: string[] = ['archived_at IS NULL'];
  const values: unknown[] = [];
  if (filter.deckId) {
    where.push('deck_id = ?');
    values.push(filter.deckId);
  }
  if (filter.unitId) {
    where.push('unit_id = ?');
    values.push(filter.unitId);
  }
  if (filter.tier !== undefined) {
    where.push('tier = ?');
    values.push(filter.tier);
  }
  if (filter.query) {
    where.push('(prompt LIKE ? OR expected LIKE ?)');
    values.push(`%${filter.query}%`, `%${filter.query}%`);
  }
  const rows = getDb()
    .prepare(
      `SELECT * FROM items WHERE ${where.join(' AND ')} ORDER BY created_at DESC LIMIT ? OFFSET ?`,
    )
    .all(...(values as never[]), filter.limit ?? 100, filter.offset ?? 0);
  return plainAll<Record<string, unknown>>(rows).map(toItem);
}

export function countItems(): number {
  const row = getDb().prepare('SELECT COUNT(*) AS n FROM items WHERE archived_at IS NULL').get() as { n: number };
  return row.n;
}

/** Back to the very start: a fresh card and the bottom of the ladder. */
export function resetItem(id: string): Item | null {
  const schedule = newSchedule();
  getDb()
    .prepare(
      `UPDATE items SET tier = 0, tier_streak = 0, tier_floor = 0, just_promoted = 0,
              consecutive_skips = 0, due = ?, stability = ?, difficulty = ?, elapsed_days = ?,
              scheduled_days = ?, learning_steps = ?, reps = ?, lapses = ?, state = ?, last_review = ?
       WHERE id = ?`,
    )
    .run(
      schedule.due,
      schedule.stability,
      schedule.difficulty,
      schedule.elapsedDays,
      schedule.scheduledDays,
      schedule.learningSteps,
      schedule.reps,
      schedule.lapses,
      schedule.state,
      schedule.lastReview,
      id,
    );
  return getItem(id);
}

export function archiveItem(id: string): void {
  getDb().prepare('UPDATE items SET archived_at = ? WHERE id = ?').run(now(), id);
}

export function setItemSuspended(id: string, suspended: boolean): void {
  // A hand decision replaces any automatic lock, either way.
  getDb()
    .prepare('UPDATE items SET suspended_at = ?, suspend_reason = NULL WHERE id = ?')
    .run(suspended ? now() : null, id);
}

/** Writes an advanced schedule back. The only place FSRS fields are updated. */
export function applyScheduleToItem(id: string, schedule: ScheduleFields): void {
  getDb()
    .prepare(
      `UPDATE items SET due = ?, stability = ?, difficulty = ?, elapsed_days = ?, scheduled_days = ?,
              learning_steps = ?, reps = ?, lapses = ?, state = ?, last_review = ?
       WHERE id = ?`,
    )
    .run(
      schedule.due,
      schedule.stability,
      schedule.difficulty,
      schedule.elapsedDays,
      schedule.scheduledDays,
      schedule.learningSteps,
      schedule.reps,
      schedule.lapses,
      schedule.state,
      schedule.lastReview,
      id,
    );
}

export function deferItem(id: string, due: string): void {
  getDb()
    .prepare('UPDATE items SET due = ?, consecutive_skips = consecutive_skips + 1 WHERE id = ?')
    .run(due, id);
}

export function applyLadderToItem(
  id: string,
  next: { tier: Tier; tierStreak: number; justPromoted: boolean; changed: boolean },
): void {
  getDb()
    .prepare(
      `UPDATE items SET tier = ?, tier_streak = ?, just_promoted = ?, consecutive_skips = 0,
              tier_changed_at = CASE WHEN ? THEN ? ELSE tier_changed_at END
       WHERE id = ?`,
    )
    .run(next.tier, next.tierStreak, flag(next.justPromoted), flag(next.changed), now(), id);
}

/**
 * Raises the floor once an item has been produced from nothing three times.
 * After that, offering it as multiple choice is noise.
 */
export function maybeRaiseFloor(itemId: string, cleanFreeAnswers: number): void {
  getDb()
    .prepare('UPDATE items SET tier_floor = 1 WHERE id = ? AND tier_floor = 0 AND ? >= 3')
    .run(itemId, cleanFreeAnswers);
}

export function countCleanFreeAnswers(itemId: string): number {
  const row = getDb()
    .prepare(
      `SELECT COUNT(*) AS n FROM attempts
       WHERE item_id = ? AND tier = 3 AND verdict = 'correct' AND attempt_index = 0 AND mode = 'drill'`,
    )
    .get(itemId) as { n: number };
  return row.n;
}

/* ------------------------------------------------------------------ *
 * Ingestion and triage
 * ------------------------------------------------------------------ */

function toCandidate(row: Record<string, unknown>): TriageCandidate {
  let aliases: string[] = [];
  if (row.aliases_json) {
    try {
      aliases = JSON.parse(row.aliases_json as string) as string[];
    } catch {
      aliases = [];
    }
  }
  return {
    id: row.id as string,
    batchId: row.batch_id as string,
    deckId: row.deck_id as string,
    unitId: (row.unit_id as string) ?? null,
    ord: row.ord as number,
    term: row.term as string,
    gloss: row.gloss as string,
    note: (row.note as string) ?? null,
    translit: (row.translit as string) ?? null,
    aliases,
    dedupKey: row.dedup_key as string,
    duplicateOfFactId: (row.duplicate_of_fact_id as string) ?? null,
    aiConfidence: (row.ai_confidence as number) ?? null,
    aiRationale: (row.ai_rationale as string) ?? null,
    aiSpan: (row.ai_span as string) ?? null,
    kind: ((row.kind as FactKind) ?? 'core'),
    keyPoints: parseStrings(row.key_points_json),
    buildsOn: parseStrings(row.builds_on_json),
    importance: (row.importance as number) ?? null,
    category: (row.category as string) ?? null,
    status: row.status as TriageCandidate['status'],
    decidedAt: (row.decided_at as string) ?? null,
    factId: (row.fact_id as string) ?? null,
    createdAt: row.created_at as string,
  };
}

export interface CandidateInput {
  term: string;
  gloss: string;
  note?: string | null;
  translit?: string | null;
  aliases?: string[];
  aiConfidence?: number | null;
  aiRationale?: string | null;
  aiSpan?: string | null;
  /** The document parser's extras. Every other import leaves these unset. */
  kind?: FactKind;
  keyPoints?: string[];
  buildsOn?: string[];
  importance?: number | null;
  category?: string | null;
  /** Set by the grammar pass: this row is a verb, so Irish noun expansion must not touch it. */
  partOfSpeech?: 'verb';
}

export interface IngestResult {
  batchId: string;
  /** Rows actually written as pending. */
  candidates: number;
  /** Written, but flagged because a live fact already covers them. */
  duplicates: number;
  /** Dropped: this exact term was thrown away in an earlier triage. */
  previouslyRejected: number;
  /** Dropped: already sitting in the triage queue, here or from a past import. */
  alreadyPending: number;
}

/**
 * Records one import as a batch of pending candidates.
 *
 * Nothing here enters rotation — promotion is a separate, explicit act. Two
 * kinds of collision are handled differently on purpose: a row matching a live
 * fact is flagged as a duplicate but still shown ("already have this" rather
 * than a silent drop, which looks like data loss), whereas a row matching
 * something previously *rejected* is dropped, so re-importing the same CSV
 * doesn't re-offer what you already threw away.
 */
export function ingest(args: {
  deckId: string;
  unitId?: string | null;
  sourceKind: SourceKind;
  sourceName?: string | null;
  rawText?: string | null;
  aiModel?: string | null;
  aiPromptVersion?: string | null;
  candidates: CandidateInput[];
  /** Irish decks: treat rows with no noun/gender marker as nouns too. */
  irishNouns?: 'marked' | 'all';
  parseJobId?: string | null;
}): IngestResult {
  const deck = getDeck(args.deckId);
  if (!deck) throw new Error('No such deck');
  const langCode = deck.langB ?? deck.langA;

  return tx(() => {
    const at = now();
    const batchId = newId();
    getDb()
      .prepare(
        `INSERT INTO ingest_batches (id, deck_id, unit_id, source_kind, source_name, raw_text,
                                     ai_model, ai_prompt_version, created_at, parse_job_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        batchId,
        deck.id,
        args.unitId ?? null,
        args.sourceKind,
        args.sourceName ?? null,
        args.rawText ?? null,
        args.aiModel ?? null,
        args.aiPromptVersion ?? null,
        at,
        args.parseJobId ?? null,
      );

    const liveKeys = new Map(
      (
        getDb()
          .prepare('SELECT id, dedup_key FROM facts WHERE deck_id = ? AND archived_at IS NULL').all(deck.id) as {
          id: string;
          dedup_key: string;
        }[]
      ).map((r) => [r.dedup_key, r.id]),
    );
    const rejectedKeys = new Set(
      (
        getDb()
          .prepare("SELECT dedup_key FROM triage_candidates WHERE deck_id = ? AND status = 'rejected'")
          .all(deck.id) as { dedup_key: string }[]
      ).map((r) => r.dedup_key),
    );
    const pendingKeys = new Set(
      (
        getDb()
          .prepare("SELECT dedup_key FROM triage_candidates WHERE deck_id = ? AND status = 'pending'")
          .all(deck.id) as { dedup_key: string }[]
      ).map((r) => r.dedup_key),
    );

    const statement = getDb().prepare(
      `INSERT INTO triage_candidates (id, batch_id, deck_id, unit_id, ord, term, gloss, note, translit,
                                      aliases_json, dedup_key, duplicate_of_fact_id,
                                      ai_confidence, ai_rationale, ai_span, status, created_at,
                                      kind, key_points_json, builds_on_json, importance, category)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?)`,
    );

    let written = 0;
    let duplicates = 0;
    let previouslyRejected = 0;
    let alreadyPending = 0;

    const irish = langCode?.toLowerCase().startsWith('ga') ?? false;

    for (const raw of args.candidates) {
      const kind = raw.kind ?? 'core';
      // Nouns get their article and eclipsis forms; a word that arrived
      // already mutated is traced back to its dictionary form first.
      const candidate = irish ? applyIrishNoun(raw, args.irishNouns === 'all') : raw;
      const term = candidate.term.trim();
      const gloss = candidate.gloss.trim();
      if (!term || !gloss) continue;
      const key = factDedupKey(kind, term, gloss, langCode, deck.labelAnswers);

      if (rejectedKeys.has(key)) {
        previouslyRejected += 1;
        continue;
      }
      // Already queued — either by an earlier import or by a duplicate row
      // further up this same file. Keep the first and say so.
      if (pendingKeys.has(key)) {
        alreadyPending += 1;
        continue;
      }
      pendingKeys.add(key);

      const duplicateOf = liveKeys.get(key) ?? null;
      if (duplicateOf) duplicates += 1;

      statement.run(
        newId(),
        batchId,
        deck.id,
        args.unitId ?? null,
        written,
        term,
        gloss,
        candidate.note ?? null,
        candidate.translit ?? null,
        candidate.aliases && candidate.aliases.length > 0 ? JSON.stringify(candidate.aliases) : null,
        key,
        duplicateOf,
        candidate.aiConfidence ?? null,
        candidate.aiRationale ?? null,
        candidate.aiSpan ?? null,
        at,
        kind,
        kind === 'deep' ? jsonOrNull(candidate.keyPoints) : null,
        jsonOrNull(candidate.buildsOn),
        candidate.importance ?? null,
        candidate.category ?? null,
      );
      written += 1;
    }

    return { batchId, candidates: written, duplicates, previouslyRejected, alreadyPending };
  });
}

/** The Irish noun step of `ingest`, on its own so the retrofit can run it over existing cards. */
export function applyIrishNoun(raw: CandidateInput, all: boolean): CandidateInput {
  if ((raw.kind ?? 'core') !== 'core' || raw.partOfSpeech === 'verb') return raw;
  const noun = expandIrishNoun(raw, { all });
  if (!noun) return raw;
  return {
    ...raw,
    term: noun.term,
    gloss: noun.gloss,
    aliases: [...new Set([...noun.aliases, ...(raw.aliases ?? [])])],
    note: [raw.note ? takeNoteMarker(raw.note) : '', noun.note ?? ''].filter(Boolean).join(' — ') || null,
  };
}

function takeNoteMarker(note: string): string {
  return takeMarker(note).text;
}

export interface TriageFilter {
  deckId?: string;
  batchId?: string;
  /** Everything a document-parser job produced, across its lessons. */
  jobId?: string;
  unitId?: string;
  minImportance?: number;
  kind?: FactKind;
}

function triageWhere(filter: TriageFilter): { sql: string; values: unknown[] } {
  const where: string[] = ["status = 'pending'"];
  const values: unknown[] = [];
  if (filter.deckId) {
    where.push('deck_id = ?');
    values.push(filter.deckId);
  }
  if (filter.batchId) {
    where.push('batch_id = ?');
    values.push(filter.batchId);
  }
  if (filter.jobId) {
    where.push('batch_id IN (SELECT id FROM ingest_batches WHERE parse_job_id = ?)');
    values.push(filter.jobId);
  }
  if (filter.unitId) {
    where.push('unit_id = ?');
    values.push(filter.unitId);
  }
  if (filter.minImportance !== undefined) {
    where.push('importance >= ?');
    values.push(filter.minImportance);
  }
  if (filter.kind) {
    where.push('kind = ?');
    values.push(filter.kind);
  }
  return { sql: where.join(' AND '), values };
}

export function listTriage(filter: TriageFilter & { limit?: number } = {}): TriageCandidate[] {
  const where = triageWhere(filter);
  const rows = getDb()
    .prepare(`SELECT * FROM triage_candidates WHERE ${where.sql} ORDER BY created_at, batch_id, ord LIMIT ?`)
    .all(...(where.values as never[]), filter.limit ?? 50);
  return plainAll<Record<string, unknown>>(rows).map(toCandidate);
}

export function pendingTriageIds(filter: TriageFilter | string = {}): string[] {
  const where = triageWhere(typeof filter === 'string' ? { deckId: filter } : filter);
  // Core before deep, so a bulk keep creates the terms before the questions
  // that build on them (either order works; this one unlocks fewer times).
  const rows = getDb()
    .prepare(`SELECT id FROM triage_candidates WHERE ${where.sql} ORDER BY deck_id, kind = 'deep', ord`)
    .all(...(where.values as never[])) as { id: string }[];
  return rows.map((r) => r.id);
}

export function countTriage(filter: TriageFilter): number {
  const where = triageWhere(filter);
  const row = getDb()
    .prepare(`SELECT COUNT(*) AS n FROM triage_candidates WHERE ${where.sql}`)
    .get(...(where.values as never[])) as { n: number };
  return row.n;
}

export function countPendingTriage(): number {
  const row = getDb()
    .prepare("SELECT COUNT(*) AS n FROM triage_candidates WHERE status = 'pending'")
    .get() as { n: number };
  return row.n;
}

export interface PromoteEdits {
  term?: string;
  gloss?: string;
  note?: string | null;
  translit?: string | null;
  aliases?: string[];
  unitId?: string | null;
  keyPoints?: string[];
}

/**
 * The gate. Edits are applied before the fact is created, not after.
 *
 * Whether this becomes a new fact or reuses one already live in the deck is
 * decided fresh here by `upsertFact` — not by the `duplicateOfFactId` recorded
 * at import time, which can go stale (the match could since have been
 * archived, or an edit here can change which word this now names).
 */
export function promoteCandidate(
  id: string,
  edits: PromoteEdits = {},
): { factId: string; itemIds: string[]; merged: boolean } {
  return tx(() => {
    const row = getDb().prepare('SELECT * FROM triage_candidates WHERE id = ?').get(id);
    if (!row) throw new Error('No such candidate');
    const candidate = toCandidate(plain<Record<string, unknown>>(row));
    if (candidate.status !== 'pending') throw new Error('Already decided');

    const { fact, itemIds, merged } = upsertFact({
      deckId: candidate.deckId,
      unitId: edits.unitId !== undefined ? edits.unitId : candidate.unitId,
      term: edits.term ?? candidate.term,
      gloss: edits.gloss ?? candidate.gloss,
      note: edits.note !== undefined ? edits.note : candidate.note,
      translit: edits.translit !== undefined ? edits.translit : candidate.translit,
      aliases: edits.aliases ?? candidate.aliases,
      kind: candidate.kind,
      keyPoints: edits.keyPoints ?? candidate.keyPoints,
      buildsOn: candidate.buildsOn,
    });

    getDb()
      .prepare("UPDATE triage_candidates SET status = 'promoted', decided_at = ?, fact_id = ? WHERE id = ?")
      .run(now(), fact.id, id);

    return { factId: fact.id, itemIds, merged };
  });
}

export function rejectCandidate(id: string): void {
  getDb()
    .prepare("UPDATE triage_candidates SET status = 'rejected', decided_at = ? WHERE id = ? AND status = 'pending'")
    .run(now(), id);
}

/* ------------------------------------------------------------------ *
 * Retrofit: the grammar pass over cards that already exist
 * ------------------------------------------------------------------ */

export interface LanguageFact {
  factId: string;
  deckId: string;
  deckName: string;
  unitId: string | null;
  lang: string;
  term: string;
  gloss: string;
  note: string | null;
  aliases: string[];
  /** Most times any of its items has been reviewed. 0 = never seen. */
  reps: number;
}

export function listLanguageFacts(langs: string[]): LanguageFact[] {
  const marks = langs.map(() => '?').join(',');
  const rows = getDb()
    .prepare(
      `SELECT f.id, f.deck_id, d.name AS deck_name, f.unit_id, COALESCE(d.lang_b, d.lang_a) AS lang, f.term, f.gloss, f.note,
              (SELECT COALESCE(MAX(i.reps), 0) FROM items i WHERE i.fact_id = f.id) AS reps
       FROM facts f JOIN decks d ON d.id = f.deck_id
       WHERE f.archived_at IS NULL AND f.kind = 'core' AND COALESCE(d.lang_b, d.lang_a) IN (${marks})
       ORDER BY d.name, f.created_at, f.id`,
    )
    .all(...langs);
  return plainAll<Record<string, unknown>>(rows).map((r) => ({
    factId: r.id as string,
    deckId: r.deck_id as string,
    deckName: r.deck_name as string,
    unitId: (r.unit_id as string) ?? null,
    lang: r.lang as string,
    term: r.term as string,
    gloss: r.gloss as string,
    note: (r.note as string) ?? null,
    reps: Number(r.reps),
    aliases: (
      getDb()
        .prepare(
          `SELECT a.text FROM item_answers a JOIN items i ON i.id = a.item_id
           WHERE i.fact_id = ? AND a.kind = 'alias' ORDER BY a.ord`,
        )
        .all(r.id as string) as { text: string }[]
    ).map((a) => a.text),
  }));
}

/**
 * Rewrites a live fact's wording in place. Scheduling, tier and history are
 * never touched. Refuses (returns 'collision') if the new wording would be
 * the same fact as another one in the deck.
 */
export function rewriteFact(
  factId: string,
  next: { term: string; gloss: string; note: string | null; aliases: string[] },
): 'ok' | 'missing' | { collidesWith: string } {
  return tx(() => {
    const fact = getDb().prepare('SELECT deck_id FROM facts WHERE id = ?').get(factId) as { deck_id: string } | undefined;
    const deck = fact ? getDeck(fact.deck_id) : null;
    if (!fact || !deck) return 'missing';
    const lang = deck.langB ?? deck.langA;
    const key = deck.labelAnswers ? factDedupKey('core', next.term, next.gloss, lang, true) : dedupKeyFor(next.term, lang);
    const clash = getDb()
      .prepare('SELECT id, archived_at FROM facts WHERE deck_id = ? AND dedup_key = ? AND id <> ?')
      .get(deck.id, key, factId) as { id: string; archived_at: string | null } | undefined;
    if (clash && clash.archived_at === null) return { collidesWith: clash.id };
    // An archived card still owns the key (the column is UNIQUE per deck): move it aside.
    if (clash) getDb().prepare('UPDATE facts SET dedup_key = ? WHERE id = ?').run(`${key}#archived-${clash.id}`, clash.id);

    getDb()
      .prepare('UPDATE facts SET term = ?, gloss = ?, note = ?, dedup_key = ?, updated_at = ? WHERE id = ?')
      .run(next.term, next.gloss, next.note, key, now(), factId);
    const items = getDb().prepare('SELECT id, direction FROM items WHERE fact_id = ?').all(factId) as {
      id: string;
      direction: Direction;
    }[];
    for (const item of items) {
      const produce = item.direction === 'produce';
      getDb()
        .prepare('UPDATE items SET prompt = ?, expected = ? WHERE id = ?')
        .run(produce ? next.gloss : next.term, produce ? next.term : next.gloss, item.id);
      if (produce) setAnswers(item.id, next.term, next.aliases, lang);
    }
    return 'ok';
  });
}

/** Soft-removes a card (and its items). Used when two cards turn out to be the same word. */
export function archiveFact(factId: string): void {
  const at = now();
  getDb().prepare('UPDATE facts SET archived_at = ?, updated_at = ? WHERE id = ?').run(at, at, factId);
  getDb().prepare('UPDATE items SET archived_at = ? WHERE fact_id = ? AND archived_at IS NULL').run(at, factId);
}

/** Keeps a merged-away card's example sentence on the card that survives. */
export function appendFactNote(factId: string, note: string | null): void {
  if (!note?.trim()) return;
  const row = getDb().prepare('SELECT note FROM facts WHERE id = ?').get(factId) as { note: string | null } | undefined;
  if (!row || (row.note ?? '').includes(note.trim())) return;
  getDb()
    .prepare('UPDATE facts SET note = ?, updated_at = ? WHERE id = ?')
    .run([row.note, note.trim()].filter(Boolean).join(' — '), now(), factId);
}

export function getFactNote(factId: string): string | null {
  const row = getDb().prepare('SELECT note FROM facts WHERE id = ?').get(factId) as { note: string | null } | undefined;
  return row?.note ?? null;
}

export function factReps(factId: string): number {
  const row = getDb().prepare('SELECT COALESCE(MAX(reps), 0) AS r FROM items WHERE fact_id = ?').get(factId) as { r: number };
  return Number(row.r);
}

/**
 * Makes an existing card wait behind the card(s) it builds on — a conjugated
 * form behind its verb. A card that has already been reviewed is never hidden.
 */
export function holdFactBehind(factId: string, requires: string[]): void {
  tx(() => {
    const fact = getDb().prepare('SELECT deck_id FROM facts WHERE id = ?').get(factId) as { deck_id: string } | undefined;
    const deck = fact ? getDeck(fact.deck_id) : null;
    if (!fact || !deck) return;
    addPrereqs(factId, requires, deck.langB ?? deck.langA);
    getDb()
      .prepare(
        `UPDATE items SET suspended_at = ?, suspend_reason = 'prereq'
         WHERE fact_id = ? AND reps = 0 AND suspended_at IS NULL`,
      )
      .run(now(), factId);
    unlockDeepFacts([factId]);
  });
}

/* ------------------------------------------------------------------ *
 * Sessions and attempts
 * ------------------------------------------------------------------ */

function toSession(row: Record<string, unknown>): Session {
  return {
    id: row.id as string,
    mode: row.mode as SessionMode,
    scopeKind: row.scope_kind as Session['scopeKind'],
    scopeId: (row.scope_id as string) ?? null,
    budgetSeconds: row.budget_seconds as number,
    estSecondsPerItem: row.est_seconds_per_item as number,
    plannedItems: row.planned_items as number,
    servedItems: row.served_items as number,
    startedAt: row.started_at as string,
    endedAt: (row.ended_at as string) ?? null,
    endedReason: (row.ended_reason as EndedReason) ?? null,
  };
}

export function createSession(args: {
  mode: SessionMode;
  scope: SessionScope;
  budgetSeconds: number;
  estSecondsPerItem: number;
  plannedItems: number;
}): Session {
  const id = newId();
  getDb()
    .prepare(
      `INSERT INTO sessions (id, mode, scope_kind, scope_id, budget_seconds,
                             est_seconds_per_item, planned_items, started_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      args.mode,
      args.scope.kind,
      args.scope.id ?? null,
      args.budgetSeconds,
      args.estSecondsPerItem,
      args.plannedItems,
      now(),
    );
  return getSession(id)!;
}

export function getSession(id: string): Session | null {
  const row = getDb().prepare('SELECT * FROM sessions WHERE id = ?').get(id);
  return row ? toSession(plain<Record<string, unknown>>(row)) : null;
}

export function endSession(id: string, reason: EndedReason): Session | null {
  getDb()
    .prepare('UPDATE sessions SET ended_at = ?, ended_reason = ? WHERE id = ? AND ended_at IS NULL')
    .run(now(), reason, id);
  return getSession(id);
}

export interface AttemptRecord extends AttemptSubmission {
  sessionId: string;
  deckId: string;
  factId: string;
  mode: SessionMode;
  verdict: Verdict;
  grader: Grader;
  thinkingMs: number;
  choices: string[] | null;
  choiceSeed: number | null;
  aiConfidence: number | null;
  aiModel: string | null;
  aiRaw: string | null;
  /** Snapshots taken BEFORE the schedule advanced. */
  stateBefore: ItemState;
  intervalDays: number;
  stabilityBefore: number;
  fsrsGrade: FsrsGrade | null;
  tierBefore: Tier;
  tierAfter: Tier;
}

/** Append-only. Never updated, never deleted. */
export function recordAttempt(record: AttemptRecord): string {
  const id = newId();
  getDb()
    .prepare(
      `INSERT INTO attempts (id, item_id, session_id, deck_id, fact_id, presented_at, answered_at,
                             tier, attempt_index, mode, given, choice_index, choices_json, choice_seed,
                             verdict, grader, ai_confidence, ai_model, ai_raw,
                             latency_ms, thinking_ms, latency_valid, input_method,
                             state_before, interval_days, stability_before, fsrs_grade,
                             tier_before, tier_after)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      record.itemId,
      record.sessionId,
      record.deckId,
      record.factId,
      record.presentedAt,
      now(),
      record.tier,
      record.attemptIndex,
      record.mode,
      record.given,
      record.choiceIndex ?? null,
      record.choices ? JSON.stringify(record.choices) : null,
      record.choiceSeed,
      record.verdict,
      record.grader,
      record.aiConfidence,
      record.aiModel,
      record.aiRaw,
      record.latencyMs,
      record.thinkingMs,
      flag(record.latencyValid),
      record.inputMethod,
      record.stateBefore,
      record.intervalDays,
      record.stabilityBefore,
      record.fsrsGrade,
      record.tierBefore,
      record.tierAfter,
    );
  getDb().prepare('UPDATE sessions SET served_items = served_items + 1 WHERE id = ?').run(record.sessionId);
  return id;
}

/**
 * What you saw, in order. Deliberately not a score: if this returned "11/14"
 * the drill would have one, and the whole no-counters commitment would leak
 * out through the summary screen.
 */
export function sessionSummary(sessionId: string): SessionSummary {
  const rows = getDb()
    .prepare(
      `SELECT a.verdict, i.prompt, i.expected FROM attempts a
       JOIN items i ON i.id = a.item_id
       WHERE a.session_id = ? AND a.attempt_index = 0
       ORDER BY a.answered_at`,
    )
    .all(sessionId) as { verdict: Verdict; prompt: string; expected: string }[];
  return { items: rows.map((r) => ({ prompt: r.prompt, expected: r.expected, verdict: r.verdict })) };
}

/* ------------------------------------------------------------------ *
 * Queries the session selector needs
 * ------------------------------------------------------------------ */

function scopeClause(scope: SessionScope): { sql: string; values: unknown[] } {
  const base = scopeOnly(scope);
  // Short-answer questions need Claude to mark them; without it they wait.
  return scope.coreOnly ? { sql: `${base.sql} AND i.kind = 'core'`, values: base.values } : base;
}

function scopeOnly(scope: SessionScope): { sql: string; values: unknown[] } {
  switch (scope.kind) {
    case 'deck':
      return { sql: 'AND i.deck_id = ?', values: [scope.id] };
    case 'unit':
      // A word repeating in this lesson from elsewhere in the deck is linked
      // via fact_units rather than re-homed, so both are checked — see
      // upsertFact's comment for why re-homing would be wrong.
      return {
        sql: `AND (i.unit_id = ? OR EXISTS (
          SELECT 1 FROM fact_units fu WHERE fu.fact_id = i.fact_id AND fu.unit_id = ?
        ))`,
        values: [scope.id, scope.id],
      };
    case 'class':
      return {
        sql: 'AND i.deck_id IN (SELECT id FROM decks WHERE school_class_id = ? AND archived_at IS NULL)',
        values: [scope.id],
      };
    case 'domain':
      return {
        sql: 'AND i.deck_id IN (SELECT id FROM decks WHERE domain_id = ? AND archived_at IS NULL)',
        values: [scope.id],
      };
    default:
      return { sql: '', values: [] };
  }
}

const LIVE = `i.archived_at IS NULL AND i.suspended_at IS NULL
  AND i.deck_id IN (SELECT id FROM decks WHERE archived_at IS NULL)`;

/**
 * Items past their due date, most urgent first.
 *
 * Only items that have been reviewed at least once. A never-seen item is created
 * with due = now, so without this every unseen item in a fresh import looks
 * "overdue" and — ranked by how long ago it was created — outranks every real
 * review. Nothing new would ever be reviewed, and the cap on new items per
 * session would be bypassed entirely. New items come from `newItems`, capped.
 *
 * Ordered by how far overdue they are as a RATIO of their interval, not by raw
 * lateness: a two-day-late three-day item is closer to being forgotten than a
 * five-day-late ninety-day item, and ordering by raw lateness gets that exactly
 * backwards.
 */
export function dueItems(scope: SessionScope, asOf: string, limit: number): Item[] {
  const clause = scopeClause(scope);
  const rows = getDb()
    .prepare(
      `SELECT i.* FROM items i
       WHERE ${LIVE} AND i.reps > 0 AND i.due <= ? ${clause.sql}
       ORDER BY (julianday(?) - julianday(i.due)) / MAX(i.scheduled_days, 1) DESC, RANDOM()
       LIMIT ?`,
    )
    .all(asOf, ...(clause.values as never[]), asOf, limit);
  return plainAll<Record<string, unknown>>(rows).map(toItem);
}

/**
 * Never-seen items, in RANDOM order.
 *
 * Not by import order: a vocabulary export is usually alphabetical, so taking
 * the oldest rows first taught the deck a-to-z. Random also means a session's
 * new words are a spread across the whole list rather than one corner of it.
 */
export function newItems(scope: SessionScope, limit: number): Item[] {
  const clause = scopeClause(scope);
  const rows = getDb()
    .prepare(
      `SELECT i.* FROM items i
       WHERE ${LIVE} AND i.state = 0 AND i.reps = 0 ${clause.sql}
       ORDER BY RANDOM() LIMIT ?`,
    )
    .all(...(clause.values as never[]), limit);
  return plainAll<Record<string, unknown>>(rows).map(toItem);
}

/**
 * Not yet due, soonest first — i.e. lowest predicted retrievability.
 *
 * This is what makes a backlog counter unnecessary. When the learner is ahead, the
 * session is still exactly one budget long; it just contains the items closest
 * to falling out of memory, slightly early. That costs a little scheduling
 * efficiency and buys the complete absence of an empty state implying they should
 * have done more.
 */
export function earlyItems(scope: SessionScope, asOf: string, limit: number): Item[] {
  const clause = scopeClause(scope);
  const rows = getDb()
    .prepare(
      `SELECT i.* FROM items i
       WHERE ${LIVE} AND i.due > ? AND i.reps > 0 ${clause.sql}
       ORDER BY i.due ASC LIMIT ?`,
    )
    .all(asOf, ...(clause.values as never[]), limit);
  return plainAll<Record<string, unknown>>(rows).map(toItem);
}

/** One eligible item per deck in a class, so class revision spans its decks. */
export function oneItemPerDeckInClass(classId: string): Item[] {
  return oneItemPerDeck('school_class_id', classId);
}

/** The same for a domain: revising French touches every deck in it. */
export function oneItemPerDeckInDomain(domainId: string): Item[] {
  return oneItemPerDeck('domain_id', domainId);
}

function oneItemPerDeck(column: 'school_class_id' | 'domain_id', value: string): Item[] {
  const rows = getDb()
    .prepare(
      `SELECT i.* FROM items i
       JOIN (
         SELECT deck_id, MIN(due) AS first_due FROM items
         WHERE archived_at IS NULL AND suspended_at IS NULL AND kind = 'core'
           AND deck_id IN (SELECT id FROM decks WHERE ${column} = ? AND archived_at IS NULL)
         GROUP BY deck_id
       ) picks ON picks.deck_id = i.deck_id AND picks.first_due = i.due
       WHERE i.archived_at IS NULL AND i.suspended_at IS NULL AND i.kind = 'core'
       GROUP BY i.deck_id
       ORDER BY i.due`,
    )
    .all(value);
  return plainAll<Record<string, unknown>>(rows).map(toItem);
}

/** Siblings a multiple-choice question can draw wrong answers from. */
export function distractorPool(
  item: Pick<Item, 'deckId' | 'unitId' | 'direction'>,
  limit = 2000,
): { id: string; factId: string; expected: string; foldKey: string; unitId: string | null }[] {
  const rows = getDb()
    .prepare(
      `SELECT i.id, i.fact_id, i.expected, i.unit_id,
              COALESCE((SELECT fold_key FROM item_answers WHERE item_id = i.id AND ord = 0), i.expected) AS fold_key
       FROM items i
       WHERE i.archived_at IS NULL AND i.suspended_at IS NULL AND i.kind = 'core'
         AND i.deck_id = ? AND i.direction = ?
       ORDER BY CASE WHEN i.unit_id IS ? THEN 0 ELSE 1 END, i.created_at
       LIMIT ?`,
    )
    .all(item.deckId, item.direction, item.unitId, limit) as {
    id: string;
    fact_id: string;
    expected: string;
    unit_id: string | null;
    fold_key: string;
  }[];
  return rows.map((r) => ({
    id: r.id,
    factId: r.fact_id,
    expected: r.expected,
    foldKey: r.fold_key,
    unitId: r.unit_id,
  }));
}

/* ------------------------------------------------------------------ *
 * Pacing and calibration
 * ------------------------------------------------------------------ */

/** Default seconds per item per tier, before there is enough data to know. */
export const FALLBACK_SECONDS_PER_TIER: Record<Tier, number> = { 0: 5, 1: 9, 2: 11, 3: 14 };

const MIN_SAMPLES_FOR_PACING = 20;

/**
 * How long an item at each tier actually takes.
 *
 * A flat median across all items — which is what the sibling app uses — breaks
 * the moment a ladder makes one item a four-second click and another a
 * fifteen-second Arabic type-out: the session then over- or under-fills
 * depending on how much of the deck is still in multiple choice.
 */
export function secondsPerTier(): Record<Tier, number> {
  const result: Record<Tier, number> = { ...FALLBACK_SECONDS_PER_TIER };
  for (const tier of [0, 1, 2, 3] as Tier[]) {
    const rows = getDb()
      .prepare(
        `SELECT latency_ms FROM attempts
         WHERE tier = ? AND attempt_index = 0 AND latency_valid = 1
         ORDER BY answered_at DESC LIMIT 200`,
      )
      .all(tier) as { latency_ms: number }[];
    if (rows.length < MIN_SAMPLES_FOR_PACING) continue;
    const sorted = rows.map((r) => r.latency_ms).sort((a, b) => a - b);
    result[tier] = Math.max(2, sorted[Math.floor(sorted.length / 2)] / 1000);
  }
  return result;
}

/**
 * The learner's own 35th and 85th percentile thinking time at a tier.
 *
 * Fixed constants cannot survive a domain-agnostic app — "fast" for a French
 * word and "fast" for a neurotransmitter's function are different numbers.
 */
export function thinkingQuantiles(tier: Tier): { p35: number | null; p85: number | null; samples: number } {
  const rows = getDb()
    .prepare(
      `SELECT thinking_ms FROM attempts
       WHERE tier = ? AND attempt_index = 0 AND latency_valid = 1 AND verdict IN ('correct','almost')
       ORDER BY answered_at DESC LIMIT 300`,
    )
    .all(tier) as { thinking_ms: number }[];
  if (rows.length === 0) return { p35: null, p85: null, samples: 0 };
  const sorted = rows.map((r) => r.thinking_ms).sort((a, b) => a - b);
  const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))];
  return { p35: at(0.35), p85: at(0.85), samples: sorted.length };
}

/* ------------------------------------------------------------------ *
 * Trends — the one place progress is visible
 * ------------------------------------------------------------------ */

function windowStart(window: string): string {
  const match = /^(\d+)([dw])$/.exec(window);
  const days = match ? Number(match[1]) * (match[2] === 'w' ? 7 : 1) : 56;
  return new Date(Date.now() - days * 86_400_000).toISOString();
}

export function trends(args: { window?: string; classId?: string; deckId?: string } = {}) {
  const since = windowStart(args.window ?? '8w');
  const where: string[] = ['a.answered_at >= ?', 'a.attempt_index = 0', 'a.latency_valid = 1'];
  const values: unknown[] = [since];
  if (args.deckId) {
    where.push('a.deck_id = ?');
    values.push(args.deckId);
  } else if (args.classId) {
    where.push('a.deck_id IN (SELECT id FROM decks WHERE school_class_id = ?)');
    values.push(args.classId);
  }
  const clause = where.join(' AND ');

  const latencyByTier = ([0, 1, 2, 3] as Tier[]).map((tier) => {
    const rows = getDb()
      .prepare(`SELECT a.thinking_ms FROM attempts a WHERE ${clause} AND a.tier = ? ORDER BY a.thinking_ms`)
      .all(...(values as never[]), tier) as { thinking_ms: number }[];
    const sorted = rows.map((r) => r.thinking_ms);
    const at = (q: number) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))] : 0);
    return {
      tier,
      medianThinkingMs: at(0.5),
      p35: at(0.35),
      p85: at(0.85),
      n: sorted.length,
    };
  });

  const accuracyByTier = ([0, 1, 2, 3] as Tier[]).map((tier) => {
    const row = getDb()
      .prepare(
        `SELECT
           SUM(CASE WHEN a.verdict = 'correct' THEN 1 ELSE 0 END) AS correct,
           SUM(CASE WHEN a.verdict = 'almost'  THEN 1 ELSE 0 END) AS almost,
           SUM(CASE WHEN a.verdict = 'wrong'   THEN 1 ELSE 0 END) AS wrong,
           COUNT(*) AS n
         FROM attempts a WHERE ${clause} AND a.tier = ? AND a.verdict IN ('correct','almost','wrong')`,
      )
      .get(...(values as never[]), tier) as { correct: number; almost: number; wrong: number; n: number };
    return {
      tier,
      correct: row.correct ?? 0,
      almost: row.almost ?? 0,
      wrong: row.wrong ?? 0,
      n: row.n ?? 0,
    };
  });

  /**
   * Retention: first-try correct rate among items that were in Review state,
   * bucketed by how long the interval was. This is the question "is my memory
   * actually holding?" and it is only answerable because `state_before` and
   * `interval_days` were snapshotted before the schedule advanced.
   */
  const retentionRows = getDb()
    .prepare(
      `SELECT strftime('%Y-W%W', a.answered_at) AS week,
              CASE
                WHEN a.interval_days < 1  THEN '<1d'
                WHEN a.interval_days < 7  THEN '1-7d'
                WHEN a.interval_days < 30 THEN '7-30d'
                ELSE '30d+'
              END AS bucket,
              AVG(CASE WHEN a.verdict IN ('correct','almost') THEN 1.0 ELSE 0.0 END) AS rate,
              COUNT(*) AS n
       FROM attempts a
       WHERE ${clause} AND a.state_before = 2 AND a.verdict IN ('correct','almost','wrong')
       GROUP BY week, bucket ORDER BY week, bucket`,
    )
    .all(...(values as never[])) as { week: string; bucket: string; rate: number; n: number }[];

  const tierDistribution = ([0, 1, 2, 3] as Tier[]).map((tier) => {
    const row = getDb()
      .prepare(
        `SELECT COUNT(*) AS n FROM items i
         WHERE i.archived_at IS NULL AND i.suspended_at IS NULL AND i.tier = ?
         ${args.deckId ? 'AND i.deck_id = ?' : ''}
         ${!args.deckId && args.classId ? 'AND i.deck_id IN (SELECT id FROM decks WHERE school_class_id = ?)' : ''}`,
      )
      .get(...([tier, ...(args.deckId ? [args.deckId] : args.classId ? [args.classId] : [])] as never[])) as {
      n: number;
    };
    return { tier, items: row.n ?? 0 };
  });

  const attemptsByWeek = getDb()
    .prepare(
      `SELECT strftime('%Y-W%W', a.answered_at) AS week, COUNT(*) AS attempts,
              SUM(a.latency_ms) / 60000.0 AS minutes
       FROM attempts a WHERE ${clause} GROUP BY week ORDER BY week`,
    )
    .all(...(values as never[])) as { week: string; attempts: number; minutes: number }[];

  return {
    latencyByTier,
    accuracyByTier,
    retentionByWeek: retentionRows.map((r) => ({
      week: r.week,
      intervalBucket: r.bucket,
      firstTryCorrectRate: r.rate,
      n: r.n,
    })),
    tierDistribution,
    attemptsByWeek: attemptsByWeek.map((r) => ({
      week: r.week,
      attempts: r.attempts,
      minutes: Math.round(r.minutes ?? 0),
    })),
  };
}

/* ------------------------------------------------------------------ *
 * Tests
 * ------------------------------------------------------------------ */

/**
 * The pool a test may draw from: items already at tier 2 or above.
 *
 * This biases the mark upward by construction — everything new and everything
 * hard is excluded. That is why `coverage` is computed and posted alongside the
 * score: a mark from 15 of 212 eligible means something different from a mark
 * from 15 of 18.
 */
export function testEligibleCount(classId: string): number {
  const row = getDb()
    .prepare(
      `SELECT COUNT(*) AS n FROM items i
       WHERE i.archived_at IS NULL AND i.suspended_at IS NULL AND i.tier >= 2 AND i.kind = 'core'
         AND i.deck_id IN (SELECT id FROM decks WHERE school_class_id = ? AND archived_at IS NULL)`,
    )
    .get(classId) as { n: number };
  return row.n;
}

export function testEligibleItems(classId: string, limit: number): Item[] {
  const rows = getDb()
    .prepare(
      `SELECT i.* FROM items i
       WHERE i.archived_at IS NULL AND i.suspended_at IS NULL AND i.tier >= 2 AND i.kind = 'core'
         AND i.deck_id IN (SELECT id FROM decks WHERE school_class_id = ? AND archived_at IS NULL)
       GROUP BY i.fact_id
       ORDER BY RANDOM() LIMIT ?`,
    )
    .all(classId, limit);
  return plainAll<Record<string, unknown>>(rows).map(toItem);
}

export function createTest(args: {
  sessionId: string;
  classId: string;
  itemCount: number;
  coverage: number;
  scheduledTestId?: string | null;
}): string {
  const id = newId();
  getDb()
    .prepare(
      `INSERT INTO tests (id, session_id, school_class_id, item_count, coverage, created_at, scheduled_test_id)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(id, args.sessionId, args.classId, args.itemCount, args.coverage, now(), args.scheduledTestId ?? null);
  return id;
}

export function getTest(id: string): Record<string, unknown> | null {
  const row = getDb().prepare('SELECT * FROM tests WHERE id = ?').get(id);
  return row ? plain<Record<string, unknown>>(row) : null;
}

export function submitTest(id: string): { score: number; correct: number; total: number } {
  const test = getTest(id);
  if (!test) throw new Error('No such test');
  const row = getDb()
    .prepare(
      `SELECT SUM(CASE WHEN verdict IN ('correct','almost') THEN 1 ELSE 0 END) AS correct, COUNT(*) AS total
       FROM attempts WHERE session_id = ? AND attempt_index = 0`,
    )
    .get(test.session_id as string) as { correct: number; total: number };
  const correct = row.correct ?? 0;
  const total = row.total ?? 0;
  const score = total > 0 ? correct / total : 0;
  getDb()
    .prepare('UPDATE tests SET correct_count = ?, score = ?, submitted_at = ? WHERE id = ?')
    .run(correct, score, now(), id);
  return { score, correct, total };
}

export function perDeckTestBreakdown(sessionId: string) {
  return getDb()
    .prepare(
      `SELECT a.deck_id AS deckId, d.name AS deckName,
              SUM(CASE WHEN a.verdict IN ('correct','almost') THEN 1 ELSE 0 END) AS correct,
              COUNT(*) AS total
       FROM attempts a JOIN decks d ON d.id = a.deck_id
       WHERE a.session_id = ? AND a.attempt_index = 0
       GROUP BY a.deck_id ORDER BY d.name`,
    )
    .all(sessionId) as { deckId: string; deckName: string; correct: number; total: number }[];
}

/** Idempotency guard: a retried push must not create a second mark. */
export function markTestPosted(id: string, gradeEventId: string | null, error: string | null): void {
  getDb()
    .prepare('UPDATE tests SET posted_at = ?, grade_event_id = ?, post_error = ? WHERE id = ?')
    .run(error ? null : now(), gradeEventId, error, id);
}

/**
 * Tests that have been sat, newest first — for the class app reading how a
 * class is doing. Unsubmitted tests are abandoned drafts and are left out.
 */
export function listSubmittedTests(classId: string | null, limit = 10): Test[] {
  const rows = classId
    ? getDb()
      .prepare(
        `SELECT * FROM tests WHERE school_class_id = ? AND submitted_at IS NOT NULL
         ORDER BY submitted_at DESC LIMIT ?`,
      )
      .all(classId, limit)
    : getDb()
      .prepare('SELECT * FROM tests WHERE submitted_at IS NOT NULL ORDER BY submitted_at DESC LIMIT ?')
      .all(limit);
  return plainAll<Record<string, unknown>>(rows).map((row) => ({
    id: row.id as string,
    sessionId: row.session_id as string,
    schoolClassId: row.school_class_id as string,
    itemCount: row.item_count as number,
    correctCount: row.correct_count as number,
    score: (row.score as number) ?? null,
    coverage: (row.coverage as number) ?? null,
    submittedAt: (row.submitted_at as string) ?? null,
    postedAt: (row.posted_at as string) ?? null,
    gradeEventId: (row.grade_event_id as string) ?? null,
    postError: (row.post_error as string) ?? null,
    createdAt: row.created_at as string,
    scheduledTestId: (row.scheduled_test_id as string) ?? null,
  }));
}

export interface StrugglingItem {
  itemId: string;
  deckId: string;
  deckName: string;
  prompt: string;
  expected: string;
  tier: Tier;
  /** First-try wrong answers in the window. Skips and reveals are not misses. */
  misses: number;
}

/**
 * What a class keeps getting wrong, for a teacher to act on in the lesson.
 *
 * Read by the class app only — the drill UI never sees this. It is a list of words,
 * not a score: no accuracy figure, no count of how many are "behind". Recent
 * on purpose (30 days), so a word fixed in week one stops being reported.
 */
export function strugglingItems(classId: string, limit = 15, minMisses = 2): StrugglingItem[] {
  const since = new Date(Date.now() - 30 * 86_400_000).toISOString();
  const rows = getDb()
    .prepare(
      `SELECT i.id AS itemId, i.deck_id AS deckId, d.name AS deckName, i.prompt, i.expected, i.tier,
              SUM(CASE WHEN a.verdict = 'wrong' THEN 1 ELSE 0 END) AS misses
       FROM attempts a
       JOIN items i ON i.id = a.item_id
       JOIN decks d ON d.id = i.deck_id
       WHERE a.attempt_index = 0 AND a.answered_at >= ?
         AND d.school_class_id = ? AND d.archived_at IS NULL
         AND i.archived_at IS NULL AND i.suspended_at IS NULL
       GROUP BY i.id
       HAVING misses >= ?
       ORDER BY misses DESC, i.tier ASC
       LIMIT ?`,
    )
    .all(since, classId, minMisses, limit);
  return plainAll<StrugglingItem>(rows);
}

/** The mnemonic or example sentence, shown only after an answer. */
/** Romanisations for a set of facts, keyed by fact id. Facts without one are absent. */
export function translitForFacts(factIds: string[]): Map<string, string> {
  const out = new Map<string, string>();
  if (factIds.length === 0) return out;
  const marks = factIds.map(() => '?').join(',');
  const rows = getDb()
    .prepare(`SELECT id, translit FROM facts WHERE translit IS NOT NULL AND id IN (${marks})`)
    .all(...factIds) as { id: string; translit: string }[];
  for (const r of rows) out.set(r.id, r.translit);
  return out;
}

export function translitForItem(itemId: string): string | null {
  const row = getDb()
    .prepare('SELECT f.translit AS t FROM items i JOIN facts f ON f.id = i.fact_id WHERE i.id = ?')
    .get(itemId) as { t: string | null } | undefined;
  return row?.t ?? null;
}

export function noteForItem(itemId: string): string | null {
  const row = getDb()
    .prepare('SELECT f.note AS note FROM items i JOIN facts f ON f.id = i.fact_id WHERE i.id = ?')
    .get(itemId) as { note: string | null } | undefined;
  return row?.note ?? null;
}

/* ------------------------------------------------------------------ *
 * Claude runs
 * ------------------------------------------------------------------ */

export type RunPurpose = 'judge' | 'extract' | 'survey' | 'synthesize' | 'write' | 'edit';

export function recordRun(
  purpose: RunPurpose,
  credential: 'subscription' | 'api',
  apiKeySource: string | null,
  resultSubtype: string | null,
  costUsd: number | null,
): void {
  getDb()
    .prepare(
      `INSERT INTO runs (id, purpose, credential, api_key_source, result_subtype, cost_usd, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(newId(), purpose, credential, apiKeySource, resultSubtype, costUsd, now());
}

/** How much has run on each credential — the audit that says "never billed". */
export function runSummary(): { subscription: number; api: number } {
  const rows = getDb().prepare('SELECT credential, COUNT(*) AS n FROM runs GROUP BY credential').all() as {
    credential: string;
    n: number;
  }[];
  return {
    subscription: rows.find((r) => r.credential === 'subscription')?.n ?? 0,
    api: rows.find((r) => r.credential === 'api')?.n ?? 0,
  };
}

/* ------------------------------------------------------------------ *
 * Scheduled tests — set by the class app, sat here
 * ------------------------------------------------------------------ */

/** A scheduled test for this class id draws on every deck, not one class's. */
const WHOLE_LIBRARY_CLASS = 'everything';

/**
 * The same pool rule as an ordinary test — tier 2 and above, never archived
 * or suspended — narrowed by a spec. A test measures what can already be
 * produced; a spec only chooses which part of that to measure.
 */
function specPool(classId: string, spec: TestSpec): { sql: string; params: string[] } {
  // Short-answer questions stay out of tests: a test is quick and needs no AI.
  const where = ['i.archived_at IS NULL', 'i.suspended_at IS NULL', 'i.tier >= 2', "i.kind = 'core'"];
  const params: string[] = [];
  if (spec.deckIds.length > 0) {
    where.push(`i.deck_id IN (${spec.deckIds.map(() => '?').join(',')})`);
    params.push(...spec.deckIds);
  } else if (classId === WHOLE_LIBRARY_CLASS) {
    where.push('i.deck_id IN (SELECT id FROM decks WHERE archived_at IS NULL)');
  } else {
    where.push('i.deck_id IN (SELECT id FROM decks WHERE school_class_id = ? AND archived_at IS NULL)');
    params.push(classId);
  }
  if (spec.unitIds.length > 0) {
    const marks = spec.unitIds.map(() => '?').join(',');
    where.push(`(i.unit_id IN (${marks}) OR EXISTS (
      SELECT 1 FROM fact_units fu WHERE fu.fact_id = i.fact_id AND fu.unit_id IN (${marks})))`);
    params.push(...spec.unitIds, ...spec.unitIds);
  }
  return { sql: where.join(' AND '), params };
}

export function specEligibleCount(classId: string, spec: TestSpec): number {
  const pool = specPool(classId, spec);
  const row = getDb()
    .prepare(`SELECT COUNT(DISTINCT i.fact_id) AS n FROM items i WHERE ${pool.sql}`)
    .get(...pool.params) as { n: number };
  return row.n;
}

export function specItems(classId: string, spec: TestSpec): Item[] {
  const pool = specPool(classId, spec);
  const rows = getDb()
    .prepare(`SELECT i.* FROM items i WHERE ${pool.sql} GROUP BY i.fact_id ORDER BY RANDOM() LIMIT ?`)
    .all(...pool.params, spec.itemCount);
  return plainAll<Record<string, unknown>>(rows).map(toItem);
}

/** Enough to sit: a quiz of five can run on five items, but no test runs on fewer than five. */
export function neededFor(spec: TestSpec): number {
  return Math.max(5, Math.min(getSettings().minTestPool, spec.itemCount));
}

function parseIds(value: unknown): string[] {
  try {
    const parsed = JSON.parse(String(value ?? '[]')) as unknown;
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

function toScheduledTest(row: Record<string, unknown>): ScheduledTest {
  const spec: TestSpec = {
    deckIds: parseIds(row.deck_ids),
    unitIds: parseIds(row.unit_ids),
    itemCount: row.item_count as number,
  };
  const classId = row.school_class_id as string;
  const eligible = specEligibleCount(classId, spec);
  const testId = (row.test_id as string) ?? null;
  const score = testId
    ? ((getDb().prepare('SELECT score FROM tests WHERE id = ?').get(testId) as { score: number | null } | undefined)?.score ?? null)
    : null;
  return {
    id: row.id as string,
    schoolClassId: classId,
    schoolAssignmentId: (row.school_assignment_id as string) ?? null,
    title: row.title as string,
    kind: row.kind as 'test' | 'quiz',
    dueDate: (row.due_date as string) ?? null,
    note: (row.note as string) ?? null,
    status: row.status as ScheduledTestStatus,
    testId,
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
    ...spec,
    eligible,
    ready: eligible >= neededFor(spec),
    score,
  };
}

export function getScheduledTest(id: string): ScheduledTest | null {
  const row = getDb().prepare('SELECT * FROM scheduled_tests WHERE id = ?').get(id);
  return row ? toScheduledTest(plain<Record<string, unknown>>(row)) : null;
}

export function listScheduledTests(filter: { classId?: string; status?: ScheduledTestStatus } = {}): ScheduledTest[] {
  const where: string[] = [];
  const params: string[] = [];
  if (filter.classId) { where.push('school_class_id = ?'); params.push(filter.classId); }
  if (filter.status) { where.push('status = ?'); params.push(filter.status); }
  const rows = getDb()
    .prepare(
      `SELECT * FROM scheduled_tests ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
       ORDER BY (due_date IS NULL), due_date, created_at`,
    )
    .all(...params);
  return plainAll<Record<string, unknown>>(rows).map(toScheduledTest);
}

/**
 * Sets a test, or — when one already exists for the same assignment
 * and has not been sat — changes it. One assignment is one test.
 */
export function scheduleTest(args: {
  classId: string;
  assignmentId?: string | null;
  title: string;
  kind?: 'test' | 'quiz';
  dueDate?: string | null;
  note?: string | null;
} & Partial<TestSpec>): ScheduledTest {
  const deckIds = args.deckIds ?? [];
  const unitIds = args.unitIds ?? [];
  for (const deckId of deckIds) {
    if (!getDb().prepare('SELECT 1 FROM decks WHERE id = ?').get(deckId)) throw new Error(`No deck ${deckId}.`);
  }
  for (const unitId of unitIds) {
    if (!getDb().prepare('SELECT 1 FROM units WHERE id = ?').get(unitId)) throw new Error(`No lesson ${unitId}.`);
  }
  const stamp = now();
  const values = [
    args.title.trim(), args.kind ?? 'test', args.dueDate ?? null, JSON.stringify(deckIds),
    JSON.stringify(unitIds), args.itemCount ?? 15, args.note ?? null,
  ];

  if (args.assignmentId) {
    const existing = getDb()
      .prepare('SELECT id, status FROM scheduled_tests WHERE school_assignment_id = ?')
      .get(args.assignmentId) as { id: string; status: string } | undefined;
    if (existing) {
      if (existing.status === 'sat') throw new Error('That test has already been sat.');
      getDb()
        .prepare(
          `UPDATE scheduled_tests SET title = ?, kind = ?, due_date = ?, deck_ids = ?, unit_ids = ?,
             item_count = ?, note = ?, status = 'pending', updated_at = ? WHERE id = ?`,
        )
        .run(...values, stamp, existing.id);
      return getScheduledTest(existing.id)!;
    }
  }

  const id = newId();
  getDb()
    .prepare(
      `INSERT INTO scheduled_tests (id, school_class_id, school_assignment_id, title, kind, due_date,
         deck_ids, unit_ids, item_count, note, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
    )
    .run(id, args.classId, args.assignmentId ?? null, ...values, stamp, stamp);
  return getScheduledTest(id)!;
}

export function cancelScheduledTest(id: string): ScheduledTest | null {
  getDb()
    .prepare(`UPDATE scheduled_tests SET status = 'cancelled', updated_at = ? WHERE id = ? AND status = 'pending'`)
    .run(now(), id);
  return getScheduledTest(id);
}

export function markScheduledSat(id: string, testId: string): void {
  getDb()
    .prepare(`UPDATE scheduled_tests SET status = 'sat', test_id = ?, updated_at = ? WHERE id = ?`)
    .run(testId, now(), id);
}

/* ------------------------------------------------------------------ *
 * Drill sessions, as the class app reads them back
 * ------------------------------------------------------------------ */

/**
 * What was practised since a moment — for a class that sent the learner off
 * to drill for ten minutes and wants to know they went. Times and how many
 * items were seen, and deliberately nothing about how they went: drill
 * accuracy never reaches the class app.
 */
export function drillSessionsSince(since: string): {
  id: string; scopeKind: string; scopeId: string | null; scopeName: string | null;
  startedAt: string; endedAt: string | null; servedItems: number; endedReason: string | null;
}[] {
  const rows = getDb()
    .prepare(
      `SELECT s.id, s.scope_kind, s.scope_id, s.started_at, s.ended_at, s.served_items, s.ended_reason,
              COALESCE(d.name, u.name, dm.name) AS scope_name
         FROM sessions s
         LEFT JOIN decks d ON s.scope_kind = 'deck' AND d.id = s.scope_id
         LEFT JOIN units u ON s.scope_kind = 'unit' AND u.id = s.scope_id
         LEFT JOIN domains dm ON s.scope_kind = 'domain' AND dm.id = s.scope_id
        WHERE s.mode = 'drill' AND s.started_at >= ?
        ORDER BY s.started_at`,
    )
    .all(since);
  return plainAll<Record<string, unknown>>(rows).map((r) => ({
    id: r.id as string,
    scopeKind: r.scope_kind as string,
    scopeId: (r.scope_id as string) ?? null,
    scopeName: (r.scope_name as string) ?? null,
    startedAt: r.started_at as string,
    endedAt: (r.ended_at as string) ?? null,
    servedItems: (r.served_items as number) ?? 0,
    endedReason: (r.ended_reason as string) ?? null,
  }));
}

/* ------------------------------------------------------------------ *
 * The document parser's jobs
 * ------------------------------------------------------------------ */

export interface ParseChunkRow {
  id: string;
  jobId: string;
  ord: number;
  heading: string | null;
  text: string;
  digest: unknown;
  surveyStatus: 'pending' | 'done' | 'failed';
  lessonOrd: number | null;
  keep: boolean;
  unitId: string | null;
  draft: unknown;
  writeStatus: 'pending' | 'done' | 'failed';
  error: string | null;
}

const parseJson = (value: unknown): unknown => {
  if (typeof value !== 'string' || !value) return null;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return null;
  }
};

function toChunkRow(row: Record<string, unknown>): ParseChunkRow {
  return {
    id: row.id as string,
    jobId: row.job_id as string,
    ord: row.ord as number,
    heading: (row.heading as string) ?? null,
    text: row.text as string,
    digest: parseJson(row.digest_json),
    surveyStatus: row.survey_status as ParseChunkRow['surveyStatus'],
    lessonOrd: (row.lesson_ord as number) ?? null,
    keep: bool(row.keep),
    unitId: (row.unit_id as string) ?? null,
    draft: parseJson(row.draft_json),
    writeStatus: row.write_status as ParseChunkRow['writeStatus'],
    error: (row.error as string) ?? null,
  };
}

function chunkSummary(chunk: ParseChunkRow): ParseChunkSummary {
  const digest = (chunk.digest ?? {}) as { value?: unknown; summary?: unknown };
  const value = digest.value === 'high' || digest.value === 'medium' || digest.value === 'low' ? digest.value : null;
  return {
    ord: chunk.ord,
    heading: chunk.heading,
    chars: chunk.text.length,
    surveyStatus: chunk.surveyStatus,
    writeStatus: chunk.writeStatus,
    value,
    summary: typeof digest.summary === 'string' ? digest.summary : null,
    lessonOrd: chunk.lessonOrd,
    keep: chunk.keep,
  };
}

export function createParseJob(args: {
  sourceName: string | null;
  sourceKind: ParseSourceKind;
  chunks: { heading: string | null; text: string }[];
}): ParseJob {
  return tx(() => {
    const id = newId();
    const at = now();
    const charCount = args.chunks.reduce((n, c) => n + c.text.length, 0);
    getDb()
      .prepare(
        `INSERT INTO parse_jobs (id, source_name, source_kind, status, char_count, created_at, updated_at)
         VALUES (?, ?, ?, 'prepared', ?, ?, ?)`,
      )
      .run(id, args.sourceName, args.sourceKind, charCount, at, at);
    const statement = getDb().prepare(
      'INSERT INTO parse_chunks (id, job_id, ord, heading, text) VALUES (?, ?, ?, ?, ?)',
    );
    args.chunks.forEach((chunk, ord) => statement.run(newId(), id, ord, chunk.heading, chunk.text));
    return getParseJob(id)!;
  });
}

export function getParseJob(id: string): ParseJob | null {
  const row = getDb().prepare('SELECT * FROM parse_jobs WHERE id = ?').get(id);
  if (!row) return null;
  const r = plain<Record<string, unknown>>(row);
  return {
    id: r.id as string,
    sourceName: (r.source_name as string) ?? null,
    sourceKind: r.source_kind as ParseSourceKind,
    status: r.status as ParseJobStatus,
    resumeStatus: (r.resume_status as ParseJobStatus) ?? null,
    pauseReason: (r.pause_reason as string) ?? null,
    error: (r.error as string) ?? null,
    focus: (r.focus as string) ?? null,
    charCount: r.char_count as number,
    proposal: parseJson(r.proposal_json) as ParseProposal | null,
    domainId: (r.domain_id as string) ?? null,
    deckId: (r.deck_id as string) ?? null,
    result: parseJson(r.result_json) as ParseJobResult | null,
    chunks: listParseChunks(id).map(chunkSummary),
    createdAt: r.created_at as string,
    updatedAt: r.updated_at as string,
  };
}

export function listParseJobs(limit = 20): ParseJob[] {
  const rows = getDb().prepare('SELECT id FROM parse_jobs ORDER BY created_at DESC LIMIT ?').all(limit) as {
    id: string;
  }[];
  return rows.map((r) => getParseJob(r.id)!).filter(Boolean);
}

export function listParseChunks(jobId: string): ParseChunkRow[] {
  const rows = getDb().prepare('SELECT * FROM parse_chunks WHERE job_id = ? ORDER BY ord').all(jobId);
  return plainAll<Record<string, unknown>>(rows).map(toChunkRow);
}

export function updateParseJob(
  id: string,
  patch: Partial<{
    status: ParseJobStatus;
    resumeStatus: ParseJobStatus | null;
    pauseReason: string | null;
    error: string | null;
    focus: string | null;
    proposal: ParseProposal | null;
    domainId: string | null;
    deckId: string | null;
    result: ParseJobResult | null;
  }>,
): void {
  const columns: Record<string, string> = {
    status: 'status',
    resumeStatus: 'resume_status',
    pauseReason: 'pause_reason',
    error: 'error',
    focus: 'focus',
    proposal: 'proposal_json',
    domainId: 'domain_id',
    deckId: 'deck_id',
    result: 'result_json',
  };
  const sets: string[] = [];
  const values: unknown[] = [];
  for (const [key, value] of Object.entries(patch)) {
    const column = columns[key];
    if (!column || value === undefined) continue;
    sets.push(`${column} = ?`);
    values.push(column.endsWith('_json') ? (value === null ? null : JSON.stringify(value)) : value);
  }
  if (sets.length === 0) return;
  sets.push('updated_at = ?');
  values.push(now(), id);
  getDb().prepare(`UPDATE parse_jobs SET ${sets.join(', ')} WHERE id = ?`).run(...(values as never[]));
}

export function updateParseChunk(
  id: string,
  patch: Partial<{
    digest: unknown;
    surveyStatus: ParseChunkRow['surveyStatus'];
    lessonOrd: number | null;
    keep: boolean;
    unitId: string | null;
    draft: unknown;
    writeStatus: ParseChunkRow['writeStatus'];
    error: string | null;
  }>,
): void {
  const columns: Record<string, string> = {
    digest: 'digest_json',
    surveyStatus: 'survey_status',
    lessonOrd: 'lesson_ord',
    keep: 'keep',
    unitId: 'unit_id',
    draft: 'draft_json',
    writeStatus: 'write_status',
    error: 'error',
  };
  const sets: string[] = [];
  const values: unknown[] = [];
  for (const [key, value] of Object.entries(patch)) {
    const column = columns[key];
    if (!column || value === undefined) continue;
    sets.push(`${column} = ?`);
    values.push(
      column.endsWith('_json') ? (value === null ? null : JSON.stringify(value)) : key === 'keep' ? flag(value as boolean) : value,
    );
  }
  if (sets.length === 0) return;
  values.push(id);
  getDb().prepare(`UPDATE parse_chunks SET ${sets.join(', ')} WHERE id = ?`).run(...(values as never[]));
}

/** Jobs a server restart interrupted mid-stage. */
export function runningParseJobs(): { id: string; status: ParseJobStatus }[] {
  return getDb()
    .prepare("SELECT id, status FROM parse_jobs WHERE status IN ('surveying','synthesizing','writing')")
    .all() as { id: string; status: ParseJobStatus }[];
}

/** For the synthesis: what each existing domain already holds. */
export function domainSketches(): { id: string; name: string; decks: { id: string; name: string; sample: string[] }[] }[] {
  return listDomains().map((domain) => {
    const decks = getDb()
      .prepare('SELECT id, name FROM decks WHERE domain_id = ? AND archived_at IS NULL ORDER BY created_at')
      .all(domain.id) as { id: string; name: string }[];
    return {
      id: domain.id,
      name: domain.name,
      decks: decks.map((deck) => ({
        id: deck.id,
        name: deck.name,
        sample: (
          getDb()
            .prepare("SELECT term FROM facts WHERE deck_id = ? AND archived_at IS NULL AND kind = 'core' ORDER BY RANDOM() LIMIT 8")
            .all(deck.id) as { term: string }[]
        ).map((r) => r.term),
      })),
    };
  });
}

/** Live core terms in a deck, so the writer doesn't re-teach what is already there. */
export function deckCoreTerms(deckId: string, limit = 400): string[] {
  return (
    getDb()
      .prepare("SELECT term FROM facts WHERE deck_id = ? AND archived_at IS NULL AND kind = 'core' ORDER BY created_at LIMIT ?")
      .all(deckId, limit) as { term: string }[]
  ).map((r) => r.term);
}

/** Whether a live fact with this dedup key is in the deck. */
export function deckHasKey(deckId: string, key: string): boolean {
  return liveFactByDedupKey(deckId, key) !== null;
}

/* ------------------------------------------------------------------ *
 * The Testing Centre: level papers and sittings
 * ------------------------------------------------------------------ */

type PaperRow = {
  id: string; lang: string; kind: string; level: string | null; blueprint_version: number;
  status: string; progress: string | null; error: string | null; content_json: string; created_at: string;
};
type SittingRow = {
  id: string; paper_id: string; lang: string; kind: string; level: string | null; status: string;
  started_at: string; submitted_at: string | null; answers_json: string; result_json: string | null;
  passed: number | null; placed_level: string | null;
};

function toLevelPaper(row: PaperRow): LevelPaper {
  return {
    id: row.id, lang: row.lang as LevelLang, kind: row.kind as PaperKind, level: row.level as CefrLevel | null,
    status: row.status as PaperStatus, progress: row.progress, error: row.error, createdAt: row.created_at,
  };
}

function toLevelSitting(row: SittingRow): LevelSitting {
  const result = row.result_json ? (JSON.parse(row.result_json) as SittingResult) : null;
  return {
    id: row.id, paperId: row.paper_id, lang: row.lang as LevelLang, kind: row.kind as PaperKind,
    level: row.level as CefrLevel | null, status: row.status as SittingStatus,
    startedAt: row.started_at, submittedAt: row.submitted_at,
    answers: JSON.parse(row.answers_json) as SittingAnswers, result,
    pendingMarking: row.status === 'submitted',
  };
}

export function createLevelPaper(args: { lang: LevelLang; kind: PaperKind; level: CefrLevel | null; blueprintVersion: number }): LevelPaper {
  const id = newId();
  getDb()
    .prepare(
      `INSERT INTO level_papers (id, lang, kind, level, blueprint_version, status, created_at)
       VALUES (?, ?, ?, ?, ?, 'generating', ?)`,
    )
    .run(id, args.lang, args.kind, args.level, args.blueprintVersion, now());
  return getLevelPaper(id)!;
}

export function getLevelPaper(id: string): LevelPaper | null {
  const row = getDb().prepare('SELECT * FROM level_papers WHERE id = ?').get(id);
  return row ? toLevelPaper(plain<PaperRow>(row)) : null;
}

export function levelPaperContent(id: string): PaperContent {
  const row = getDb().prepare('SELECT content_json FROM level_papers WHERE id = ?').get(id) as { content_json: string } | undefined;
  return row ? (JSON.parse(row.content_json) as PaperContent) : { sections: [] };
}

export function levelPaperVersion(id: string): number {
  const row = getDb().prepare('SELECT blueprint_version FROM level_papers WHERE id = ?').get(id) as { blueprint_version: number } | undefined;
  return row?.blueprint_version ?? 0;
}

export function updateLevelPaper(
  id: string,
  patch: { status?: PaperStatus; progress?: string | null; error?: string | null; content?: PaperContent },
): void {
  const sets: string[] = [];
  const values: (string | null)[] = [];
  if (patch.status !== undefined) { sets.push('status = ?'); values.push(patch.status); }
  if (patch.progress !== undefined) { sets.push('progress = ?'); values.push(patch.progress); }
  if (patch.error !== undefined) { sets.push('error = ?'); values.push(patch.error); }
  if (patch.content !== undefined) { sets.push('content_json = ?'); values.push(JSON.stringify(patch.content)); }
  if (sets.length === 0) return;
  getDb().prepare(`UPDATE level_papers SET ${sets.join(', ')} WHERE id = ?`).run(...values, id);
}

/** Papers not yet used up: no sitting of them has been handed in. */
export function openLevelPapers(lang?: LevelLang): LevelPaper[] {
  const rows = getDb()
    .prepare(
      `SELECT p.* FROM level_papers p
       WHERE (? IS NULL OR p.lang = ?)
         AND NOT EXISTS (SELECT 1 FROM level_sittings s WHERE s.paper_id = p.id AND s.status != 'in_progress')
       ORDER BY p.created_at`,
    )
    .all(lang ?? null, lang ?? null);
  return plainAll<PaperRow>(rows).map(toLevelPaper);
}

export function deleteLevelPaper(id: string): void {
  getDb().prepare('DELETE FROM level_papers WHERE id = ?').run(id);
}

/** A paper being written when the server stopped cannot finish; what it had is kept for a retry. */
export function failInterruptedLevelPapers(): number {
  const result = getDb()
    .prepare("UPDATE level_papers SET status = 'failed', error = ? WHERE status = 'generating'")
    .run('The server restarted while this paper was being written. Carry on to finish it.');
  return Number(result.changes);
}

/** Subjects already used in this language's papers, so a new paper does not repeat them. */
export function recentPaperLabels(lang: LevelLang, limit = 6): PaperContent[] {
  const rows = getDb()
    .prepare("SELECT content_json FROM level_papers WHERE lang = ? AND status = 'ready' ORDER BY created_at DESC LIMIT ?")
    .all(lang, limit) as { content_json: string }[];
  return rows.map((r) => JSON.parse(r.content_json) as PaperContent);
}

export function createLevelSitting(paper: LevelPaper): LevelSitting {
  const id = newId();
  getDb()
    .prepare(
      `INSERT INTO level_sittings (id, paper_id, lang, kind, level, status, started_at)
       VALUES (?, ?, ?, ?, ?, 'in_progress', ?)`,
    )
    .run(id, paper.id, paper.lang, paper.kind, paper.level, now());
  return getLevelSitting(id)!;
}

export function getLevelSitting(id: string): LevelSitting | null {
  const row = getDb().prepare('SELECT * FROM level_sittings WHERE id = ?').get(id);
  return row ? toLevelSitting(plain<SittingRow>(row)) : null;
}

export function sittingInProgress(paperId: string): LevelSitting | null {
  const row = getDb().prepare("SELECT * FROM level_sittings WHERE paper_id = ? AND status = 'in_progress'").get(paperId);
  return row ? toLevelSitting(plain<SittingRow>(row)) : null;
}

/** Merges, so two saves racing each other cannot lose the other's answers. */
export function saveSittingAnswers(id: string, answers: SittingAnswers): void {
  tx(() => {
    const row = getDb().prepare("SELECT answers_json FROM level_sittings WHERE id = ? AND status = 'in_progress'").get(id) as
      | { answers_json: string }
      | undefined;
    if (!row) return;
    const merged = { ...(JSON.parse(row.answers_json) as SittingAnswers), ...answers };
    getDb().prepare('UPDATE level_sittings SET answers_json = ? WHERE id = ?').run(JSON.stringify(merged), id);
  });
}

export function recordSittingResult(id: string, result: SittingResult, fullyMarked: boolean): void {
  getDb()
    .prepare(
      `UPDATE level_sittings
       SET status = ?, submitted_at = COALESCE(submitted_at, ?), result_json = ?, passed = ?, placed_level = ?
       WHERE id = ?`,
    )
    .run(
      fullyMarked ? 'marked' : 'submitted', now(), JSON.stringify(result),
      fullyMarked ? (result.passed ? 1 : 0) : null, result.placedLevel ?? null, id,
    );
}

export function deleteLevelSitting(id: string): void {
  getDb().prepare("DELETE FROM level_sittings WHERE id = ? AND status = 'in_progress'").run(id);
}

export function levelSittings(lang: LevelLang): LevelSitting[] {
  const rows = getDb().prepare('SELECT * FROM level_sittings WHERE lang = ? ORDER BY started_at DESC').all(lang);
  return plainAll<SittingRow>(rows).map(toLevelSitting);
}

