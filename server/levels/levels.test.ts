import { beforeEach, describe, expect, it } from 'vitest';

import type { PaperContent, PaperTask, SectionResult } from '../../shared/levels.ts';
import { examName } from '../../shared/levels.ts';
import { cleanTask } from '../ai/levels.ts';
import { closeDb, openDb } from '../db.ts';
import * as store from '../store.ts';
import { LANGUAGES, LEVEL_LANGS, allBlueprints, blueprintFor, nextLevel } from './blueprints.ts';
import { markSitting, standingFor } from './centre.ts';
import { examResult, markObjective, matches, placementResult, sectionResult, withoutKeys } from './mark.ts';

describe('blueprints', () => {
  it('covers every level each exam family really offers, and no others', () => {
    for (const lang of LEVEL_LANGS) {
      for (const level of ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'] as const) {
        expect(Boolean(blueprintFor(lang, level)), `${lang} ${level}`).toBe(LANGUAGES[lang].levels.includes(level));
      }
    }
    // TEG stops at C1; the Welsh suite at Uwch (B2).
    expect(blueprintFor('ga', 'C2')).toBeNull();
    expect(blueprintFor('cy', 'C1')).toBeNull();
  });

  it('adds up: papers sum to the total, ids are unique, every task can be marked', () => {
    for (const b of allBlueprints()) {
      const name = `${b.lang} ${b.level}`;
      expect(examName(b.lang, b.level)).toBe(b.exam);
      expect(b.sections.reduce((sum, s) => sum + s.marks, 0), name).toBeCloseTo(b.totalMarks, 1);
      const ids = b.sections.flatMap((s) => s.tasks.map((t) => t.id));
      expect(new Set(ids).size, name).toBe(ids.length);
      for (const s of b.sections) {
        expect(s.tasks.length, name).toBeGreaterThan(0);
        for (const t of s.tasks) {
          expect(t.items, `${name} ${t.id}`).toBeGreaterThan(0);
          expect(t.marks, `${name} ${t.id}`).toBeGreaterThan(0);
        }
        if (s.skill === 'listening') expect(s.plays, name).toBeGreaterThan(0);
      }
      for (const g of b.groups ?? []) for (const id of g.sectionIds) expect(b.sections.some((s) => s.id === id), name).toBe(true);
    }
  });

  it('weights the papers as the awarding bodies publish them', () => {
    const weights = (lang: 'ga' | 'cy', level: 'A1' | 'B1' | 'B2') =>
      Object.fromEntries(blueprintFor(lang, level)!.sections.map((s) => [s.id, s.marks]));
    expect(weights('ga', 'A1')).toEqual({ cl: 25, lt: 25, sc: 10, lb: 40 });
    expect(weights('ga', 'B1')).toEqual({ cl: 25, lt: 25, sc: 20, lb: 30 });
    expect(weights('cy', 'A1')).toEqual({ gw: 20, si: 55, da: 15, ys: 10 });
    expect(weights('cy', 'B2')).toEqual({ gw: 15, tt: 15, si: 30, da: 15, ys: 15, gi: 10 });
  });

  it('climbs only to levels the family examines', () => {
    expect(nextLevel('fr', null)).toBe('A1');
    expect(nextLevel('fr', 'B2')).toBe('C1');
    expect(nextLevel('cy', 'B2')).toBeNull();
    expect(nextLevel('ga', 'C1')).toBeNull();
  });
});

describe('matching answers', () => {
  it('forgives spelling in comprehension answers but not in a gap', () => {
    expect(matches('Múinteoir', ['múinteoir'], 'short', 'ga')).toBe(true);
    expect(matches('muinteoir', ['múinteoir'], 'short', 'ga')).toBe(true);
    expect(matches('muinteoir', ['múinteoir'], 'gap', 'ga')).toBe(false);
    expect(matches('bibliotheque', ['bibliothèque'], 'short', 'fr')).toBe(true);
    expect(matches('biblioteque', ['bibliothèque'], 'short', 'fr')).toBe(true);
    expect(matches('librairie', ['bibliothèque'], 'short', 'fr')).toBe(false);
  });

  it('never calls a number nearly right', () => {
    expect(matches('15', ['16'], 'short', 'fr')).toBe(false);
    expect(matches('a 16', ['à 16'], 'short', 'fr')).toBe(true);
  });

  it('ignores Arabic vowelling', () => {
    expect(matches('كتاب', ['كِتَاب'], 'gap', 'ar')).toBe(true);
  });

  it('counts a blank as wrong, never as a match', () => {
    expect(matches('', [''], 'short', 'fr')).toBe(false);
    expect(matches('  ', ['oui'], 'gap', 'fr')).toBe(false);
  });
});

