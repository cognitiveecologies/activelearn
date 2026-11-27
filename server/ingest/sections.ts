/**
 * Turning a document's text into chapters, then into chunks a single Claude
 * call can read whole. Pure — no files, no network — so every rule here is
 * pinned by sections.test.ts.
 *
 * The extractors in document.ts hand over either page texts (PDF), or text
 * with headings already marked as Markdown `#` lines (DOCX, EPUB, a PDF with
 * an outline). Everything after that is the same path.
 */

export interface Section {
  heading: string | null;
  /** 1 = chapter/part, 2 = section, 3 = subsection. 0 for the untitled preamble. */
  level: number;
  text: string;
}

export interface Chunk {
  heading: string | null;
  text: string;
}

/** About 7,500 tokens of source: enough context for one call to see a whole argument. */
export const CHUNK_TARGET = 30_000;
/** A chapter shorter than this is merged with its neighbour rather than read alone. */
export const CHUNK_MIN = 6_000;
/** About 1,000 pages. Beyond this, split the book. */
export const MAX_DOC_CHARS = 2_500_000;

/* ------------------------------------------------------------------ *
 * Page cleanup (PDF)
 * ------------------------------------------------------------------ */

const PAGE_NUMBER = /^(?:page\s+)?(?:\d{1,4}|[ivxlcdm]{1,7})(?:\s+of\s+\d{1,4})?$/i;

/** Running heads compare equal across pages once their numbers are masked. */
const shape = (line: string): string => line.trim().toLowerCase().replace(/\d+/g, '#').replace(/\s+/g, ' ');

const hasPageNumber = (words: string[]): boolean => /^\d{1,4}$/.test(words[0]) || /^\d{1,4}$/.test(words[words.length - 1]);
const letterWords = (words: string[]): number => words.filter((w) => /[A-Za-zÀ-ÿ]{2,}/.test(w)).length;

/**
 * Strips running heads and footers and bare page numbers from page texts —
 * and, when asked, turns chapter running heads into chapter headings.
 *
 * Two shapes of running head:
 * - a whole line at the top or bottom of a page (a PDF's lines survive);
 * - a phrase glued to the start of the page's first line, with the page
 *   number at one end ("6 A FIELD GUIDE TO EVERYTHING came ashore…") — what
 *   an OCR'd EPUB with one paragraph per page looks like.
 *
 * Masking numbers, a head is anything recurring on more than 30% of pages
 * (the book's title) or, if it carries a page number and two real words, on
 * four or more (a chapter's title, repeated only through that chapter). With
 * `insertHeadings`, each chapter-level head becomes a `#` heading where it
 * first appears — a book with no table of contents still gets chapters.
 */
