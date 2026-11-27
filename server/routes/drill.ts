import { Router } from 'express';
import { z } from 'zod';

import { answerItem } from '../grade/answer.ts';
import { present, selectSession } from '../select/session.ts';
import * as queue from '../sessionQueue.ts';
import * as store from '../store.ts';

/** Running a session. The only endpoints the drill screen talks to. */
export const drillRouter = Router();

const tierEnum = z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]);

const scopeSchema = z.object({
  kind: z.enum(['everything', 'class', 'domain', 'deck', 'unit']),
  id: z.string().min(1).optional(),
  strictDue: z.boolean().optional(),
});

/**
 * Drill sessions since a moment — read by the optional class app when a class
 * sent the learner off to drill and they come back. Times and item counts only; accuracy never
 * leaves this app.
 */
drillRouter.get('/', (req, res) => {
  const parsed = z.object({ since: z.string().min(10) }).safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: 'Give since=<ISO timestamp>' });
    return;
  }
  res.json(store.drillSessionsSince(parsed.data.since));
});

drillRouter.post('/', (req, res) => {
  const parsed = z
    .object({
      mode: z.literal('drill').default('drill'),
      scope: scopeSchema,
      budgetMinutes: z.number().min(1).max(120).optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid session', issues: parsed.error.issues });
    return;
  }

  const settings = store.getSettings();
  const budgetMinutes = parsed.data.budgetMinutes ?? settings.budgetMinutes;
  const selection = selectSession(parsed.data.scope, budgetMinutes, new Date().toISOString());

  if (selection.items.length === 0) {
    // A sentence, never a zero.
    res.status(200).json({
      sessionId: null,
      queue: [],
      message: parsed.data.scope.strictDue
        ? 'Nothing pressing right now.'
        : 'Nothing in here yet — import something first.',
    });
    return;
  }

  const session = store.createSession({
    mode: 'drill',
    scope: parsed.data.scope,
    budgetSeconds: budgetMinutes * 60,
    estSecondsPerItem: selection.estSecondsPerItem,
    plannedItems: selection.items.length,
  });
  queue.remember(session.id, selection.items);

  res.status(201).json({
    sessionId: session.id,
    budgetSeconds: session.budgetSeconds,
    // The whole queue in one response: nothing may stall between the prompt
    // appearing and the first keystroke.
    queue: selection.items.map((i) => i.presented),
  });
});

const submission = z.object({
  itemId: z.string().min(1),
  tier: tierEnum,
  attemptIndex: z.number().int().min(0).max(9).default(0),
  given: z.string().max(2000).nullable(),
  choiceIndex: z.number().int().min(0).max(9).nullable().optional(),
  presentedAt: z.string().min(1),
  latencyMs: z.number().int().min(0).max(3_600_000),
  inputMethod: z.enum(['typed', 'pasted', 'clicked']),
  latencyValid: z.boolean().default(true),
});

drillRouter.post('/:id/attempts', async (req, res) => {
  const parsed = submission.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid attempt', issues: parsed.error.issues });
    return;
  }

  const session = store.getSession(req.params.id);
  if (!session) {
    res.status(404).json({ error: 'No such session' });
    return;
  }

  const item = store.getItem(parsed.data.itemId);
  if (!item) {
    res.status(404).json({ error: 'No such item' });
    return;
  }
  const deck = store.getDeck(item.deckId);
  if (!deck) {
    res.status(404).json({ error: 'No such deck' });
    return;
  }

  // What was actually on screen. Falls back to rebuilding it if the server was
  // restarted mid-session.
  const remembered = queue.recall(session.id, item.id) ?? present(item, deck, session.mode);
  const settings = store.getSettings();

  try {
    const result = await answerItem({
      item,
      deck,
      sessionId: session.id,
      mode: session.mode,
      submission: { ...parsed.data, choiceIndex: parsed.data.choiceIndex ?? null },
      choices: remembered.presented.choices,
      choiceSeed: remembered.choiceSeed,
      aiJudgeEnabled: settings.aiJudge,
      strictAccents: settings.strictAccents,
    });
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

/**
 * "I don't know this". Unlike a skip it is graded: the answer is shown, the
 * item drops a rung (or comes back later in the session at the bottom one) and
 * FSRS records an Again. Same path as an attempt, flagged as a deliberate give-up.
 */
drillRouter.post('/:id/dont-know', async (req, res) => {
  const parsed = z
    .object({
      itemId: z.string().min(1),
      tier: tierEnum,
      presentedAt: z.string().min(1),
      latencyMs: z.number().int().min(0).max(3_600_000),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid request', issues: parsed.error.issues });
    return;
  }

  const session = store.getSession(req.params.id);
  const item = store.getItem(parsed.data.itemId);
  const deck = item ? store.getDeck(item.deckId) : null;
  if (!session || !item || !deck) {
    res.status(404).json({ error: 'No such session or item' });
    return;
  }

  const remembered = queue.recall(session.id, item.id) ?? present(item, deck, session.mode);
  const settings = store.getSettings();
  try {
    const result = await answerItem({
      item,
      deck,
      sessionId: session.id,
      mode: session.mode,
      submission: {
        itemId: item.id,
        tier: parsed.data.tier,
        attemptIndex: 0,
        given: null,
        choiceIndex: null,
        presentedAt: parsed.data.presentedAt,
        latencyMs: parsed.data.latencyMs,
        inputMethod: 'typed',
        latencyValid: false,
      },
      choices: remembered.presented.choices,
      choiceSeed: remembered.choiceSeed,
      aiJudgeEnabled: settings.aiJudge,
      strictAccents: settings.strictAccents,
      gaveUp: true,
    });
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: (err as Error).message });
  }
});

/** Skipping is free. Same path as an attempt, with nothing given. */
drillRouter.post('/:id/skip', async (req, res) => {
  const parsed = z
    .object({
      itemId: z.string().min(1),
      tier: tierEnum,
      presentedAt: z.string().min(1),
      latencyMs: z.number().int().min(0).max(3_600_000),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid skip', issues: parsed.error.issues });
    return;
  }

  const session = store.getSession(req.params.id);
  const item = store.getItem(parsed.data.itemId);
  const deck = item ? store.getDeck(item.deckId) : null;
  if (!session || !item || !deck) {
    res.status(404).json({ error: 'No such session or item' });
    return;
  }

  const remembered = queue.recall(session.id, item.id) ?? present(item, deck, session.mode);
  const settings = store.getSettings();
  const result = await answerItem({
    item,
    deck,
    sessionId: session.id,
    mode: session.mode,
    submission: {
      itemId: item.id,
      tier: parsed.data.tier,
      attemptIndex: 0,
      given: null,
      choiceIndex: null,
      presentedAt: parsed.data.presentedAt,
      latencyMs: parsed.data.latencyMs,
      inputMethod: 'typed',
      latencyValid: false,
    },
    choices: remembered.presented.choices,
    choiceSeed: remembered.choiceSeed,
    aiJudgeEnabled: settings.aiJudge,
    strictAccents: settings.strictAccents,
  });
  res.json(result);
});

drillRouter.post('/:id/end', (req, res) => {
  const parsed = z
    .object({ reason: z.enum(['budget', 'queue_exhausted', 'abandoned']).default('abandoned') })
    .safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid reason' });
    return;
  }
  const session = store.endSession(req.params.id, parsed.data.reason);
  if (!session) {
    res.status(404).json({ error: 'No such session' });
    return;
  }
  queue.forget(session.id);
  res.json({ session, summary: store.sessionSummary(session.id) });
});

drillRouter.get('/:id', (req, res) => {
  const session = store.getSession(req.params.id);
  if (!session) {
    res.status(404).json({ error: 'No such session' });
    return;
  }
  res.json(session);
});
