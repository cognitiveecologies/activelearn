import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { extname, join, posix } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

import type { ParseSourceKind } from '../../shared/types.ts';
import { MAX_DOC_CHARS, prepareText, stripPageFurniture, type Chunk } from './sections.ts';

/**
 * Getting the text out of a file. One new dependency (pdfjs-dist, for PDF);
 * everything else uses what macOS already has — `unzip` for DOCX and EPUB
 * (both are zip archives of XML), `textutil` for .doc and .rtf.
 *
 * Every extractor produces plain text with headings marked as Markdown `#`
 * lines, then shares one path through sections.ts. A format that knows its
 * own structure (a PDF outline, DOCX heading styles, EPUB <h1>s) says so
 * exactly; plain text and heading-less PDFs fall back to guessing from the
 * shape of the lines.
 */

const run = promisify(execFile);

export class DocumentError extends Error {}

export interface PreparedDocument {
  kind: ParseSourceKind;
  chunks: Chunk[];
  /** Headings of front/back matter left out (contents, index, bibliography…). */
  dropped: string[];
  chapters: string[];
}

export function kindForName(fileName: string): ParseSourceKind | null {
  const ext = extname(fileName).toLowerCase();
  if (ext === '.pdf') return 'pdf';
  if (ext === '.docx' || ext === '.doc' || ext === '.rtf' || ext === '.odt') return 'docx';
  if (ext === '.epub') return 'epub';
  if (ext === '.md' || ext === '.markdown') return 'md';
  if (ext === '.txt' || ext === '.text' || ext === '') return 'txt';
  return null;
}

export function prepare(text: string, kind: ParseSourceKind): PreparedDocument {
  const trimmed = text.trim();
  if (!trimmed) throw new DocumentError('There is no text in that.');
  if (trimmed.length > MAX_DOC_CHARS) {
    throw new DocumentError(
      `That is ${trimmed.length.toLocaleString()} characters; the limit is ${MAX_DOC_CHARS.toLocaleString()} (about 1,000 pages). Split it in two.`,
    );
  }
  const { chunks, sections, dropped } = prepareText(trimmed);
  if (chunks.length === 0) throw new DocumentError('Nothing readable was left after removing contents and index pages.');
  return {
    kind,
    chunks,
    dropped,
    chapters: sections.filter((s) => s.level === 1 && s.heading).map((s) => s.heading as string),
  };
}

export async function extractDocument(buffer: Buffer, fileName: string): Promise<PreparedDocument> {
  const kind = kindForName(fileName);
  if (!kind) throw new DocumentError(`Can't read ${extname(fileName) || 'that'} files. Use PDF, Word, EPUB, text or Markdown.`);

  const ext = extname(fileName).toLowerCase();
  let text: string;
  if (kind === 'pdf') text = await pdfText(buffer);
  else if (kind === 'epub') text = await withTempFile(buffer, '.epub', epubText);
  else if (ext === '.docx') text = await withTempFile(buffer, '.docx', docxText);
  else if (kind === 'docx') text = await withTempFile(buffer, ext, textutilText);
  else text = buffer.toString('utf8');

  return prepare(text, kind);
}

async function withTempFile<T>(buffer: Buffer, ext: string, fn: (path: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'activelearn-doc-'));
  const path = join(dir, `source${ext}`);
  try {
    await writeFile(path, buffer);
    return await fn(path);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const MAX_BUFFER = 256 * 1024 * 1024;

async function unzipEntry(archive: string, entry: string): Promise<string> {
  try {
    const { stdout } = await run('/usr/bin/unzip', ['-p', archive, entry], { maxBuffer: MAX_BUFFER, encoding: 'utf8' });
    return stdout;
  } catch {
    throw new DocumentError(`That file looks damaged: couldn't read ${entry} inside it.`);
  }
}

/* ------------------------------------------------------------------ *
 * HTML/XML → text
 * ------------------------------------------------------------------ */

const ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '—', ndash: '–', hellip: '…',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', shy: '',
};

export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, code: string) => {
    if (code[0] === '#') {
      const n = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) ? String.fromCodePoint(n) : whole;
    }
    return ENTITIES[code.toLowerCase()] ?? whole;
  });
}

