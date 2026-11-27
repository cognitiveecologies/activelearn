import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';

/**
 * The only file that touches SQLite directly. Node's built-in `node:sqlite`
 * — no compile step, nothing that breaks on a fresh install or a Node
 * upgrade. All SQL lives in store.ts; migrations here are ordered and
 * append-only.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
export const DATA_DIR = resolve(HERE, '..', 'data');

let db: DatabaseSync;

export function getDb(): DatabaseSync {
  if (!db) throw new Error('Database not open. Call openDb() first.');
  return db;
}

export function openDb(file?: string): DatabaseSync {
  const path = file ?? process.env.ACTIVELEARN_DB ?? resolve(DATA_DIR, 'activelearn.db');
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });

  db = new DatabaseSync(path);
  if (path !== ':memory:') db.exec('PRAGMA journal_mode = WAL');
  // The attempts table is a ledger: an answer should be on disk before the
  // request returns.
  db.exec('PRAGMA synchronous = FULL');
  db.exec('PRAGMA foreign_keys = ON');

  migrate(db);
  seedSettings();
  return db;
}

export function closeDb(): void {
  if (db) {
    db.close();
    db = undefined as unknown as DatabaseSync;
  }
}

/** Ordered, append-only. Never edit a migration that has shipped — add a new one. */
const MIGRATIONS: { name: string; sql: string; foreignKeysOff?: boolean }[] = [
  {
    name: '001_initial',
    sql: `
      /* ---------------------------------------------------------------- *
       * Class-app mirror (optional integration)
       * ---------------------------------------------------------------- */

      -- A read-only cache of the class app's /api/state. Nothing here is a source of
      -- truth; the sync wipes and rewrites it. Decks reference class ids
      -- WITHOUT a foreign key, deliberately: the class app deleting a class must not
      -- cascade away a deck of French vocabulary that took an hour to curate.
      CREATE TABLE classes (
        id        TEXT PRIMARY KEY,
        name      TEXT NOT NULL,
        subject   TEXT,
        term      TEXT,
        active    INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
        synced_at TEXT NOT NULL
      );

      /* ---------------------------------------------------------------- *
       * Decks and units
       * ---------------------------------------------------------------- */

      CREATE TABLE decks (
        id              TEXT PRIMARY KEY,
        name            TEXT NOT NULL,
        -- Soft link. NULL = a personal deck with no class behind it.
        school_class_id TEXT,
        -- Drives grading strategy, not presentation.
        kind            TEXT NOT NULL CHECK (kind IN ('closed','open','language')),
        lang_a          TEXT,
        lang_b          TEXT,
        script_b        TEXT CHECK (script_b IS NULL OR script_b IN ('latin','arabic','cyrillic','other')),
        -- RTL is a property of the *answer field*, so it is stored rather than
        -- inferred from a language string at render time.
        rtl_answer      INTEGER NOT NULL DEFAULT 0 CHECK (rtl_answer IN (0,1)),
        bidirectional   INTEGER NOT NULL DEFAULT 0 CHECK (bidirectional IN (0,1)),
        max_tier        INTEGER NOT NULL DEFAULT 3 CHECK (max_tier BETWEEN 0 AND 3),
        created_at      TEXT NOT NULL,
        archived_at     TEXT
      );
      CREATE INDEX idx_decks_class ON decks(school_class_id) WHERE archived_at IS NULL;

      -- A chapter, week or lesson. The distractor pool prefers siblings in the
      -- same unit, so this is load-bearing for multiple-choice quality.
      CREATE TABLE units (
        id         TEXT PRIMARY KEY,
        deck_id    TEXT NOT NULL REFERENCES decks(id) ON DELETE CASCADE,
        name       TEXT NOT NULL,
        ord        INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        UNIQUE(deck_id, ord)
      );

      /* ---------------------------------------------------------------- *
       * Facts and items
       * ---------------------------------------------------------------- */

      -- A fact is the knowledge atom; an item is one testable direction of it.
      -- The split exists so "eau -> water" is ONE fact and (eventually) TWO
      -- items with independent schedules, and so the session selector can use
      -- fact_id to stop both appearing in the same ten minutes.
      CREATE TABLE facts (
        id          TEXT PRIMARY KEY,
        deck_id     TEXT NOT NULL REFERENCES decks(id) ON DELETE CASCADE,
        unit_id     TEXT REFERENCES units(id) ON DELETE SET NULL,
        term        TEXT NOT NULL,
        gloss       TEXT NOT NULL,
        -- Shown only AFTER an answer: mnemonic, example sentence, gender.
        note        TEXT,
        -- Folded form used for import dedup, written by store.ts with the same
        -- folding the grader uses, so "eleve" and "élève" cannot both import.
        dedup_key   TEXT NOT NULL,
        created_at  TEXT NOT NULL,
        updated_at  TEXT NOT NULL,
        archived_at TEXT,
        UNIQUE(deck_id, dedup_key)
      );
      CREATE INDEX idx_facts_unit ON facts(unit_id);

      CREATE TABLE items (
        id        TEXT PRIMARY KEY,
        fact_id   TEXT NOT NULL REFERENCES facts(id) ON DELETE CASCADE,
        -- Denormalised so the drill query is one indexed scan with no joins.
        deck_id   TEXT NOT NULL REFERENCES decks(id) ON DELETE CASCADE,
        unit_id   TEXT REFERENCES units(id) ON DELETE SET NULL,
        direction TEXT NOT NULL CHECK (direction IN ('produce','recognise')),
        prompt    TEXT NOT NULL,
        expected  TEXT NOT NULL,
        answer_lang   TEXT,
        answer_script TEXT NOT NULL DEFAULT 'latin'
                      CHECK (answer_script IN ('latin','arabic','cyrillic','other')),

        -- The scaffold ladder: its own axis, deliberately not derived from FSRS.
        tier            INTEGER NOT NULL DEFAULT 0 CHECK (tier BETWEEN 0 AND 3),
        tier_streak     INTEGER NOT NULL DEFAULT 0,
        -- Rises to 1 once the item has been answered cleanly at tier 3 three
        -- times, so one bad morning cannot dump a mastered word back into
        -- multiple choice — the exact passivity this app exists to prevent.
        tier_floor      INTEGER NOT NULL DEFAULT 0 CHECK (tier_floor BETWEEN 0 AND 3),
        tier_ceiling    INTEGER NOT NULL DEFAULT 3 CHECK (tier_ceiling BETWEEN 0 AND 3),
        tier_changed_at TEXT,
        -- The next presentation is the first at a freshly promoted tier. The
        -- grade mapping treats a miss there as a scaffold problem, not amnesia.
        just_promoted   INTEGER NOT NULL DEFAULT 0 CHECK (just_promoted IN (0,1)),

        -- FSRS state. Column names mirror ts-fsrs' Card, including
        -- learning_steps, which the scheduler reads on every review.
        due            TEXT NOT NULL,
        stability      REAL NOT NULL DEFAULT 0,
        difficulty     REAL NOT NULL DEFAULT 0,
        elapsed_days   REAL NOT NULL DEFAULT 0,
        scheduled_days REAL NOT NULL DEFAULT 0,
        learning_steps INTEGER NOT NULL DEFAULT 0,
        reps           INTEGER NOT NULL DEFAULT 0,
        lapses         INTEGER NOT NULL DEFAULT 0,
        state          INTEGER NOT NULL DEFAULT 0 CHECK (state IN (0,1,2,3)),
        last_review    TEXT,

        -- Never displayed; it only arms the anti-avoidance rule.
        consecutive_skips INTEGER NOT NULL DEFAULT 0,
        suspended_at TEXT,
        archived_at  TEXT,
        created_at   TEXT NOT NULL,
        UNIQUE(fact_id, direction)
      );
      CREATE INDEX idx_items_due  ON items(due)
        WHERE archived_at IS NULL AND suspended_at IS NULL;
      CREATE INDEX idx_items_deck ON items(deck_id, due)
        WHERE archived_at IS NULL AND suspended_at IS NULL;
      CREATE INDEX idx_items_unit ON items(unit_id);
      CREATE INDEX idx_items_fact ON items(fact_id);

      -- Every string that counts as right. ord 0 is canonical and is kept in
      -- sync with items.expected. A table rather than a JSON column because
      -- the distractor generator and the import de-duper both query across it.
      CREATE TABLE item_answers (
        item_id  TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
        ord      INTEGER NOT NULL,
        text     TEXT NOT NULL,
        -- 'canonical' shown on reveal; 'alias' accepted silently; 'tolerated'
        -- accepted but the canonical form is shown afterwards as a correction.
        kind     TEXT NOT NULL CHECK (kind IN ('canonical','alias','tolerated')),
        fold_key TEXT NOT NULL,
        PRIMARY KEY (item_id, ord)
      );
      CREATE INDEX idx_item_answers_fold ON item_answers(fold_key);

      /* ---------------------------------------------------------------- *
       * Ingestion and triage
       * ---------------------------------------------------------------- */

      -- source_kind already carries the AI values, so extracting items from
      -- pasted prose needs a new server/ai module and no migration.
      CREATE TABLE ingest_batches (
        id          TEXT PRIMARY KEY,
        deck_id     TEXT NOT NULL REFERENCES decks(id) ON DELETE CASCADE,
        unit_id     TEXT REFERENCES units(id) ON DELETE SET NULL,
        source_kind TEXT NOT NULL CHECK (source_kind IN ('csv','paste','manual','ai_prose')),
        source_name TEXT,
        -- Kept so an extraction can be re-run against a better prompt later.
        raw_text    TEXT,
        -- NULL for deterministic imports. An append-only candidate list graded
        -- by a model is worthless without knowing which model.
        ai_model    TEXT,
        ai_prompt_version TEXT,
        created_at  TEXT NOT NULL
      );

      -- Nothing enters rotation without an explicit promotion. Decided rows are
      -- KEPT, never deleted, so re-importing the same CSV cannot re-offer
      -- something already rejected.
      CREATE TABLE triage_candidates (
        id           TEXT PRIMARY KEY,
        batch_id     TEXT NOT NULL REFERENCES ingest_batches(id) ON DELETE CASCADE,
        deck_id      TEXT NOT NULL REFERENCES decks(id) ON DELETE CASCADE,
        unit_id      TEXT REFERENCES units(id) ON DELETE SET NULL,
        ord          INTEGER NOT NULL,
        term         TEXT NOT NULL,
        gloss        TEXT NOT NULL,
        note         TEXT,
        aliases_json TEXT CHECK (aliases_json IS NULL OR json_valid(aliases_json)),
        dedup_key    TEXT NOT NULL,
        -- Set at ingest if dedup_key already matches a live fact. Shown as
        -- "already have this" rather than hidden: a silent drop looks like
        -- data loss.
        duplicate_of_fact_id TEXT,
        ai_confidence REAL CHECK (ai_confidence IS NULL OR (ai_confidence BETWEEN 0 AND 1)),
        ai_rationale  TEXT,
        ai_span       TEXT,
        status       TEXT NOT NULL DEFAULT 'pending'
                     CHECK (status IN ('pending','promoted','rejected')),
        decided_at   TEXT,
        fact_id      TEXT REFERENCES facts(id) ON DELETE SET NULL,
        created_at   TEXT NOT NULL,
        UNIQUE(batch_id, ord)
      );
      CREATE INDEX idx_triage_pending ON triage_candidates(deck_id, ord)
        WHERE status = 'pending';

      /* ---------------------------------------------------------------- *
       * Sessions and the attempts ledger
       * ---------------------------------------------------------------- */

      CREATE TABLE sessions (
        id             TEXT PRIMARY KEY,
        mode           TEXT NOT NULL CHECK (mode IN ('drill','test')),
        scope_kind     TEXT NOT NULL CHECK (scope_kind IN ('everything','class','deck','unit')),
        scope_id       TEXT,
        budget_seconds INTEGER NOT NULL,
        -- What the pacing model believed when the queue was built, so a later
        -- change to the estimator can be told apart from a change in the learner.
        est_seconds_per_item REAL NOT NULL,
        planned_items  INTEGER NOT NULL,
        served_items   INTEGER NOT NULL DEFAULT 0,
        started_at     TEXT NOT NULL,
        ended_at       TEXT,
        -- Distinguishes "ran out of time" from "ran out of items", which read
        -- identically in raw counts.
        ended_reason   TEXT CHECK (ended_reason IS NULL OR ended_reason IN ('budget','queue_exhausted','abandoned')),
        CHECK (mode <> 'test' OR scope_kind IN ('class','deck','unit'))
      );
      CREATE INDEX idx_sessions_started ON sessions(started_at);

      -- Append-only. One row per presentation, including skips, reveals and the
      -- retype after a miss.
      CREATE TABLE attempts (
        id           TEXT PRIMARY KEY,
        item_id      TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
        session_id   TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        -- Denormalised for trends: "accuracy by tier for French, by week" must
        -- not need three joins.
        deck_id      TEXT NOT NULL,
        fact_id      TEXT NOT NULL,
        presented_at TEXT NOT NULL,
        answered_at  TEXT NOT NULL,
        tier         INTEGER NOT NULL CHECK (tier BETWEEN 0 AND 3),
        -- 0 = the graded first try. >0 = the retype-it-correctly practice rep,
        -- which never touches FSRS.
        attempt_index INTEGER NOT NULL DEFAULT 0,
        mode         TEXT NOT NULL CHECK (mode IN ('drill','test')),

        given        TEXT,
        choice_index INTEGER,
        choices_json TEXT CHECK (choices_json IS NULL OR json_valid(choices_json)),
        -- Lets a past multiple-choice screen be reconstructed exactly.
        choice_seed  INTEGER,

        verdict      TEXT NOT NULL
                     CHECK (verdict IN ('correct','almost','wrong','skip','revealed')),
        grader       TEXT NOT NULL
                     CHECK (grader IN ('choice','exact','alias','folded','ai','ai_fallback','override')),
        ai_confidence REAL,
        ai_model      TEXT,
        ai_raw        TEXT,

        latency_ms   INTEGER NOT NULL,
        -- Latency minus the typing allowance for this answer's length and
        -- script. THIS is the retrieval signal; raw latency is not, because a
        -- 14-grapheme Arabic answer takes four seconds to type when known cold.
        thinking_ms  INTEGER NOT NULL,
        -- 0 when the window lost focus, the field was pasted into, or the tab
        -- was hidden mid-item. Invalid latencies are excluded from the grade
        -- mapping AND from trend medians; without this one alt-tab poisons a
        -- quantile.
        latency_valid INTEGER NOT NULL DEFAULT 1 CHECK (latency_valid IN (0,1)),
        input_method  TEXT CHECK (input_method IS NULL OR input_method IN ('typed','pasted','clicked')),

        -- Snapshots taken BEFORE the schedule advanced. Retention-by-interval
        -- is impossible to reconstruct after the fact.
        state_before     INTEGER NOT NULL CHECK (state_before IN (0,1,2,3)),
        interval_days    REAL NOT NULL,
        stability_before REAL NOT NULL,
        -- The grade actually handed to ts-fsrs, or NULL when the schedule was
        -- untouched (skips, practice reps, test mode).
        fsrs_grade       INTEGER CHECK (fsrs_grade IS NULL OR fsrs_grade IN (1,2,3,4)),
        tier_before      INTEGER NOT NULL,
        tier_after       INTEGER NOT NULL
      );
      CREATE INDEX idx_attempts_item    ON attempts(item_id, answered_at);
      CREATE INDEX idx_attempts_session ON attempts(session_id);
      CREATE INDEX idx_attempts_at      ON attempts(answered_at);
      -- The trends view's workhorse.
      CREATE INDEX idx_attempts_trend   ON attempts(answered_at, tier, deck_id)
        WHERE attempt_index = 0;

      /* ---------------------------------------------------------------- *
       * Tests — the only thing that writes to the class app
       * ---------------------------------------------------------------- */

      CREATE TABLE tests (
        id              TEXT PRIMARY KEY,
        session_id      TEXT NOT NULL UNIQUE REFERENCES sessions(id) ON DELETE CASCADE,
        -- The SUBJECT class: a French vocabulary test is a French mark.
        school_class_id TEXT NOT NULL,
        item_count      INTEGER NOT NULL,
        correct_count   INTEGER NOT NULL DEFAULT 0,
        score           REAL,
        -- Goes into the note posted to the class app, because a mark from 12 of 400
        -- words means something different from a mark from 12 of 15.
        coverage        REAL,
        submitted_at    TEXT,
        -- UNIQUE(session_id) plus a non-null posted_at is the idempotency
        -- guard: a retried push cannot create a second mark.
        posted_at       TEXT,
        grade_event_id  TEXT,
        post_error      TEXT,
        created_at      TEXT NOT NULL
      );
      CREATE INDEX idx_tests_class ON tests(school_class_id, submitted_at);

      /* ---------------------------------------------------------------- *
       * Settings
       * ---------------------------------------------------------------- */

      -- Key/value rather than a wide singleton row, purely so that adding a
      -- preference never costs a migration in an append-only array.
      CREATE TABLE settings (
        key        TEXT PRIMARY KEY,
        value      TEXT NOT NULL CHECK (json_valid(value)),
        updated_at TEXT NOT NULL
      );
    `,
  },
  {
    name: '002_runs',
    sql: `
      -- One row per Claude call, so this app can never silently drift onto
      -- per-token API billing without it showing up here. api_key_source is
      -- the SDK's own report of which credential actually served the call:
      -- 'none' means the subscription, 'ANTHROPIC_API_KEY' means paying.
      CREATE TABLE runs (
        id             TEXT PRIMARY KEY,
        purpose        TEXT NOT NULL CHECK (purpose IN ('judge','extract')),
        credential     TEXT NOT NULL CHECK (credential IN ('subscription','api')),
        api_key_source TEXT,
        result_subtype TEXT,
        cost_usd       REAL,
        created_at     TEXT NOT NULL
      );
      CREATE INDEX idx_runs_at ON runs(created_at);
    `,
  },
  {
    name: '003_fact_units',
    sql: `
      -- A fact belongs to one "home" lesson (facts.unit_id — wherever it was
      -- first added) plus any number of OTHER lessons it also turns up in.
      -- Importing "eau" into a Book 2 lesson when it already exists in Book 1
      -- must not create a second fact with its own fresh schedule — it links
      -- the existing one here instead, so practising Book 2 alone surfaces it
      -- without duplicating its progress. See store.ts's upsertFact.
      CREATE TABLE fact_units (
        fact_id    TEXT NOT NULL REFERENCES facts(id) ON DELETE CASCADE,
        unit_id    TEXT NOT NULL REFERENCES units(id) ON DELETE CASCADE,
        created_at TEXT NOT NULL,
        PRIMARY KEY (fact_id, unit_id)
      );
      CREATE INDEX idx_fact_units_unit ON fact_units(unit_id);
    `,
  },
  {
    name: '004_scheduled_tests',
    sql: `
      -- Tests set by the class app. It sends a spec — which decks or lessons,
      -- how many items — and a due date. The test waits under Tests until the
      -- learner sits it, and its mark goes back to the subject class against
      -- the assignment it was set as.
      --
      -- school_assignment_id is UNIQUE: one assignment is one test, so a
      -- repeated request updates rather than duplicates. Null for a test with
      -- no assignment behind it (a recurring quiz, say).
      CREATE TABLE scheduled_tests (
        id                   TEXT PRIMARY KEY,
        school_class_id      TEXT NOT NULL,
        school_assignment_id TEXT UNIQUE,
        title                TEXT NOT NULL,
        kind                 TEXT NOT NULL DEFAULT 'test' CHECK (kind IN ('test','quiz')),
        due_date             TEXT,
        deck_ids             TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(deck_ids)),
        unit_ids             TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(unit_ids)),
        item_count           INTEGER NOT NULL DEFAULT 15,
        note                 TEXT,
        status               TEXT NOT NULL DEFAULT 'pending'
                               CHECK (status IN ('pending','sat','cancelled')),
        test_id              TEXT,
        created_at           TEXT NOT NULL,
        updated_at           TEXT NOT NULL
      );
      CREATE INDEX idx_scheduled_tests_status ON scheduled_tests(status, due_date);

      ALTER TABLE tests ADD COLUMN scheduled_test_id TEXT REFERENCES scheduled_tests(id);
    `,
  },
  {
    name: '005_domains',
    foreignKeysOff: true,
    sql: `
      -- The top level of the library: French, Biology, History. A deck lives in at
      -- most one domain; NULL means unsorted, which the library shows apart and
      -- offers to sort. Deleting a domain un-sorts its decks, it never removes them.
      CREATE TABLE domains (
        id          TEXT PRIMARY KEY,
        name        TEXT NOT NULL,
        ord         INTEGER NOT NULL DEFAULT 0,
        created_at  TEXT NOT NULL,
        archived_at TEXT
      );
      ALTER TABLE decks ADD COLUMN domain_id TEXT REFERENCES domains(id) ON DELETE SET NULL;
      CREATE INDEX idx_decks_domain ON decks(domain_id) WHERE archived_at IS NULL;


      -- sessions.scope_kind gains 'domain'. SQLite cannot alter a CHECK, so the
      -- table is rebuilt (the documented 12-step procedure). This migration runs
      -- with foreign keys off — see foreignKeysOff — because dropping sessions
      -- with them on would cascade-delete every attempt.
      CREATE TABLE sessions_new (
        id             TEXT PRIMARY KEY,
        mode           TEXT NOT NULL CHECK (mode IN ('drill','test')),
        scope_kind     TEXT NOT NULL CHECK (scope_kind IN ('everything','class','domain','deck','unit')),
        scope_id       TEXT,
        budget_seconds INTEGER NOT NULL,
        est_seconds_per_item REAL NOT NULL,
        planned_items  INTEGER NOT NULL,
        served_items   INTEGER NOT NULL DEFAULT 0,
        started_at     TEXT NOT NULL,
        ended_at       TEXT,
        ended_reason   TEXT CHECK (ended_reason IS NULL OR ended_reason IN ('budget','queue_exhausted','abandoned')),
        CHECK (mode <> 'test' OR scope_kind IN ('class','deck','unit'))
      );
      INSERT INTO sessions_new
        SELECT id, mode, scope_kind, scope_id, budget_seconds, est_seconds_per_item,
               planned_items, served_items, started_at, ended_at, ended_reason
          FROM sessions;
      DROP TABLE sessions;
      ALTER TABLE sessions_new RENAME TO sessions;
      CREATE INDEX idx_sessions_started ON sessions(started_at);
    `,
  },
  {
    name: '006_document_parser',
    sql: `
      -- A whole book in, read in stages. One job per document; the extracted
      -- text lives on its chunks, so every stage's output can be saved per
      -- chunk and a paused job resumes without redoing anything.
      CREATE TABLE parse_jobs (
        id            TEXT PRIMARY KEY,
        source_name   TEXT,
        source_kind   TEXT NOT NULL CHECK (source_kind IN ('paste','pdf','docx','txt','md','epub')),
        status        TEXT NOT NULL CHECK (status IN ('prepared','surveying','synthesizing','awaiting_review',
                                                      'writing','done','paused','failed','cancelled')),
        -- Where to pick up after a pause: the status it was in.
        resume_status TEXT,
        pause_reason  TEXT,
        error         TEXT,
        focus         TEXT,
        char_count    INTEGER NOT NULL,
        -- The synthesis: suggested domain, deck, lessons, overview, concepts, themes.
        proposal_json TEXT CHECK (proposal_json IS NULL OR json_valid(proposal_json)),
        domain_id     TEXT,
        deck_id       TEXT,
        -- What landed in triage when it finished.
        result_json   TEXT CHECK (result_json IS NULL OR json_valid(result_json)),
        created_at    TEXT NOT NULL,
        updated_at    TEXT NOT NULL
      );

      CREATE TABLE parse_chunks (
        id            TEXT PRIMARY KEY,
        job_id        TEXT NOT NULL REFERENCES parse_jobs(id) ON DELETE CASCADE,
        ord           INTEGER NOT NULL,
        heading       TEXT,
        text          TEXT NOT NULL,
        digest_json   TEXT CHECK (digest_json IS NULL OR json_valid(digest_json)),
        survey_status TEXT NOT NULL DEFAULT 'pending' CHECK (survey_status IN ('pending','done','failed')),
        lesson_ord    INTEGER,
        keep          INTEGER NOT NULL DEFAULT 1 CHECK (keep IN (0,1)),
        unit_id       TEXT,
        draft_json    TEXT CHECK (draft_json IS NULL OR json_valid(draft_json)),
        write_status  TEXT NOT NULL DEFAULT 'pending' CHECK (write_status IN ('pending','done','failed')),
        error         TEXT,
        UNIQUE(job_id, ord)
      );

      -- Two kinds of fact. 'core' is the ladder item (a term, a name, a
      -- mechanism's key word). 'deep' is a short-answer question: term holds
      -- the model answer, gloss the question, and it is AI-judged against its
      -- key points. A deep fact unlocks once what it builds on is typed from
      -- nothing — see fact_prereqs and store.unlockReady.
      ALTER TABLE facts ADD COLUMN kind TEXT NOT NULL DEFAULT 'core' CHECK (kind IN ('core','deep'));
      ALTER TABLE facts ADD COLUMN key_points_json TEXT CHECK (key_points_json IS NULL OR json_valid(key_points_json));
      ALTER TABLE items ADD COLUMN kind TEXT NOT NULL DEFAULT 'core' CHECK (kind IN ('core','deep'));
      -- Why suspended_at is set. 'prereq' = locked until its terms reach tier 3;
      -- only those are ever unlocked automatically.
      ALTER TABLE items ADD COLUMN suspend_reason TEXT;

      -- Keyed by the prerequisite's dedup key, not a fact id, so a question can
      -- be kept before the terms it builds on are, and still resolve later.
      CREATE TABLE fact_prereqs (
        fact_id      TEXT NOT NULL REFERENCES facts(id) ON DELETE CASCADE,
        requires_key TEXT NOT NULL,
        PRIMARY KEY (fact_id, requires_key)
      );
      CREATE INDEX idx_fact_prereqs_key ON fact_prereqs(requires_key);

      ALTER TABLE triage_candidates ADD COLUMN kind TEXT NOT NULL DEFAULT 'core' CHECK (kind IN ('core','deep'));
      ALTER TABLE triage_candidates ADD COLUMN key_points_json TEXT CHECK (key_points_json IS NULL OR json_valid(key_points_json));
      ALTER TABLE triage_candidates ADD COLUMN builds_on_json TEXT CHECK (builds_on_json IS NULL OR json_valid(builds_on_json));
      ALTER TABLE triage_candidates ADD COLUMN importance INTEGER CHECK (importance IS NULL OR importance BETWEEN 1 AND 5);
      ALTER TABLE triage_candidates ADD COLUMN category TEXT;

      ALTER TABLE ingest_batches ADD COLUMN parse_job_id TEXT;

      -- runs.purpose gains the parser's four stages. Nothing references runs,
      -- so a plain copy-and-rename is enough.
      CREATE TABLE runs_new (
        id             TEXT PRIMARY KEY,
        purpose        TEXT NOT NULL CHECK (purpose IN ('judge','extract','survey','synthesize','write','edit')),
        credential     TEXT NOT NULL CHECK (credential IN ('subscription','api')),
        api_key_source TEXT,
        result_subtype TEXT,
        cost_usd       REAL,
        created_at     TEXT NOT NULL
      );
      INSERT INTO runs_new SELECT id, purpose, credential, api_key_source, result_subtype, cost_usd, created_at FROM runs;
      DROP TABLE runs;
      ALTER TABLE runs_new RENAME TO runs;
      CREATE INDEX idx_runs_at ON runs(created_at);
    `,
  },
  {
    name: '007_translit',
    sql: `
      -- A romanisation shown small beneath the answer script (Arabic, for a
      -- beginner). Display only: never graded, never a hint before answering.
      ALTER TABLE facts ADD COLUMN translit TEXT;
      ALTER TABLE triage_candidates ADD COLUMN translit TEXT;
    `,
  },
  {
    name: '008_domain_class',
    sql: `
      -- A domain can name the class-app class it belongs to; decks inside inherit
      -- it. decks.school_class_id stays the value every class query reads (the
      -- inheritance is applied by the store when a deck is made, moved or the
      -- domain's class is set), so no query had to change.
      ALTER TABLE domains ADD COLUMN school_class_id TEXT;
    `,
  },
  {
    name: '009_label_answers',
    sql: `
      -- A deck whose answers are a small set of labels (masculine/feminine,
      -- true/false) shared by many cues. Facts are identified by their CUE, not
      -- their answer, and multiple choice offers the distinct labels only.
      ALTER TABLE decks ADD COLUMN label_answers INTEGER NOT NULL DEFAULT 0 CHECK (label_answers IN (0,1));
    `,
  },
  {
    name: '010_level_exams',
    sql: `
      -- The Testing Centre. A paper is one generated instance of an exam
      -- blueprint (server/levels/blueprints.ts); a sitting is the learner taking it.
      -- Deliberately separate from tests/sessions/attempts: nothing here is an
      -- item, nothing feeds FSRS, and nothing is posted to the class app.
      CREATE TABLE level_papers (
        id                TEXT PRIMARY KEY,
        lang              TEXT NOT NULL,
        kind              TEXT NOT NULL CHECK (kind IN ('level','placement')),
        -- NULL for a placement paper, which spans every level.
        level             TEXT CHECK (level IS NULL OR level IN ('A1','A2','B1','B2','C1','C2')),
        blueprint_version INTEGER NOT NULL,
        status            TEXT NOT NULL CHECK (status IN ('generating','ready','failed')),
        progress          TEXT,
        error             TEXT,
        -- Sections are saved as each is written, so a retry redoes only what failed.
        content_json      TEXT NOT NULL DEFAULT '{"sections":[]}' CHECK (json_valid(content_json)),
        created_at        TEXT NOT NULL
      );
      CREATE INDEX idx_level_papers_lang ON level_papers(lang, kind, level);

      CREATE TABLE level_sittings (
        id            TEXT PRIMARY KEY,
        paper_id      TEXT NOT NULL REFERENCES level_papers(id) ON DELETE CASCADE,
        lang          TEXT NOT NULL,
        kind          TEXT NOT NULL CHECK (kind IN ('level','placement')),
        level         TEXT,
        -- submitted = handed in but writing or speaking still unmarked.
        status        TEXT NOT NULL CHECK (status IN ('in_progress','submitted','marked')),
        started_at    TEXT NOT NULL,
        submitted_at  TEXT,
        answers_json  TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(answers_json)),
        result_json   TEXT CHECK (result_json IS NULL OR json_valid(result_json)),
        passed        INTEGER CHECK (passed IS NULL OR passed IN (0,1)),
        placed_level  TEXT
      );
      CREATE INDEX idx_level_sittings_lang ON level_sittings(lang, status);
    `,
  },
];

