import { randomInt } from 'node:crypto';

import type { Deck, Item, PresentedItem, SessionScope, TestSpec } from '../../shared/types.ts';
import {
  CHOICE_COUNT,
  arrangeChoices,
  mask,
  pickDistractors,
  presentationTier,
  type DistractorCandidate,
} from '../grade/ladder.ts';
import { claudeUsable } from '../ai/credentials.ts';
import { formsNeeded } from '../grade/forms.ts';
import { languageMeta } from '../grade/languages.ts';
import { graphemes } from '../grade/text.ts';
import * as store from '../store.ts';

/**
 * Building a session.
 *
 * Descended from resurface's `select/drill.ts`, with three changes: per-tier
 * cost estimation, deck interleaving, and a top-up rule that removes the
 * concept of a backlog entirely.
 */

/**
 * A safety ceiling only. A session is a time budget, not an item count: with
 * fast typed answers ten minutes is well over a hundred items, and capping it at
 * a few dozen ends the session at three minutes while claiming to be ten. The
 * ceiling exists so a pathological pace estimate cannot ship a thousand items.
 */
export const MAX_ITEMS = 300;
/** Below this, a "session" isn't one. */
export const MIN_ITEMS = 5;

/**
 * A short-answer question: read, think, type two or three sentences, then wait
 * for the marker. Its own cost, not the tier-3 one, or a ten-minute session
 * would be planned as forty of them.
 */
export const DEEP_SECONDS = 75;
/** Short-answer questions may take at most this share of a session's time. */
export const DEEP_SHARE = 0.4;

export interface SelectedItem {
  item: Item;
  deck: Deck;
  presented: PresentedItem;
  /** Stored on the attempt so the multiple-choice screen can be reconstructed. */
  choiceSeed: number | null;
}

export interface Selection {
  items: SelectedItem[];
  estSecondsPerItem: number;
}

export function selectSession(
  requested: SessionScope,
  budgetMinutes: number,
  asOf: string = new Date().toISOString(),
  options: { deepAllowed?: boolean } = {},
): Selection {
  // Short-answer questions need Claude to mark them. Without it they wait,
  // rather than being shown and left unmarked.
  const deepAllowed = options.deepAllowed ?? claudeUsable();
  const scope: SessionScope = deepAllowed ? requested : { ...requested, coreOnly: true };
  const costs = store.secondsPerTier();
  const budgetSeconds = budgetMinutes * 60;
  const decks = new Map(store.listDecks().map((d) => [d.id, d]));

  // Roughly how many items fit, used only to size the candidate queries. The
  // real fill below is by estimated cost per tier.
  const roughFit = Math.min(
    MAX_ITEMS,
    Math.max(MIN_ITEMS, Math.floor(budgetSeconds / Math.max(2, Math.min(costs[0], costs[1])))),
  );

  // 1. Reviews that are due. These always come first, and if they fill the
  //    session nothing else is offered — that is what keeps a backlog from
  //    growing: new material never crowds out revision.
  const candidates: Item[] = [...store.dueItems(scope, asOf, roughFit * 2)];

  // A class or domain session should touch every deck inside it, not the two
  // hundred most overdue words of one of them.
  if ((scope.kind === 'class' || scope.kind === 'domain') && scope.id && !scope.strictDue) {
    const seeds =
      scope.kind === 'class' ? store.oneItemPerDeckInClass(scope.id) : store.oneItemPerDeckInDomain(scope.id);
    for (const seed of seeds) {
      if (!candidates.some((c) => c.id === seed.id)) candidates.unshift(seed);
    }
  }

  const room = () => roughFit - candidates.length;
  const add = (items: Item[]) => {
    for (const item of items) {
      if (room() <= 0) break;
      if (!candidates.some((c) => c.id === item.id)) candidates.push(item);
    }
  };

  if (!scope.strictDue) {
    // 2. Leftover time goes to material never seen. There is deliberately no
    //    separate cap on how many: the amount of new material is whatever the
    //    reviews leave room for, so it shrinks by itself as revision builds up
    //    and grows on a quiet day. A fixed cap either starves a fresh deck of a
    //    full session or, set high, buries a busy one — this cannot do either.
    if (room() > 0) add(store.newItems(scope, room()));

    // 3. Only when there is nothing unseen left to learn does the session pull
    //    items forward, closest to falling out of memory first. This is what
    //    keeps a finished deck from ever showing an empty session — but early
    //    reviews are the least valuable use of the time, so they are last.
    if (room() > 0) add(store.earlyItems(scope, asOf, room() * 2));
  }

  const ordered = interleaveByDeck(dropDuplicateFacts(candidates));

  // Fill against the real per-tier cost.
  const chosen: SelectedItem[] = [];
  let spend = 0;
  let deepSpend = 0;
  for (const item of ordered) {
    if (chosen.length >= MAX_ITEMS) break;
    const deck = decks.get(item.deckId);
    if (!deck) continue;
    const deep = item.kind === 'deep';
    // A ten-minute drill is not four essays: past their share, the questions
    // wait for another session and the ladder items fill the time.
    if (deep && deepSpend + DEEP_SECONDS > budgetSeconds * DEEP_SHARE) continue;
    const built = present(item, deck);
    const cost = deep ? DEEP_SECONDS : costs[built.presented.tier];
    if (chosen.length >= MIN_ITEMS && spend + cost > budgetSeconds) {
      if (deep) continue;
      break;
    }
    chosen.push(built);
    spend += cost;
    if (deep) deepSpend += cost;
  }

  // Which items make the session is decided above, by priority. The ORDER they
  // come in is random: most-overdue-first would run the session as a strict
  // list, and a session that starts with reviews and ends with new words (or
  // walks a deck in import order) is easier to predict than to recall.
  shuffle(chosen);

  const estSecondsPerItem = chosen.length > 0 ? spend / chosen.length : costs[1];
  return { items: chosen, estSecondsPerItem };
}

