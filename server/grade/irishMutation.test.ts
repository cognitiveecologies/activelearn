import { describe, expect, it } from 'vitest';

import {
  afterArticle,
  baseOfTerm,
  canEclipse,
  canLenite,
  demutate,
  eclipse,
  expandIrishNoun,
  lenite,
  nounForms,
  takeMarker,
} from './irishMutation.ts';

describe('which letters mutate', () => {
  it('lenites exactly b c d f g m p s t', () => {
    for (const w of ['bád', 'cat', 'doras', 'fear', 'gé', 'mac', 'pas', 'súil', 'teach']) expect(canLenite(w)).toBe(true);
    for (const w of ['lón', 'nead', 'rud', 'athair', 'éan', 'hata', 'jab', 'kilt', 'quiz', 'vóta', 'wifi', 'xylem', 'yacht', 'zú'])
      expect(canLenite(w)).toBe(false);
  });

  it('never lenites s in sc sf sm sp st sv', () => {
    for (const w of ['scoil', 'sféar', 'smaoineamh', 'spéir', 'stad', 'svae']) expect(canLenite(w)).toBe(false);
    expect(lenite('scoil')).toBe('scoil');
    expect(lenite('seomra')).toBe('sheomra');
  });

  it('eclipses b c d f g p t and vowels only', () => {
    for (const w of ['bád', 'cat', 'doras', 'fear', 'gé', 'pas', 'teach', 'athair', 'Éire']) expect(canEclipse(w)).toBe(true);
    for (const w of ['lón', 'mac', 'nead', 'rud', 'súil', 'scoil', 'hata']) expect(canEclipse(w)).toBe(false);
  });

  it('builds each eclipsis', () => {
    expect(['bád', 'cat', 'doras', 'fear', 'gé', 'pas', 'teach', 'athair'].map(eclipse)).toEqual([
      'mbád', 'gcat', 'ndoras', 'bhfear', 'ngé', 'bpas', 'dteach', 'n-athair',
    ]);
    expect(eclipse('Bríd')).toBe('mBríd');
    expect(eclipse('Éire')).toBe('nÉire');
  });
});

describe('after the article', () => {
  it('masculine: no change, t- before a vowel', () => {
    expect(afterArticle('bád', 'm')).toBe('bád');
    expect(afterArticle('sagart', 'm')).toBe('sagart');
    expect(afterArticle('uisce', 'm')).toBe('t-uisce');
  });

  it('feminine: lenition, but never d or t', () => {
    expect(afterArticle('bean', 'f')).toBe('bhean');
    expect(afterArticle('fuinneog', 'f')).toBe('fhuinneog');
    expect(afterArticle('deoch', 'f')).toBe('deoch');
    expect(afterArticle('teanga', 'f')).toBe('teanga');
  });

  it('feminine s: ts before vowel/l/n/r, untouched in clusters', () => {
    expect(afterArticle('súil', 'f')).toBe('tsúil');
    expect(afterArticle('sráid', 'f')).toBe('tsráid');
    expect(afterArticle('slat', 'f')).toBe('tslat');
    expect(afterArticle('snáthaid', 'f')).toBe('tsnáthaid');
    expect(afterArticle('scoil', 'f')).toBe('scoil');
    expect(afterArticle('spéir', 'f')).toBe('spéir');
  });

  it('feminine: l n r and vowels are unchanged', () => {
    for (const w of ['lámh', 'nuacht', 'rúnda', 'aimsir']) expect(afterArticle(w, 'f')).toBe(w);
  });
});

describe('nounForms', () => {
  it('masculine consonant: base · an base · i eclipsed', () => {
    expect(nounForms('bád', 'm').display).toBe('bád · an bád · i mbád');
  });
  it('feminine: lenition shows in the middle', () => {
    expect(nounForms('bean', 'f').display).toBe('bean · an bhean · i mbean');
  });
  it('vowel: t- for masculine, in (no n-) after i', () => {
    expect(nounForms('uisce', 'm').display).toBe('uisce · an t-uisce · in uisce');
    expect(nounForms('aimsir', 'f').display).toBe('aimsir · an aimsir · in aimsir');
  });
  it('feminine s has no eclipsis', () => {
    expect(nounForms('súil', 'f').display).toBe('súil · an tsúil');
  });
  it('accepts every form, bare or dressed', () => {
    const a = nounForms('bean', 'f').accepted;
    for (const f of ['bean', 'bhean', 'mbean', 'an bhean', 'i mbean']) expect(a).toContain(f);
  });
  it('unknown gender leaves the article out', () => {
    expect(nounForms('bád', null).display).toBe('bád · i mbád');
  });
  it('nothing mutates → nothing to show', () => {
    expect(nounForms('lón', 'm').mutates).toBe(false);
    expect(nounForms('scoil', 'f').mutates).toBe(false);
  });
  it('multi-word nouns mutate the first word', () => {
    expect(nounForms('bean tí', 'f').display).toBe('bean tí · an bhean tí · i mbean tí');
  });
});