function migrate(database: DatabaseSync): void {
  database.exec(`
    CREATE TABLE IF NOT EXISTS migrations (
      name       TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL
    )
  `);

  const applied = new Set(
    database.prepare('SELECT name FROM migrations').all().map((r) => (r as { name: string }).name),
  );

  for (const migration of MIGRATIONS) {
    if (applied.has(migration.name)) continue;
    // The pragma is a no-op inside a transaction, so it is set around it.
    if (migration.foreignKeysOff) database.exec('PRAGMA foreign_keys = OFF');
    database.exec('BEGIN');
    try {
      database.exec(migration.sql);
      if (migration.foreignKeysOff) {
        const broken = database.prepare('PRAGMA foreign_key_check').all();
        if (broken.length > 0) throw new Error(`foreign key violations: ${broken.length}`);
      }
      database
        .prepare('INSERT INTO migrations (name, applied_at) VALUES (?, ?)')
        .run(migration.name, new Date().toISOString());
      database.exec('COMMIT');
    } catch (err) {
      database.exec('ROLLBACK');
      throw new Error(`Migration ${migration.name} failed: ${(err as Error).message}`);
    } finally {
      if (migration.foreignKeysOff) database.exec('PRAGMA foreign_keys = ON');
    }
  }
}

/* ------------------------------------------------------------------ *
 * Helpers
 * ------------------------------------------------------------------ */

