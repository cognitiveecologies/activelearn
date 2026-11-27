import express, { Router } from 'express';
import { z } from 'zod';

import { DocumentError, extractDocument, prepare } from '../ingest/document.ts';
import { cancelJob, confirmJob, resumeJob, startJob } from '../parse/runner.ts';
import * as store from '../store.ts';

/**
 * The document parser. Paste or upload → a prepared preview (no AI yet) →
 * "Read it" → the checkpoint → "Write questions" → triage. Every stage that
 * spends Claude usage is behind its own button.
 */
export const parseRouter = Router();

/** A paste. Prepared at once: chapters found, chunks cut, nothing sent anywhere. */
parseRouter.post('/', (req, res) => {
  const parsed = z
    .object({
      text: z.string().min(1).max(3_000_000),
      sourceName: z.string().max(200).nullable().optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid request', issues: parsed.error.issues });
    return;
  }
  try {
    const doc = prepare(parsed.data.text, 'paste');
    const job = store.createParseJob({ sourceName: parsed.data.sourceName ?? null, sourceKind: 'paste', chunks: doc.chunks });
    res.status(201).json({ ...job, dropped: doc.dropped });
  } catch (err) {
    res.status(err instanceof DocumentError ? 422 : 500).json({ error: (err as Error).message });
  }
});

/** An upload: the file itself as the body, its name in the query. */
parseRouter.post('/upload', express.raw({ type: () => true, limit: '60mb' }), async (req, res) => {
  const name = typeof req.query.name === 'string' ? req.query.name.slice(0, 200) : 'document.txt';
  if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
    res.status(400).json({ error: 'No file arrived.' });
    return;
  }
  try {
    const doc = await extractDocument(req.body, name);
    const job = store.createParseJob({ sourceName: name, sourceKind: doc.kind, chunks: doc.chunks });
    res.status(201).json({ ...job, dropped: doc.dropped });
  } catch (err) {
    res.status(err instanceof DocumentError ? 422 : 500).json({ error: (err as Error).message });
  }
});

parseRouter.get('/', (_req, res) => {
  res.json(store.listParseJobs());
});

parseRouter.get('/:id', (req, res) => {
  const job = store.getParseJob(req.params.id);
  if (!job) {
    res.status(404).json({ error: 'No such job' });
    return;
  }
  res.json(job);
});

/** Wraps a runner action: its thrown message is the user-facing reason. */
function action(fn: (req: express.Request) => unknown) {
  return (req: express.Request, res: express.Response) => {
    if (!store.getParseJob(String(req.params.id))) {
      res.status(404).json({ error: 'No such job' });
      return;
    }
    try {
      res.json(fn(req));
    } catch (err) {
      res.status(409).json({ error: (err as Error).message });
    }
  };
}

parseRouter.post('/:id/start', action((req) => startJob(String(req.params.id))));
parseRouter.post('/:id/resume', action((req) => resumeJob(String(req.params.id))));
parseRouter.post('/:id/cancel', action((req) => cancelJob(String(req.params.id))));

const confirmation = z.object({
  domain: z.union([z.object({ id: z.string().min(1) }), z.object({ newName: z.string().min(1).max(80) })]),
  deck: z.union([
    z.object({ id: z.string().min(1) }),
    z.object({
      newName: z.string().min(1).max(120),
      kind: z.enum(['closed', 'language']),
      answerLanguage: z.string().regex(/^[a-z]{2,3}$/).nullable(),
    }),
  ]),
  lessons: z
    .array(z.object({ name: z.string().max(200), chunkOrds: z.array(z.number().int().min(0)), keep: z.boolean() }))
    .min(1)
    .max(500),
  focus: z.string().max(500).nullable(),
});

parseRouter.post('/:id/confirm', (req, res, next) => {
  const parsed = confirmation.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid confirmation', issues: parsed.error.issues });
    return;
  }
  action(() => confirmJob(String(req.params.id), parsed.data))(req, res);
  void next;
});
