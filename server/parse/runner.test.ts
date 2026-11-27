import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { RunOptions, RunOutcome } from '../ai/runtime.ts';
import { closeDb, openDb } from '../db.ts';
import { prepare } from '../ingest/document.ts';
import * as store from '../store.ts';
import { cancelJob, confirmJob, recoverOnBoot, resumeJob, settled, startJob } from './runner.ts';

/** Claude, scripted: each stage answers from the prompt it is given. */
const claude = vi.hoisted(() => ({
  calls: [] as { purpose: string; prompt: string }[],
  rateLimitSurveysLeft: 0,
}));

vi.mock('../ai/credentials.ts', async (original) => ({
  ...(await original<typeof import('../ai/credentials.ts')>()),
  claudeUsable: () => true,
}));

vi.mock('../ai/runtime.ts', () => ({
  runOnce: vi.fn(async (opts: RunOptions): Promise<RunOutcome> => {
    claude.calls.push({ purpose: opts.purpose, prompt: opts.prompt });
    const ok = (value: unknown): RunOutcome => ({ ok: true, text: JSON.stringify(value), credential: 'subscription' });
    if (opts.purpose === 'survey') {
      if (claude.rateLimitSurveysLeft > 0 && opts.prompt.includes('Glia')) {
        claude.rateLimitSurveysLeft -= 1;
        return { ok: false, reason: 'rate_limited', message: 'Your Claude usage window is used up for now.' };
      }
      const synapse = opts.prompt.includes('Synapses');
      return ok({
        title: synapse ? 'Synapses' : 'Glia',
        summary: 'x',
        value: 'high',
        concepts: [{ term: synapse ? 'synaptic cleft' : 'astrocyte', kind: 'structure', definition: 'd', importance: 5 }],
        domainHints: ['neuroscience'],
      });
    }
    if (opts.purpose === 'synthesize') {
      return ok({
        domain: { existingId: null, newName: 'Neuroscience', why: 'brains' },
        deck: { existingId: null, newName: 'Neurons', kind: 'closed', answerLanguage: null },
        overview: 'How neurons talk.',
        lessons: [
          { name: 'Synapses', chunkOrds: [0], value: 'high' },
          { name: 'Glia', chunkOrds: [1], value: 'high' },
        ],
        concepts: [{ term: 'synaptic cleft', kind: 'structure', importance: 5, definition: 'gap' }],
        themes: [],
      });
    }
    if (opts.purpose === 'write') {
      const synapse = opts.prompt.includes('LESSON: Synapses');
      return ok({
        core: synapse
          ? [
              { cue: 'Gap between two neurons that a transmitter crosses', answer: 'synaptic cleft', importance: 5, confidence: 0.9, kind: 'structure' },
              { cue: 'Participants in the study, in this chapter', answer: '412', importance: 1, confidence: 0.9, kind: 'vocab' },
            ]
          : [{ cue: 'Star-shaped glial cell supporting neurons', answer: 'astrocyte', importance: 4, confidence: 0.9, kind: 'structure' }],
        deep: synapse
          ? [{ question: 'Explain how a signal crosses a chemical synapse.', modelAnswer: 'Transmitter crosses the gap.', keyPoints: ['crosses the gap'], buildsOn: ['synaptic cleft'], importance: 4 }]
          : [],
      });
    }
    if (opts.purpose === 'edit') return ok({ verdicts: [] });
    return { ok: false, reason: 'failed', message: 'unexpected' };
  }),
}));

const BOOK = `# Synapses\n\n${'The synaptic cleft separates neurons. '.repeat(250)}\n\n# Glia\n\n${'Astrocytes support neurons. '.repeat(300)}`;

function newJob() {
  const doc = prepare(BOOK, 'paste');
  return store.createParseJob({ sourceName: 'Neuro notes', sourceKind: 'paste', chunks: doc.chunks });
}

async function run(id: string) {
  // The driver may re-kick between stages; wait until nothing is running.
  for (let i = 0; i < 10; i++) await settled(id);
  return store.getParseJob(id)!;
}

beforeEach(() => {
  openDb(':memory:');
  claude.calls = [];
  claude.rateLimitSurveysLeft = 0;
});
afterEach(() => closeDb());