describe('demutate: words that arrive already mutated', () => {
  const base = (w: string) => demutate(w).base;
  it('lenition', () => {
    expect([base('bhean'), base('chapall'), base('dhoras'), base('fhear'), base('ghé'), base('mhac'), base('phost'), base('shúil'), base('theach')]).toEqual([
      'bean', 'capall', 'doras', 'fear', 'gé', 'mac', 'post', 'súil', 'teach',
    ]);
  });
  it('eclipsis', () => {
    expect([base('mbád'), base('gcat'), base('ndoras'), base('bhfear'), base('ngé'), base('bpost'), base('dteach')]).toEqual([
      'bád', 'cat', 'doras', 'fear', 'gé', 'post', 'teach',
    ]);
    expect(base('n-athair')).toBe('athair');
    expect(base('nÉirinn')).toBe('Éirinn');
  });
  it('t- prefix and ts', () => {
    expect(base('t-uisce')).toBe('uisce');
    expect(base('tUisce')).toBe('Uisce');
    expect(base('tsúil')).toBe('súil');
    expect(base('tslat')).toBe('slat');
  });
  it('h- prefix, including a capitalised import', () => {
    expect(base('habhann')).toBe('abhann');
    expect(base('hÉirinn')).toBe('Éirinn');
    expect(base('h-athair')).toBe('athair');
  });
  it('leaves real words alone', () => {
    for (const w of ['nathair', 'nuacht', 'tuisce', 'hata', 'bád', 'scoil', 'sagart', 'tír', 'dán']) expect(base(w)).toBe(w);
  });
  it('strips an article or preposition and reads gender from it', () => {
    expect(demutate('an bhean')).toMatchObject({ base: 'bean', was: 'lenition', genderHint: 'f' });
    expect(demutate('an t-uisce')).toMatchObject({ base: 'uisce', genderHint: 'm' });
    expect(demutate('an tsúil')).toMatchObject({ base: 'súil', genderHint: 'f' });
    expect(base('i mbád')).toBe('bád');
    expect(base('ar an mbord')).toBe('bord');
    expect(base('na hoíche')).toBe('oíche');
    expect(demutate('an bád').genderHint).toBeNull();
    expect(demutate('an deoch').genderHint).toBeNull();
  });
  it('keeps the tail of a phrase', () => {
    expect(base('bhean tí')).toBe('bean tí');
  });
});

describe('markers', () => {
  it('reads dictionary tags and removes them', () => {
    expect(takeMarker('boat (nm)')).toMatchObject({ text: 'boat', gender: 'm', noun: true });
    expect(takeMarker('woman nf2')).toMatchObject({ text: 'woman', gender: 'f' });
    expect(takeMarker('window [f]')).toMatchObject({ text: 'window', gender: 'f' });
    expect(takeMarker('ainmfhocal baininscneach')).toMatchObject({ gender: 'f' });
    expect(takeMarker('boat (noun)')).toMatchObject({ text: 'boat', gender: null, noun: true });
  });
  it('does not mistake ordinary words for tags', () => {
    expect(takeMarker('bain').noun).toBe(false);
    expect(takeMarker('to take out').noun).toBe(false);
  });
});

describe('expandIrishNoun', () => {
  it('leaves untagged rows alone by default', () => {
    expect(expandIrishNoun({ term: 'bád', gloss: 'boat' })).toBeNull();
  });
  it('expands a tagged noun', () => {
    const e = expandIrishNoun({ term: 'bád', gloss: 'boat (nm)' })!;
    expect(e.term).toBe('bád · an bád · i mbád');
    expect(e.gloss).toBe('boat');
    expect(e.aliases).toEqual(expect.arrayContaining(['bád', 'bhád', 'mbád', 'an bád', 'i mbád']));
    expect(baseOfTerm(e.term)).toBe('bád');
  });
  it('demutates before expanding, and takes gender from the article', () => {
    const e = expandIrishNoun({ term: 'an bhean', gloss: 'woman' }, { all: true })!;
    expect(e.term).toBe('bean · an bhean · i mbean');
    expect(e.gender).toBe('f');
    expect(e.aliases).toContain('an bhean');
  });
  it('a mutated tagged noun is traced to its base', () => {
    expect(expandIrishNoun({ term: 'mbád', gloss: 'boat nm' })!.term).toBe('bád · an bád · i mbád');
    expect(expandIrishNoun({ term: 'habhann', gloss: 'river nf' })!.base).toBe('abhann');
  });
  it('all-mode with no marker and no reliable ending leaves gender out', () => {
    expect(expandIrishNoun({ term: 'bád', gloss: 'boat' }, { all: true })!.term).toBe('bád · i mbád');
  });
  it('guesses from a reliable ending and says so', () => {
    const e = expandIrishNoun({ term: 'bialann', gloss: 'restaurant' }, { all: true })!;
    expect(e.term).toBe('bialann · an bhialann · i mbialann');
    expect(e.note).toContain('guessed');
  });
  it('returns the bare word when nothing can mutate', () => {
    const e = expandIrishNoun({ term: 'lón', gloss: 'lunch (nm)' })!;
    expect(e.term).toBe('lón');
    expect(e.note).toBeNull();
  });
});
