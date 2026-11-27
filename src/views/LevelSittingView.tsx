import { useCallback, useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from 'react-router-dom';

import type {
  LevelLanguageInfo, LevelSectionBlueprint, LevelTaskBlueprint, PaperItem, PaperSection, PaperTask,
  SittingAnswers, SittingBundle, TaskResult,
} from '../../shared/levels.ts';
import { examName, isAudioTask } from '../../shared/levels.ts';
import * as api from '../lib/api.ts';
import { canDictate, dictate, speakScript, useCanSpeak } from '../lib/speech.ts';
import { BlueprintOutline } from './TestingCentreView.tsx';

/**
 * Sitting a level exam or a placement test, and reading the result.
 *
 * The papers are worked in the exam's order, one at a time, and a paper handed
 * in cannot be reopened — as in the hall. Every answer is saved as it is
 * given, along with which paper you are on, how long you have had and how
 * many times each recording has been played, so closing the window loses
 * nothing and gains nothing.
 */

const SECTION_KEY = '__section';
const startKey = (sectionId: string) => `__start:${sectionId}`;
const playsKey = (taskId: string, doc: number) => `__plays:${taskId}:${doc}`;

export function LevelSittingView() {
  const { id } = useParams<{ id: string }>();
  const bundle = useQuery({
    queryKey: ['level-sitting', id],
    queryFn: () => api.getLevelSitting(id!),
    // A refetch mid-exam would race the answers being typed.
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  });

  if (bundle.isError) return <div className="column"><div className="notice notice--bad">{(bundle.error as Error).message}</div></div>;
  if (!bundle.data) return <div className="column faint">Loading…</div>;
  return bundle.data.sitting.status === 'in_progress'
    ? <Sitting key={bundle.data.sitting.id} bundle={bundle.data} />
    : <Result bundle={bundle.data} />;
}

/* ------------------------------------------------------------------ *
 * Sitting
 * ------------------------------------------------------------------ */

function Sitting({ bundle }: { bundle: SittingBundle }) {
  const { sitting, language, blueprint, content } = bundle;
  const client = useQueryClient();
  const navigate = useNavigate();
  const [answers, setAnswers] = useState<SittingAnswers>(sitting.answers);
  const unsaved = useRef<SittingAnswers>({});
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flush = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    const batch = unsaved.current;
    if (Object.keys(batch).length === 0) return;
    unsaved.current = {};
    // Put back on failure, so the next save carries them.
    api.saveLevelAnswers(sitting.id, batch).catch(() => { unsaved.current = { ...batch, ...unsaved.current }; });
  }, [sitting.id]);

  const set = useCallback((key: string, value: string | number, now = false) => {
    setAnswers((prev) => ({ ...prev, [key]: value }));
    unsaved.current[key] = value;
    if (timer.current) clearTimeout(timer.current);
    if (now) flush();
    else timer.current = setTimeout(flush, 800);
  }, [flush]);

  useEffect(() => {
    window.addEventListener('beforeunload', flush);
    return () => { window.removeEventListener('beforeunload', flush); flush(); };
  }, [flush]);

  const submit = useMutation({
    mutationFn: () => {
      if (timer.current) clearTimeout(timer.current);
      const batch = unsaved.current;
      unsaved.current = {};
      return api.submitLevelSitting(sitting.id, batch);
    },
    onSuccess: (marked) => {
      client.setQueryData(['level-sitting', sitting.id], marked);
      void client.invalidateQueries({ queryKey: ['level-centre'] });
      window.scrollTo(0, 0);
    },
  });
  const abandon = useMutation({
    mutationFn: () => api.abandonLevelSitting(sitting.id),
    onSuccess: () => { void client.invalidateQueries({ queryKey: ['level-centre'] }); navigate('/centre'); },
  });

  const placement = sitting.kind === 'placement';
  const index = typeof answers[SECTION_KEY] === 'number' ? (answers[SECTION_KEY] as number) : -1;
  const section = content.sections[index];
  const last = index === content.sections.length - 1;
  const title = placement ? `${language.name} placement test` : blueprint?.exam ?? '';

  const goTo = (next: number) => {
    const target = content.sections[next];
    if (target && !answers[startKey(target.id)]) set(startKey(target.id), new Date().toISOString());
    set(SECTION_KEY, next, true);
    window.scrollTo(0, 0);
  };

  if (submit.isPending) {
    return (
      <div className="column empty">
        <h2>Marking…</h2>
        <p>{placement ? 'One moment.' : 'The questions are marked at once; writing and speaking are read by the examiner, which takes a minute or two. Keep this page open.'}</p>
      </div>
    );
  }

  if (!section) {
    return (
      <div className="column stack">
        <div>
          <div className="eyebrow">{language.name} · {language.body}</div>
          <h1 style={{ marginTop: 2 }}>{title}</h1>
        </div>
        {placement ? (
          <p className="dim">
            {content.sections.length} blocks of ten questions, one for each level from {content.sections[0]?.id} to{' '}
            {content.sections[content.sections.length - 1]?.id}, getting harder as they go. Answer what you can and don't guess —
            a guess that lands only places you somewhere you'd struggle. When a block is beyond you, stop there.
            You hold a level at six out of ten, counted from the bottom up.
          </p>
        ) : blueprint ? (
          <>
            <p className="dim">
              {blueprint.sections.length} papers, sat in order. Each has its real time limit on a clock — it will tell you when you run over,
              but it won't take the paper from you. Once a paper is handed in it can't be reopened.
            </p>
            <BlueprintOutline blueprint={blueprint} />
          </>
        ) : null}
        <div className="row">
          <button className="button button--primary" onClick={() => goTo(0)}>Begin</button>
          <Link className="button button--quiet" to="/centre">Not now</Link>
        </div>
      </div>
    );
  }

  const sectionBlueprint = blueprint?.sections.find((s) => s.id === section.id) ?? null;

  return (
    <div className="column stack exam" lang={language.speechLang}>
      <header className="exam__head">
        <div>
          <div className="eyebrow" lang="en">{title} · {placement ? 'block' : 'paper'} {index + 1} of {content.sections.length}</div>
          <h1 style={{ margin: '2px 0 0' }} dir={language.rtl && sectionBlueprint ? 'rtl' : undefined}>
            {sectionBlueprint ? sectionBlueprint.nativeTitle : `Level ${section.id}`}
          </h1>
          {sectionBlueprint ? <div className="faint small" lang="en">{sectionBlueprint.title}</div> : null}
        </div>
        {sectionBlueprint ? <Clock startedAt={String(answers[startKey(section.id)] ?? '')} minutes={sectionBlueprint.minutes} /> : null}
      </header>

      {section.tasks.map((task, taskIndex) => (
        <TaskCard
          key={task.id}
          task={task}
          number={taskIndex + 1}
          blueprint={sectionBlueprint?.tasks.find((t) => t.id === task.id) ?? null}
          section={sectionBlueprint}
          audio={sectionBlueprint ? isAudioTask(sectionBlueprint, taskIndex) : false}
          language={language}
          slow={sitting.level === 'A1' || sitting.level === 'A2'}
          answers={answers}
          set={set}
          bare={placement}
        />
      ))}

      {submit.isError ? <div className="notice notice--bad" lang="en">{(submit.error as Error).message}</div> : null}
      <div className="row row--between row--wrap" lang="en">
        <div className="row">
          {last ? (
            <button className="button button--primary" onClick={() => submit.mutate()}>Hand in {placement ? 'the test' : 'the exam'}</button>
          ) : (
            <button className="button button--primary" onClick={() => goTo(index + 1)}>
              {placement ? 'Next block' : 'Hand in this paper and go on'}
            </button>
          )}
          {placement && !last ? (
            <button className="button" onClick={() => submit.mutate()}>Stop here — the rest is beyond me</button>
          ) : null}
        </div>
        <button
          className="button button--quiet"
          onClick={() => { if (window.confirm('Abandon this sitting? Your answers are thrown away; the paper stays ready to sit afresh.')) abandon.mutate(); }}
        >
          Abandon
        </button>
      </div>
    </div>
  );
}

