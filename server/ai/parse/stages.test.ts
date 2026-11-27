import { describe, expect, it } from 'vitest';

import { applyVerdicts, fallbackProposal, parseDigest, parseDrafts, parseProposal, synthesisInput, type Digest } from './stages.ts';

const digest = (over: Partial<Digest> = {}): Digest => ({
  title: 'Synapses',
  summary: 'How neurons signal.',
  value: 'high',
  valueWhy: '',
  concepts: [{ term: 'synapse', kind: 'structure', definition: 'junction', importance: 5, whyItMatters: '', span: '' }],
  relations: [],
  timeline: [],
  domainHints: ['neuroscience'],
  ...over,
});

describe('parsing replies', () => {
  it('keeps the good concepts when one is malformed, and clamps importance', () => {
    const d = parseDigest(
      JSON.stringify({ title: 'T', summary: 'S', value: 'weird', concepts: [{ term: 'axon', importance: 9 }, { nope: 1 }] }),
    )!;
    expect(d.value).toBe('medium');
    expect(d.concepts).toHaveLength(1);
    expect(d.concepts[0].importance).toBe(5);
  });

  it('counts drafts the schema refused', () => {
    const d = parseDrafts('```json\n{"core":[{"cue":"c","answer":"a"},{"cue":""}],"deep":[{"question":"q"}]}\n```')!;
    expect(d.core).toHaveLength(1);
    expect(d.invalid).toBe(2);
  });
});

describe('the proposal', () => {
  const chunks = [0, 1, 2, 3].map((ord) => ({ ord, heading: `Ch ${ord}`, title: `T${ord}`, value: 'high' as const }));
  const known = { domainIds: new Set(['d1']), deckIds: new Set(['k1']) };

  it('repairs lessons so every part appears exactly once, in order', () => {
    const p = parseProposal(
      JSON.stringify({
        domain: { existingId: 'd1' },
        deck: { newName: 'Neuro', kind: 'closed' },
        lessons: [
          { name: 'B', chunkOrds: [2, 1], value: 'high' },
          { name: 'A', chunkOrds: [0, 1, 99], value: 'low' },
        ],
      }),
      chunks,
      known,
    )!;
    expect(p.lessons.map((l) => [l.name, l.chunkOrds])).toEqual([
      ['A', [0]],
      ['B', [1, 2]],
      ['T3', [3]],
    ]);
    expect(p.domain.existingId).toBe('d1');
  });

  it('never trusts an id that is not in the library', () => {
    const p = parseProposal(JSON.stringify({ domain: { existingId: 'ghost', newName: 'Biology' }, deck: { existingId: 'ghost' } }), chunks, known)!;
    expect(p.domain).toMatchObject({ existingId: null, newName: 'Biology' });
    expect(p.deck.existingId).toBeNull();
  });

  it('only gives a language deck an answer language', () => {
    const p = parseProposal(JSON.stringify({ deck: { newName: 'French', kind: 'language', answerLanguage: 'FR' } }), chunks, known)!;
    expect(p.deck).toMatchObject({ kind: 'language', answerLanguage: 'fr' });
  });

  it('falls back to chapters as lessons, merging parts of one chapter, with no domain guess', () => {
    const p = fallbackProposal(
      [
        { ord: 0, heading: 'Synapses (part 1 of 2)', digest: digest() },
        { ord: 1, heading: 'Synapses (part 2 of 2)', digest: digest() },
        { ord: 2, heading: 'Glia', digest: null },
      ],
      'neuro.pdf',
    );
    expect(p.lessons.map((l) => [l.name, l.chunkOrds])).toEqual([
      ['Synapses', [0, 1]],
      ['Glia', [2]],
    ]);
    expect(p.domain).toMatchObject({ existingId: null, newName: null });
    expect(p.deck.newName).toBe('neuro');
  });

  it('trims the index by importance when the document is huge', () => {
    const many = Array.from({ length: 60 }, (_, ord) => ({
      ord,
      heading: null,
      digest: digest({
        concepts: Array.from({ length: 30 }, (_, i) => ({
          term: `term${ord}-${i}`,
          kind: 'vocab',
          definition: 'x'.repeat(80),
          importance: (i % 5) + 1,
          whyItMatters: '',
          span: '',
        })),
      }),
    }));
    const input = synthesisInput(many, [], null);
    expect(input.length).toBeLessThanOrEqual(160_000);
    expect(input).toContain('term0-4');
    expect(input).not.toContain('term0-0 ');
  });
});

describe("the editor's verdicts", () => {
  it('drops, fixes, and ignores a fix that would not validate', () => {
    const drafts = parseDrafts(
      JSON.stringify({
        core: [
          { cue: 'leaky synapse cue', answer: 'synapse' },
          { cue: 'fine', answer: 'axon' },
          { cue: 'trivia', answer: '412' },
        ],
        deep: [{ question: 'q?', modelAnswer: 'm', keyPoints: ['k'], buildsOn: ['axon'] }],
      }),
    )!;
    const { drafts: out, fixed, dropped } = applyVerdicts(drafts, [
      { id: 'c0', action: 'fix', fields: { cue: 'Junction between two neurons' } },
      { id: 'c2', action: 'drop' },
      { id: 'd0', action: 'fix', fields: { keyPoints: 'not a list' } },
      { id: 'c9', action: 'drop' },
    ]);
    expect(out.core.map((c) => c.cue)).toEqual(['Junction between two neurons', 'fine']);
    expect(out.deep[0].keyPoints).toEqual(['k']);
    expect([fixed, dropped]).toEqual([1, 1]);
  });
});