/** XHTML (an EPUB chapter) → text, with <h1–h3> as Markdown headings. */
export function htmlToText(html: string): string {
  return decodeEntities(
    html
      .replace(/<(script|style|head)[^]*?<\/\1>/gi, '')
      .replace(/<h([1-6])[^>]*>([^]*?)<\/h\1>/gi, (_, level: string, inner: string) => {
        const title = inner.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
        return title ? `\n\n${'#'.repeat(Math.min(3, Number(level)))} ${title}\n\n` : '';
      })
      .replace(/<(?:br)\s*\/?>/gi, '\n')
      .replace(/<\/(?:p|div|li|blockquote|tr|section|dd|dt|figcaption)>/gi, '\n\n')
      .replace(/<li[^>]*>/gi, '- ')
      .replace(/<[^>]+>/g, ''),
  )
    .replace(/[ \t]+/g, ' ')
    .replace(/\n /g, '\n')
    .replace(/\n{3,}/g, '\n\n');
}

/* ------------------------------------------------------------------ *
 * EPUB
 * ------------------------------------------------------------------ */

async function epubText(path: string): Promise<string> {
  const container = await unzipEntry(path, 'META-INF/container.xml');
  const opfPath = container.match(/full-path="([^"]+)"/)?.[1];
  if (!opfPath) throw new DocumentError("That EPUB has no table of contents file, so I can't tell its reading order.");
  const opf = await unzipEntry(path, opfPath);
  const base = posix.dirname(opfPath);

  const manifest = new Map<string, string>();
  for (const match of opf.matchAll(/<item\b[^>]*>/g)) {
    const tag = match[0];
    const id = tag.match(/\bid="([^"]+)"/)?.[1];
    const href = tag.match(/\bhref="([^"]+)"/)?.[1];
    const type = tag.match(/\bmedia-type="([^"]+)"/)?.[1] ?? '';
    if (id && href && /html|xml/.test(type)) manifest.set(id, href);
  }
  const spine = [...opf.matchAll(/<itemref\b[^>]*idref="([^"]+)"[^>]*>/g)].map((m) => m[1]);
  const resolve = (href: string) => posix.normalize(posix.join(base === '.' ? '' : base, decodeURIComponent(href.split('#')[0])));

  const toc = await epubToc(path, opf, manifest, resolve);
  const files: string[] = [];
  const parts: string[] = [];
  for (const id of spine) {
    const href = manifest.get(id);
    if (!href) continue;
    const entry = resolve(href);
    files.push(entry);
    parts.push(htmlToText(await unzipEntry(path, entry)).trim());
  }

  // A converted book is often one file per printed page, running heads and
  // all; a real one is a file per chapter. The same cleanup suits both.
  const cleaned = stripPageFurniture(parts, { insertHeadings: toc.size < 2 });
  return cleaned
    .map((text, i) => {
      const titles = toc.get(files[i]);
      return titles ? `${titles.map((t) => `# ${t}`).join('\n\n')}\n\n${text}` : text;
    })
    .join('\n\n');
}

/** File → chapter titles, from the EPUB 3 nav document or the EPUB 2 NCX. */
async function epubToc(
  path: string,
  opf: string,
  manifest: Map<string, string>,
  resolve: (href: string) => string,
): Promise<Map<string, string[]>> {
  const toc = new Map<string, string[]>();
  const add = (href: string, title: string) => {
    const clean = decodeEntities(title.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
    if (!clean) return;
    const file = resolve(href);
    toc.set(file, [...(toc.get(file) ?? []), clean]);
  };

  const navHref = opf.match(/<item\b[^>]*properties="[^"]*\bnav\b[^"]*"[^>]*>/)?.[0].match(/\bhref="([^"]+)"/)?.[1];
  if (navHref) {
    try {
      const nav = await unzipEntry(path, resolve(navHref));
      const tocNav = nav.match(/<nav\b[^>]*epub:type="toc"[^>]*>([^]*?)<\/nav>/)?.[1] ?? '';
      const navBase = posix.dirname(navHref);
      for (const m of tocNav.matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>([^]*?)<\/a>/g)) {
        add(navBase === '.' ? m[1] : posix.join(navBase, m[1]), m[2]);
      }
    } catch {
      // Fall through to the NCX.
    }
  }
  if (toc.size === 0) {
    const ncxId = opf.match(/<spine\b[^>]*toc="([^"]+)"/)?.[1];
    const ncxHref = ncxId ? (opf.match(new RegExp(`<item\\b[^>]*id="${ncxId}"[^>]*>`))?.[0].match(/\bhref="([^"]+)"/)?.[1]) : null;
    if (ncxHref) {
      try {
        const ncx = await unzipEntry(path, resolve(ncxHref));
        const ncxBase = posix.dirname(ncxHref);
        for (const m of ncx.matchAll(/<navLabel>\s*<text>([^]*?)<\/text>\s*<\/navLabel>\s*<content\b[^>]*src="([^"]+)"/g)) {
          add(ncxBase === '.' ? m[2] : posix.join(ncxBase, m[2]), m[1]);
        }
      } catch {
        // No usable table of contents: the running heads will have to do.
      }
    }
  }
  void manifest;
  return toc;
}