/** In-place Fisher–Yates. */
function shuffle<T>(items: T[]): void {
  for (let i = items.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [items[i], items[j]] = [items[j], items[i]];
  }
}

/**
 * Two directions of the same fact in one ten-minute session is answer leakage:
 * the second one is a copy exercise, not a test.
 */
function dropDuplicateFacts(items: Item[]): Item[] {
  const seen = new Set<string>();
  const result: Item[] = [];
  for (const item of items) {
    if (seen.has(item.factId)) continue;
    seen.add(item.factId);
    result.push(item);
  }
  return result;
}

/**
 * Emits by cycling decks rather than draining one.
 *
 * Interleaving beats blocking for discrimination learning, and it is also what
 * makes a class session feel like revision rather than like grinding a list.
 */
function interleaveByDeck(items: Item[]): Item[] {
  const byDeck = new Map<string, Item[]>();
  for (const item of items) {
    const bucket = byDeck.get(item.deckId);
    if (bucket) bucket.push(item);
    else byDeck.set(item.deckId, [item]);
  }
  const queues = [...byDeck.values()];
  const result: Item[] = [];
  let index = 0;
  while (result.length < items.length) {
    const queue = queues[index % queues.length];
    const next = queue.shift();
    if (next) result.push(next);
    index += 1;
    if (queues.every((q) => q.length === 0)) break;
  }
  return result;
}

const LABEL_ORDER = ['masculine', 'feminine'];

