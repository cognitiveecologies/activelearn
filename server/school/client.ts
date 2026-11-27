import { schoolOrigin } from '../config.ts';
import type { ClassRef } from '../../shared/types.ts';

/**
 * Reading the optional class app, and the single write back.
 *
 * The class app is a separate service with a small HTTP API: `GET /api/state`
 * lists its classes, and `POST /api/grade-events` records a mark. It is off
 * unless SCHOOL_ORIGIN is set; with no origin every call here refuses before
 * any request is made. When it is on, a short timeout and a failure that only
 * turns off the class features keep it from taking a request down with it.
 * The class app is the source of truth for what classes exist; we never write
 * to that.
 */

const TIMEOUT_MS = 5000;

export class ClassAppDisabled extends Error {
  constructor() {
    super('No class app is configured (set SCHOOL_ORIGIN to turn it on)');
  }
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const origin = schoolOrigin();
  if (!origin) throw new ClassAppDisabled();
  const response = await fetch(`${origin}${path}`, {
    headers: { 'content-type': 'application/json' },
    signal: AbortSignal.timeout(TIMEOUT_MS),
    ...init,
  });
  if (!response.ok) {
    const detail = (await response.json().catch(() => ({}))) as { error?: string };
    throw new Error(detail.error ? `Class app: ${detail.error}` : `Class app responded ${response.status}`);
  }
  return (await response.json()) as T;
}

interface SchoolStateClass {
  id: string;
  name: string;
  status?: string;
  meets?: string;
}

interface SchoolState {
  term?: { id: string; label: string } | null;
  classes?: SchoolStateClass[];
}

export async function fetchClasses(): Promise<Omit<ClassRef, 'syncedAt'>[]> {
  const state = await call<SchoolState>('/api/state');
  const term = state.term?.label ?? null;
  return (state.classes ?? []).map((row) => ({
    id: row.id,
    name: row.name,
    // The class app has no "subject" concept; the class name is the subject.
    subject: row.name,
    term,
    active: row.status ? row.status === 'active' : true,
  }));
}

export async function isReachable(): Promise<boolean> {
  if (!schoolOrigin()) return false;
  try {
    await call('/api/state');
    return true;
  } catch {
    return false;
  }
}

/**
 * Posts one mark. The only write this app makes to the class app, and it
 * happens only when the learner explicitly sits a test — drills are diagnostic
 * and ungraded.
 *
 * The mark is credited to the SUBJECT class: a French vocabulary test is a
 * French mark. Active Learn is the examiner, not the owner of the result.
 */
export async function postGrade(args: {
  classId: string;
  value: string;
  note: string;
  /** This test's own id — The class app refuses a second mark with the same one, so a retry can never double-count. */
  testId: string;
  /** The class-app assignment the test was set as, when one set it. Closes it. */
  assignmentId?: string | null;
}): Promise<{ seq?: number; id?: string; alreadyRecorded?: boolean }> {
  try {
    return await call('/api/grade-events', {
      method: 'POST',
      body: JSON.stringify({
        classId: args.classId,
        eventType: 'test_grade',
        value: args.value,
        note: args.note,
        // The source and external ref let the class app tell these marks
        // apart from hand-entered ones, and refuse a second mark for the
        // same test.
        source: 'activelearn',
        externalRef: args.testId,
        ...(args.assignmentId ? { assignmentId: args.assignmentId } : {}),
      }),
    });
  } catch (error) {
    // A post the class app accepted but whose reply timed out, retried: the mark is
    // there already, which is success, not a failure to show.
    if (/Already recorded/i.test((error as Error).message)) return { alreadyRecorded: true };
    throw error;
  }
}
