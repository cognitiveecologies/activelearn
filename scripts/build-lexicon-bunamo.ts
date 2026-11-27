/**
 * Irish dictionary from BuNaMo, the Irish National Morphology Database
 * (https://github.com/michmech/BuNaMo — the data behind teanglann.ie's grammar
 * pages). It is the authority for Irish: gender, verbal noun, verbal adjective
 * and every conjugated form are explicit fields, not tags to be guessed at.
 *
 *   git clone --depth 1 https://github.com/michmech/BuNaMo <somewhere>
 *   npx tsx scripts/build-lexicon-bunamo.ts <somewhere>
 *
 * Writes `<data dir>/lexicon/ga.tsv` (format: server/lexicon/lexicon.ts). BuNaMo
 * has no English glosses, so Irish rows carry none: an unmarked word that is
 * both noun and verb is left alone unless the row says "to …" or a tag.
 * Licence: BuNaMo is open data (Open Data Licence / MIT per teanglann.ie).
 */
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { lexiconDir } from '../server/lexicon/lexicon.ts';

const root = process.argv[2];
if (!root) {
  console.error('usage: build-lexicon-bunamo.ts <BuNaMo checkout>');
  process.exit(1);
}

const decode = (s: string) =>
  s.replace(/&apos;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

function read(dir: string): { name: string; xml: string }[] {
  return readdirSync(path.join(root, dir))
    .filter((f) => f.endsWith('.xml'))
    .map((f) => ({ name: f, xml: readFileSync(path.join(root, dir, f), 'utf8').replace(/^﻿/, '') }));
}

/** Attribute values of every `<tag … default="X" …>` whose other attributes match. */
function forms(xml: string, tag: string, where: Record<string, string> = {}): string[] {
  const out: string[] = [];
  for (const m of xml.matchAll(new RegExp(`<${tag}\\s([^>]*?)/?>`, 'g'))) {
    const attrs = Object.fromEntries([...m[1].matchAll(/([\w-]+)="([^"]*)"/g)].map((a) => [a[1], decode(a[2])]));
    if (attrs.default && Object.entries(where).every(([k, v]) => attrs[k] === v)) out.push(attrs.default);
  }
  return out;
}

/** Every conjugated form with its tense, dependency and person: "snámhann:PresCont:Indep:Base". */
function tagged(xml: string): string[] {
  const out: string[] = [];
  for (const m of xml.matchAll(/<(tenseForm|moodForm)\s([^>]*?)\/?>/g)) {
    const a = Object.fromEntries([...m[2].matchAll(/([\w-]+)="([^"]*)"/g)].map((x) => [x[1], decode(x[2])]));
    if (!a.default) continue;
    const tense = m[1] === 'moodForm' ? a.mood : a.tense;
    out.push(`${a.default}:${tense}:${a.dependency ?? 'Indep'}:${a.person ?? 'Base'}`);
  }
  return [...new Set(out)];
}

const lines: string[] = [];
let verbs = 0;
let nouns = 0;

for (const { xml } of read('verb')) {
  const head = forms(xml, 'verb')[0];
  const lemma = forms(xml, 'moodForm', { mood: 'Imper', person: 'Sg2' })[0] ?? head;
  if (!lemma) continue;
  const vn = [...new Set(forms(xml, 'verbalNoun'))];
  const va = [...new Set(forms(xml, 'verbalAdjective'))];
  // "ólann (sé/sí)": the habitual present's base form. Only `bí` has a separate simple present (tá).
  const present =
    forms(xml, 'tenseForm', { tense: 'Pres', dependency: 'Indep', person: 'Base' })[0] ??
    forms(xml, 'tenseForm', { tense: 'PresCont', dependency: 'Indep', person: 'Base' })[0] ??
    '';
  const all = new Set([...forms(xml, 'tenseForm'), ...forms(xml, 'moodForm'), head]);
  all.delete(lemma);
  lines.push([lemma, 'v', '', '', '', [...all].join('|'), vn.join('|'), va.join('|'), present, tagged(xml).join('|')].join('\t'));
  verbs += 1;
}

for (const { xml } of read('noun')) {
  if (/isProper="1"/.test(xml)) continue;
  const head = xml.match(/<noun\s[^>]*default="([^"]+)"/)?.[1];
  const g = xml.match(/<sgNom\s[^>]*gender="(masc|fem)"/)?.[1];
  if (!head || !g) continue;
  lines.push([decode(head), 'n', g === 'masc' ? 'm' : 'f', '', '', '', '', '', '', ''].join('\t'));
  nouns += 1;
}

// Adjectives and prepositions: kept so "éasca" (easy) or "timpeall" (around) is not taken for a noun.
let others = 0;
for (const [folder, tag, pos] of [['adjective', 'adjective', 'a'], ['preposition', 'preposition', 'o']] as const) {
  for (const { xml } of read(folder)) {
    const head = xml.match(new RegExp(`<${tag}\\s[^>]*default="([^"]+)"`))?.[1];
    if (head) {
      lines.push([decode(head), pos, '', '', '', '', '', '', '', ''].join('\t'));
      others += 1;
    }
  }
}

const dir = lexiconDir();
mkdirSync(dir, { recursive: true });
const target = path.join(dir, 'ga.tsv');
writeFileSync(
  target,
  `# Built ${new Date().toISOString().slice(0, 10)} from BuNaMo (Irish National Morphology Database). Do not edit; rerun scripts/build-lexicon-bunamo.ts.\n${lines.sort().join('\n')}\n`,
);
console.log(`${verbs} verbs, ${nouns} nouns, ${others} adjectives/prepositions → ${target}`);