const mcqTask = (id: string, n: number): PaperTask => ({
  id, instructions: 'x', instructionsEn: '', documents: [],
  items: Array.from({ length: n }, (_, i) => ({ id: `${id}.q${i + 1}`, prompt: `q${i}`, options: ['a', 'b', 'c'], answer: 1 })),
});

describe('marking', () => {
  it('shares a task\'s marks over its questions', () => {
    const task = mcqTask('t', 4);
    const { result } = markObjective({ id: 't', title: '', brief: '', format: 'mcq', items: 4, marks: 8 }, task, { 't.q1': 1, 't.q2': 1, 't.q3': 0 }, 'fr');
    expect(result.earned).toBe(4);
    expect(result.items!.map((i) => i.correct)).toEqual([true, true, false, false]);
  });

  it('offers a mismatched short answer for a second look, and accepts it when overruled', () => {
    const task: PaperTask = { id: 't', instructions: 'x', instructionsEn: '', documents: [], items: [{ id: 't.q1', prompt: 'Cá bhfuil sé?', accepted: ['sa siopa'] }] };
    const bp = { id: 't', title: '', brief: '', format: 'short' as const, items: 1, marks: 2 };
    const first = markObjective(bp, task, { 't.q1': 'istigh sa siopa nua' }, 'ga');
    expect(first.result.earned).toBe(0);
    expect(first.doubtful.map((d) => d.itemId)).toEqual(['t.q1']);
    expect(markObjective(bp, task, { 't.q1': 'istigh sa siopa nua' }, 'ga', new Set(['t.q1'])).result.earned).toBe(2);
  });

  const sections = (lang: 'fr' | 'es' | 'ga', level: 'B1' | 'C1', marks: Record<string, number>): SectionResult[] =>
    blueprintFor(lang, level)!.sections.map((s) => ({ sectionId: s.id, earned: marks[s.id], marks: s.marks, belowMinimum: false, tasks: [] }));

  it('DELF: 50 passes, but not with a paper under 5', () => {
    const b = blueprintFor('fr', 'B1')!;
    expect(examResult(b, sections('fr', 'B1', { co: 13, ce: 13, pe: 12, po: 12 })).passed).toBe(true);
    const sunk = examResult(b, sections('fr', 'B1', { co: 25, ce: 25, pe: 4, po: 20 }));
    expect(sunk.earned).toBe(74);
    expect(sunk.passed).toBe(false);
    expect(sunk.failReasons.join(' ')).toMatch(/Writing/);
  });

  it('DELE: each group needs 30 — a strong group cannot rescue a weak one', () => {
    const b = blueprintFor('es', 'B1')!;
    expect(examResult(b, sections('es', 'B1', { cl: 15, eie: 15, ca: 15, eio: 15 })).passed).toBe(true);
    const lopsided = examResult(b, sections('es', 'B1', { cl: 25, eie: 25, ca: 14, eio: 14 }));
    expect(lopsided.earned).toBe(78);
    expect(lopsided.passed).toBe(false);
    expect(lopsided.failReasons.join(' ')).toMatch(/Grupo 2/);
  });

  it('TEG: 50% with no paper minimum below C1, and grade bands', () => {
    const b = blueprintFor('ga', 'B1')!;
    const result = examResult(b, sections('ga', 'B1', { cl: 25, lt: 25, sc: 0, lb: 16 }));
    expect(result.passed).toBe(true);
    expect(result.band).toBe('Pass with merit');
  });

  it('scales a paper to its share and leaves unmarked work uncounted', () => {
    const b = blueprintFor('fr', 'B1')!;
    const tasks = b.sections[0].tasks.map((t) => ({ taskId: t.id, earned: t.marks / 2, marks: t.marks }));
    expect(sectionResult(b, 'co', tasks).earned).toBe(12.5);
    const pe = b.sections.find((s) => s.id === 'pe')!;
    expect(sectionResult(b, 'pe', [{ taskId: pe.tasks[0].id, earned: 25, marks: 25, unmarked: true }]).earned).toBe(0);
  });
});

const placementPaper = (levels: string[]): PaperContent => ({
  sections: levels.map((level) => ({ id: level, tasks: [mcqTask(`${level}.1`, 10)] })),
});
const blockAnswers = (level: string, right: number) =>
  Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`${level}.1.q${i + 1}`, i < right ? 1 : 0]));

describe('placement', () => {
  const paper = placementPaper(['A1', 'A2', 'B1', 'B2']);

  it('places at the last level held from the bottom up', () => {
    const answers = { ...blockAnswers('A1', 10), ...blockAnswers('A2', 7), ...blockAnswers('B1', 5), ...blockAnswers('B2', 9) };
    // A lucky B2 above a failed B1 places nobody at B2.
    expect(placementResult(paper, answers).placedLevel).toBe('A2');
  });

  it('places below the first level when it is not held, and treats unanswered as wrong', () => {
    expect(placementResult(paper, blockAnswers('A1', 5)).placedLevel).toBeNull();
    expect(placementResult(paper, { ...blockAnswers('A1', 6) }).placedLevel).toBe('A1');
  });
});

