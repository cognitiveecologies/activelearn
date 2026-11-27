import type { SelectedItem } from './select/session.ts';

/**
 * What the server showed, for the life of a session.
 *
 * The multiple-choice options have to be graded against exactly the set that
 * was on screen, and while they are reproducible from (itemId, reps), an item
 * re-asked later in the same session has a different rep count by then. Keeping
 * the queue in memory is simpler and cannot drift.
 *
 * Deliberately not persisted: a session is ten minutes long, and one that does
 * not survive a server restart is a session the learner should just start again.
 */

interface Entry {
  items: Map<string, SelectedItem>;
  touchedAt: number;
}

const sessions = new Map<string, Entry>();

/** Sessions older than this are dropped on the next write. */
const STALE_MS = 6 * 60 * 60 * 1000;

function sweep(): void {
  const cutoff = Date.now() - STALE_MS;
  for (const [id, entry] of sessions) {
    if (entry.touchedAt < cutoff) sessions.delete(id);
  }
}

export function remember(sessionId: string, items: SelectedItem[]): void {
  sweep();
  sessions.set(sessionId, {
    items: new Map(items.map((i) => [i.item.id, i])),
    touchedAt: Date.now(),
  });
}

export function recall(sessionId: string, itemId: string): SelectedItem | null {
  const entry = sessions.get(sessionId);
  if (!entry) return null;
  entry.touchedAt = Date.now();
  return entry.items.get(itemId) ?? null;
}

export function forget(sessionId: string): void {
  sessions.delete(sessionId);
}
