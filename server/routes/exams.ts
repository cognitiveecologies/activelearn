import { Router } from 'express';
import { z } from 'zod';

import { classAppEnabled } from '../config.ts';
import { postGrade } from '../school/client.ts';
import { selectTest } from '../select/session.ts';
import * as queue from '../sessionQueue.ts';
import * as store from '../store.ts';

/**
 * Sitting a test — the one thing in this app that produces a number, and the
 * one thing that writes to the optional class app.
 */
export const examsRouter = Router();

/** Tests already sat, newest first — for a class (read by the class app), or all of them (the Tests page). */
examsRouter.get('/', (req, res) => {
  const parsed = z
    .object({ classId: z.string().min(1).optional(), limit: z.coerce.number().int().min(1).max(50).default(10) })
    .safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid filter', issues: parsed.error.issues });
    return;
  }
  // Without a classId: every test sat, for the Tests page's history.
  res.json(store.listSubmittedTests(parsed.data.classId ?? null, parsed.data.limit));
});

examsRouter.post('/', (req, res) => {
  const parsed = z
    .object({ classId: z.string().min(1), itemCount: z.number().int().min(5).max(60).optional() })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid test', issues: parsed.error.issues });
    return;
  }

  const settings = store.getSettings();
  const eligible = store.testEligibleCount(parsed.data.classId);
  if (eligible < settings.minTestPool) {
    // A test drawn from four words is not a mark anyone should act on.
    res.status(409).json({
      error: 'pool_too_small',
      eligible,
      needed: settings.minTestPool,
      message: `Only ${eligible} items are ready to be tested. Drill a while longer first.`,
    });
    return;
  }

  const { items, coverage } = selectTest(parsed.data.classId, parsed.data.itemCount ?? 15);
  const session = store.createSession({
    mode: 'test',
    scope: { kind: 'class', id: parsed.data.classId },
    budgetSeconds: 0,
    estSecondsPerItem: 0,
    plannedItems: items.length,
  });
  queue.remember(session.id, items);
  const testId = store.createTest({
    sessionId: session.id,
    classId: parsed.data.classId,
    itemCount: items.length,
    coverage,
  });

  res.status(201).json({
    testId,
    sessionId: session.id,
    coverage,
    eligible,
    queue: items.map((i) => i.presented),
  });
});

examsRouter.post('/:id/submit', async (req, res) => {
  try {
    const test = store.getTest(req.params.id);
    if (!test) {
      res.status(404).json({ error: 'No such test' });
      return;
    }
    const result = store.submitTest(req.params.id);
    queue.forget(test.session_id as string);
    if (test.scheduled_test_id) store.markScheduledSat(test.scheduled_test_id as string, req.params.id);
    // Sent at once: a test sat is a mark the class app should have. The
    // button on the results screen stays, as the retry for when it is not
    // running.
    const posted = await sendMark(req.params.id);
    res.json({
      ...result,
      coverage: test.coverage as number,
      perDeck: store.perDeckTestBreakdown(test.session_id as string),
      posted,
    });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

/**
 * Posts the mark to the class app. Idempotent twice over: a test already posted
 * returns what was sent, and the class app itself refuses a second mark carrying
 * the same test id (its external ref), so even a post whose reply was lost
 * cannot land twice.
 */
examsRouter.post('/:id/post-grade', async (req, res) => {
  const test = store.getTest(req.params.id);
  if (!test) {
    res.status(404).json({ error: 'No such test' });
    return;
  }
  if (!test.submitted_at) {
    res.status(400).json({ error: 'Finish the test first' });
    return;
  }
  // Not a 500 when the class app is down: the test is fine, it is simply not
  // answering. The mark stays here and can be sent again.
  res.json(await sendMark(req.params.id));
});

export async function sendMark(testId: string): Promise<{
  posted: boolean; gradeEventId?: string | null; alreadyPosted?: boolean; error?: string;
}> {
  const test = store.getTest(testId)!;
  // No class app configured: the mark stays here and nothing is sent.
  if (!classAppEnabled()) return { posted: false, error: 'No class app is configured' };
  if (test.posted_at) return { posted: true, gradeEventId: test.grade_event_id as string | null, alreadyPosted: true };

  const score = (test.score as number) ?? 0;
  const coverage = (test.coverage as number) ?? 0;
  const scheduled = test.scheduled_test_id ? store.getScheduledTest(test.scheduled_test_id as string) : null;
  const eligible = scheduled ? scheduled.eligible : store.testEligibleCount(test.school_class_id as string);
  const note =
    `Active Learn${scheduled ? ` — ${scheduled.title}` : ''}: ${test.correct_count}/${test.item_count} correct. ` +
    // Coverage travels with the mark, because a score from 15 of 212 eligible
    // items means something different from a score from 15 of 18.
    `Sampled ${test.item_count} of ${eligible} items at tier 2 or above ` +
    `(${Math.round(coverage * 100)}% coverage).`;

  try {
    const event = await postGrade({
      classId: test.school_class_id as string,
      // The class app takes a 0–10 value as a string.
      value: (score * 10).toFixed(1),
      note,
      testId,
      assignmentId: scheduled?.schoolAssignmentId ?? null,
    });
    const eventId = event.alreadyRecorded ? 'already-recorded' : String(event.seq ?? event.id ?? '');
    store.markTestPosted(testId, eventId, null);
    return { posted: true, gradeEventId: eventId };
  } catch (err) {
    const message = (err as Error).message;
    store.markTestPosted(testId, null, message);
    return { posted: false, error: message };
  }
}
