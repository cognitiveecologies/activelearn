import type { ParseConfirmation, ParseJob, ParseJobStatus, ParseProposal } from '../../shared/types.ts';
import { PARSE_MODEL } from '../ai/client.ts';
import { claudeUsable } from '../ai/credentials.ts';
import { gate, uncovered, type GateChunk } from '../ai/parse/clean.ts';
import { PARSE_PROMPT_VERSION } from '../ai/parse/prompts.ts';
import {
  PAUSING,
  edit,
  fallbackProposal,
  survey,
  synthesize,
  write,
  type Digest,
  type Drafts,
  type StageOutcome,
} from '../ai/parse/stages.ts';
import * as store from '../store.ts';

/**
 * Runs a document-parser job through its stages:
 *
 *   prepared ─[Read it]→ surveying → synthesizing → awaiting_review
 *            ─[Write questions]→ writing → done
 *
 * Nothing starts without a button: `startJob` and `confirmJob` are the only
 * ways in, both from explicit presses. A whole book can't be one HTTP request,
 * so after the press the job runs here, in-process, writing each chunk's
 * result as it lands — a pause (usage limit, logged out, server restart) loses
 * nothing, and resuming redoes nothing.
 *
 * Nothing reaches triage until every kept chunk is written and edited: the
 * gate runs across the whole job at once, so a half-finished job writes
 * nothing, and duplicates between chapters can be resolved.
 */

const SURVEY_CONCURRENCY = 3;
const WRITE_CONCURRENCY = 2;

/** A failure that stops the whole job until the learner resumes it. */
class Pause extends Error {}

/** Job ids being driven in this process right now. */
const active = new Set<string>();

/** For tests: wait until a job's driver has finished. */
const drivers = new Map<string, Promise<void>>();
export function settled(id: string): Promise<void> {
  return drivers.get(id) ?? Promise.resolve();
}

function kick(id: string): void {
  if (active.has(id)) return;
  active.add(id);
  const run = drive(id)
    .catch((err) => {
      console.error('[parse]', id, err);
      const status = store.getParseJob(id)?.status ?? null;
      const running = status === 'surveying' || status === 'synthesizing' || status === 'writing';
      store.updateParseJob(id, { status: 'failed', resumeStatus: running ? status : null, error: (err as Error).message });
    })
    .finally(() => {
      active.delete(id);
      drivers.delete(id);
    });
  drivers.set(id, run);
}

function current(id: string): ParseJob {
  const job = store.getParseJob(id);
  if (!job) throw new Error('No such job');
  return job;
}

const stopped = (id: string) => {
  const status = store.getParseJob(id)?.status;
  return status === 'cancelled' || status === 'paused';
};

/* ------------------------------------------------------------------ *
 * Entry points — each one a button
 * ------------------------------------------------------------------ */

/** "Read it". */
export function startJob(id: string): ParseJob {
  const job = current(id);
  if (job.status !== 'prepared') throw new Error('This document is already being read.');
  if (!claudeUsable()) throw new Error("Claude isn't available. Sign in to Claude Code (run `claude` once) or set ANTHROPIC_API_KEY in .env, then try again.");
  store.updateParseJob(id, { status: 'surveying', error: null });
  kick(id);
  return current(id);
}

export function resumeJob(id: string): ParseJob {
  const job = current(id);
  if (job.status !== 'paused' && job.status !== 'failed') throw new Error('Only a paused job can be resumed.');
  const next: ParseJobStatus = job.resumeStatus ?? 'surveying';
  if (next !== 'awaiting_review' && !claudeUsable()) {
    throw new Error("Claude isn't available. Sign in to Claude Code (run `claude` once) or set ANTHROPIC_API_KEY in .env, then try again.");
  }
  // Parts that failed get another go; parts already done are never redone.
  for (const chunk of store.listParseChunks(id)) {
    if (next === 'surveying' && chunk.surveyStatus === 'failed') store.updateParseChunk(chunk.id, { surveyStatus: 'pending', error: null });
    if (next === 'writing' && chunk.writeStatus === 'failed') store.updateParseChunk(chunk.id, { writeStatus: 'pending', error: null });
  }
  store.updateParseJob(id, { status: next, resumeStatus: null, pauseReason: null, error: null });
  if (next === 'surveying' || next === 'synthesizing' || next === 'writing') kick(id);
  return current(id);
}

