import { createHash } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';

import { claudeUsable } from '../ai/credentials.ts';
import { LANGUAGES, blueprintFor, isLevelLang } from '../levels/blueprints.ts';
import { bundleFor, centre, markSitting, resumePaper, startPaper } from '../levels/centre.ts';
import * as store from '../store.ts';

/**
 * The Testing Centre: CEFR level exams and placement tests.
 *
 * Nothing here reads or writes items, attempts or FSRS state, and nothing is
 * posted to the class app — a level exam measures the language, not the decks.
 */
export const levelsRouter = Router();

const levelSchema = z.enum(['A1', 'A2', 'B1', 'B2', 'C1', 'C2']);

levelsRouter.get('/', (_req, res) => {
  res.json(centre());
});

levelsRouter.get('/blueprints/:lang/:level', (req, res) => {
  const level = levelSchema.safeParse(req.params.level);
  const blueprint = isLevelLang(req.params.lang) && level.success ? blueprintFor(req.params.lang, level.data) : null;
  if (!blueprint) {
    res.status(404).json({ error: 'No such exam' });
    return;
  }
  res.json(blueprint);
});

/** Starts writing a paper in the background. Asking twice returns the one already there. */
levelsRouter.post('/papers', (req, res) => {
  const parsed = z
    .object({ lang: z.string(), kind: z.enum(['level', 'placement']), level: levelSchema.nullable().optional() })
    .safeParse(req.body);
  if (!parsed.success || !isLevelLang(parsed.data.lang)) {
    res.status(400).json({ error: 'Invalid paper request' });
    return;
  }
  const { lang, kind } = parsed.data;
  const level = kind === 'level' ? parsed.data.level ?? null : null;
  if (kind === 'level' && (!level || !blueprintFor(lang, level))) {
    res.status(400).json({ error: `${LANGUAGES[lang].family} has no exam at that level.` });
    return;
  }
  if (!claudeUsable()) {
    res.status(503).json({ error: 'Claude isn\'t available, so a paper cannot be written. Sign in to Claude Code (run `claude` once) or set ANTHROPIC_API_KEY.' });
    return;
  }
  res.status(201).json(startPaper(lang, kind, level));
});

levelsRouter.post('/papers/:id/retry', (req, res) => {
  const paper = store.getLevelPaper(req.params.id);
  if (!paper) {
    res.status(404).json({ error: 'No such paper' });
    return;
  }
  void resumePaper(paper.id);
  res.json(store.getLevelPaper(paper.id));
});

levelsRouter.delete('/papers/:id', (req, res) => {
  store.deleteLevelPaper(req.params.id);
  res.json({ ok: true });
});

/** Opens the paper: a new sitting, or the one already under way. */
levelsRouter.post('/papers/:id/sit', (req, res) => {
  const paper = store.getLevelPaper(req.params.id);
  if (!paper || paper.status !== 'ready') {
    res.status(409).json({ error: 'This paper is not ready to sit.' });
    return;
  }
  const sitting = store.sittingInProgress(paper.id) ?? store.createLevelSitting(paper);
  res.status(201).json({ sittingId: sitting.id });
});

levelsRouter.get('/sittings/:id', (req, res) => {
  const sitting = store.getLevelSitting(req.params.id);
  if (!sitting) {
    res.status(404).json({ error: 'No such sitting' });
    return;
  }
  res.json(bundleFor(sitting));
});

/** Answers are saved as they are given, so a closed window costs nothing. */
levelsRouter.patch('/sittings/:id', (req, res) => {
  const parsed = z
    .object({ answers: z.record(z.string().max(200), z.union([z.string().max(20_000), z.number()])) })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid answers' });
    return;
  }
  store.saveSittingAnswers(req.params.id, parsed.data.answers);
  res.json({ ok: true });
});

/** Hands the paper in and marks it. Also the retry when writing or speaking is still unmarked. */
levelsRouter.post('/sittings/:id/submit', async (req, res) => {
  try {
    const answers = z.record(z.string(), z.union([z.string(), z.number()])).safeParse(req.body?.answers ?? {});
    if (answers.success && Object.keys(answers.data).length > 0) store.saveSittingAnswers(req.params.id, answers.data);
    res.json(bundleFor(await markSitting(req.params.id)));
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
  }
});

/** Abandons a sitting that was never handed in; the paper can be sat afresh. */
levelsRouter.delete('/sittings/:id', (req, res) => {
  store.deleteLevelSitting(req.params.id);
  res.json({ ok: true });
});

/* ------------------------------------------------------------------ *
 * Irish audio
 * ------------------------------------------------------------------ */

/**
 * macOS and Chrome have no Irish voice, so Irish listening is spoken by
 * abair.ie (Trinity College Dublin's synthesiser). Only the text of the
 * recording is sent — exam prose, nothing about the learner. Welsh has no such
 * service without a key, and falls back to a timed transcript in the client.
 */
const ABAIR = 'https://api.abair.ie/v3/synthesis';
/** Two Conamara voices, so a dialogue's speakers can be told apart. */
const ABAIR_VOICES = ['ga_CO_snc_piper', 'ga_CO_pmc_piper'];
const audioCache = new Map<string, Buffer>();

levelsRouter.post('/tts', async (req, res) => {
  const parsed = z
    .object({ lang: z.literal('ga'), text: z.string().min(1).max(600), voice: z.number().int().min(0).max(1).default(0) })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid speech request' });
    return;
  }
  const { text, voice } = parsed.data;
  const key = createHash('sha1').update(`${voice}:${text}`).digest('hex');
  try {
    let audio = audioCache.get(key);
    if (!audio) {
      const synth = async (name: string) => {
        const reply = await fetch(ABAIR, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          signal: AbortSignal.timeout(30_000),
          body: JSON.stringify({
            synthinput: { text, ssml: 'string' },
            voiceparams: { languageCode: 'ga-IE', name, ssmlGender: 'UNSPECIFIED' },
            audioconfig: { audioEncoding: 'MP3', speakingRate: 1, pitch: 1, volumeGainDb: 1 },
            outputType: 'JSON',
          }),
        });
        const body = (await reply.json().catch(() => ({}))) as { audioContent?: string };
        return reply.ok && body.audioContent ? Buffer.from(body.audioContent, 'base64') : null;
      };
      // If the second voice is ever withdrawn, one voice is better than silence.
      audio = (await synth(ABAIR_VOICES[voice])) ?? (voice > 0 ? await synth(ABAIR_VOICES[0]) : null) ?? undefined;
      if (!audio) throw new Error('abair.ie did not return audio');
      if (audioCache.size > 400) audioCache.clear();
      audioCache.set(key, audio);
    }
    res.type('audio/mpeg').send(audio);
  } catch (err) {
    res.status(502).json({ error: `Irish audio is unavailable just now (${(err as Error).message}).` });
  }
});
