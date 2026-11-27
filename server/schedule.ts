import { createEmptyCard, fsrs, generatorParameters, type Card, type Grade as TsFsrsGrade } from 'ts-fsrs';

import type { FsrsGrade, Item, ItemState } from '../shared/types.ts';

/**
 * FSRS lives behind this file. Nothing else imports `ts-fsrs`, so the whole
 * scheduler is one swappable piece and the rest of the app only ever sees
 * `Item` fields.
 *
 * Many FSRS apps deliberately drive FSRS from the learner's own self-grade,
 * on the grounds that handing the schedule to a
 * model's opinion would make the interval depend on how a prompt happened to
 * be phrased that day. Active Learn has no self-grade to use — every answer is
 * machine-checked — so the equivalent commitment is made one layer up, in
 * `grade/fsrsGrade.ts`: the grade is derived from observable behaviour (was it
 * right, how long did retrieval take, at what scaffold) and never from a
 * model's free-form judgement. An AI verdict on an open answer can reach this
 * file, but only after being clamped so it can never earn Easy.
 */

/**
 * Fuzz is on so that a batch of items promoted on the same afternoon doesn't
 * come back as a single lump forever after — without it, one heavy triage
 * session permanently shapes every future day.
 */
const scheduler = fsrs(generatorParameters({ enable_fuzz: true }));

/** Item ↔ ts-fsrs Card. The only place the two representations meet. */
function toCard(item: Item): Card {
  return {
    due: new Date(item.due),
    stability: item.stability,
    difficulty: item.difficulty,
    elapsed_days: item.elapsedDays,
    scheduled_days: item.scheduledDays,
    learning_steps: item.learningSteps,
    reps: item.reps,
    lapses: item.lapses,
    state: item.state,
    last_review: item.lastReview ? new Date(item.lastReview) : undefined,
  };
}

export type ScheduleFields = Pick<
  Item,
  | 'due'
  | 'stability'
  | 'difficulty'
  | 'elapsedDays'
  | 'scheduledDays'
  | 'learningSteps'
  | 'reps'
  | 'lapses'
  | 'state'
  | 'lastReview'
>;

function fromCard(card: Card): ScheduleFields {
  return {
    due: card.due.toISOString(),
    stability: card.stability,
    difficulty: card.difficulty,
    elapsedDays: card.elapsed_days,
    scheduledDays: card.scheduled_days,
    learningSteps: card.learning_steps,
    reps: card.reps,
    lapses: card.lapses,
    state: card.state as ItemState,
    lastReview: card.last_review ? card.last_review.toISOString() : null,
  };
}

/** A brand-new item, due immediately. */
export function newSchedule(at: Date = new Date()): ScheduleFields {
  return fromCard(createEmptyCard(at));
}

/** Advances an item's schedule by one review. */
export function applySchedule(item: Item, grade: FsrsGrade, at: Date = new Date()): ScheduleFields {
  const { card } = scheduler.next(toCard(item), at, grade as TsFsrsGrade);
  return fromCard(card);
}

/**
 * Pushes an item out without touching a single FSRS field.
 *
 * A skip is missing data, not a failed recall: feeding FSRS a lapse for "not
 * right now" would teach the model that the learner's memory is worse than it is.
 * Ninety minutes rather than end-of-day so the item is out of this session but
 * still reachable today, with fuzz so a run of skips doesn't rebuild the same
 * lump an hour and a half later.
 */
export function deferredDue(at: Date = new Date()): string {
  const minutes = 90 + Math.round((Math.random() * 2 - 1) * 15);
  return new Date(at.getTime() + minutes * 60_000).toISOString();
}

/** What each grade would schedule. Diagnostic only — never shown in the drill. */
export function previewIntervals(item: Item, at: Date = new Date()): Record<FsrsGrade, string> {
  const log = scheduler.repeat(toCard(item), at);
  return {
    1: log[1].card.due.toISOString(),
    2: log[2].card.due.toISOString(),
    3: log[3].card.due.toISOString(),
    4: log[4].card.due.toISOString(),
  };
}
