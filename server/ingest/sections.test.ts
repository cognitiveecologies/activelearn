import { describe, expect, it } from 'vitest';

import { docxXmlToText, htmlToText } from './document.ts';
import { chunkSections, headingLevel, isMatter, prepareText, reflow, splitSections, stripPageFurniture } from './sections.ts';

// Real pages differ in wording; a fixture whose every page says the same
// thing would (rightly) look like one long running head.
const TOPICS = ['Myelin', 'The axon hillock', 'Dendrites', 'Glial cells', 'Saltatory conduction', 'Calcium', 'Vesicles',
  'Receptors', 'Reuptake', 'Plasticity', 'Long-term potentiation', 'Inhibition', 'Excitation', 'Summation'];

const para = (n: number, word = 'synapse') => Array.from({ length: n }, (_, i) => `${word} sentence ${i}.`).join(' ');

describe('headings', () => {
  it('recognises Markdown, chapter lines, numbered sections and all-caps titles', () => {
    expect(headingLevel('# The Neuron')).toBe(1);
    expect(headingLevel('### Ion channels')).toBe(3);
    expect(headingLevel('Chapter 3: Synapses')).toBe(1);
    expect(headingLevel('PART TWO')).toBe(1);
    expect(headingLevel('2.3 Ion Channels')).toBe(2);
    expect(headingLevel('THE ACTION POTENTIAL')).toBe(1);
  });

  it('does not mistake sentences or list items for headings', () => {
    expect(headingLevel('The neuron fires when the threshold is reached.')).toBeNull();
    expect(headingLevel('3. Mix the reagents, then wait;')).toBeNull();
    expect(headingLevel('a')).toBeNull();
  });

  it('splits at standalone heading lines and keeps the untitled preamble', () => {
    const sections = splitSections(`Preface text here.\n\n# One\n\nBody one.\n\n## One point one\n\nBody two.`);
    expect(sections.map((s) => [s.heading, s.level])).toEqual([
      [null, 0],
      ['One', 1],
      ['One point one', 2],
    ]);
  });
});

describe('cleanup', () => {
  it('rejoins hyphenated words and broken lines but keeps paragraphs and list items', () => {
    expect(reflow('the neuro-\ntransmitter is\nreleased\n\nNext para.')).toBe('the neurotransmitter is released\n\nNext para.');
    expect(reflow('Steps:\n- first\n- second')).toBe('Steps:\n- first\n- second');
  });

  it('strips running heads, footers and page numbers that repeat across pages', () => {
    const pages = TOPICS.map((topic, i) => `NEUROSCIENCE ESSENTIALS\n${topic} is discussed on this page.\n${i + 1}`);
    const cleaned = stripPageFurniture(pages);
    expect(cleaned[3]).toBe(`${TOPICS[3]} is discussed on this page.`);
  });

  it('strips a running head glued to the first line, and turns chapter heads into headings', () => {
    const pages: string[] = [];
    for (let i = 0; i < 24; i++) {
      const chapter = i < 12 ? 'THE LIFE OF CELLS' : 'THE MOVEMENT OF TIDES';
      const head = i % 2 === 0 ? `${i} A FIELD GUIDE TO EVERYTHING` : `${chapter} ${i}`;
      pages.push(`${head} ${TOPICS[i % TOPICS.length]} matters here.`);
    }
    const cleaned = stripPageFurniture(pages, { insertHeadings: true });
    expect(cleaned[2]).toBe(`${TOPICS[2]} matters here.`);
    expect(cleaned.join('\n')).not.toMatch(/FIELD GUIDE TO EVERYTHING/);
    expect(cleaned.filter((p) => p.startsWith('# ')).map((p) => p.split('\n')[0])).toEqual([
      '# The Life Of Cells',
      '# The Movement Of Tides',
    ]);
  });

  it('treats contents, index and bibliography as matter, but never a glossary', () => {
    expect(isMatter({ heading: 'Contents', level: 1, text: '' })).toBe(true);
    expect(isMatter({ heading: 'Bibliography', level: 1, text: '' })).toBe(true);
    expect(isMatter({ heading: 'Glossary', level: 1, text: 'Axon: the long fibre.' })).toBe(false);
    const index = Array.from({ length: 20 }, (_, i) => `Term ${i}, ${i * 3 + 10}, ${i * 3 + 40}–42`).join('\n');
    expect(isMatter({ heading: null, level: 0, text: index })).toBe(true);
  });
});

describe('chunking', () => {
  it('keeps chapters apart once a chunk has substance, and packs small sections', () => {
    const chunks = chunkSections(
      [
        { heading: 'One', level: 1, text: para(400) },
        { heading: 'One a', level: 2, text: para(50) },
        { heading: 'Two', level: 1, text: para(400) },
      ],
      30_000,
      6_000,
    );
    expect(chunks.map((c) => c.heading)).toEqual(['One', 'Two']);
    expect(chunks[0].text).toContain('## One a');
  });

  it('splits an over-long chapter into balanced parts that keep its title', () => {
    const chunks = chunkSections([{ heading: 'Long', level: 1, text: Array.from({ length: 30 }, () => para(80)).join('\n\n') }], 30_000);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((c) => c.text.length <= 30_000)).toBe(true);
    expect(chunks[0].heading).toBe(`Long (part 1 of ${chunks.length})`);
    const sizes = chunks.map((c) => c.text.length);
    expect(Math.min(...sizes) / Math.max(...sizes)).toBeGreaterThan(0.6);
  });

  it('drops matter and reports what it dropped', () => {
    const { chunks, dropped } = prepareText(`# Contents\n\nOne ..... 1\n\n# One\n\n${para(20)}\n\n# Index\n\nAxon, 4`);
    expect(dropped).toEqual(['Contents', 'Index']);
    expect(chunks).toHaveLength(1);
    expect(chunks[0].heading).toBe('One');
  });
});

describe('format readers', () => {
  it('reads Word heading styles from document.xml', () => {
    const xml =
      '<w:body><w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Synapses</w:t></w:r></w:p>' +
      '<w:p><w:r><w:t xml:space="preserve">Chemical </w:t></w:r><w:r><w:t>synapses &amp; gaps.</w:t></w:r></w:p></w:body>';
    expect(docxXmlToText(xml)).toBe('# Synapses\n\nChemical synapses & gaps.');
  });

  it('turns EPUB XHTML into text with Markdown headings', () => {
    const text = htmlToText('<html><head><title>x</title></head><body><h2>Ion <em>channels</em></h2><p>Gate&nbsp;open.</p><ul><li>Na</li></ul></body></html>');
    expect(text).toContain('## Ion channels');
    expect(text).toContain('Gate open.');
    expect(text).toContain('- Na');
  });
});
