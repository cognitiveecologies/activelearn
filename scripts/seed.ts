/**
 * Fills a fresh database with invented sample content, so every main screen
 * has something on it: two domains (Spanish and Biology), a few decks and
 * lessons, items spread across every rung of the ladder with a few weeks of
 * practice history behind them, a short list waiting in triage, and one
 * marked placement test in the Testing Centre.
 *
 *   npm run seed
 *
 * Writes to ./data/activelearn.db (or ACTIVELEARN_DB). Refuses to touch a
 * database that already has decks in it, so it can never mix into real data.
 */
import 'dotenv/config';

import { closeDb, getDb, openDb } from '../server/db.ts';
import { BLUEPRINT_VERSION } from '../server/levels/blueprints.ts';
import * as store from '../server/store.ts';
import type { Tier, Verdict } from '../shared/types.ts';

openDb();

if (store.listDecks(true).length > 0) {
  console.error('This database already has decks in it. Seed only runs on an empty one.');
  console.error('Delete ./data (or point ACTIVELEARN_DB somewhere new) and run it again.');
  closeDb();
  process.exit(1);
}

/* ------------------------------------------------------------------ *
 * A deterministic random, so every seed looks the same
 * ------------------------------------------------------------------ */

let state = 20260101;
function rand(): number {
  state = (state * 1664525 + 1013904223) % 4294967296;
  return state / 4294967296;
}
const pick = <T>(xs: T[]): T => xs[Math.floor(rand() * xs.length)]!;

const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString();
const NOW = Date.now();

/* ------------------------------------------------------------------ *
 * Content (all invented for the sample)
 * ------------------------------------------------------------------ */

type Row = [term: string, gloss: string, note?: string];

const SPANISH: Record<string, Row[]> = {
  'En la cocina': [
    ['la cuchara', 'spoon'],
    ['el tenedor', 'fork'],
    ['el cuchillo', 'knife'],
    ['la olla', 'pot (for cooking)'],
    ['el horno', 'oven'],
    ['hervir', 'to boil', 'hiervo, hierves… (e → ie)'],
    ['la receta', 'recipe'],
    ['la sartén', 'frying pan'],
    ['probar', 'to taste; to try', 'pruebo, pruebas… (o → ue)'],
    ['la harina', 'flour'],
  ],
  'De viaje': [
    ['el andén', 'platform (at a station)'],
    ['la maleta', 'suitcase'],
    ['el billete de ida y vuelta', 'return ticket'],
    ['perder el tren', 'to miss the train'],
    ['la aduana', 'customs'],
    ['el asiento de pasillo', 'aisle seat'],
    ['retrasarse', 'to be delayed'],
    ['la vuelta', 'the way back'],
  ],
  'El tiempo': [
    ['la niebla', 'fog'],
    ['el granizo', 'hail'],
    ['despejado', 'clear (sky)'],
    ['la tormenta', 'storm'],
    ['hace un frío que pela', "it's bitterly cold", 'Colloquial: literally "a cold that peels".'],
    ['el relámpago', 'flash of lightning'],
  ],
};

const CELLS: Record<string, Row[]> = {
  'Organelles': [
    ['mitochondrion', 'Organelle where aerobic respiration produces most of the ATP'],
    ['ribosome', 'Site of protein synthesis, reading messenger RNA'],
    ['Golgi apparatus', 'Stack of membranes that modifies, sorts and packages proteins'],
    ['lysosome', 'Membrane sac of digestive enzymes that breaks down waste'],
    ['nucleolus', 'Region of the nucleus where ribosomal RNA is made'],
    ['smooth endoplasmic reticulum', 'Membrane network without ribosomes that makes lipids'],
    ['chloroplast', 'Plant organelle where photosynthesis takes place'],
    ['vacuole', 'Large fluid-filled sac that keeps a plant cell firm'],
  ],
  'Membranes and transport': [
    ['osmosis', 'Movement of water across a membrane toward the higher solute concentration'],
    ['active transport', 'Moving a substance against its gradient, using ATP'],
    ['phospholipid bilayer', 'Double layer of lipids forming the basic cell membrane'],
    ['endocytosis', 'Taking material in by folding the membrane around it'],
    ['facilitated diffusion', 'Passive movement through a carrier or channel protein'],
    ['sodium–potassium pump', 'Membrane protein moving 3 Na⁺ out and 2 K⁺ in per ATP'],
  ],
};

