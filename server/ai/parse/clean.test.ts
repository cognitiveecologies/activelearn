import { describe, expect, it } from 'vitest';

import { gate, leaks, uncovered } from './clean.ts';
import type { CoreDraft, DeepDraft, Drafts } from './stages.ts';

const core = (over: Partial<CoreDraft>): CoreDraft => ({
  cue: 'The gap between two neurons across which a signal passes',
  answer: 'synaptic cleft',
  aliases: [],
  note: null,
  kind: 'structure',
  importance: 4,
  confidence: 0.9,
  span: 'the synaptic cleft',
  ...over,
});

const deep = (over: Partial<DeepDraft>): DeepDraft => ({
  question: 'Explain how a signal crosses a chemical synapse.',
  modelAnswer: 'An action potential opens calcium channels; vesicles release neurotransmitter into the cleft, which binds receptors on the next cell.',
  keyPoints: ['calcium influx triggers release', 'neurotransmitter crosses the cleft', 'binds postsynaptic receptors'],
  buildsOn: ['synaptic cleft'],
  form: 'explain-mechanism',
  importance: 4,
  span: '',
  ...over,
});

const drafts = (c: CoreDraft[], d: DeepDraft[] = []): Drafts => ({ core: c, deep: d, invalid: 0 });
const options = { keyFor: (t: string) => t.trim().toLowerCase(), deckHasKey: () => false, languageDeck: false };

describe('leaks', () => {
  it('catches the answer itself and shared stems, but not unrelated long words', () => {
    expect(leaks('What does the synaptic cleft separate?', 'synaptic cleft', false)).toBe(true);
    expect(leaks('The junction where synaptic transmission happens', 'synapse', false)).toBe(true);
    expect(leaks('A chemical messenger released at a synapse', 'neurotransmitter', false)).toBe(false);
  });

  it('does not count a generic head noun or a mere shared prefix as a leak', () => {
    expect(leaks('A receptor class that is itself a ligand-gated ion channel', 'ionotropic receptor', false)).toBe(false);
    expect(leaks('Proteins that clear transmitter from the cleft by carrying it back', 'reuptake transporters', false)).toBe(false);
    expect(leaks('A receptor that is ionotropic', 'ionotropic receptor', false)).toBe(true);
  });

  it('allows cognates on language decks', () => {
    expect(leaks('information', 'information', true)).toBe(true);
    expect(leaks('the national anthem', 'hymne national', true)).toBe(false);
  });
});

describe('gate', () => {
  it('drops trivia, book-bound cues, leaks and long answers, and says why', () => {
    const result = gate(
      [
        {
          ord: 0,
          unitId: 'u1',
          drafts: drafts([
            core({}),
            core({ answer: '412', cue: 'How many participants were in the study of sleep?', kind: 'vocab' }),
            core({ answer: '1543', cue: 'Year Copernicus published his heliocentric model', kind: 'event' }),
            core({ answer: 'myelin', cue: 'In this chapter, the fatty sheath around axons' }),
            core({ answer: 'axon', cue: 'Long fibre; the axon carries signals away' }),
            core({ answer: 'the long fibre that carries signals away from the body', cue: 'An axon is what?' }),
            core({ answer: 'dendrite', cue: 'Branch receiving input', confidence: 0.1 }),
          ]),
        },
      ],
      options,
    );
    expect(result.byUnit.get('u1')!.map((c) => c.term)).toEqual(['synaptic cleft', '1543']);
    expect(result.reasons).toMatchObject({
      'incidental number': 1,
      'needs the book': 1,
      'cue gives the answer away': 1,
      'answer too long': 1,
      'low confidence': 1,
    });
  });

  it('keeps one item per term across lessons — the more important one, with every alias', () => {
    const result = gate(
      [
        { ord: 0, unitId: 'u1', drafts: drafts([core({ importance: 3, aliases: ['cleft'] })]) },
        { ord: 1, unitId: 'u2', drafts: drafts([core({ importance: 5, cue: 'The space neurotransmitters diffuse across', aliases: ['synaptic gap'] })]) },
      ],
      options,
    );
    expect(result.core).toBe(1);
    expect(result.byUnit.get('u1')).toBeUndefined();
    const [kept] = result.byUnit.get('u2')!;
    expect(kept.gloss).toBe('The space neurotransmitters diffuse across');
    expect(new Set(kept.aliases)).toEqual(new Set(['cleft', 'synaptic gap']));
  });

  it('resolves a question to core terms (or their aliases) and drops one that builds on nothing', () => {
    const result = gate(
      [
        {
          ord: 0,
          unitId: 'u1',
          drafts: drafts(
            [core({ aliases: ['cleft'] })],
            [
              deep({ buildsOn: ['Cleft', 'calcium channel'] }),
              deep({ question: 'Why does myelin speed conduction?', buildsOn: ['myelin'] }),
            ],
          ),
        },
      ],
      options,
    );
    const questions = result.byUnit.get('u1')!.filter((c) => c.kind === 'deep');
    expect(questions).toHaveLength(1);
    expect(questions[0].buildsOn).toEqual(['synaptic cleft']);
    expect(questions[0].keyPoints).toHaveLength(3);
    expect(result.reasons['builds on nothing kept']).toBe(1);
  });

  it('infers what a question builds on from the core terms it mentions, when the writer named none', () => {
    const result = gate(
      [
        {
          ord: 0,
          unitId: 'u',
          drafts: drafts(
            [core({}), core({ answer: 'calcium', cue: 'The ion whose entry triggers transmitter release' })],
            [deep({ buildsOn: [], modelAnswer: 'Calcium enters, vesicles fuse, and transmitter crosses the synaptic cleft.' })],
          ),
        },
      ],
      options,
    );
    const [question] = result.byUnit.get('u')!.filter((c) => c.kind === 'deep');
    expect(new Set(question.buildsOn)).toEqual(new Set(['synaptic cleft', 'calcium']));
  });

  it('lets a question build on a term already in the deck', () => {
    const result = gate([{ ord: 0, unitId: null, drafts: drafts([], [deep({ buildsOn: ['myelin'] })]) }], {
      ...options,
      deckHasKey: (key: string) => key === 'myelin',
    });
    expect(result.deep).toBe(1);
  });

  it('orders a lesson core first, most important first', () => {
    const result = gate(
      [
        {
          ord: 0,
          unitId: 'u',
          drafts: drafts(
            [core({ answer: 'axon', cue: 'Fibre that carries signals away from the cell body', importance: 2 }), core({ importance: 5 })],
            [deep({ importance: 5 })],
          ),
        },
      ],
      options,
    );
    expect(result.byUnit.get('u')!.map((c) => [c.kind, c.importance])).toEqual([
      ['core', 5],
      ['core', 2],
      ['deep', 5],
    ]);
  });
});

describe('coverage', () => {
  it('finds important concepts no core item covers, matching loosely on names', () => {
    const concepts = [
      { term: 'SSRI (selective serotonin reuptake inhibitor)', importance: 4 },
      { term: 'axon hillock threshold', importance: 4 },
      { term: 'astrocyte', importance: 5 },
      { term: 'Vagusstoff / acetylcholine', importance: 3 },
    ];
    const missing = uncovered(concepts, drafts([core({ answer: 'SSRI' }), core({ answer: 'axon hillock' })]), (t) => t.toLowerCase());
    expect(missing.map((c) => c.term)).toEqual(['astrocyte']);
  });
});