/** Known labels in their fixed order, any others after them alphabetically. */
function fixedLabelOrder(options: string[]): string[] {
  const rank = (o: string) => {
    const i = LABEL_ORDER.indexOf(o.toLowerCase());
    return i === -1 ? LABEL_ORDER.length : i;
  };
  return [...options].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

/**
 * Turns an item into what the client is allowed to see.
 *
 * The expected answer is deliberately absent above tier 0, where the choices
 * necessarily contain it. So is the due date, the interval, and any
 * position-in-queue: the drill UI cannot render a progress bar because it is
 * never told enough to draw one.
 */
export function present(item: Item, deck: Deck, mode: 'drill' | 'test' = 'drill'): SelectedItem {
  let tier = presentationTier({ item, maxTier: deck.maxTier, mode });
  const lang = item.answerLang ?? 'en';

  let choices: string[] | null = null;
  let choiceSeed: number | null = null;
  let choiceTranslit: Record<string, string> | null = null;

  if (tier === 0) {
    const pool = store.distractorPool(item) as DistractorCandidate[];
    const target = pool.find((c) => c.id === item.id) ?? {
      id: item.id,
      factId: item.factId,
      expected: item.expected,
      foldKey: item.expected.toLowerCase(),
      unitId: item.unitId,
    };
    // A fresh seed each time the item is shown, so the same word does not come
    // back with the same three wrong answers. It is stored on the attempt, so
    // any screen can still be reconstructed.
    choiceSeed = randomInt(2 ** 31);
    const distractors = pickDistractors(target, pool, choiceSeed, CHOICE_COUNT - 1, lang);

    // A label deck (masculine/feminine) has only a couple of distinct answers,
    // and a two-way choice is the honest question there.
    const needed = deck.labelAnswers ? 1 : CHOICE_COUNT - 1;
    if (distractors.length < needed) {
      // A two-option "multiple choice" is not a test. Fall through to typing
      // with the gentlest scaffold instead.
      tier = 1;
      choiceSeed = null;
    } else {
      const options = [item.expected, ...distractors.map((d) => d.expected)];
      // A label deck (masculine/feminine) keeps its options in one fixed order,
      // so each answer always sits under the same key; anything else is shuffled.
      choices = deck.labelAnswers
        ? fixedLabelOrder(options)
        : arrangeChoices(item.expected, distractors.map((d) => d.expected), item.id, choiceSeed);
      // Where a language has a transliteration crutch, it is shown only until
      // the first clean recognition; then the same question comes back bare.
      const stages = languageMeta(item.answerLang).choiceStages ?? 1;
      const bare = mode === 'test' || (stages > 1 && item.tier === 0 && item.tierStreak >= stages - 1);
      const byFact = bare ? new Map<string, string>() : store.translitForFacts([item.factId, ...distractors.map((d) => d.factId)].filter((f): f is string => !!f));
      const shown: Record<string, string> = {};
      for (const c of [{ factId: item.factId, expected: item.expected }, ...distractors]) {
        const t = c.factId ? byFact.get(c.factId) : undefined;
        if (t) shown[c.expected] = t;
      }
      choiceTranslit = Object.keys(shown).length > 0 ? shown : null;
    }
  }

  let hint = item.kind === 'deep' ? null : mask(item.expected, tier, lang);
  // Off by default: even the word count is still a scaffold.
  if (tier === 3 && item.kind !== 'deep' && store.getSettings().showShapeAtFree) {
    const words = item.expected.trim().split(/\s+/).length;
    hint = words === 1 ? '(1 word)' : `(${words} words)`;
  }

  return {
    item,
    deck,
    choiceSeed,
    presented: {
      itemId: item.id,
      kind: item.kind,
      prompt: item.prompt,
      tier,
      hint,
      choices,
      choiceTranslit,
      answerLang: item.answerLang,
      answerScript: item.answerScript,
      rtl: deck.rtlAnswer,
      graphemeHint: (tier === 1 || tier === 2) && item.kind !== 'deep' ? graphemes(item.expected, lang).length : null,
      formsNeeded: formsNeeded(item, tier, mode),
      // The note is a reward for answering, never a hint before it.
      note: null,
    },
  };
}

/**
 * A test is a different, simpler draw: a uniform random sample of what is
 * already at tier 2 or above, one per fact, measured as it stands.
 */
export function selectTest(classId: string, itemCount: number): { items: SelectedItem[]; coverage: number } {
  const eligible = store.testEligibleCount(classId);
  if (eligible === 0) return { items: [], coverage: 0 };
  const decks = new Map(store.listDecks().map((d) => [d.id, d]));
  const drawn = store.testEligibleItems(classId, itemCount);
  const items = drawn
    .map((item) => {
      const deck = decks.get(item.deckId);
      return deck ? present(item, deck, 'test') : null;
    })
    .filter((x): x is SelectedItem => x !== null);
  return { items, coverage: items.length / eligible };
}

/** A test set by the class app: the same presentation as selectTest, drawn from the test's own spec. */
export function selectTestFromSpec(
  classId: string,
  spec: TestSpec,
): { items: SelectedItem[]; coverage: number } {
  const eligible = store.specEligibleCount(classId, spec);
  if (eligible === 0) return { items: [], coverage: 0 };
  const decks = new Map(store.listDecks().map((d) => [d.id, d]));
  const items = store
    .specItems(classId, spec)
    .map((item) => {
      const deck = decks.get(item.deckId);
      return deck ? present(item, deck, 'test') : null;
    })
    .filter((x): x is SelectedItem => x !== null);
  return { items, coverage: items.length / eligible };
}
