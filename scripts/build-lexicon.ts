/**
 * Builds the offline dictionary the import pipeline reads (server/lexicon).
 *
 *   npx tsx scripts/build-lexicon.ts <lang> <kaikki.jsonl> [more.jsonl …]
 *   npx tsx scripts/build-lexicon.ts fr path/to/kaikki.org-dictionary-French.jsonl
 *
 * Input is a Wiktextract JSONL extract of English Wiktionary's entries for one
 * language — download "kaikki.org-dictionary-<Language>.jsonl" from
 * https://kaikki.org/dictionary/<Language>/ (French, Spanish, Italian,
 * Portuguese, German, Irish). Output is `<data dir>/lexicon/<lang>.tsv`; see
 * server/lexicon/lexicon.ts for the line format. Streams the file, so the big
 * ones are fine. Wiktionary text is CC BY-SA: keep the attribution below.
 *
 * Nouns and verbs are what the pipeline acts on; adjectives and other function words are kept (glosses only) so a word that is also an adjective or adverb is recognised as ambiguous.
 */
import { createReadStream, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';

import { lexiconDir } from '../server/lexicon/lexicon.ts';

const [lang, ...files] = process.argv.slice(2);
if (!lang || files.length === 0) {
  console.error('usage: build-lexicon.ts <lang> <kaikki.jsonl> [more.jsonl …]');
  process.exit(1);
}

interface Sense {
  glosses?: string[];
  tags?: string[];
  raw_tags?: string[];
  form_of?: unknown[];
  alt_of?: unknown[];
}
interface Entry {
  word: string;
  pos: string;
  tags?: string[];
  forms?: { form: string; tags?: string[] }[];
  senses?: Sense[];
  head_templates?: { expansion?: string; args?: Record<string, string> }[];
}

interface Row {
  lemma: string;
  pos: 'n' | 'v' | 'a' | 'o';
  genders: Set<string>;
  flags: Set<string>;
  glosses: string[];
  forms: Set<string>;
  verbalNouns: Set<string>;
  verbalAdjs: Set<string>;
}

const rows = new Map<string, Row>();
/** Parts of speech kept only to tell the pipeline "this word is also not a noun". */
const OTHER_POS = new Set(['adv', 'prep', 'conj', 'pron', 'det', 'intj', 'num', 'particle', 'postp', 'article']);
const GENDER_WORD: Record<string, string> = { masculine: 'm', feminine: 'f', neuter: 'n' };

function genderOf(e: Entry): Set<string> {
  const found = new Set<string>();
  const sources = [...(e.tags ?? []), ...(e.senses ?? []).flatMap((s) => [...(s.tags ?? []), ...(s.raw_tags ?? [])])];
  for (const t of sources) if (GENDER_WORD[t]) found.add(GENDER_WORD[t]);
  // The headword line is the most reliable place: "maison f (plural maisons)", "Haus n", "bád m".
  for (const h of e.head_templates ?? []) {
    const m = (h.expansion ?? '').match(/\s(m|f|n|mf|m or f|f or m|m, f)(?:\s|$|,|\()/);
    if (m) for (const g of m[1].replace(/[^mfn]/g, '').split('')) found.add(g);
    for (const key of ['1', 'g', 'g1', 'g2']) {
      const arg = h.args?.[key];
      if (arg && /^(m|f|n|mf)$/.test(arg)) for (const g of arg.split('')) found.add(g);
    }
  }
  return found;
}

for (const file of files) {
  const lines = createInterface({ input: createReadStream(file, 'utf8'), crlfDelay: Infinity });
  for await (const line of lines) {
    if (!line) continue;
    let e: Entry;
    try {
      e = JSON.parse(line) as Entry;
    } catch {
      continue;
    }
    const pos = e.pos === 'noun' ? 'n' : e.pos === 'verb' ? 'v' : e.pos === 'adj' ? 'a' : OTHER_POS.has(e.pos) ? 'o' : null;
    if (!pos || !e.word || /^[-\s]|\s[-]/.test(e.word)) continue;
    const senses = (e.senses ?? []).filter((s) => !s.form_of && !s.alt_of && s.glosses?.length);
    if (senses.length === 0) continue; // an inflected form's own entry, not a lemma
    const genders = pos === 'n' ? genderOf(e) : new Set<string>();
    if (pos === 'n' && genders.size === 0) continue; // a noun without gender is no use here

    const key = `${e.word}\t${pos}\t${[...genders].sort().join('')}`;
    const row = rows.get(key) ?? { lemma: e.word, pos, genders, flags: new Set(), glosses: [], forms: new Set(), verbalNouns: new Set(), verbalAdjs: new Set() };
    if ((e.tags ?? []).some((t) => /aspirat/i.test(t)) || (e.head_templates ?? []).some((h) => /aspirated/i.test(h.expansion ?? ''))) {
      row.flags.add('h');
    }
    if ((e.tags ?? []).includes('plural-only') || senses.every((s) => (s.tags ?? []).includes('plural-only'))) row.flags.add('pl');
    for (const s of senses.slice(0, 4)) {
      const g = s.glosses![0].replace(/[\t\n;|]/g, ',').trim();
      if (g && row.glosses.length < 4 && !row.glosses.includes(g)) row.glosses.push(g);
    }
    if (pos === 'v') {
      for (const f of e.forms ?? []) {
        const tags = f.tags ?? [];
        if (!f.form || /^[-–]$/.test(f.form) || tags.includes('table-tags') || tags.includes('inflection-template')) continue;
        // Irish: the verbal noun and verbal adjective are shown on the card, not just indexed.
        const isVn = tags.some((t) => /verbal.?noun/i.test(t));
        const isVa = tags.some((t) => /verbal.?adjective|past.?participle|participle/i.test(t));
        for (const piece of f.form.split(/\s*[,/]\s*/)) {
          if (!piece || /\s/.test(piece) || piece === e.word || /[ɑɔəɛɲʃʒŋʁɥɡː]/.test(piece)) continue; // IPA transcriptions sit among the forms
          if (isVn) row.verbalNouns.add(piece);
          else if (isVa) row.verbalAdjs.add(piece);
          else row.forms.add(piece);
        }
      }
    }
    rows.set(key, row);
  }
}

const dir = lexiconDir();
mkdirSync(dir, { recursive: true });
const out = [
  `# Built ${new Date().toISOString().slice(0, 10)} from Wiktionary via Wiktextract/kaikki.org — CC BY-SA 4.0. Do not edit; rerun scripts/build-lexicon.ts.`,
  ...[...rows.values()]
    .sort((a, b) => a.lemma.localeCompare(b.lemma))
    .map((r) =>
      [
        r.lemma,
        r.pos,
        [...r.genders].sort().join('').replace('fm', 'mf'),
        [...r.flags].join(','),
        r.glosses.join(' ; '),
        [...r.forms].join('|'),
        [...r.verbalNouns].join('|'),
        [...r.verbalAdjs].join('|'),
      ].join('\t'),
    ),
];
const target = path.join(dir, `${lang}.tsv`);
writeFileSync(target, `${out.join('\n')}\n`);
console.log(`${rows.size} entries → ${target}`);