describe('the document parser job', () => {
  it('reads, stops at the checkpoint, then writes into triage under new lessons', async () => {
    const job = newJob();
    expect(job.chunks).toHaveLength(2);
    expect(claude.calls).toHaveLength(0); // preparing costs nothing

    startJob(job.id);
    let state = await run(job.id);
    expect(state.status).toBe('awaiting_review');
    expect(state.proposal?.domain.newName).toBe('Neuroscience');
    expect(state.chunks.map((c) => c.value)).toEqual(['high', 'high']);
    expect(claude.calls.map((c) => c.purpose)).toEqual(['survey', 'survey', 'synthesize']);

    confirmJob(job.id, {
      domain: { newName: 'Neuroscience' },
      deck: { newName: 'Neurons', kind: 'closed', answerLanguage: null },
      lessons: [
        { name: 'Synapses', chunkOrds: [0], keep: true },
        { name: 'Glia', chunkOrds: [1], keep: true },
      ],
      focus: 'mechanisms',
    });
    state = await run(job.id);
    expect(state.status).toBe('done');
    expect(state.result).toMatchObject({ core: 2, deep: 1 });
    expect(claude.calls.find((c) => c.purpose === 'write')!.prompt).toContain("THE LEARNER'S FOCUS");

    const deck = store.getDeck(state.deckId!)!;
    expect(store.getDomain(deck.domainId!)!.name).toBe('Neuroscience');
    const units = store.listUnits(deck.id);
    expect(units.map((u) => u.name)).toEqual(['Synapses', 'Glia']);

    const pending = store.listTriage({ jobId: job.id, limit: 100 });
    expect(pending.map((c) => c.term).sort()).toEqual(['Transmitter crosses the gap.', 'astrocyte', 'synaptic cleft']);
    expect(pending.find((c) => c.term === 'astrocyte')!.unitId).toBe(units[1].id);
    // Nothing is drillable until promoted.
    expect(store.listItems({ deckId: deck.id })).toHaveLength(0);
  });

  it('writes only the lessons kept at the checkpoint', async () => {
    const job = newJob();
    startJob(job.id);
    await run(job.id);
    confirmJob(job.id, {
      domain: { newName: 'Neuroscience' },
      deck: { newName: 'Neurons', kind: 'closed', answerLanguage: null },
      lessons: [
        { name: 'Synapses', chunkOrds: [0], keep: false },
        { name: 'Glia', chunkOrds: [1], keep: true },
      ],
      focus: null,
    });
    await run(job.id);
    expect(claude.calls.filter((c) => c.purpose === 'write')).toHaveLength(1);
    expect(store.listTriage({ jobId: job.id }).map((c) => c.term)).toEqual(['astrocyte']);
  });

  it('pauses at the usage limit and resumes without redoing finished parts', async () => {
    claude.rateLimitSurveysLeft = 1; // a usage limit pauses at once; it is never retried
    const job = newJob();
    startJob(job.id);
    let state = await run(job.id);
    expect(state.status).toBe('paused');
    expect(state.pauseReason).toMatch(/usage/);
    expect(state.chunks.map((c) => c.surveyStatus)).toEqual(['done', 'pending']);

    const before = claude.calls.filter((c) => c.purpose === 'survey' && c.prompt.includes('Synapses')).length;
    resumeJob(job.id);
    state = await run(job.id);
    expect(state.status).toBe('awaiting_review');
    expect(claude.calls.filter((c) => c.purpose === 'survey' && c.prompt.includes('Synapses')).length).toBe(before);
  });

  it('a restart pauses whatever was running, resumable at the same stage', () => {
    const job = newJob();
    store.updateParseJob(job.id, { status: 'writing' });
    expect(recoverOnBoot()).toBe(1);
    const state = store.getParseJob(job.id)!;
    expect(state).toMatchObject({ status: 'paused', resumeStatus: 'writing' });
  });

  it('a cancelled job stays cancelled', async () => {
    const job = newJob();
    cancelJob(job.id);
    expect(() => startJob(job.id)).toThrow();
    expect(store.getParseJob(job.id)!.status).toBe('cancelled');
  });
});