function Clock({ startedAt, minutes }: { startedAt: string; minutes: number }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, []);
  const started = startedAt ? new Date(startedAt).getTime() : Date.now();
  const left = Math.round(minutes * 60 - (Date.now() - started) / 1000);
  const abs = Math.abs(left);
  const text = `${Math.floor(abs / 60)}:${String(abs % 60).padStart(2, '0')}`;
  return (
    <div className={`exam__clock${left < 0 ? ' is-over' : ''}`} lang="en" title={`This paper is ${minutes} minutes in the real exam`}>
      {left < 0 ? `${text} over` : text}
    </div>
  );
}

interface TaskProps {
  task: PaperTask;
  number: number;
  blueprint: LevelTaskBlueprint | null;
  section: LevelSectionBlueprint | null;
  audio: boolean;
  language: LevelLanguageInfo;
  slow: boolean;
  answers: SittingAnswers;
  set: (key: string, value: string | number, now?: boolean) => void;
  /** Placement: questions only, no rubric. */
  bare: boolean;
}

function TaskCard({ task, number, blueprint, section, audio, language, slow, answers, set, bare }: TaskProps) {
  const dir = language.rtl ? 'rtl' : undefined;
  const format = blueprint?.format ?? 'mcq';
  let question = 0;

  const itemsFor = (doc: number | null) =>
    task.items.filter((item) => (doc === null ? item.doc === undefined : item.doc === doc));
  const renderItems = (items: PaperItem[]) =>
    items.map((item) => (
      <ItemRow key={item.id} item={item} n={++question} format={format} dir={dir} value={answers[item.id]} set={set} />
    ));
  // A cloze prints its text once and asks about every gap below it.
  const grouped = format !== 'gap' && task.items.some((i) => i.doc !== undefined);

  return (
    <section className="card stack" style={{ gap: 14 }}>
      {bare ? null : (
        <div>
          <div className="eyebrow" lang="en">Task {number}{blueprint ? ` · ${blueprint.title}` : ''}</div>
          <p className="exam__rubric" dir={dir}>{task.instructions}</p>
          {task.instructionsEn ? <p className="faint small" lang="en" style={{ margin: 0 }}>{task.instructionsEn}</p> : null}
          {blueprint?.prepSeconds ? (
            <p className="faint small" lang="en" style={{ margin: '4px 0 0' }}>
              The real exam gives {blueprint.prepSeconds >= 120 ? `${Math.round(blueprint.prepSeconds / 60)} minutes` : `${blueprint.prepSeconds} seconds`} to prepare this. Take them.
            </p>
          ) : null}
        </div>
      )}

      {task.documents.map((doc, docIndex) => (
        <div className="stack" style={{ gap: 12 }} key={docIndex}>
          {audio ? (
            <Recording
              language={language}
              label={doc.label || `Recording ${docIndex + 1}`}
              script={doc.text}
              allowed={section?.plays ?? 2}
              used={Number(answers[playsKey(task.id, docIndex)] ?? 0)}
              onPlayed={(count) => set(playsKey(task.id, docIndex), count, true)}
              slow={slow}
            />
          ) : (
            <div className="exam__doc" dir={dir}>
              {doc.label ? <div className="exam__doc-label">{doc.label}</div> : null}
              {doc.text}
            </div>
          )}
          {grouped ? renderItems(itemsFor(docIndex)) : null}
        </div>
      ))}
      {grouped ? renderItems(itemsFor(null)) : renderItems(task.items)}

      {format === 'writing' ? (
        <WritingBox task={task} blueprint={blueprint} dir={dir} value={String(answers[task.id] ?? '')} set={set} />
      ) : null}
      {format === 'speaking' ? (
        <>
          {task.prompt ? <p className="exam__prompt" dir={dir}>{task.prompt}</p> : null}
          {(task.turns ?? []).map((turn, i) => (
            <SpeakingTurn
              key={i}
              turn={turn}
              language={language}
              value={String(answers[`${task.id}#${i}`] ?? '')}
              onChange={(text) => set(`${task.id}#${i}`, text)}
            />
          ))}
        </>
      ) : null}
    </section>
  );
}

