# Active Learn

Active Learn is a spaced-repetition app built around active recall. Every new
item starts as multiple choice and climbs a ladder of shrinking hints until you
have to type the answer from nothing. It works for vocabulary in several
languages and for closed facts (a name, a date, a term), and with Claude it can
read a document or pasted notes and draft the questions for you. There are no
streaks, no due counts and no backlog: a session is a time budget, and what
does not fit is not today's problem.

![The drill, at the first rung: pick the Spanish for "knife"](docs/screenshots/drill.png)

## Features

- **A four-rung scaffold ladder** for every item: choose it from four options,
  then type it with the first and last letters shown, then with the first
  letter of each word, then from nothing. Clean answers move an item up; a miss
  moves it down.
- **FSRS scheduling** (via `ts-fsrs`), driven only by what can be observed: was
  it right, how long did retrieval take, and at what rung. No self-grading.
- **Time-budgeted sessions.** Due reviews first, then new items, then revision
  pulled forward, until the budget runs out.
- **Library of domains, decks and lessons**, with per-lesson practice.
- **Import from CSV** (including LingQ-style vocabulary exports), quick-add
  lists, pasted notes or whole documents (PDF, DOCX, EPUB, Markdown, text).
  Everything imported lands in **triage** first; nothing is drilled until you
  keep it.
- **Language-aware grading**: accent tolerance (or strict accents), aliases,
  gender and article handling for French, Spanish, Italian, Portuguese and
  German, Irish initial mutations, right-to-left Arabic answers.
- **Open-answer judging on meaning** with Claude, for decks whose answers are
  phrases in your own words, falling back to exact comparison without it.
- **Testing Centre**: CEFR-style level exams and placement tests for French,
  Spanish, Irish, Welsh and Arabic, written fresh by Claude to the shape of the
  real exam and marked against its pass rule.
- **Trends**: recall time, accuracy by rung and retention, without a score
  attached to the drill itself.
- **An optional class-app integration** (off by default): if you run a
  separate class-tracking service with a small HTTP API, Active Learn can read
  its class list, let you sit graded tests per class, and post the marks back.

## Screenshots

| Library | A deck and its lessons |
| --- | --- |
| ![Library with three domains](docs/screenshots/library.png) | ![A Spanish deck with three lessons and its items](docs/screenshots/deck.png) |

![Trends: recall time, accuracy by rung and retention](docs/screenshots/trends.png)

The data in the screenshots is the invented sample from `npm run seed`.

## How it works

- **Two axes, kept apart.** The rung answers "how much help do you still
  need?"; the FSRS interval answers "when should this come back?". An item
  with a long interval that you have never typed unaided is still shown with
  its hint, rather than thrown at you bare.
- **The grade comes from behaviour, not opinion.** FSRS is fed from
  correctness, thinking time (measured against your own percentiles for that
  rung) and the rung itself. A model's judgment can decide whether an open
  answer is right, but it never sets an interval. Easy is unreachable on a
  hinted rung.
- **Skips are missing data.** Skipping an item pushes it out of the session
  without recording a lapse, and repeated skips drop it to multiple choice,
  which is always answerable.
- **Triage is the only door in.** CSV rows, Claude's drafts and document
  extractions all wait as candidates until kept, so a bad extraction costs a
  click, not months of scheduling.
- **Documents are read in stages**: each chunk is indexed, one synthesis call
  proposes a domain, deck and lessons, you confirm or change them at a
  checkpoint, and only then are questions drafted. Jobs survive a restart and
  resume where they stopped.
- **Claude calls are cheap by design.** Answer judging uses a small, fast
  model; every call is logged in a `runs` table with the credential that
  served it.
- **Storage** is a single SQLite file (Node's built-in `node:sqlite`), with
  append-only migrations in `server/db.ts`.

The stack is Express and React (Vite), TypeScript throughout, with shared
types in `shared/`.

## Run it

Needs Node 24 or later.

```bash
npm install
cp .env.example .env
npm run seed      # optional: invented sample decks and a few weeks of history
npm run dev
```

Then open <http://localhost:6273>. The API runs on port 6278 (`API_PORT`) and
Vite proxies `/api` to it. `npm start` builds the client and serves everything
from the API port instead.

Data lives in `./data/activelearn.db` (gitignored). Set `ACTIVELEARN_DB` to
put it elsewhere. `npm run seed` only runs on an empty database.

### Claude

Everything except the Claude features works without any setup. For judging
open answers, drafting questions from notes, reading documents and writing
level-exam papers, the server needs either:

- **Claude Code installed and signed in** (run `claude` once). The server uses
  that subscription through the Claude Agent SDK. On macOS the server has to
  run as the user who signed in, because that is whose Keychain holds the
  login; or
- **`ANTHROPIC_API_KEY` in `.env`**, used when no Claude Code sign-in is found
  (billed per token).

### Offline dictionaries (optional)

When you import vocabulary, Active Learn can look up part of speech, gender,
infinitives and conjugated forms in an offline dictionary, so that
"nage" is recognised as a form of "nager" and nouns get their articles. Without
a dictionary it falls back to what the row itself says, ending rules and (for
what is left) Claude. The app runs fine without one.

The dictionaries are built from [kaikki.org](https://kaikki.org/), which
publishes Wiktionary data as one JSONL file per language. They are large (the
Spanish one is about 1 GB), so they are not included here.

1. Download the "all word senses" JSONL for a language from
   `https://kaikki.org/dictionary/<Language>/` (for example
   `kaikki.org-dictionary-French.jsonl`). French, Spanish, Italian, Portuguese
   and German are supported.
2. Build the compact dictionary the app reads:

   ```bash
   npx tsx scripts/build-lexicon.ts fr path/to/kaikki.org-dictionary-French.jsonl
   ```

   This writes `data/lexicon/fr.tsv` (next to the database, or wherever
   `ACTIVELEARN_LEXICON` points). The JSONL file itself can then be deleted;
   keep it outside the repo either way.

For Irish, build from [BuNaMo](https://github.com/michmech/BuNaMo), the Irish
National Morphology Database:

```bash
git clone --depth 1 https://github.com/michmech/BuNaMo path/to/BuNaMo
npx tsx scripts/build-lexicon-bunamo.ts path/to/BuNaMo
```

`GET /api/health` reports which dictionaries are installed. Wiktionary data is
CC BY-SA 4.0.

### The optional class app

Leave `SCHOOL_ORIGIN` unset and this is off: no requests are made, and the
Tests screens and class settings are hidden. Set it to the origin of a service
that answers `GET /api/state` with `{ term?, classes: [{ id, name, status? }] }`
and accepts `POST /api/grade-events`, and Active Learn will sync its classes,
let you attach decks to them, and post a mark (0–10, with the coverage noted)
each time you sit a test. That service can also set tests through
`/api/scheduled-tests` and read back drill time and the words a class keeps
missing.

## Tests

```bash
npm run typecheck
npm test
```

The tests (Vitest) run against an in-memory database and never call Claude.

## License

MIT. See [LICENSE](LICENSE).