export function cancelJob(id: string): ParseJob {
  const job = current(id);
  if (job.status === 'done') throw new Error('That job has finished; its items are in triage.');
  store.updateParseJob(id, { status: 'cancelled' });
  return current(id);
}

/** On boot: anything left mid-stage was interrupted by a restart. */
export function recoverOnBoot(): number {
  const running = store.runningParseJobs();
  for (const job of running) {
    store.updateParseJob(job.id, { status: 'paused', resumeStatus: job.status, pauseReason: 'The server restarted. Resume to carry on where it stopped.' });
  }
  return running.length;
}

/**
 * The checkpoint, confirmed: create (or pick) the domain, deck and lessons,
 * mark which chunks to write, and start writing.
 */
export function confirmJob(id: string, confirmation: ParseConfirmation): ParseJob {
  const job = current(id);
  if (job.status !== 'awaiting_review') throw new Error('This job is not waiting for review.');
  const kept = confirmation.lessons.filter((l) => l.keep && l.chunkOrds.length > 0);
  if (kept.length === 0) throw new Error('Keep at least one lesson.');
  if (!claudeUsable()) throw new Error("Claude isn't available. Sign in to Claude Code (run `claude` once) or set ANTHROPIC_API_KEY in .env, then try again.");

  store.inTransaction(() => {
    const domainId =
      'id' in confirmation.domain
        ? (store.getDomain(confirmation.domain.id) ?? fail('That domain no longer exists.')).id
        : store.createDomain(confirmation.domain.newName.trim() || 'New domain').id;

    let deckId: string;
    if ('id' in confirmation.deck) {
      const deck = store.getDeck(confirmation.deck.id) ?? fail('That deck no longer exists.');
      if (!deck.domainId) store.updateDeck(deck.id, { domainId });
      deckId = deck.id;
    } else {
      const deck = store.createDeck({
        name: confirmation.deck.newName.trim() || job.sourceName || 'New deck',
        domainId,
        kind: confirmation.deck.kind,
        langA: confirmation.deck.answerLanguage ? 'en' : null,
        langB: confirmation.deck.answerLanguage,
      });
      deckId = deck.id;
    }

    const units = store.listUnits(deckId);
    const chunks = store.listParseChunks(id);
    const byOrd = new Map(chunks.map((c) => [c.ord, c]));
    for (const c of chunks) store.updateParseChunk(c.id, { keep: false, lessonOrd: null, unitId: null });
    confirmation.lessons.forEach((lesson, lessonOrd) => {
      if (!lesson.keep) {
        for (const ord of lesson.chunkOrds) {
          const chunk = byOrd.get(ord);
          if (chunk) store.updateParseChunk(chunk.id, { lessonOrd, keep: false });
        }
        return;
      }
      const name = lesson.name.trim() || `Lesson ${lessonOrd + 1}`;
      const unit = units.find((u) => u.name.toLowerCase() === name.toLowerCase()) ?? store.createUnit(deckId, name);
      if (!units.includes(unit)) units.push(unit);
      for (const ord of lesson.chunkOrds) {
        const chunk = byOrd.get(ord);
        if (chunk) store.updateParseChunk(chunk.id, { lessonOrd, keep: true, unitId: unit.id });
      }
    });

    store.updateParseJob(id, { domainId, deckId, focus: confirmation.focus?.trim() || null, status: 'writing' });
  });

  kick(id);
  return current(id);
}

function fail(message: string): never {
  throw new Error(message);
}

/* ------------------------------------------------------------------ *
 * The driver
 * ------------------------------------------------------------------ */

async function drive(id: string): Promise<void> {
  for (;;) {
    const job = store.getParseJob(id);
    if (!job) return;
    try {
      if (job.status === 'surveying') await runSurvey(job);
      else if (job.status === 'synthesizing') await runSynthesis(job);
      else if (job.status === 'writing') await runWriting(job);
      else return;
    } catch (err) {
      if (err instanceof Pause) {
        if (store.getParseJob(id)?.status !== 'cancelled') {
          store.updateParseJob(id, { status: 'paused', resumeStatus: job.status, pauseReason: err.message });
        }
        return;
      }
      throw err;
    }
  }
}

