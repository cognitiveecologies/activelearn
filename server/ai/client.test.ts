import { describe, expect, it } from 'vitest';

import { extractJson } from './client.ts';
import { parseItems } from './extract.ts';

describe('extractJson', () => {
  it('reads bare JSON', () => {
    expect(extractJson('{"a":1}')).toEqual({ a: 1 });
  });

  it('reads JSON inside a code fence', () => {
    expect(extractJson('Here you go:\n```json\n{"a":1}\n```')).toEqual({ a: 1 });
  });

  it('ignores trailing prose after the JSON', () => {
    expect(extractJson('{"a":1}\n\nHope that helps! {not json}')).toEqual({ a: 1 });
  });

  it('is not thrown by braces inside a string', () => {
    expect(extractJson('{"cue":"what is {x}?","n":2}')).toEqual({ cue: 'what is {x}?', n: 2 });
  });

  it('returns null for an unterminated or absent value', () => {
    expect(extractJson('{"a":')).toBeNull();
    expect(extractJson('no json here')).toBeNull();
  });
});

describe('parseItems', () => {
  const good = { cue: 'q?', answer: 'a', aliases: [], note: null, span: 's', confidence: 0.8 };

  it('keeps well-formed items and counts the malformed ones', () => {
    const result = parseItems(JSON.stringify({ items: [good, { cue: 'missing the rest' }, good] }));
    expect(result?.items).toHaveLength(2);
    expect(result?.invalid).toBe(1);
  });

  it('accepts a fenced reply', () => {
    expect(parseItems('```json\n' + JSON.stringify({ items: [good] }) + '\n```')?.items).toHaveLength(1);
  });

  it('returns null when there is no items array', () => {
    expect(parseItems('{"nope": true}')).toBeNull();
    expect(parseItems('I could not find anything.')).toBeNull();
  });
});
