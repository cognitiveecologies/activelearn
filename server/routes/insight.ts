import { Router } from 'express';
import { z } from 'zod';

import { classAppEnabled } from '../config.ts';
import { fetchClasses } from '../school/client.ts';
import * as store from '../store.ts';

/** App state, settings, the class-app cache, and trends. */
export const insightRouter = Router();

insightRouter.get('/state', (_req, res) => {
  const decks = store.deckSummaries();
  res.json({
    settings: store.getSettings(),
    decks,
    domains: store.domainSummaries(decks),
    classes: store.listClasses(),
    classApp: classAppEnabled(),
    // A to-do count, not a drill count — this one belongs in the library.
    triagePending: store.countPendingTriage(),
  });
});

insightRouter.get('/settings', (_req, res) => {
  res.json(store.getSettings());
});

insightRouter.put('/settings', (req, res) => {
  const parsed = z
    .object({
      budgetMinutes: z.number().min(1).max(120).optional(),
      promoteFromChoice: z.number().int().min(1).max(10).optional(),
      promoteSteps: z.number().int().min(1).max(10).optional(),
      strictAccents: z.boolean().optional(),
      aiJudge: z.boolean().optional(),
      showShapeAtFree: z.boolean().optional(),
      minTestPool: z.number().int().min(1).max(200).optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid settings', issues: parsed.error.issues });
    return;
  }
  res.json(store.updateSettings(parsed.data));
});

insightRouter.get('/classes', (_req, res) => {
  res.json(store.listClasses());
});

/**
 * Refreshes the class list from the class app. A failure is not an error
 * here — the cache stands and the app carries on, because the class app being
 * down should not stop a drill. With no class app configured, nothing is asked.
 */
insightRouter.post('/classes/sync', async (_req, res) => {
  if (!classAppEnabled()) {
    res.json({ synced: false, error: 'No class app is configured', classes: store.listClasses().length });
    return;
  }
  try {
    const classes = await fetchClasses();
    const count = store.replaceClasses(classes);
    res.json({ synced: true, count, at: new Date().toISOString() });
  } catch (err) {
    res.json({ synced: false, error: (err as Error).message, classes: store.listClasses().length });
  }
});

/**
 * What a class keeps getting wrong. Read by the class app — no screen in this
 * app reads it, and it deliberately returns words rather than a score.
 */
insightRouter.get('/struggling', (req, res) => {
  const parsed = z
    .object({ classId: z.string().min(1), limit: z.coerce.number().int().min(1).max(50).default(15) })
    .safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: 'Give a classId', issues: parsed.error.issues });
    return;
  }
  res.json(store.strugglingItems(parsed.data.classId, parsed.data.limit));
});

insightRouter.get('/trends', (req, res) => {
  const { window, classId, deckId } = req.query;
  res.json(
    store.trends({
      window: typeof window === 'string' ? window : undefined,
      classId: typeof classId === 'string' ? classId : undefined,
      deckId: typeof deckId === 'string' ? deckId : undefined,
    }),
  );
});
