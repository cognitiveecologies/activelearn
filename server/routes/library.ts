import { Router } from 'express';
import { z } from 'zod';

import * as store from '../store.ts';

/** Decks, units and items. Thin and Zod-validated; no SQL lives here. */
export const libraryRouter = Router();

const scriptEnum = z.enum(['latin', 'arabic', 'cyrillic', 'other']);
const tierEnum = z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]);

const deckBody = z.object({
  name: z.string().min(1).max(200),
  schoolClassId: z.string().min(1).nullable().optional(),
  domainId: z.string().min(1).nullable().optional(),
  kind: z.enum(['closed', 'open', 'language']),
  langA: z.string().max(12).nullable().optional(),
  langB: z.string().max(12).nullable().optional(),
  scriptB: scriptEnum.nullable().optional(),
  rtlAnswer: z.boolean().optional(),
  bidirectional: z.boolean().optional(),
  labelAnswers: z.boolean().optional(),
  maxTier: tierEnum.optional(),
});

libraryRouter.get('/domains', (_req, res) => {
  res.json(store.domainSummaries());
});

libraryRouter.post('/domains', (req, res) => {
  const parsed = z.object({ name: z.string().trim().min(1).max(100) }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid domain' });
    return;
  }
  res.status(201).json(store.createDomain(parsed.data.name));
});

libraryRouter.patch('/domains/:id', (req, res) => {
  const parsed = z
    .object({
      name: z.string().trim().min(1).max(100).optional(),
      schoolClassId: z.string().min(1).nullable().optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid domain' });
    return;
  }
  let domain = store.getDomain(req.params.id);
  if (!domain) {
    res.status(404).json({ error: 'No such domain' });
    return;
  }
  if (parsed.data.name) domain = store.renameDomain(req.params.id, parsed.data.name)!;
  if (parsed.data.schoolClassId !== undefined) {
    const result = store.setDomainClass(req.params.id, parsed.data.schoolClassId)!;
    res.json({ ...result.domain, linkedDecks: result.linked, keptDecks: result.kept });
    return;
  }
  res.json(domain);
});

libraryRouter.delete('/domains/:id', (req, res) => {
  store.deleteDomain(req.params.id);
  res.json({ ok: true });
});

libraryRouter.get('/decks', (_req, res) => {
  res.json(store.deckSummaries());
});

libraryRouter.post('/decks', (req, res) => {
  const parsed = deckBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid deck', issues: parsed.error.issues });
    return;
  }
  res.status(201).json(store.createDeck(parsed.data));
});

libraryRouter.get('/decks/:id', (req, res) => {
  const deck = store.getDeck(req.params.id);
  if (!deck) {
    res.status(404).json({ error: 'No such deck' });
    return;
  }
  res.json({ deck, units: store.unitSummaries(deck.id) });
});

libraryRouter.patch('/decks/:id', (req, res) => {
  const parsed = deckBody.partial().safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid deck', issues: parsed.error.issues });
    return;
  }
  const deck = store.updateDeck(req.params.id, parsed.data);
  if (!deck) {
    res.status(404).json({ error: 'No such deck' });
    return;
  }
  res.json(deck);
});

libraryRouter.post('/decks/:id/archive', (req, res) => {
  store.archiveDeck(req.params.id);
  res.json({ ok: true });
});

libraryRouter.post('/units', (req, res) => {
  const parsed = z
    .object({ deckId: z.string().min(1), name: z.string().min(1).max(200), ord: z.number().int().optional() })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid unit', issues: parsed.error.issues });
    return;
  }
  res.status(201).json(store.createUnit(parsed.data.deckId, parsed.data.name, parsed.data.ord));
});

libraryRouter.patch('/units/:id', (req, res) => {
  const parsed = z.object({ name: z.string().min(1).max(200) }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid unit' });
    return;
  }
  store.renameUnit(req.params.id, parsed.data.name);
  res.json({ ok: true });
});

libraryRouter.delete('/units/:id', (req, res) => {
  store.deleteUnit(req.params.id);
  res.json({ ok: true });
});

libraryRouter.get('/items', (req, res) => {
  const { deckId, unitId, q, tier, limit, offset } = req.query;
  res.json(
    store.listItems({
      deckId: typeof deckId === 'string' ? deckId : undefined,
      unitId: typeof unitId === 'string' ? unitId : undefined,
      query: typeof q === 'string' ? q : undefined,
      tier: typeof tier === 'string' ? (Number(tier) as 0 | 1 | 2 | 3) : undefined,
      limit: typeof limit === 'string' ? Math.min(500, Number(limit)) : undefined,
      offset: typeof offset === 'string' ? Number(offset) : undefined,
    }),
  );
});

libraryRouter.patch('/items/:id', (req, res) => {
  const parsed = z
    .object({
      expected: z.string().min(1).max(500).optional(),
      aliases: z.array(z.string().max(500)).max(20).optional(),
      tierCeiling: tierEnum.optional(),
      suspended: z.boolean().optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid item', issues: parsed.error.issues });
    return;
  }
  const item = store.getItem(req.params.id);
  if (!item) {
    res.status(404).json({ error: 'No such item' });
    return;
  }
  if (parsed.data.suspended !== undefined) store.setItemSuspended(item.id, parsed.data.suspended);
  if (parsed.data.expected !== undefined || parsed.data.aliases !== undefined) {
    store.setAnswers(
      item.id,
      parsed.data.expected ?? item.expected,
      parsed.data.aliases ?? store.answersFor(item.id).slice(1),
      item.answerLang,
    );
  }
  res.json(store.getItem(item.id));
});

libraryRouter.post('/items/:id/reset', (req, res) => {
  const item = store.resetItem(req.params.id);
  if (!item) {
    res.status(404).json({ error: 'No such item' });
    return;
  }
  res.json(item);
});

libraryRouter.post('/items/:id/archive', (req, res) => {
  store.archiveItem(req.params.id);
  res.json({ ok: true });
});
