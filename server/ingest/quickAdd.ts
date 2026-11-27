import type { CandidateInput } from '../store.ts';

/**
 * Quick add: text pasted from a web page becomes terms, without Claude when the
 * paste is already shaped like a list.
 *
 * Handles "term – meaning" lines separated by a tab, a dash, `=`, `:` or `->`,
 * after stripping bullets and numbering. If *every* non-empty line splits, it
 * is a list and no model is needed. Anything else (a paragraph, a dictionary
 * entry, a lone word) returns null so the caller can ask Claude.
 */

const SEPARATORS = [/\t+/, /\s+[–—-]\s+/, /\s*->\s*|\s*→\s*/, /\s+=\s+|=/, /:\s+/];

function stripMarker(line: string): string {
  return line
    .replace(/^\s*(?:[-*•▪◦·]|\d{1,3}[.)])\s+/, '')
    .replace(/\[\d+\]/g, '')
    .trim();
}

export function parseListLines(text: string): CandidateInput[] | null {
  const lines = text
    .split(/\r?\n/)
    .map(stripMarker)
    .filter(Boolean);
  if (lines.length === 0) return null;

  const out: CandidateInput[] = [];
  for (const line of lines) {
    let pair: [string, string] | null = null;
    for (const sep of SEPARATORS) {
      const parts = line.split(sep);
      if (parts.length >= 2 && parts[0]!.trim() && parts.slice(1).join(' ').trim()) {
        pair = [parts[0]!.trim(), parts.slice(1).join(sep === SEPARATORS[0] ? ' / ' : ' ').trim()];
        break;
      }
    }
    // One stray line that isn't a pair means this is prose, not a list.
    if (!pair || pair[0].length > 200 || pair[1].length > 500) return null;
    out.push({ term: pair[0], gloss: pair[1] });
  }
  return dedupe(out);
}

function dedupe(items: CandidateInput[]): CandidateInput[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    const key = item.term.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function swapPairs(items: CandidateInput[]): CandidateInput[] {
  return items.map((item) => ({ ...item, term: item.gloss, gloss: item.term }));
}