describe('the paper writer\'s output is enforced, not trusted', () => {
  const bp = { id: 'co.1', title: '', brief: '', format: 'mcq' as const, items: 4, marks: 4 };
  const good = { prompt: 'q', options: ['a', 'b', 'c'], answer: 2 };
  const raw = (items: unknown[]) => ({ id: 'co.1', instructions: 'Écoutez.', instructionsEn: '', documents: [{ label: '', text: 'x' }], items });

  it('drops questions with a missing key or duplicate options, and keeps the right answer through the reshuffle', () => {
    const task = cleanTask(bp, raw([good, good, good, { prompt: 'q', options: ['a', 'a', 'b'], answer: 0 }, { prompt: 'q', options: ['a', 'b'], answer: 5 }]))!;
    expect(task.items).toHaveLength(3);
    for (const item of task.items) expect(item.options![item.answer!]).toBe('c');
    expect(task.items.map((i) => i.id)).toEqual(['co.1.q1', 'co.1.q2', 'co.1.q3']);
  });

  it('refuses a task that lost too many questions', () => {
    expect(cleanTask(bp, raw([good, good]))).toBeNull();
  });

  it('refuses a writing task with no subject and a speaking task with too few turns', () => {
    expect(cleanTask({ ...bp, format: 'writing', items: 1 }, { ...raw([]), prompt: 'Écrivez.' })).toBeNull();
    expect(cleanTask({ ...bp, format: 'speaking', items: 5 }, { ...raw([]), turns: ['a', 'b'] })).toBeNull();
    expect(cleanTask({ ...bp, format: 'speaking', items: 5 }, { ...raw([]), turns: ['a', 'b', 'c'] })!.turns).toHaveLength(3);
  });
});

describe('sittings and standings', () => {
  beforeEach(() => {
    closeDb();
    openDb(':memory:');
  });

  const readyPlacement = (lang: 'cy' | 'fr') => {
    const paper = store.createLevelPaper({ lang, kind: 'placement', level: null, blueprintVersion: 1 });
    store.updateLevelPaper(paper.id, { status: 'ready', content: placementPaper(LANGUAGES[lang].levels) });
    return store.getLevelPaper(paper.id)!;
  };

  it('never shows the key before the paper is handed in', () => {
    const stripped = withoutKeys(placementPaper(['A1']));
    expect(JSON.stringify(stripped)).not.toMatch(/"answer"|"accepted"/);
  });

  it('a placement points at the exam to sit; a used paper is no longer on offer', async () => {
    expect(standingFor('fr').next).toBe('A1');
    const paper = readyPlacement('fr');
    expect(standingFor('fr').papers.map((p) => p.id)).toEqual([paper.id]);

    const sitting = store.createLevelSitting(paper);
    store.saveSittingAnswers(sitting.id, { ...blockAnswers('A1', 9), ...blockAnswers('A2', 8) });
    store.saveSittingAnswers(sitting.id, blockAnswers('B1', 6));
    const marked = await markSitting(sitting.id);
    expect(marked.status).toBe('marked');
    expect(marked.result!.placedLevel).toBe('B1');

    const standing = standingFor('fr');
    expect(standing.placed).toBe('B1');
    expect(standing.certified).toBeNull();
    // An estimate to confirm, not a certificate: the exam to sit is B1 itself.
    expect(standing.next).toBe('B1');
    expect(standing.papers).toEqual([]);
  });

  it('a passed exam moves the next exam up, and outranks an older placement', () => {
    const paper = store.createLevelPaper({ lang: 'fr', kind: 'level', level: 'B1', blueprintVersion: 1 });
    const sitting = store.createLevelSitting(paper);
    store.recordSittingResult(sitting.id, { earned: 62, total: 100, passed: true, band: 'Pass', failReasons: [], sections: [] }, true);
    const standing = standingFor('fr');
    expect(standing.certified).toBe('B1');
    expect(standing.next).toBe('B2');
  });

  it('an exam with unmarked writing is not a result yet', () => {
    const paper = store.createLevelPaper({ lang: 'fr', kind: 'level', level: 'A1', blueprintVersion: 1 });
    const sitting = store.createLevelSitting(paper);
    store.recordSittingResult(sitting.id, { earned: 80, total: 100, passed: true, band: 'Pass', failReasons: [], sections: [] }, false);
    const standing = standingFor('fr');
    expect(standing.certified).toBeNull();
    expect(standing.openSittings[0].pendingMarking).toBe(true);
    // Answers are frozen once handed in.
    store.saveSittingAnswers(sitting.id, { x: 1 });
    expect(store.getLevelSitting(sitting.id)!.answers).toEqual({});
  });
});