/**
 * Runs tasks with bounded concurrency. Stops launching new ones once the job
 * is paused or cancelled (in-flight calls finish and their results are kept).
 */
async function pool<T>(jobId: string, tasks: T[], size: number, run: (task: T) => Promise<void>): Promise<void> {
  let next = 0;
  let pause: Pause | null = null;
  const worker = async () => {
    while (next < tasks.length && !pause && !stopped(jobId)) {
      const task = tasks[next++];
      try {
        await run(task);
      } catch (err) {
        if (err instanceof Pause) pause = err;
        else throw err;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(size, tasks.length) }, worker));
  if (pause) throw pause;
}

/** One retry for a transient failure; a pausing failure stops the job. */
async function attempt<T>(call: () => Promise<StageOutcome<T>>): Promise<StageOutcome<T>> {
  let outcome = await call();
  if (!outcome.ok && PAUSING.has(outcome.reason)) throw new Pause(outcome.message);
  if (!outcome.ok) {
    outcome = await call();
    if (!outcome.ok && PAUSING.has(outcome.reason)) throw new Pause(outcome.message);
  }
  return outcome;
}

async function runSurvey(job: ParseJob): Promise<void> {
  const pending = store.listParseChunks(job.id).filter((c) => c.surveyStatus === 'pending');
  await pool(job.id, pending, SURVEY_CONCURRENCY, async (chunk) => {
    const outcome = await attempt(() => survey({ heading: chunk.heading, text: chunk.text, sourceName: job.sourceName }));
    if (outcome.ok) store.updateParseChunk(chunk.id, { digest: outcome.value, surveyStatus: 'done', error: null });
    else store.updateParseChunk(chunk.id, { surveyStatus: 'failed', error: outcome.message });
  });
  if (stopped(job.id)) return;

  const chunks = store.listParseChunks(job.id);
  if (chunks.every((c) => c.surveyStatus === 'failed')) {
    store.updateParseJob(job.id, { status: 'failed', error: chunks[0]?.error ?? 'Every part failed to read.' });
    return;
  }
  store.updateParseJob(job.id, { status: 'synthesizing' });
}

async function runSynthesis(job: ParseJob): Promise<void> {
  const chunks = store.listParseChunks(job.id);
  const indexed = chunks
    .filter((c) => c.surveyStatus === 'done' && c.digest)
    .map((c) => ({ ord: c.ord, heading: c.heading, digest: c.digest as Digest }));

  const outcome = await attempt(() =>
    synthesize({ chunks: indexed, domains: store.domainSketches(), sourceName: job.sourceName }),
  );
  if (stopped(job.id)) return;

  // A failed synthesis never guesses a domain: the checkpoint shows the
  // chapters as lessons and leaves the domain to the learner.
  const proposal: ParseProposal = outcome.ok
    ? outcome.value
    : fallbackProposal(
        chunks.map((c) => ({ ord: c.ord, heading: c.heading, digest: (c.digest as Digest | null) ?? null })),
        job.sourceName,
      );
  store.updateParseJob(job.id, {
    proposal,
    status: 'awaiting_review',
    error: outcome.ok ? null : `Couldn't plan the document (${outcome.message}) — choose the domain and deck yourself.`,
  });
}

