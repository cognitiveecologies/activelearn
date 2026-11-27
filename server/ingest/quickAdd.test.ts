import { describe, expect, it } from 'vitest';

import { parseListLines, swapPairs } from './quickAdd.ts';

describe('parseListLines', () => {
  it('reads dash, tab, colon and bulleted lines', () => {
    const out = parseListLines('- maison – house\n2. chat\tcat\nchien: dog');
    expect(out?.map((i) => [i.term, i.gloss])).toEqual([
      ['maison', 'house'],
      ['chat', 'cat'],
      ['chien', 'dog'],
    ]);
  });
  it('returns null for prose or a bare word so Claude can read it', () => {
    expect(parseListLines('maison')).toBeNull();
    expect(parseListLines('maison – house\nthis is just a sentence')).toBeNull();
  });
  it('drops repeated terms and can swap sides', () => {
    expect(parseListLines('a - b\nA - c')).toHaveLength(1);
    expect(swapPairs([{ term: 'a', gloss: 'b' }])[0]).toMatchObject({ term: 'b', gloss: 'a' });
  });
});
