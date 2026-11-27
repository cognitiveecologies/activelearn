import type { CandidateInput } from '../store.ts';

/**
 * A small, forgiving CSV reader.
 *
 * Deliberately hand-rolled rather than a dependency: the files this has to eat
 * are vocabulary exports, and the only hard parts are quoted fields containing
 * commas and the BOM that a spreadsheet export leaves on the first cell.
 */

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;

  const input = text.replace(/^﻿/, '').replace(/\r\n?/g, '\n');

  for (let i = 0; i < input.length; i++) {
    const char = input[i];

    if (quoted) {
      if (char === '"') {
        // A doubled quote inside a quoted field is a literal quote.
        if (input[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          quoted = false;
        }
      } else {
        field += char;
      }
      continue;
    }

    if (char === '"') {
      quoted = true;
    } else if (char === ',' || char === '\t') {
      row.push(field);
      field = '';
    } else if (char === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += char;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  return rows.filter((r) => r.some((cell) => cell.trim().length > 0));
}

export interface ColumnMapping {
  term: number;
  gloss: number;
  /** Further meanings (LingQ's meaning2, meaning3), joined into the prompt. */
  extraGlosses?: number[];
  note?: number;
  aliases?: number;
}

/**
 * Picks columns from a header row. Exact names win over substrings, and a
 * language-code column never counts as a meaning: LingQ exports
 * `meaninglanguage1` (always "en") right beside `meaning1`, and a plain
 * "contains meaning" match picks the wrong one and turns every prompt into "en".
 */
export function guessMapping(rows: string[][], hasHeader: boolean): ColumnMapping {
  if (hasHeader && rows.length > 0) {
    const header = rows[0].map((h) => h.trim().toLowerCase());
    const isLang = (h: string) => /lang/.test(h);
    const exact = (...names: string[]) => header.findIndex((h) => names.includes(h));
    const contains = (...names: string[]) =>
      header.findIndex((h) => !isLang(h) && names.some((n) => h.includes(n)));

    const term = exact('term', 'word', 'front', 'target', 'foreign');
    const glossIndex = (() => {
      const e = exact('meaning1', 'meaning', 'gloss', 'translation', 'definition', 'back', 'english');
      return e >= 0 ? e : contains('meaning', 'gloss', 'translation', 'definition', 'back', 'english', 'hint');
    })();
    const extraGlosses = header
      .map((h, i) => (/^meaning[2-9]$/.test(h) ? i : -1))
      .filter((i) => i >= 0);
    const noteIndex = (() => {
      const e = exact('phrase', 'note', 'notes', 'example', 'sentence', 'context', 'mnemonic');
      return e >= 0 ? e : contains('note', 'example', 'sentence', 'context', 'mnemonic', 'phrase');
    })();
    const aliasIndex = contains('alias', 'alternative', 'also', 'synonym');

    const termIndex = term >= 0 ? term : contains('term', 'word', 'front', 'target', 'foreign');
    if (termIndex >= 0 && glossIndex >= 0) {
      return {
        term: termIndex,
        gloss: glossIndex,
        extraGlosses: extraGlosses.length > 0 ? extraGlosses : undefined,
        note: noteIndex >= 0 ? noteIndex : undefined,
        aliases: aliasIndex >= 0 ? aliasIndex : undefined,
      };
    }
  }
  return { term: 0, gloss: 1 };
}

const MAX_GLOSS = 90;

/**
 * Turns a raw meaning cell into something a person can be asked.
 *
 * LingQ lets you paste a whole mnemonic into the meaning field ("as if - como
 * si sets up an imagined comparison.\n\nPicture looking through a window…").
 * As a prompt that is unreadable, but as a note shown after answering it is
 * exactly right — so the short gloss goes up front and the rest is kept.
 */
export function cleanMeaning(raw: string): { gloss: string; explanation: string | null } {
  const text = raw.replace(/\r/g, '').trim();
  if (!text) return { gloss: '', explanation: null };

  const firstLine = text.split('\n')[0].trim();
  // "most - Literally the part that is biggest" → "most"
  let head = firstLine.split(/\s+-\s+/)[0];
  // Pronunciation guides ("/es.tu.ˈðjan.te/") are noise in a prompt.
  head = head.replace(/\s*\/[^/\s][^/]*\/\s*/g, ' ').replace(/\s+/g, ' ').trim();
  // "most -" (the dash that introduces an explanation on the next line) and a
  // trailing full stop are both punctuation, not part of the meaning.
  head = head.replace(/[\s.\-–—]+$/, '');

  if (head.length > MAX_GLOSS) {
    const sentence = head.split(/(?<=[.;])\s/)[0];
    head = sentence.length <= MAX_GLOSS ? sentence.replace(/[.\s]+$/, '') : head.slice(0, MAX_GLOSS).replace(/\s+\S*$/, '') + '…';
  }

  let rest = text.startsWith(head) ? text.slice(head.length) : text;
  rest = rest.replace(/^[\s.\-–—:]+/, '').replace(/\s+/g, ' ').trim();
  // A trailing "..." or a lone full stop is not an explanation.
  const explanation = /[\p{L}\p{N}]{3,}/u.test(rest) ? rest.slice(0, 500) : null;
  return { gloss: head, explanation };
}

const tidy = (s: string) => s.replace(/^…+|…+$/g, '').trim();

export function rowsToCandidates(
  rows: string[][],
  mapping: ColumnMapping,
  hasHeader: boolean,
): CandidateInput[] {
  const body = hasHeader ? rows.slice(1) : rows;
  const candidates: CandidateInput[] = [];

  for (const row of body) {
    const term = (row[mapping.term] ?? '').trim();
    if (!term) continue;

    const meanings: string[] = [];
    const explanations: string[] = [];
    for (const index of [mapping.gloss, ...(mapping.extraGlosses ?? [])]) {
      const { gloss, explanation } = cleanMeaning(row[index] ?? '');
      if (gloss && !meanings.some((m) => m.toLowerCase() === gloss.toLowerCase())) meanings.push(gloss);
      if (explanation) explanations.push(explanation);
    }
    if (meanings.length === 0) continue;

    const phrase = mapping.note !== undefined ? tidy(row[mapping.note] ?? '') : '';
    const note = [phrase, ...explanations].filter(Boolean).join(' — ');

    const rawAliases = mapping.aliases !== undefined ? (row[mapping.aliases] ?? '').trim() : '';
    candidates.push({
      term,
      gloss: meanings.join('; '),
      note: note || null,
      // Semicolons rather than commas, because a CSV cell full of commas is
      // exactly the thing quoting exists to survive and splitting on them again
      // would undo it.
      aliases: rawAliases ? rawAliases.split(';').map((a) => a.trim()).filter(Boolean) : [],
    });
  }

  return candidates;
}

/**
 * Folds rows that share a meaning into one item that accepts any of them.
 *
 * Asked for "river", both `abhainn` and `habhann` are right; two separate items
 * would each mark the other one wrong. Only an identical meaning merges — near
 * matches stay separate, because merging on similarity would quietly hide
 * distinctions the learner may care about.
 */
export function mergeSameMeaning(candidates: CandidateInput[]): { candidates: CandidateInput[]; merged: number } {
  const byGloss = new Map<string, CandidateInput>();
  let merged = 0;

  for (const candidate of candidates) {
    const key = candidate.gloss.trim().toLowerCase();
    const existing = byGloss.get(key);
    if (!existing) {
      byGloss.set(key, { ...candidate, aliases: [...(candidate.aliases ?? [])] });
      continue;
    }
    merged += 1;
    const have = new Set([existing.term, ...(existing.aliases ?? [])].map((t) => t.toLowerCase()));
    for (const form of [candidate.term, ...(candidate.aliases ?? [])]) {
      if (!have.has(form.toLowerCase())) {
        existing.aliases!.push(form);
        have.add(form.toLowerCase());
      }
    }
  }

  return { candidates: [...byGloss.values()], merged };
}