const HISTORY_OF_SCIENCE: Row[] = [
  ['1543', 'Year Copernicus published his heliocentric model'],
  ['Rosalind Franklin', 'Her X-ray image "Photo 51" showed the helical structure of DNA'],
  ['1859', 'Year On the Origin of Species was published'],
  ['Marie Curie', 'First person to win Nobel Prizes in two sciences'],
  ['Antonie van Leeuwenhoek', 'Made the first detailed observations of bacteria with his own microscopes'],
  ['Mendel', 'Worked out the rules of inheritance by crossing pea plants'],
];

/* ------------------------------------------------------------------ *
 * Library
 * ------------------------------------------------------------------ */

const spanish = store.createDomain('Spanish');
const biology = store.createDomain('Biology');
const general = store.createDomain('General knowledge');

const decks: { id: string; itemIds: string[] }[] = [];

function addDeck(
  name: string,
  domainId: string,
  kind: 'language' | 'closed',
  lessons: Record<string, Row[]>,
  langs?: { langA: string; langB: string },
) {
  const deck = store.createDeck({ name, kind, domainId, ...(langs ?? {}) });
  const itemIds: string[] = [];
  let ord = 0;
  for (const [lesson, rows] of Object.entries(lessons)) {
    const unit = store.createUnit(deck.id, lesson, ord++);
    for (const [term, gloss, note] of rows) {
      itemIds.push(...store.createFact({ deckId: deck.id, unitId: unit.id, term, gloss, note: note ?? null }).itemIds);
    }
  }
  decks.push({ id: deck.id, itemIds });
  return deck;
}

const spanishDeck = addDeck('Everyday Spanish', spanish.id, 'language', SPANISH, { langA: 'en', langB: 'es' });
addDeck('The cell', biology.id, 'closed', CELLS);
addDeck('History of science', general.id, 'closed', { 'Names and dates': HISTORY_OF_SCIENCE });

/* ------------------------------------------------------------------ *
 * A few weeks of practice: rungs, schedules and the attempts behind them
 * ------------------------------------------------------------------ */

const db = getDb();
const sessionStarts: number[] = [];
for (let d = 24; d >= 1; d -= 1) if (rand() < 0.7) sessionStarts.push(NOW - d * DAY + Math.floor(rand() * 6) * 3_600_000);

// About a fifth of the items stay new, so a drill still meets new words.
const allItems = decks.flatMap((d) => d.itemIds);
const practised = allItems.filter(() => rand() > 0.2);

const setItem = db.prepare(
  `UPDATE items SET tier = ?, tier_streak = ?, tier_changed_at = ?, due = ?, stability = ?, difficulty = ?,
          elapsed_days = ?, scheduled_days = ?, reps = ?, lapses = ?, state = ?, last_review = ?
   WHERE id = ?`,
);
const backdate = db.prepare('UPDATE attempts SET presented_at = ?, answered_at = ? WHERE id = ?');
const sessionAt = db.prepare('UPDATE sessions SET started_at = ?, ended_at = ?, ended_reason = ? WHERE id = ?');

const sessions = sessionStarts.map((at) => {
  const session = store.createSession({
    mode: 'drill',
    scope: { kind: 'everything' },
    budgetSeconds: 600,
    estSecondsPerItem: 9,
    plannedItems: 40,
  });
  sessionAt.run(iso(at), iso(at + 9 * 60_000), 'budget', session.id);
  return { id: session.id, at };
});