/* ------------------------------------------------------------------ *
 * DOCX — Word's own heading styles, read from the XML
 * ------------------------------------------------------------------ */

export function docxXmlToText(xml: string): string {
  const paragraphs: string[] = [];
  for (const match of xml.matchAll(/<w:p\b[^>]*>([^]*?)<\/w:p>/g)) {
    const body = match[1];
    const style = body.match(/<w:pStyle w:val="([^"]+)"/)?.[1] ?? '';
    const text = decodeEntities(
      [...body.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>|<w:tab\/>|<w:br\/>/g)]
        .map((m) => (m[0].startsWith('<w:tab') ? '\t' : m[0].startsWith('<w:br') ? '\n' : m[1]))
        .join(''),
    ).trim();
    if (!text) continue;
    const heading = style.match(/^(?:Heading|heading)\s?(\d)$/)?.[1] ?? (/^Title$/i.test(style) ? '1' : null);
    paragraphs.push(heading ? `${'#'.repeat(Math.min(3, Number(heading)))} ${text}` : text);
  }
  return paragraphs.join('\n\n');
}

async function docxText(path: string): Promise<string> {
  return docxXmlToText(await unzipEntry(path, 'word/document.xml'));
}

async function textutilText(path: string): Promise<string> {
  try {
    const { stdout } = await run('/usr/bin/textutil', ['-convert', 'txt', '-stdout', path], {
      maxBuffer: MAX_BUFFER,
      encoding: 'utf8',
    });
    // textutil writes one paragraph per line; the section splitter wants blank lines.
    return stdout.replace(/\n/g, '\n\n');
  } catch {
    throw new DocumentError("macOS couldn't convert that document. Save it as .docx or PDF and try again.");
  }
}

/* ------------------------------------------------------------------ *
 * PDF
 * ------------------------------------------------------------------ */

interface PdfLine {
  y: number;
  size: number;
  text: string;
}

/** Below this many characters a page on average, the PDF is pictures of pages. */
const MIN_CHARS_PER_PAGE = 200;

async function pdfText(buffer: Buffer): Promise<string> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const require = createRequire(import.meta.url);
  pdfjs.GlobalWorkerOptions.workerSrc = pathToFileURL(require.resolve('pdfjs-dist/legacy/build/pdf.worker.mjs')).href;

  let doc: Awaited<ReturnType<typeof pdfjs.getDocument>['promise']>;
  try {
    doc = await pdfjs.getDocument({
      data: new Uint8Array(buffer),
      disableFontFace: true,
      useSystemFonts: false,
      verbosity: 0,
    }).promise;
  } catch (err) {
    throw new DocumentError(`That PDF couldn't be opened (${(err as Error).message}).`);
  }

  const pages: PdfLine[][] = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    const content = await page.getTextContent();
    const lines: PdfLine[] = [];
    for (const raw of content.items) {
      if (!('str' in raw)) continue;
      const y = Math.round(raw.transform[5]);
      const size = Math.round(Math.hypot(raw.transform[2], raw.transform[3]) * 10) / 10 || raw.height;
      const last = lines[lines.length - 1];
      if (last && Math.abs(last.y - y) <= Math.max(2, size * 0.3)) {
        last.text += (last.text.endsWith(' ') || raw.str.startsWith(' ') ? '' : raw.str ? ' ' : '') + raw.str;
        last.size = Math.max(last.size, raw.str.trim() ? size : 0);
      } else if (raw.str.trim()) {
        lines.push({ y, size, text: raw.str });
      }
    }
    pages.push(lines.map((l) => ({ ...l, text: l.text.replace(/\s+/g, ' ').trim() })).filter((l) => l.text));
    page.cleanup();
  }

  const totalChars = pages.reduce((n, p) => n + p.reduce((m, l) => m + l.text.length, 0), 0);
  if (doc.numPages > 0 && totalChars / doc.numPages < MIN_CHARS_PER_PAGE) {
    throw new DocumentError(
      'This PDF is pictures of pages, not text, so there is nothing to read. Run it through OCR (Preview → Export as PDF on a recent macOS, or Adobe Acrobat) first.',
    );
  }

  const outline = await outlineStarts(doc);
  const bodySize = modeSize(pages);
  const texts = pages.map((lines) => pageText(lines, bodySize, outline.size === 0));
  const cleaned = stripPageFurniture(texts, { insertHeadings: outline.size === 0 });
  // An outline is the author's own table of contents: its entries become the
  // headings, placed at the top of the page each one starts on.
  return cleaned
    .map((text, index) => {
      const titles = outline.get(index);
      return titles ? `${titles.map((t) => `# ${t}`).join('\n\n')}\n\n${text}` : text;
    })
    .join('\n\n');
}

