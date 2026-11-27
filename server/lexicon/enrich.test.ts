import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { expandIrishNoun } from '../grade/irishMutation.ts';
import { dedupKeyFor } from '../store.ts';
import { dedupBare, withArticle } from './articles.ts';
import { enrichSync } from './enrich.ts';
import { resetLexicons, setLexiconText } from './lexicon.ts';
import { englishInfinitive } from './verbs.ts';

const row = (term: string, gloss: string, note?: string) => ({ term, gloss, note: note ?? null });
const line = (...cols: string[]) => cols.join('\t');

const FR = [
  line('maison', 'n', 'f', '', 'house'),
  line('homme', 'n', 'm', '', 'man'),
  line('héros', 'n', 'm', 'h', 'hero'),
  line('poêle', 'n', 'm', '', 'stove'),
  line('poêle', 'n', 'f', '', 'frying pan'),
  line('nager', 'v', '', '', 'to swim', 'nage|nages|nagent|nageons|nagé'),
  line('manger', 'v', '', '', 'to eat', 'mange|manges|mangent|mangé'),
  line('pêche', 'n', 'f', '', 'peach'),
  line('pêcher', 'v', '', '', 'to fish', 'pêche|pêches|pêché'),
  line('main', 'n', 'f', '', 'hand'),
].join('\n');

const GA = [
  line('snámh', 'v', '', '', '', 'snámhann|snámh|snámhfaidh|snámhfainn', 'snámh', 'snámhta', 'snámhann', 'snámh:Past:Indep:Base|snámhann:PresCont:Indep:Base|snámhfaidh:Fut:Indep:Base|snámhfainn:Cond:Indep:Sg1|snámh:Imper:Indep:Sg2'),
  line('ól', 'v', '', '', '', 'ólann', 'ól|ólachán', '', 'ólann', 'ól:Past:Indep:Base|ólann:PresCont:Indep:Base'),
  line('bád', 'n', 'm', '', ''),
  line('bean', 'n', 'f', '', ''),
].join('\n');

beforeEach(() => {
  setLexiconText('fr', FR);
  setLexiconText('ga', GA);
});
afterEach(resetLexicons);

describe('articles', () => {
  it('French elides before vowels and h muet, not h aspiré', () => {
    expect(withArticle('fr', 'maison', 'f').text).toBe('la maison');
    expect(withArticle('fr', 'homme', 'm').text).toBe("l'homme");
    expect(withArticle('fr', 'héros', 'm').text).toBe('le héros');
    expect(withArticle('fr', 'église', 'f').note).toMatch(/feminine/);
  });
  it('Spanish takes el before a stressed a — and only then', () => {
    for (const w of ['agua', 'águila', 'alma', 'arma', 'hambre', 'hacha', 'aula', 'ancla']) {
      expect(withArticle('es', w, 'f').text).toBe(`el ${w}`);
    }
    for (const w of ['amiga', 'hamaca', 'abeja', 'casa']) expect(withArticle('es', w, 'f').text).toBe(`la ${w}`);
    expect(withArticle('es', 'agua', 'm').text).toBe('el agua');
  });
  it('Italian picks il / lo / l\' / la', () => {
    expect(withArticle('it', 'libro', 'm').text).toBe('il libro');
    expect(withArticle('it', 'studente', 'm').text).toBe('lo studente');
    expect(withArticle('it', 'zaino', 'm').text).toBe('lo zaino');
    expect(withArticle('it', 'amico', 'm').text).toBe("l'amico");
    expect(withArticle('it', 'amica', 'f').text).toBe("l'amica");
  });
  it('German and Portuguese', () => {
    expect(withArticle('de', 'Haus', 'n').text).toBe('das Haus');
    expect(withArticle('pt', 'casa', 'f').text).toBe('a casa');
  });
  it('a bare noun and its articled form are one dedup key', () => {
    expect(dedupBare('fr', "l'homme")).toBe('homme');
    expect(dedupBare('fr', 'la même chose')).toBe('la même chose');
    expect(dedupKeyFor('la maison', 'fr')).toBe(dedupKeyFor('maison', 'fr'));
  });
});