export function stripPageFurniture(pages: string[], options: { insertHeadings?: boolean } = {}): string[] {
  const lines = pages.map((p) => p.split('\n'));
  const counts = new Map<string, number>();
  const firstText = new Map<string, { page: number; text: string }>();

  const edgeLines = (pageLines: string[]) => {
    const content = pageLines.filter((l) => l.trim());
    return [...new Set([...content.slice(0, 2), ...content.slice(-2)])];
  };
  const prefixes = (pageLines: string[]): { key: string; text: string; words: number }[] => {
    const first = pageLines.find((l) => l.trim());
    if (!first) return [];
    const words = first.trim().split(/\s+/);
    const out: { key: string; text: string; words: number }[] = [];
    for (let k = 3; k <= Math.min(9, words.length - 1); k++) {
      const head = words.slice(0, k);
      if (!hasPageNumber(head) || letterWords(head) < 2) continue;
      out.push({ key: `p:${shape(head.join(' '))}`, text: head.join(' '), words: k });
    }
    return out;
  };

  if (pages.length >= 6) {
    lines.forEach((pageLines, page) => {
      const keys = new Map<string, string>();
      for (const l of edgeLines(pageLines)) keys.set(`l:${shape(l)}`, l.trim());
      for (const p of prefixes(pageLines)) keys.set(p.key, p.text);
      for (const [key, text] of keys) {
        counts.set(key, (counts.get(key) ?? 0) + 1);
        if (!firstText.has(key)) firstText.set(key, { page, text });
      }
    });
  }
  const bookLevel = Math.max(3, pages.length * 0.3);
  const isHead = (key: string, text: string): 'book' | 'chapter' | null => {
    const n = counts.get(key) ?? 0;
    if (n >= bookLevel) return 'book';
    const words = text.split(/\s+/);
    return n >= 4 && hasPageNumber(words) && letterWords(words) >= 2 ? 'chapter' : null;
  };

  const lettersOf = (key: string) => key.slice(2).replace(/[^a-zà-ÿ]/g, '');
  const bookHeads = [...counts.entries()].filter(([, n]) => n >= bookLevel).map(([key]) => lettersOf(key)).filter(Boolean);

  const chapterStarts = new Map<number, string>();
  const result = lines.map((pageLines) => {
    const edges = new Set(edgeLines(pageLines));
    let kept = pageLines.filter((line) => {
      const trimmed = line.trim();
      if (!trimmed) return true;
      if (PAGE_NUMBER.test(trimmed)) return false;
      if (trimmed.startsWith('#') || !edges.has(line)) return true;
      const level = isHead(`l:${shape(line)}`, trimmed);
      if (level === 'chapter') noteChapter(`l:${shape(line)}`);
      return level === null;
    });
    // The longest glued-on head, if any, comes off the first line.
    const firstIndex = kept.findIndex((l) => l.trim());
    if (firstIndex >= 0) {
      // The most frequent wins, so "6 A FIELD GUIDE TO EVERYTHING came" (the
      // book's head plus a word that happens to recur) loses to the head itself.
      const found = prefixes(kept)
        .filter((p) => isHead(p.key, p.text) !== null)
        .sort((a, b) => (counts.get(b.key) ?? 0) - (counts.get(a.key) ?? 0) || b.words - a.words)[0];
      if (found) {
        const words = kept[firstIndex].trim().split(/\s+/);
        kept = [...kept];
        kept[firstIndex] = words.slice(found.words).join(' ');
        if (isHead(found.key, found.text) === 'chapter') noteChapter(found.key);
      }
    }
    return kept.join('\n');
  });

  function noteChapter(key: string) {
    const first = firstText.get(key);
    if (!first) return;
    // A variant of the book's own running head ("‘The Spell of…") is not a chapter.
    if (bookHeads.some((head) => lettersOf(key).includes(head))) return;
    // A chapter's own head first shows on its second page or so; its opening
    // page (no running head, big title) is the one before.
    const start = Math.max(0, first.page - 1);
    if (![...chapterStarts.values()].includes(key)) chapterStarts.set(start, key);
  }

  if (!options.insertHeadings || chapterStarts.size < 2 || chapterStarts.size > 80) return result;
  return result.map((text, page) => {
    const key = chapterStarts.get(page);
    if (!key) return text;
    const title = (firstText.get(key)?.text ?? '')
      .replace(/^\d{1,4}\s+|\s+\d{1,4}$/g, '')
      .trim()
      .toLowerCase()
      .replace(/(^|[\s‘“'"(])([a-zà-ÿ])/g, (_, space: string, letter: string) => space + letter.toUpperCase());
    return title ? `# ${title}\n\n${text}` : text;
  });
}

/**
 * Rejoins words broken across lines ("neuro-\ntransmitter"), and lines broken
 * mid-sentence, while keeping blank-line paragraph breaks and heading lines.
 */
export function reflow(text: string): string {
  const paragraphs = text.replace(/\r\n?/g, '\n').split(/\n\s*\n/);
  return paragraphs
    .map((para) => {
      const lines = para.split('\n').map((l) => l.trim()).filter(Boolean);
      const out: string[] = [];
      for (const line of lines) {
        const listItem = /^(?:[-*•–]|\d{1,2}[.)]|[a-z][.)])\s/.test(line);
        if (line.startsWith('#') || listItem || out.length === 0 || out[out.length - 1].startsWith('#')) {
          out.push(line);
          continue;
        }
        const prev = out[out.length - 1];
        if (/[A-Za-zÀ-ÿ]-$/.test(prev) && /^[a-zà-ÿ]/.test(line)) out[out.length - 1] = prev.slice(0, -1) + line;
        else out[out.length - 1] = `${prev} ${line}`;
      }
      return out.join('\n');
    })
    .filter((p) => p.trim())
    .join('\n\n');
}

/* ------------------------------------------------------------------ *
 * Headings
 * ------------------------------------------------------------------ */

const NUMBER_WORD = '(?:[0-9]+|[ivxlc]+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty)';
const CHAPTER = new RegExp(`^(?:chapter|part|book|lecture|unit|lesson|module)\\s+${NUMBER_WORD}\\b`, 'i');
const NUMBERED = /^(\d{1,2})(\.\d{1,2}){0,2}\.?\s+[A-Z][^]{1,90}$/;

/**
 * Whether a standalone line (blank lines either side) is a heading, and at
 * what level. Deliberately conservative: a false heading only splits a chunk
 * a little early, but a numbered list mistaken for headings would shred a
 * chapter, so numbered headings must not end in sentence punctuation.
 */
export function headingLevel(line: string): number | null {
  const trimmed = line.trim();
  const md = trimmed.match(/^(#{1,6})\s+(.+)$/);
  if (md) return Math.min(3, md[1].length);
  if (trimmed.length > 100 || trimmed.length < 3) return null;
  if (CHAPTER.test(trimmed)) return 1;
  if (/[.,;:]$/.test(trimmed) && !/^\d/.test(trimmed)) return null;
  const numbered = trimmed.match(NUMBERED);
  if (numbered && !/[.;:,]$/.test(trimmed) && trimmed.split(/\s+/).length <= 14) {
    return numbered[0].match(/^\d{1,2}\.\d/) ? 2 : 1;
  }
  // ALL CAPS, a few words, letters only: "THE ACTION POTENTIAL".
  const letters = trimmed.replace(/[^A-Za-zÀ-ÿ]/g, '');
  if (letters.length >= 4 && letters === letters.toUpperCase() && trimmed.split(/\s+/).length <= 10) return 1;
  return null;
}

const headingText = (line: string): string => line.trim().replace(/^#{1,6}\s+/, '').trim();

/** Splits text into sections at heading lines that stand alone as a paragraph. */
export function splitSections(text: string): Section[] {
  const paragraphs = text.replace(/\r\n?/g, '\n').split(/\n\s*\n/);
  const sections: Section[] = [];
  let current: Section = { heading: null, level: 0, text: '' };

  const flush = () => {
    if (current.heading !== null || current.text.trim()) sections.push({ ...current, text: current.text.trim() });
  };

  for (const raw of paragraphs) {
    const para = raw.trim();
    if (!para) continue;
    const lines = para.split('\n');
    // A heading line glued to the first line of its paragraph (common after
    // reflow of a Markdown file): peel it off.
    const level = headingLevel(lines[0]);
    if (level !== null && (lines.length === 1 || lines[0].trim().startsWith('#'))) {
      flush();
      current = { heading: headingText(lines[0]), level, text: lines.slice(1).join('\n') };
      continue;
    }
    current.text += (current.text ? '\n\n' : '') + para;
  }
  flush();
  return sections;
}

/* ------------------------------------------------------------------ *
 * Front and back matter
 * ------------------------------------------------------------------ */

const MATTER =
  /^(?:(?:table of )?contents|index|bibliography|references|works cited|sources|acknowledge?ments|copyright|about the authors?|also by .*|notes|endnotes|further reading|permissions|dedication|list of (?:figures|tables|illustrations)|credits|colophon)\b/i;

/** Lines like "Synaptic cleft, 112, 140–45" or "3 The Neuron ........ 47". */
const PAGE_REFERENCE_LINE = /(?:\.{3,}|\s)\s*\d{1,4}(?:[–-]\d{1,4})?(?:,\s*\d{1,4}(?:[–-]\d{1,4})?)*\s*$/;

/**
 * Whether a section is matter rather than material: contents, index,
 * bibliography, acknowledgements, copyright. Judged by its heading, or — for
 * an untitled contents page or index — by how many of its lines end in page
 * numbers. A glossary is deliberately NOT matter: it is the densest
 * vocabulary in the book.
 */
export function isMatter(section: Section): boolean {
  if (section.heading && MATTER.test(section.heading.trim())) return true;
  const lines = section.text.split('\n').map((l) => l.trim()).filter(Boolean);
  if (lines.length < 8) return false;
  const referencing = lines.filter((l) => l.length < 120 && PAGE_REFERENCE_LINE.test(l)).length;
  return referencing / lines.length > 0.5;
}

/* ------------------------------------------------------------------ *
 * Chunking
 * ------------------------------------------------------------------ */

/** Splits an over-long section at paragraph boundaries into pieces near the target. */
function splitLong(text: string, max: number): string[] {
  // Even parts, not greedy ones: 65k becomes three of ~22k, not 30k + 30k + 5k.
  const target = Math.min(max, Math.ceil((text.length / Math.ceil(text.length / max)) * 1.2));
  const paragraphs = text.split(/\n\n+/);
  const parts: string[] = [];
  let current = '';
  for (const para of paragraphs) {
    // A single paragraph longer than the target (a PDF that never broke
    // paragraphs) is cut at sentence ends instead.
    const pieces = para.length > target ? para.match(new RegExp(`[^]{1,${target}}(?:[.!?](?=\\s)|$)`, 'g')) ?? [para] : [para];
    for (const piece of pieces) {
      if (current && current.length + piece.length + 2 > target) {
        parts.push(current);
        current = '';
      }
      current += (current ? '\n\n' : '') + piece.trim();
    }
  }
  if (current.trim()) parts.push(current);
  return parts;
}

/**
 * Packs sections into chunks of about CHUNK_TARGET characters.
 *
 * A chapter (level 1) starts a fresh chunk once the current one has some
 * substance, so a chunk rarely straddles two chapters; small sections inside a
 * chapter pack together; an over-long chapter splits at paragraphs into parts
 * that keep its title. Each heading stays in the chunk text as a Markdown
 * line, so the writer still sees the structure.
 */
export function chunkSections(sections: Section[], target = CHUNK_TARGET, min = CHUNK_MIN): Chunk[] {
  const chunks: Chunk[] = [];
  let current: Chunk | null = null;
  let chapter: string | null = null;

  const push = () => {
    if (current && current.text.trim()) chunks.push({ heading: current.heading, text: current.text.trim() });
    current = null;
  };

  for (const section of sections) {
    if (section.level === 1 && section.heading) chapter = section.heading;
    const title = section.heading ? `${'#'.repeat(Math.max(1, section.level))} ${section.heading}\n\n` : '';
    const body = title + section.text;
    const label = section.level === 1 || !chapter ? section.heading : chapter;

    if (body.length > target) {
      push();
      const parts = splitLong(section.text, target - title.length);
      parts.forEach((part, i) => {
        const heading = label ? (parts.length > 1 ? `${label} (part ${i + 1} of ${parts.length})` : label) : null;
        chunks.push({ heading, text: (i === 0 ? title : '') + part });
      });
      continue;
    }

    const startsChapter = section.level === 1 && current !== null && (current as Chunk).text.length >= min;
    if (current && ((current as Chunk).text.length + body.length + 2 > target || startsChapter)) push();
    if (!current) current = { heading: label, text: '' };
    current.text += (current.text ? '\n\n' : '') + body;
  }
  push();
  return chunks;
}

/** The whole pipeline for already-extracted text. */
export function prepareText(text: string): { chunks: Chunk[]; sections: Section[]; dropped: string[] } {
  const all = splitSections(reflow(text));
  const dropped = all.filter(isMatter).map((s) => s.heading ?? '(untitled)');
  const sections = all.filter((s) => !isMatter(s));
  return { chunks: chunkSections(sections), sections, dropped };
}
