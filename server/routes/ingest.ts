import { Router } from 'express';
import { z } from 'zod';

import { PROMPT_VERSION, extractFromProse } from '../ai/extract.ts';
import { draftQuickAdd } from '../ai/quickAdd.ts';
import { parseListLines } from '../ingest/quickAdd.ts';
import { guessMapping, mergeSameMeaning, parseCsv, rowsToCandidates } from '../ingest/csv.ts';
import { enrichCandidates } from '../lexicon/enrich.ts';
import * as store from '../store.ts';

/** Getting material in, and the gate it has to pass before it is drillable. */
export const ingestRouter = Router();

const grammarSchema = z.enum(['auto', 'marked', 'off']).default('auto');

/** Articles on nouns, infinitives on verbs — see lexicon/enrich.ts. Never fails an import. */
async function withGrammar(deckId: string, candidates: store.CandidateInput[], mode: 'auto' | 'marked' | 'off') {
  const deck = store.getDeck(deckId);
  if (!deck) return { candidates, grammar: null };
  try {
    const { candidates: enriched, summary } = await enrichCandidates(deck.langB ?? deck.langA, candidates, { mode });
    return { candidates: enriched, grammar: summary };
  } catch {
    return { candidates, grammar: null };
  }
}

ingestRouter.post('/imports/csv', async (req, res) => {
  const parsed = z
    .object({
      deckId: z.string().min(1),
      unitId: z.string().min(1).nullable().optional(),
      csv: z.string().min(1).max(4_000_000),
      sourceName: z.string().max(200).nullable().optional(),
      hasHeader: z.boolean().default(true),
      mergeSameMeaning: z.boolean().default(false),
      irishNouns: z.enum(['marked', 'all']).default('marked'),
      grammar: grammarSchema,
      mapping: z
        .object({
          term: z.number().int().min(0),
          gloss: z.number().int().min(0),
          extraGlosses: z.array(z.number().int().min(0)).max(8).optional(),
          note: z.number().int().min(0).optional(),
          aliases: z.number().int().min(0).optional(),
        })
        .optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid import', issues: parsed.error.issues });
    return;
  }

  const rows = parseCsv(parsed.data.csv);
  if (rows.length === 0) {
    res.status(400).json({ error: 'Nothing in that file' });
    return;
  }

  const mapping = parsed.data.mapping ?? guessMapping(rows, parsed.data.hasHeader);
  const drafted = rowsToCandidates(rows, mapping, parsed.data.hasHeader);
  const { candidates, merged } = parsed.data.mergeSameMeaning
    ? mergeSameMeaning(drafted)
    : { candidates: drafted, merged: 0 };
  if (candidates.length === 0) {
    res.status(400).json({ error: 'No usable rows — check which columns hold the word and its meaning', mapping });
    return;
  }

  try {
    const enriched = await withGrammar(parsed.data.deckId, candidates, parsed.data.grammar);
    const result = store.ingest({
      deckId: parsed.data.deckId,
      unitId: parsed.data.unitId ?? null,
      sourceKind: 'csv',
      sourceName: parsed.data.sourceName ?? null,
      candidates: enriched.candidates,
      irishNouns: parsed.data.irishNouns,
    });
    res.status(201).json({ ...result, merged, mapping, grammar: enriched.grammar });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

/**
 * Items handed over as data — another app (the optional class app, say) proposes vocabulary and facts
 * this way. Same gate as every other import: they land in triage as pending
 * candidates and nothing here makes anything drillable.
 */
ingestRouter.post('/imports/items', async (req, res) => {
  const parsed = z
    .object({
      deckId: z.string().min(1),
      unitId: z.string().min(1).nullable().optional(),
      sourceName: z.string().max(200).nullable().optional(),
      items: z
        .array(
          z.object({
            term: z.string().min(1).max(500),
            gloss: z.string().min(1).max(1000),
            note: z.string().max(2000).nullable().optional(),
            translit: z.string().max(500).nullable().optional(),
            aliases: z.array(z.string().max(500)).max(20).optional(),
          }),
        )
        .min(1)
        .max(300),
      grammar: grammarSchema,
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid items', issues: parsed.error.issues });
    return;
  }

  try {
    const enriched = await withGrammar(parsed.data.deckId, parsed.data.items, parsed.data.grammar);
    const result = store.ingest({
      deckId: parsed.data.deckId,
      unitId: parsed.data.unitId ?? null,
      sourceKind: 'manual',
      sourceName: parsed.data.sourceName ?? null,
      candidates: enriched.candidates,
    });
    res.status(201).json(result);
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

/**
 * Pulling items out of pasted prose. A manual action: this is only ever called
 * by an explicit button press, and only does anything when Claude is connected.
 *
 * Nothing is written unless the call succeeds, and what is written is pending
 * triage candidates — never drillable items.
 */
ingestRouter.post('/imports/paste', async (req, res) => {
  const parsed = z
    .object({
      deckId: z.string().min(1),
      unitId: z.string().min(1).nullable().optional(),
      text: z.string().min(1).max(200_000),
      focus: z.string().max(300).nullable().optional(),
      sourceName: z.string().max(200).nullable().optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid request', issues: parsed.error.issues });
    return;
  }

  const deck = store.getDeck(parsed.data.deckId);
  if (!deck) {
    res.status(404).json({ error: 'No such deck' });
    return;
  }

  const result = await extractFromProse({
    text: parsed.data.text,
    deckName: deck.name,
    focus: parsed.data.focus,
  });

  if (!result.ok) {
    const status =
      result.reason === 'unavailable' || result.reason === 'not_authenticated' || result.reason === 'rate_limited'
        ? 503
        : result.reason === 'too_long'
          ? 413
          : 502;
    res.status(status).json({ error: result.message, reason: result.reason });
    return;
  }

  const ingested = store.ingest({
    deckId: deck.id,
    unitId: parsed.data.unitId ?? null,
    sourceKind: 'ai_prose',
    sourceName: parsed.data.sourceName ?? null,
    rawText: parsed.data.text,
    aiModel: result.model,
    aiPromptVersion: PROMPT_VERSION,
    candidates: result.candidates,
  });

  res.status(201).json({ ...ingested, dropped: result.dropped });
});

/**
 * Quick add, step 1: turn pasted text into a draft list. Writes nothing.
 * A pasted list of "term – meaning" lines is read locally; anything else goes
 * to Claude (explicit button press only).
 */
ingestRouter.post('/imports/quick/draft', async (req, res) => {
  const parsed = z
    .object({ deckId: z.string().min(1), text: z.string().min(1).max(200_000) })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid request', issues: parsed.error.issues });
    return;
  }
  const deck = store.getDeck(parsed.data.deckId);
  if (!deck) {
    res.status(404).json({ error: 'No such deck' });
    return;
  }

  const listed = parseListLines(parsed.data.text);
  if (listed && listed.length > 0) {
    res.json({ items: listed, source: 'list' });
    return;
  }

  const drafted = await draftQuickAdd({
    text: parsed.data.text,
    deckName: deck.name,
    langA: deck.langA,
    langB: deck.langB,
  });
  if (!drafted.ok) {
    res.status(drafted.reason === 'unavailable' ? 503 : drafted.reason === 'too_long' ? 413 : 502).json({
      error: drafted.message,
      reason: drafted.reason,
    });
    return;
  }
  res.json({ items: drafted.items, source: 'claude' });
});

/**
 * Quick add, step 2: save the (reviewed) list straight into the deck. The
 * preview is the review, so these skip the triage queue — the user has just
 * seen and edited every row. Goes through the same ingest + grammar pass +
 * promotion as everything else, so dedup and merging behave identically.
 */
ingestRouter.post('/imports/quick', async (req, res) => {
  const parsed = z
    .object({
      deckId: z.string().min(1),
      unitId: z.string().min(1).nullable().optional(),
      items: z
        .array(
          z.object({
            term: z.string().min(1).max(500),
            gloss: z.string().min(1).max(1000),
            note: z.string().max(2000).nullable().optional(),
            aliases: z.array(z.string().max(500)).max(20).optional(),
          }),
        )
        .min(1)
        .max(300),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid items', issues: parsed.error.issues });
    return;
  }

  try {
    const enriched = await withGrammar(parsed.data.deckId, parsed.data.items, 'auto');
    const result = store.ingest({
      deckId: parsed.data.deckId,
      unitId: parsed.data.unitId ?? null,
      sourceKind: 'manual',
      sourceName: 'Quick add',
      candidates: enriched.candidates,
    });
    const ids = store.pendingTriageIds({ deckId: parsed.data.deckId, batchId: result.batchId });
    let saved = 0;
    let merged = 0;
    store.inTransaction(() => {
      for (const id of ids) {
        try {
          const r = store.inTransaction(() => store.promoteCandidate(id));
          saved += 1;
          if (r.merged) merged += 1;
        } catch {
          /* one bad row costs that row */
        }
      }
    });
    res.status(201).json({ saved, merged, skipped: parsed.data.items.length - saved });
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

const triageFilter = z.object({
  deckId: z.string().min(1).optional(),
  batchId: z.string().min(1).optional(),
  jobId: z.string().min(1).optional(),
  unitId: z.string().min(1).optional(),
  minImportance: z.coerce.number().int().min(1).max(5).optional(),
  kind: z.enum(['core', 'deep']).optional(),
});

ingestRouter.get('/triage', (req, res) => {
  const filter = triageFilter.safeParse(req.query);
  if (!filter.success) {
    res.status(400).json({ error: 'Invalid filter', issues: filter.error.issues });
    return;
  }
  const { limit } = req.query;
  res.json(
    store.listTriage({
      ...filter.data,
      limit: typeof limit === 'string' ? Math.min(500, Number(limit)) : undefined,
    }),
  );
});

/** How many are waiting under a filter — the screen loads a page, the lot can be far larger. */
ingestRouter.get('/triage/count', (req, res) => {
  const filter = triageFilter.safeParse(req.query);
  if (!filter.success) {
    res.status(400).json({ error: 'Invalid filter', issues: filter.error.issues });
    return;
  }
  res.json({ count: store.countTriage(filter.data) });
});

const edits = z.object({
  term: z.string().min(1).max(500).optional(),
  gloss: z.string().min(1).max(1000).optional(),
  note: z.string().max(2000).nullable().optional(),
  translit: z.string().max(500).nullable().optional(),
  aliases: z.array(z.string().max(500)).max(20).optional(),
  unitId: z.string().min(1).nullable().optional(),
  keyPoints: z.array(z.string().min(1).max(400)).min(1).max(8).optional(),
});

ingestRouter.post('/triage/:id/promote', (req, res) => {
  const parsed = edits.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid edits', issues: parsed.error.issues });
    return;
  }
  try {
    res.status(201).json(store.promoteCandidate(req.params.id, parsed.data));
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

ingestRouter.post('/triage/:id/reject', (req, res) => {
  store.rejectCandidate(req.params.id);
  res.json({ ok: true });
});

ingestRouter.post('/triage/bulk', (req, res) => {
  const parsed = z
    .object({
      ids: z.array(z.string().min(1)).min(1).max(5000).optional(),
      // "Everything still waiting", so a big import is not limited to the page
      // of rows the screen happened to load.
      all: z.boolean().optional(),
      deckId: z.string().min(1).optional(),
      // With `all`: narrow "everything waiting" to one job, lesson, kind or importance.
      jobId: z.string().min(1).optional(),
      unitId: z.string().min(1).optional(),
      minImportance: z.number().int().min(1).max(5).optional(),
      kind: z.enum(['core', 'deep']).optional(),
      action: z.enum(['promote', 'reject']),
    })
    .refine((v) => v.all || v.ids, { message: 'Give ids, or all: true' })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid request', issues: parsed.error.issues });
    return;
  }

  const { deckId, jobId, unitId, minImportance, kind } = parsed.data;
  const ids = parsed.data.all ? store.pendingTriageIds({ deckId, jobId, unitId, minImportance, kind }) : parsed.data.ids!;
  const failed: { id: string; error: string }[] = [];
  let done = 0;

  // One transaction for the lot: with synchronous=FULL every commit is an
  // fsync, and hundreds of separate ones is the difference between instant and
  // a visible pause. Each candidate is still its own savepoint, so one bad row
  // costs that row, not the other four hundred.
  store.inTransaction(() => {
    for (const id of ids) {
      try {
        store.inTransaction(() => {
          if (parsed.data.action === 'promote') store.promoteCandidate(id);
          else store.rejectCandidate(id);
        });
        done += 1;
      } catch (err) {
        failed.push({ id, error: (err as Error).message });
      }
    }
  });
  res.json({ done, failed });
});
