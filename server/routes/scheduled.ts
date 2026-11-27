import { Router } from 'express';
import { z } from 'zod';

import { selectTestFromSpec } from '../select/session.ts';
import * as queue from '../sessionQueue.ts';
import * as store from '../store.ts';

/**
 * Tests set by the optional class app. It posts them here and they wait,
 * under Tests, until they are sat. Sitting one is an ordinary test drawn from
 * its spec; the mark goes back to the class app against the assignment it was
 * set as.
 */
export const scheduledRouter = Router();

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

scheduledRouter.get('/', (req, res) => {
  const parsed = z
    .object({
      classId: z.string().min(1).optional(),
      status: z.enum(['pending', 'sat', 'cancelled']).optional(),
    })
    .safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid filter', issues: parsed.error.issues });
    return;
  }
  res.json(store.listScheduledTests(parsed.data));
});

scheduledRouter.post('/', (req, res) => {
  const parsed = z
    .object({
      classId: z.string().min(1),
      assignmentId: z.string().min(1).nullable().optional(),
      title: z.string().min(1).max(200),
      kind: z.enum(['test', 'quiz']).optional(),
      dueDate: isoDate.nullable().optional(),
      note: z.string().max(1000).nullable().optional(),
      deckIds: z.array(z.string().min(1)).max(50).optional(),
      unitIds: z.array(z.string().min(1)).max(50).optional(),
      itemCount: z.number().int().min(5).max(60).optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid test', issues: parsed.error.issues });
    return;
  }
  try {
    res.status(201).json(store.scheduleTest(parsed.data));
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

scheduledRouter.delete('/:id', (req, res) => {
  const cancelled = store.cancelScheduledTest(req.params.id);
  if (!cancelled) {
    res.status(404).json({ error: 'No such test' });
    return;
  }
  res.json(cancelled);
});

scheduledRouter.post('/:id/start', (req, res) => {
  const scheduled = store.getScheduledTest(req.params.id);
  if (!scheduled) {
    res.status(404).json({ error: 'No such test' });
    return;
  }
  if (scheduled.status !== 'pending') {
    res.status(409).json({ error: `This test is ${scheduled.status}.` });
    return;
  }
  if (!scheduled.ready) {
    // Same rule as any test: it measures what can already be produced, and
    // a handful of items is not a mark anyone should act on.
    res.status(409).json({
      error: 'pool_too_small',
      eligible: scheduled.eligible,
      needed: store.neededFor(scheduled),
      message: `Only ${scheduled.eligible} of the items it covers are ready to be tested. Drill them a while longer first.`,
    });
    return;
  }

  const { items, coverage } = selectTestFromSpec(scheduled.schoolClassId, scheduled);
  const session = store.createSession({
    mode: 'test',
    scope: { kind: 'class', id: scheduled.schoolClassId },
    budgetSeconds: 0,
    estSecondsPerItem: 0,
    plannedItems: items.length,
  });
  queue.remember(session.id, items);
  const testId = store.createTest({
    sessionId: session.id,
    classId: scheduled.schoolClassId,
    itemCount: items.length,
    coverage,
    scheduledTestId: scheduled.id,
  });

  res.status(201).json({
    testId,
    sessionId: session.id,
    coverage,
    eligible: scheduled.eligible,
    title: scheduled.title,
    queue: items.map((i) => i.presented),
  });
});