export function plain<T>(row: unknown): T {
  return { ...(row as object) } as T;
}

export function plainAll<T>(rows: unknown[]): T[] {
  return rows.map((r) => plain<T>(r));
}

let txDepth = 0;

/**
 * Runs `fn` in a transaction, rolling back if it throws.
 *
 * Re-entrant, via savepoints: SQLite has no nested BEGIN, and store operations
 * legitimately compose (promoting a triage candidate creates a fact, which
 * creates items and their answers). The outermost call opens the real
 * transaction; an inner one is a SAVEPOINT, so if it throws only ITS writes are
 * undone and the caller may catch and carry on — which is what lets a bulk
 * import survive one bad row without losing the rest.
 */
export function tx<T>(fn: () => T): T {
  const database = getDb();

  if (txDepth > 0) {
    const name = `sp_${txDepth}`;
    database.exec(`SAVEPOINT ${name}`);
    txDepth += 1;
    try {
      const result = fn();
      database.exec(`RELEASE ${name}`);
      return result;
    } catch (err) {
      database.exec(`ROLLBACK TO ${name}`);
      database.exec(`RELEASE ${name}`);
      throw err;
    } finally {
      txDepth -= 1;
    }
  }

  database.exec('BEGIN');
  txDepth = 1;
  try {
    const result = fn();
    database.exec('COMMIT');
    return result;
  } catch (err) {
    database.exec('ROLLBACK');
    throw err;
  } finally {
    txDepth = 0;
  }
}

export function newId(): string {
  return randomUUID();
}

export function now(): string {
  return new Date().toISOString();
}

/* ------------------------------------------------------------------ *
 * Settings
 * ------------------------------------------------------------------ */

/**
 * Defaults, applied with ON CONFLICT DO NOTHING so a value you have changed
 * is never stamped back on restart.
 */
export const DEFAULT_SETTINGS: Record<string, unknown> = {
  budgetMinutes: 10,
  promoteFromChoice: 1,
  promoteSteps: 2,
  strictAccents: false,
  aiJudge: true,
  showShapeAtFree: false,
  minTestPool: 10,
};

function seedSettings(): void {
  const statement = getDb().prepare(
    'INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO NOTHING',
  );
  const at = now();
  for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
    statement.run(key, JSON.stringify(value), at);
  }
}