/** The most common font size, weighted by characters: the body text. */
function modeSize(pages: PdfLine[][]): number {
  const weight = new Map<number, number>();
  for (const page of pages) for (const l of page) weight.set(l.size, (weight.get(l.size) ?? 0) + l.text.length);
  let best = 0;
  let bestWeight = -1;
  for (const [size, w] of weight) if (w > bestWeight) [best, bestWeight] = [size, w];
  return best;
}

/**
 * One page's lines → text with paragraph breaks where the vertical gap is
 * unusually large. Without an outline, a short line set well above body size
 * becomes a heading.
 */
function pageText(lines: PdfLine[], bodySize: number, guessHeadings: boolean): string {
  const gaps = lines.slice(1).map((l, i) => Math.abs(lines[i].y - l.y)).filter((g) => g > 0).sort((a, b) => a - b);
  const typicalGap = gaps.length ? gaps[Math.floor(gaps.length / 2)] : bodySize * 1.2;
  let out = '';
  lines.forEach((line, i) => {
    const isHeading =
      guessHeadings && bodySize > 0 && line.size >= bodySize * 1.3 && line.text.length <= 100 && !/[.,;]$/.test(line.text);
    if (isHeading) {
      out += `\n\n# ${line.text}\n\n`;
      return;
    }
    const gap = i > 0 ? Math.abs(lines[i - 1].y - line.y) : 0;
    out += i === 0 ? line.text : gap > typicalGap * 1.5 ? `\n\n${line.text}` : `\n${line.text}`;
  });
  return out.replace(/\n{3,}/g, '\n\n').trim();
}

/** Page index → outline titles starting there, flattened to two levels. */
async function outlineStarts(doc: {
  getOutline(): Promise<unknown[] | null>;
  getDestination(id: string): Promise<unknown[] | null>;
  getPageIndex(ref: unknown): Promise<number>;
}): Promise<Map<number, string[]>> {
  const starts = new Map<number, string[]>();
  type Entry = { title: string; dest: unknown; items?: unknown[] };
  let outline: Entry[] | null;
  try {
    outline = (await doc.getOutline()) as Entry[] | null;
  } catch {
    return starts;
  }
  if (!outline || outline.length === 0) return starts;

  const entries: { title: string; dest: unknown }[] = [];
  for (const top of outline) {
    entries.push(top);
    // "Part I" with chapters inside: the chapters are the useful boundaries.
    for (const child of (top.items ?? []) as { title: string; dest: unknown }[]) entries.push(child);
  }
  for (const entry of entries) {
    try {
      const dest = typeof entry.dest === 'string' ? await doc.getDestination(entry.dest) : (entry.dest as unknown[] | null);
      if (!dest || !dest[0]) continue;
      const index = typeof dest[0] === 'number' ? dest[0] : await doc.getPageIndex(dest[0]);
      const title = entry.title.replace(/\s+/g, ' ').trim();
      if (!title) continue;
      starts.set(index, [...(starts.get(index) ?? []), title]);
    } catch {
      // An outline entry pointing nowhere is skipped, not fatal.
    }
  }
  return starts;
}
