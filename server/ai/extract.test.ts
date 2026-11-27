import { describe, expect, it } from 'vitest';

import { cleanItems, type ExtractedItem } from './extract.ts';

const item = (over: Partial<ExtractedItem>): ExtractedItem => ({
  cue: 'Which neurotransmitter drives reward-seeking?',
  answer: 'dopamine',
  aliases: [],
  note: null,
  span: 'Dopamine drives reward-seeking.',
  confidence: 0.9,
  ...over,
});

describe('cleanItems', () => {
  it('maps a good item to a candidate with its provenance', () => {
    const { candidates } = cleanItems([item({})]);
    expect(candidates[0]).toMatchObject({
      term: 'dopamine',
      gloss: 'Which neurotransmitter drives reward-seeking?',
      aiConfidence: 0.9,
      aiSpan: 'Dopamine drives reward-seeking.',
    });
  });

  it('drops an item whose cue gives the answer away', () => {
    const { candidates, dropped } = cleanItems([item({ cue: 'Dopamine is the reward chemical, called what?' })]);
    expect(candidates).toHaveLength(0);
    expect(dropped).toBe(1);
  });

  it('drops an answer that is really a sentence', () => {
    const long = 'it is released when the brain expects a reward to arrive soon';
    expect(cleanItems([item({ answer: long })]).candidates).toHaveLength(0);
  });

  it('drops a repeated answer, keeping the first', () => {
    const { candidates, dropped } = cleanItems([item({}), item({ cue: 'Another way of asking' })]);
    expect(candidates).toHaveLength(1);
    expect(dropped).toBe(1);
  });

  it('removes an alias that just repeats the answer', () => {
    expect(cleanItems([item({ aliases: ['Dopamine', 'DA'] })]).candidates[0].aliases).toEqual(['DA']);
  });

  it('clamps out-of-range confidence', () => {
    expect(cleanItems([item({ confidence: 4 })]).candidates[0].aiConfidence).toBe(1);
  });
});