async function runWriting(job: ParseJob): Promise<void> {
  const deck = job.deckId ? store.getDeck(job.deckId) : null;
  if (!deck) {
    store.updateParseJob(job.id, { status: 'failed', error: 'The deck for this job no longer exists.' });
    return;
  }
  const proposal = job.proposal ?? fallbackProposal([], job.sourceName);
  const pending = store.listParseChunks(job.id).filter((c) => c.keep && c.writeStatus === 'pending');
  const unitNames = new Map(store.listUnits(deck.id).map((u) => [u.id, u.name]));
  const lang = deck.langB ?? deck.langA;
  const existingTerms = store.deckCoreTerms(deck.id, 300);
  const globalConcepts = proposal.concepts
    .filter((c) => c.importance >= 3)
    .slice(0, 120)
    .map((c) => ({ term: c.term, importance: c.importance }));

  await pool(job.id, pending, WRITE_CONCURRENCY, async (chunk) => {
    const digest = chunk.digest as Digest | null;
    const lessonName = (chunk.unitId ? unitNames.get(chunk.unitId) : null) ?? chunk.heading ?? 'Lesson';
    const context = {
      overview: proposal.overview,
      lessonName,
      heading: chunk.heading,
      value: digest?.value ?? 'medium',
      focus: job.focus,
      globalConcepts,
      localConcepts: digest?.concepts ?? [],
      themes: proposal.themes,
      existingTerms,
      answerLanguage: deck.kind === 'language' ? deck.langB : null,
    };
    const written = await attempt(() => write(context, chunk.text));
    if (!written.ok) {
      store.updateParseChunk(chunk.id, { writeStatus: 'failed', error: written.message });
      return;
    }
    // A writer can work through a long part in order and run out before the
    // end. If concepts the survey rated 4–5 came back uncovered, one second
    // pass writes only those.
    const missed = uncovered(context.localConcepts, written.value, (t) => store.dedupKeyFor(t, lang)).filter(
      (c) => !store.deckHasKey(deck.id, store.dedupKeyFor(c.term, lang)),
    );
    if (missed.length >= 2) {
      const second = await attempt(() =>
        write({ ...context, mustCoverOnly: missed, alreadyDrafted: written.value.core.map((c) => c.answer) }, chunk.text),
      );
      if (second.ok) {
        written.value.core.push(...second.value.core);
        written.value.deep.push(...second.value.deep);
        written.value.invalid += second.value.invalid;
      }
    }
    // The editor is a second reader. If it can't run, the drafts still go
    // through the deterministic gate and then triage — never straight in.
    const edited = await attempt(() => edit(written.value, context));
    const drafts: Drafts = edited.ok ? edited.value.drafts : written.value;
    store.updateParseChunk(chunk.id, {
      draft: { ...drafts, edited: edited.ok, fixed: edited.ok ? edited.value.fixed : 0, editorDropped: edited.ok ? edited.value.dropped : 0 },
      writeStatus: 'done',
      error: edited.ok ? null : `Not edited: ${edited.message}`,
    });
  });
  if (stopped(job.id)) return;

  // Every kept chunk has been written (or failed): gate the lot and land it.
  const chunks = store.listParseChunks(job.id).filter((c) => c.keep && c.writeStatus === 'done');
  const gated = gate(
    chunks.map((c): GateChunk => {
      const draft = c.draft as Drafts;
      return { ord: c.ord, unitId: c.unitId, drafts: { core: draft.core ?? [], deep: draft.deep ?? [], invalid: draft.invalid ?? 0 } };
    }),
    {
      keyFor: (term) => store.dedupKeyFor(term, lang),
      deckHasKey: (key) => store.deckHasKey(deck.id, key),
      languageDeck: deck.kind === 'language',
    },
  );

  const editorDropped = chunks.reduce((n, c) => n + ((c.draft as { editorDropped?: number }).editorDropped ?? 0), 0);
  const batchIds: string[] = [];
  let duplicates = 0;
  store.inTransaction(() => {
    for (const [unitId, candidates] of gated.byUnit) {
      if (candidates.length === 0) continue;
      const result = store.ingest({
        deckId: deck.id,
        unitId,
        sourceKind: 'ai_prose',
        sourceName: job.sourceName,
        aiModel: PARSE_MODEL,
        aiPromptVersion: PARSE_PROMPT_VERSION,
        parseJobId: job.id,
        candidates,
      });
      batchIds.push(result.batchId);
      duplicates += result.duplicates;
    }
    const failed = store.listParseChunks(job.id).filter((c) => c.keep && c.writeStatus === 'failed').length;
    store.updateParseJob(job.id, {
      status: 'done',
      error: failed > 0 ? `${failed} part${failed === 1 ? '' : 's'} couldn't be written and were skipped.` : null,
      result: {
        core: gated.core,
        deep: gated.deep,
        dropped: gated.dropped + editorDropped,
        duplicates,
        batchIds,
        reasons: { ...gated.reasons, ...(editorDropped > 0 ? { 'dropped by the editor': editorDropped } : {}) },
      },
    });
  });
}