for (const itemId of practised) {
  const item = store.getItem(itemId)!;
  const reps = 2 + Math.floor(rand() * 7);
  let tier: Tier = 0;
  let lapses = 0;
  let last = 0;
  // Attempts in time order, climbing the ladder as clean answers come in.
  const when = [...sessions].sort(() => rand() - 0.5).slice(0, reps).sort((a, b) => a.at - b.at);
  for (const [n, session] of when.entries()) {
    const at = session.at + n * 1000 + Math.floor(rand() * 400_000);
    const verdict: Verdict = rand() < 0.78 ? 'correct' : pick<Verdict>(['wrong', 'almost', 'revealed']);
    const before = tier;
    if (verdict === 'correct' && tier < 3 && rand() < 0.6) tier = (tier + 1) as Tier;
    if (verdict === 'wrong' && tier > 0) { tier = (tier - 1) as Tier; lapses += 1; }
    const thinking = 1500 + Math.floor(rand() * (2000 + before * 2500));
    const id = store.recordAttempt({
      itemId,
      sessionId: session.id,
      deckId: item.deckId,
      factId: item.factId,
      mode: 'drill',
      tier: before,
      attemptIndex: 0,
      given: verdict === 'revealed' ? null : item.expected,
      choiceIndex: before === 0 ? 0 : null,
      presentedAt: iso(at),
      latencyMs: thinking + 800,
      inputMethod: before === 0 ? 'clicked' : 'typed',
      latencyValid: true,
      verdict,
      grader: before === 0 ? 'choice' : 'exact',
      thinkingMs: thinking,
      choices: null,
      choiceSeed: null,
      aiConfidence: null,
      aiModel: null,
      aiRaw: null,
      stateBefore: n === 0 ? 0 : 2,
      intervalDays: n === 0 ? 0 : 1 + n,
      stabilityBefore: n === 0 ? 0 : 1 + n * 1.5,
      fsrsGrade: verdict === 'correct' ? 3 : verdict === 'almost' ? 2 : 1,
      tierBefore: before,
      tierAfter: tier,
    });
    backdate.run(iso(at - thinking - 800), iso(at), id);
    last = at;
  }
  const stability = 1 + reps * 1.8 + tier * 2;
  // Some due today or overdue, the rest spread over the next few weeks.
  const due = rand() < 0.3 ? NOW - Math.floor(rand() * 2 * DAY) : last + stability * DAY;
  setItem.run(
    tier, 0, iso(last), iso(due), stability, 4 + rand() * 3,
    (NOW - last) / DAY, stability, reps, lapses, 2, iso(last), itemId,
  );
}

/* ------------------------------------------------------------------ *
 * Waiting in triage
 * ------------------------------------------------------------------ */

const travel = store.listUnits(spanishDeck.id).find((u) => u.name === 'De viaje')!;
store.ingest({
  deckId: spanishDeck.id,
  unitId: travel.id,
  sourceKind: 'csv',
  sourceName: 'travel-words.csv',
  candidates: [
    { term: 'la consigna', gloss: 'left-luggage office' },
    { term: 'el vagón', gloss: 'carriage (of a train)' },
    { term: 'facturar', gloss: 'to check in (luggage)' },
    { term: 'el horario', gloss: 'timetable' },
    { term: 'la taquilla', gloss: 'ticket office' },
  ],
});

/* ------------------------------------------------------------------ *
 * Testing Centre: one marked Spanish placement
 * ------------------------------------------------------------------ */

const paper = store.createLevelPaper({ lang: 'es', kind: 'placement', level: null, blueprintVersion: BLUEPRINT_VERSION });
store.updateLevelPaper(paper.id, { status: 'ready', content: { sections: [] } });
const sitting = store.createLevelSitting(store.getLevelPaper(paper.id)!);
store.recordSittingResult(
  sitting.id,
  { earned: 31, total: 50, passed: true, band: null, failReasons: [], sections: [], placedLevel: 'A2' },
  true,
);
db.prepare('UPDATE level_sittings SET started_at = ?, submitted_at = ? WHERE id = ?')
  .run(iso(NOW - 6 * DAY), iso(NOW - 6 * DAY + 40 * 60_000), sitting.id);

const items = store.countItems();
closeDb();
console.log(`Seeded ${decks.length} decks, ${items} items, ${sessions.length} past sessions, and 5 rows in triage.`);
