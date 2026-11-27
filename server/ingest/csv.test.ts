import { describe, expect, it } from 'vitest';

import { cleanMeaning, guessMapping, mergeSameMeaning, parseCsv, rowsToCandidates } from './csv.ts';

describe('parseCsv', () => {
  it('handles quoted fields containing commas', () => {
    const rows = parseCsv('term,gloss\n"bonjour, salut",hello');
    expect(rows[1]).toEqual(['bonjour, salut', 'hello']);
  });

  it('handles doubled quotes', () => {
    expect(parseCsv('a,"say ""hi"""')[0]).toEqual(['a', 'say "hi"']);
  });

  it('strips the BOM a spreadsheet export leaves behind', () => {
    expect(parseCsv('﻿term,gloss')[0][0]).toBe('term');
  });

  it('accepts tabs and CRLF', () => {
    expect(parseCsv('a\tb\r\nc\td')).toEqual([
      ['a', 'b'],
      ['c', 'd'],
    ]);
  });

  it('drops blank lines', () => {
    expect(parseCsv('a,b\n\n\nc,d')).toHaveLength(2);
  });
});

describe('guessMapping', () => {
  it('recognises a LingQ-ish header', () => {
    const rows = parseCsv('Term,Meaning,Example Sentence\neau,water,de l’eau');
    expect(guessMapping(rows, true)).toEqual({ term: 0, gloss: 1, note: 2, aliases: undefined });
  });

  it('falls back to the first two columns', () => {
    expect(guessMapping(parseCsv('eau,water'), false)).toEqual({ term: 0, gloss: 1 });
  });
});

describe('rowsToCandidates', () => {
  it('splits aliases on semicolons, not commas', () => {
    const rows = parseCsv('term,gloss,alt\ncamion,truck,"lorry; HGV"');
    const mapping = guessMapping(rows, true);
    const candidates = rowsToCandidates(rows, { ...mapping, aliases: 2 }, true);
    expect(candidates[0].aliases).toEqual(['lorry', 'HGV']);
  });

  it('skips rows missing either side', () => {
    const rows = parseCsv('term,gloss\neau,water\n,orphan\nlonely,');
    expect(rowsToCandidates(rows, { term: 0, gloss: 1 }, true)).toHaveLength(1);
  });
});

/** Invented rows in the shape of a LingQ vocabulary export. */
const LINGQ = `term,phrase,meaninglanguage1,meaning1,meaninglanguage2,meaning2,meaninglanguage3,meaning3
río,,en,river,,,,
ríos,cruzamos dos ríos en el camino,en,river,,,,
sin embargo,"…no es muy lejos, sin embargo.",en,however,,,,
sacó,Sacó las llaves del bolsillo,en,took out,en,"pulled, removed, obtained",,
como si,"…me miró como si me conociera…",en,"as if - como si sets up an imagined comparison.

Picture looking through a window that is not there.",,,,
estudiante,Es estudiante de medicina.,en,student /es.tu.ˈðjan.te/ (m),,,,
`;

describe('a LingQ-style export', () => {
  const rows = parseCsv(LINGQ);
  const mapping = guessMapping(rows, true);

  it('finds meaning1, not the language-code column beside it', () => {
    // meaninglanguage1 is always "en" and contains "meaning" — matching it
    // turned every prompt in the whole file into "en".
    expect(mapping.gloss).toBe(3);
    expect(mapping.term).toBe(0);
    expect(mapping.note).toBe(1);
    expect(mapping.extraGlosses).toEqual([5, 7]);
  });

  const candidates = rowsToCandidates(rows, mapping, true);
  const byTerm = (t: string) => candidates.find((c) => c.term === t)!;

  it('never produces a language code as a prompt', () => {
    expect(candidates.every((c) => c.gloss !== 'en')).toBe(true);
  });

  it('joins a second meaning into the prompt', () => {
    expect(byTerm('sacó').gloss).toBe('took out; pulled, removed, obtained');
  });

  it('keeps the example sentence as a note, minus the ellipsis', () => {
    expect(byTerm('sin embargo').note).toBe('no es muy lejos, sin embargo.');
  });

  it('moves a mnemonic essay out of the prompt and into the note', () => {
    const c = byTerm('como si');
    expect(c.gloss).toBe('as if');
    expect(c.note).toContain('window that is not there');
  });

  it('strips a pronunciation guide from the prompt', () => {
    expect(byTerm('estudiante').gloss).not.toMatch(/\//);
  });
});

describe('cleanMeaning', () => {
  it('leaves a plain meaning alone', () => {
    expect(cleanMeaning('to find out')).toEqual({ gloss: 'to find out', explanation: null });
  });

  it('does not treat a trailing ellipsis as an explanation', () => {
    expect(cleanMeaning('Loyalty; fidelity, allegiance.   ...').explanation).toBeNull();
  });

  it('cuts a very long single line down to a readable prompt', () => {
    expect(cleanMeaning('x '.repeat(120)).gloss.length).toBeLessThanOrEqual(95);
  });
});

describe('a dash that opens an explanation on the next line', () => {
  it('is not left dangling on the prompt', () => {
    // "most - \n\nLiterally the part that is biggest…"
    const { gloss, explanation } = cleanMeaning('most - \n\nLiterally the part that is biggest\n\nPicture a pie.');
    expect(gloss).toBe('most');
    expect(explanation).toContain('Literally the part that is biggest');
  });
});

describe('mergeSameMeaning', () => {
  const rows = parseCsv(LINGQ);
  const drafted = rowsToCandidates(rows, guessMapping(rows, true), true);

  it('folds words sharing a meaning into one item accepting either', () => {
    const { candidates, merged } = mergeSameMeaning(drafted);
    expect(merged).toBe(1);
    const river = candidates.find((c) => c.gloss === 'river')!;
    expect(river.term).toBe('río');
    expect(river.aliases).toEqual(['ríos']);
    expect(candidates.filter((c) => c.gloss === 'river')).toHaveLength(1);
  });

  it('does not merge merely similar meanings', () => {
    const { merged } = mergeSameMeaning([
      { term: 'a', gloss: 'fear' },
      { term: 'b', gloss: 'dread' },
    ]);
    expect(merged).toBe(0);
  });

  it('compares meanings case-insensitively', () => {
    expect(mergeSameMeaning([{ term: 'a', gloss: 'Head' }, { term: 'b', gloss: 'head' }]).merged).toBe(1);
  });
});