function ItemRow({ item, n, format, dir, value, set }: {
  item: PaperItem; n: number; format: string; dir: 'rtl' | undefined;
  value: string | number | undefined; set: TaskProps['set'];
}) {
  return (
    <div className="exam__item">
      <div className="exam__q" dir={dir}><span className="exam__n">{n}</span> {item.prompt}</div>
      {item.options ? (
        item.options.length > 4 ? (
          <select
            className="select"
            dir={dir}
            value={typeof value === 'number' ? value : ''}
            onChange={(e) => set(item.id, Number(e.target.value), true)}
          >
            <option value="" disabled>—</option>
            {item.options.map((option, i) => <option key={i} value={i}>{option}</option>)}
          </select>
        ) : (
          <div className="exam__options" role="radiogroup">
            {item.options.map((option, i) => (
              <button
                key={i}
                type="button"
                role="radio"
                aria-checked={value === i}
                dir={dir}
                className={`exam__option${value === i ? ' is-chosen' : ''}`}
                onClick={() => set(item.id, i, true)}
              >
                {option}
              </button>
            ))}
          </div>
        )
      ) : (
        <input
          className="input"
          dir={dir}
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck={false}
          placeholder={format === 'gap' ? 'one word' : ''}
          value={typeof value === 'string' ? value : ''}
          onChange={(e) => set(item.id, e.target.value)}
        />
      )}
    </div>
  );
}