describe('nouns', () => {
  it('adds the article from the dictionary, unmarked', () => {
    const { candidates, summary } = enrichSync('fr', [row('maison', 'house')]);
    expect(candidates[0].term).toBe('la maison');
    expect(candidates[0].aiConfidence).toBeUndefined();
    expect(summary.nouns).toBe(1);
  });
  it('trusts the dictionary over a wrong tag, and flags it', () => {
    const { candidates } = enrichSync('fr', [row('main', 'hand', 'nm')]);
    expect(candidates[0].term).toBe('la main');
    expect(candidates[0].aiConfidence).toBeLessThan(0.55);
    expect(candidates[0].aiRationale).toMatch(/dictionary says feminine/);
  });
  it('reads an article already on the term', () => {
    const { candidates } = enrichSync('fr', [row('la maison', 'house')]);
    expect(candidates[0].term).toBe('la maison');
    expect(enrichSync('fr', [row("l'homme", 'man')]).candidates[0].term).toBe("l'homme");
  });
  it('lets the meaning choose between two genders, else asks for a look', () => {
    expect(enrichSync('fr', [row('poêle', 'frying pan')]).candidates[0].term).toBe('la poêle');
    const unclear = enrichSync('fr', [row('poêle', 'cooking thing', 'noun')]).candidates[0];
    expect(unclear.term).toBe('poêle');
    expect(unclear.aiConfidence).toBeLessThan(0.5);
  });
  it('guesses an unknown marked noun from its ending, flagged', () => {
    const c = enrichSync('fr', [row('radiation', 'radiation', 'noun')]).candidates[0];
    expect(c.term).toBe('la radiation');
    expect(c.aiConfidence).toBeLessThan(0.5);
  });
  it('leaves phrases and unknown unmarked words alone', () => {
    const rows = [row('bonne nuit', 'good night'), row('zzyzx', 'nothing')];
    expect(enrichSync('fr', rows).candidates).toEqual(rows);
  });
  it('marked mode ignores unmarked rows', () => {
    expect(enrichSync('fr', [row('maison', 'house')], { mode: 'marked' }).candidates[0].term).toBe('maison');
  });
});

describe('verbs', () => {
  it('turns a conjugated word and its gloss into infinitives', () => {
    const { candidates, summary } = enrichSync('fr', [row('nage', 'swims')]);
    expect(candidates[0]).toMatchObject({ term: 'nager', gloss: 'to swim' });
    expect(summary.verbs).toBe(1);
  });
  it('is led by "to …" and tags', () => {
    expect(enrichSync('fr', [row('mangent', 'to eat')]).candidates[0].term).toBe('manger');
    expect(enrichSync('fr', [row('pêche', 'fishes', 'vb')]).candidates[0]).toMatchObject({ term: 'pêcher', gloss: 'to fish' });
  });
  it('leaves a noun/verb homograph alone unless the meaning is clear', () => {
    expect(enrichSync('fr', [row('pêche', 'peach')]).candidates[0].term).toBe('la pêche');
    expect(enrichSync('fr', [row('pêche', 'fishing')]).candidates[0].term).toBe('pêche');
    // a plural noun is not a verb form: "falls" stays a noun, "it moved" is a verb
    setLexiconText('fr', `${FR}\n${line('chute', 'n', 'f', '', 'fall')}\n${line('chuter', 'v', '', '', 'to fall', 'chute|chutes|chuta')}`);
    expect(enrichSync('fr', [row('chutes', 'falls')]).candidates[0].term).not.toBe('chuter');
    expect(enrichSync('fr', [row('chuta', 'it fell')]).candidates[0].term).toBe('chuter');
  });
  it('keeps the reflexive pronoun', () => {
    setLexiconText('fr', `${FR}\n${line('laver', 'v', '', '', 'to wash', 'lave|laves')}`);
    expect(enrichSync('fr', [row('se lave', 'washes oneself', 'vb')]).candidates[0].term).toBe('se laver');
  });
  it('Irish uses the imperative, undoing mutation', () => {
    expect(enrichSync('ga', [row('snámhann', 'swims', 'vb')]).candidates[0]).toMatchObject({
      term: 'snámh · ag snámh · snámhta · snámhann sé',
      gloss: 'to swim',
    });
    expect(enrichSync('ga', [row('shnámh', 'swam', 'vb')]).candidates[0].term).toMatch(/^snámh · /);
    expect(enrichSync('ga', [row('snámh', 'to swim', 'vb')]).candidates[0].note).toMatch(/verbal noun.*verbal adjective.*3rd person singular/);
  });
  it('accepts each part alone, and leaves out a part the dictionary lacks', () => {
    const c = enrichSync('ga', [row('snámh', 'to swim', 'vb')]).candidates[0];
    expect(c.aliases).toEqual(expect.arrayContaining(['snámh', 'ag snámh', 'snámhta', 'snámhann', 'snámhann sé', 'snámhann sí']));
    const ol = enrichSync('ga', [row('ól', 'to drink', 'vb')]).candidates[0];
    expect(ol.term).toBe('ól · ag ól · ólann sé');
    expect(ol.aliases).toContain('ag ólachán');
  });
  it('is not mistaken for a noun by the Irish expander', () => {
    expect(enrichSync('ga', [row('snámh', 'to swim', 'vb')]).candidates[0].partOfSpeech).toBe('verb');
  });
});