const countWords = (text: string) => (text.trim() === '' ? 0 : text.trim().split(/\s+/u).length);

function WritingBox({ task, blueprint, dir, value, set }: {
  task: PaperTask; blueprint: LevelTaskBlueprint | null; dir: 'rtl' | undefined; value: string; set: TaskProps['set'];
}) {
  const words = countWords(value);
  const range = blueprint?.words;
  return (
    <div className="stack" style={{ gap: 6 }}>
      {task.prompt ? <p className="exam__prompt" dir={dir}>{task.prompt}</p> : null}
      <textarea
        className="textarea exam__writing"
        dir={dir}
        spellCheck={false}
        autoCorrect="off"
        value={value}
        onChange={(e) => set(task.id, e.target.value)}
      />
      <div className="faint small" lang="en">
        {words} {words === 1 ? 'word' : 'words'}{range ? ` · ${range[0]}–${range[1]} expected` : ''}
      </div>
    </div>
  );
}

function SpeakingTurn({ turn, language, value, onChange }: {
  turn: string; language: LevelLanguageInfo; value: string; onChange: (text: string) => void;
}) {
  const [listening, setListening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const stop = useRef<(() => void) | null>(null);
  // The recogniser calls back long after this render; it must append to the text as it is then.
  const latest = useRef(value);
  latest.current = value;
  useEffect(() => () => stop.current?.(), []);

  const toggle = () => {
    if (listening) { stop.current?.(); return; }
    setError(null);
    setListening(true);
    stop.current = dictate(
      language.speechLang,
      (text) => onChange(latest.current ? `${latest.current} ${text}` : text),
      (problem) => { setListening(false); setError(problem); stop.current = null; },
    );
  };

  return (
    <div className="exam__turn">
      <div className="exam__examiner" dir={language.rtl ? 'rtl' : undefined}>{turn}</div>
      <textarea
        className="textarea exam__spoken"
        dir={language.rtl ? 'rtl' : undefined}
        spellCheck={false}
        placeholder="Say it aloud, then dictate or type what you said"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      <div className="row" lang="en">
        {canDictate() ? (
          <button
            type="button"
            className={`button${listening ? ' button--primary' : ''}`}
            onClick={toggle}
            title="Chrome's dictation sends the audio to Google to be transcribed"
          >
            {listening ? 'Stop dictating' : 'Dictate'}
          </button>
        ) : null}
        {error ? <span className="faint small">{error}</span> : null}
      </div>
    </div>
  );
}

function Recording({ language, label, script, allowed, used, onPlayed, slow }: {
  language: LevelLanguageInfo; label: string; script: string; allowed: number; used: number;
  onPlayed: (count: number) => void; slow: boolean;
}) {
  const voiced = useCanSpeak(language);
  const [state, setState] = useState<'idle' | 'playing' | 'reading'>('idle');
  const [error, setError] = useState<string | null>(null);
  const [fallback, setFallback] = useState(false);
  const abort = useRef<AbortController | null>(null);
  useEffect(() => () => abort.current?.abort(), []);

  const left = Math.max(0, allowed - used);
  const readOnly = !voiced || fallback;
  // Reading is faster than hearing; the window is roughly what the audio would last.
  const seconds = Math.max(12, Math.round(countWords(script) * 0.5));

  const play = async () => {
    setError(null);
    onPlayed(used + 1);
    if (readOnly) {
      setState('reading');
      setTimeout(() => setState('idle'), seconds * 1000);
      return;
    }
    setState('playing');
    abort.current = new AbortController();
    try {
      await speakScript(language, script, slow, abort.current.signal);
    } catch (err) {
      // No audio came out: that hearing is not spent, and the text can stand in.
      onPlayed(used);
      setError(`${(err as Error).message} You can read it instead.`);
      setFallback(true);
    } finally {
      setState('idle');
    }
  };

  return (
    <div className="exam__recording" lang="en">
      <div className="row row--between row--wrap">
        <div>
          <strong>{label}</strong>
          <div className="faint small">
            {readOnly
              ? `No ${language.name} voice here — the text is shown for ${seconds} seconds instead of being played.`
              : `Heard ${allowed === 1 ? 'once' : allowed === 2 ? 'twice' : `${allowed} times`} in the exam.`}
          </div>
        </div>
        {state === 'playing' ? (
          <button className="button" onClick={() => abort.current?.abort()}>Playing… stop</button>
        ) : (
          <button className="button button--primary" disabled={left === 0 || state === 'reading'} onClick={() => void play()}>
            {left === 0 ? 'No hearings left' : `${readOnly ? 'Show' : 'Play'} (${left} left)`}
          </button>
        )}
      </div>
      {state === 'reading' ? (
        <div className="exam__doc" lang={language.speechLang} dir={language.rtl ? 'rtl' : undefined}>{script}</div>
      ) : null}
      {error ? <div className="faint small">{error}</div> : null}
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * Result
 * ------------------------------------------------------------------ */

function Result({ bundle }: { bundle: SittingBundle }) {
  const { sitting, language, blueprint, content } = bundle;
  const client = useQueryClient();
  const result = sitting.result;
  const remark = useMutation({
    mutationFn: () => api.submitLevelSitting(sitting.id),
    onSuccess: (marked) => {
      client.setQueryData(['level-sitting', sitting.id], marked);
      void client.invalidateQueries({ queryKey: ['level-centre'] });
    },
  });
  if (!result) return <div className="column faint">No result.</div>;
  const placement = sitting.kind === 'placement';
  const round = (n: number) => Math.round(n * 10) / 10;

  return (
    <div className="column column--wide stack">
      <div>
        <div className="eyebrow">{language.name} · {placement ? 'placement test' : blueprint?.body}</div>
        <h1 style={{ marginTop: 2 }}>{placement ? 'Placement' : blueprint?.exam}</h1>
      </div>

      {sitting.pendingMarking ? (
        <div className="notice row row--between row--wrap">
          <span>Some writing or speaking has not been marked yet — the examiner didn't answer. Nothing is counted against you until it is.</span>
          <button className="button button--primary" disabled={remark.isPending} onClick={() => remark.mutate()}>
            {remark.isPending ? 'Marking…' : 'Mark the rest'}
          </button>
        </div>
      ) : placement ? (
        <div className="card stack" style={{ gap: 10 }}>
          <div className="result__headline">
            {result.placedLevel ? <>You place at <strong>{result.placedLevel}</strong></> : <>Below {result.blocks?.[0]?.level ?? 'A1'} for now</>}
          </div>
          <p className="dim" style={{ margin: 0 }}>
            {result.placedLevel
              ? `The exam to sit is ${examName(language.lang, result.placedLevel)}: a placement is an estimate from reading and grammar alone, and the exam is what confirms it across all four skills.`
              : `Start with the ${result.blocks?.[0]?.level ?? 'A1'} exam when you feel ready.`}
          </p>
          <table className="data">
            <thead><tr><th>Level</th><th>Right</th><th /></tr></thead>
            <tbody>
              {(result.blocks ?? []).map((b) => (
                <tr key={b.level}>
                  <td>{b.level}</td>
                  <td>{b.correct} / {b.total}</td>
                  <td style={{ width: '50%' }}>
                    <span className="bar"><span className={`bar__fill${b.correct / b.total >= 0.6 ? ' bar__fill--good' : ''}`} style={{ width: `${(b.correct / b.total) * 100}%` }} /></span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="card stack" style={{ gap: 10 }}>
          <div className="result__headline">
            <span className={result.passed ? 'verdict--correct' : 'verdict--wrong'}>{result.passed ? result.band ?? 'Pass' : 'Not passed'}</span>
            {' · '}{result.earned} / {result.total}
          </div>
          {result.passed ? (
            <p className="dim" style={{ margin: 0 }}>{blueprint?.level} is yours. The next level's exam is waiting in the Testing Centre whenever you want it.</p>
          ) : (
            <ul className="dim" style={{ margin: 0, paddingLeft: 18 }}>{result.failReasons.map((r) => <li key={r}>{r}</li>)}</ul>
          )}
          <p className="faint small" style={{ margin: 0 }}>{blueprint?.passRule}</p>
          <table className="data">
            <thead><tr><th>Paper</th><th>Mark</th><th /></tr></thead>
            <tbody>
              {result.sections.map((s) => {
                const sb = blueprint?.sections.find((x) => x.id === s.sectionId);
                return (
                  <tr key={s.sectionId}>
                    <td>{sb?.title}<div className="faint small">{sb?.nativeTitle}</div></td>
                    <td style={{ whiteSpace: 'nowrap' }}>
                      {s.earned} / {round(s.marks)}
                      {s.belowMinimum ? <div className="verdict--wrong small">below the minimum</div> : null}
                    </td>
                    <td style={{ width: '45%' }}>
                      <span className="bar"><span className={`bar__fill${s.earned / s.marks >= 0.5 ? ' bar__fill--good' : ''}`} style={{ width: `${(s.earned / s.marks) * 100}%` }} /></span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {remark.isError ? <div className="notice notice--bad">{(remark.error as Error).message}</div> : null}

      <h2 className="eyebrow" style={{ marginTop: 8 }}>The paper, marked</h2>
      {content.sections.map((section) => {
        const sb = blueprint?.sections.find((x) => x.id === section.id);
        const marked = result.sections.find((s) => s.sectionId === section.id);
        return (
          <details className="card" key={section.id}>
            <summary className="result__summary">
              <span>{sb ? `${sb.title} — ${sb.nativeTitle}` : `Level ${section.id}`}</span>
              <span className="faint">{marked ? `${marked.earned} / ${round(marked.marks)}` : ''}</span>
            </summary>
            <div className="stack" style={{ marginTop: 14 }}>
              {section.tasks.map((task) => (
                <MarkedTask
                  key={task.id}
                  task={task}
                  blueprint={sb?.tasks.find((t) => t.id === task.id) ?? null}
                  result={marked?.tasks.find((t) => t.taskId === task.id) ?? null}
                  section={section}
                  language={language}
                  answers={sitting.answers}
                  audio={sb ? isAudioTask(sb, section.tasks.indexOf(task)) : false}
                />
              ))}
            </div>
          </details>
        );
      })}
      <p><Link to="/centre">Back to the Testing Centre</Link></p>
    </div>
  );
}

function MarkedTask({ task, blueprint, result, language, answers, audio }: {
  task: PaperTask; blueprint: LevelTaskBlueprint | null; result: TaskResult | null; section: PaperSection;
  language: LevelLanguageInfo; answers: SittingAnswers; audio: boolean;
}) {
  const dir = language.rtl ? 'rtl' : undefined;
  const production = blueprint?.format === 'writing' || blueprint?.format === 'speaking';
  return (
    <div className="stack" style={{ gap: 8 }}>
      {blueprint ? <div className="eyebrow">{blueprint.title}</div> : null}
      {task.documents.map((doc, i) => (
        <details key={i}>
          <summary className="faint small">{audio ? 'Transcript' : 'Text'}{doc.label ? ` — ${doc.label}` : ''}</summary>
          <div className="exam__doc" lang={language.speechLang} dir={dir}>{doc.text}</div>
        </details>
      ))}
      {(result?.items ?? []).map((marked, i) => {
        const item = task.items.find((x) => x.id === marked.id);
        return (
          <div className="exam__item" key={marked.id} lang={language.speechLang}>
            <div className="exam__q" dir={dir}><span className="exam__n">{i + 1}</span> {item?.prompt}</div>
            <div className="small" dir={dir}>
              <span className={marked.correct ? 'verdict--correct' : 'verdict--wrong'}>{marked.given || '—'}</span>
              {marked.correct ? null : <span className="dim"> → {marked.right}</span>}
            </div>
          </div>
        );
      })}
      {production ? (
        <>
          {task.prompt ? <p className="exam__prompt" lang={language.speechLang} dir={dir}>{task.prompt}</p> : null}
          {task.turns && task.turns.length > 0 ? (
            task.turns.map((turn, i) => (
              <div className="exam__turn" key={i} lang={language.speechLang}>
                <div className="exam__examiner" dir={dir}>{turn}</div>
                <div className="exam__doc" dir={dir}>{String(answers[`${task.id}#${i}`] ?? '') || '—'}</div>
              </div>
            ))
          ) : (
            <div className="exam__doc" lang={language.speechLang} dir={dir}>{String(answers[task.id] ?? '') || '—'}</div>
          )}
          {result?.unmarked ? <p className="faint small">Not marked yet.</p> : null}
          {result?.criteria ? (
            <div className="row row--wrap" style={{ gap: 6 }}>
              {result.criteria.map((c) => <span className="chip" key={c.name}>{c.name} {c.score}/{c.max}</span>)}
            </div>
          ) : null}
          {result?.feedback ? <p className="dim small" style={{ margin: 0 }}>{result.feedback}</p> : null}
        </>
      ) : null}
    </div>
  );
}