describe('Irish conjugated forms', () => {
  it('keeps the form that was imported as its own labelled card', () => {
    const { candidates, summary } = enrichSync('ga', [row('shnámh', 'swam', 'vb')]);
    expect(candidates).toHaveLength(2);
    expect(candidates[0].term).toMatch(/^snámh · ag snámh/);
    expect(candidates[1]).toMatchObject({ term: 'shnámh', gloss: 'swam', buildsOn: ['snámh'], partOfSpeech: 'verb' });
    expect(candidates[1].note).toMatch(/past tense.*form of snámh/);
    expect(summary.forms).toBe(1);
  });
  it('reads future and conditional, and the d\' before a vowel', () => {
    expect(enrichSync('ga', [row('snámhfaidh', 'will swim', 'vb')]).candidates.map((c) => c.gloss)).toEqual(['to swim', 'will swim']);
    expect(enrichSync('ga', [row('snámhfainn', 'I would swim', 'vb')]).candidates[1].note).toMatch(/conditional.*I \(mé\)/);
    expect(enrichSync('ga', [row("d'ól", 'drank', 'vb')]).candidates[1].note).toMatch(/past tense/);
  });
  it('adds no card for a form the verb card already shows', () => {
    expect(enrichSync('ga', [row('snámhann', 'swims', 'vb')]).candidates).toHaveLength(1);
    expect(enrichSync('ga', [row('snámh', 'to swim', 'vb')]).candidates).toHaveLength(1);
  });
  it('an unlenited "past" is just the lemma, not a form to learn', () => {
    expect(enrichSync('ga', [row('snámh', 'swam', 'vb')]).candidates).toHaveLength(1);
  });
});

describe('Irish nouns', () => {
  it('hands the dictionary gender to the mutation expander', () => {
    const { candidates } = enrichSync('ga', [row('bád', 'boat', 'noun')]);
    const noun = expandIrishNoun(candidates[0]);
    expect(noun?.gender).toBe('m');
    expect(noun?.term).toBe('bád · an bád · i mbád');
  });
  it('feminine gives lenition after the article', () => {
    const noun = expandIrishNoun(enrichSync('ga', [row('bean', 'woman', 'noun')]).candidates[0]);
    expect(noun?.term).toContain('an bhean');
  });
});

describe('English infinitives', () => {
  it.each([
    ['swims', 'to swim'],
    ['swimming', 'to swim'],
    ['swam', 'to swim'],
    ['studies', 'to study'],
    ['passes', 'to pass'],
    ['making', 'to make'],
    ['liked', 'to like'],
    ['stopped', 'to stop'],
    ['arriving', 'to arrive'],
    ['tried', 'to try'],
    ['goes', 'to go'],
    ['is happy', 'to be happy'],
    ['to eat', 'to eat'],
    ['walks; runs', 'to walk; to run'],
    ['will swim', 'to swim'],
    ['I would swim', 'to swim'],
    ['was swimming', 'to swim'],
  ])('%s → %s', (input, expected) => {
    expect(englishInfinitive(input).infinitive).toBe(expected);
  });
});

describe('Irish needs a second opinion (the dictionary has no English)', () => {
  it('leaves an unmarked word alone without Claude', () => {
    const rows = [row('bád', 'boat'), row('snámhann', 'swims')];
    expect(enrichSync('ga', rows).candidates).toEqual(rows);
  });
});

describe('with Claude confirming', () => {
  afterEach(() => vi.doUnmock('./ai.ts'));
  it('applies a confirmed noun, refuses a plural, refuses a wrong reading', async () => {
    vi.resetModules();
    vi.doMock('./ai.ts', async (original) => ({
      ...(await original<typeof import('./ai.ts')>()),
      askClaude: async () =>
        new Map([
          [0, { id: 0, pos: 'noun', lemma: 'bád', gender: 'm', confidence: 0.95 }],
          [1, { id: 1, pos: 'noun', lemma: 'bean', gender: 'f', confidence: 0.9 }], // wrong: it's a plural gloss/lemma mismatch below
          [2, { id: 2, pos: 'other', lemma: 'bád', gender: null, confidence: 0.95 }],
        ]),
    }));
    setLexiconText('ga', GA);
    const { enrichEach } = await import('./enrich.ts');
    const rows = [row('bád', 'boat'), row('mná', 'women'), row('bean', 'easy')];
    const { each: out } = await enrichEach('ga', rows, { claude: true });
    expect(out[0][0].term).toBe('bád nm'); // handed to the Irish noun expander with its gender
    expect(out[1]).toEqual([rows[1]]);
    expect(out[2]).toEqual([rows[2]]);
  });
});
