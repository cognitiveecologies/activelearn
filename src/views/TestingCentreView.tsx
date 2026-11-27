import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router-dom';

import type { CefrLevel, LevelExamBlueprint, LevelPaper, LevelStanding } from '../../shared/levels.ts';
import { examName } from '../../shared/levels.ts';
import * as api from '../lib/api.ts';

/**
 * The Testing Centre: one large exam per CEFR level, in the format of the real
 * certificate for each language, and a placement test to find where to start.
 *
 * Apart from the Tests page this is the only place a score is shown. It reads
 * nothing from the decks and writes nothing to them — an exam here measures
 * the language, not what has been drilled.
 */
export function TestingCentreView() {
  const centre = useQuery({
    queryKey: ['level-centre'],
    queryFn: api.getLevelCentre,
    // A paper takes minutes to write; watch it while one is on the way.
    refetchInterval: (query) =>
      query.state.data?.standings.some((s) => s.papers.some((p) => p.status === 'generating')) ? 4000 : false,
  });

  return (
    <div className="column column--wide stack">
      <div>
        <h1>Testing Centre</h1>
        <p className="dim">
          Sit the real exam for your level — same papers, timings and pass rule as the certificate — and move up when you pass.
          Not sure where you stand? Start with a placement test.
        </p>
      </div>
      {centre.data && !centre.data.aiAvailable ? (
        <div className="notice notice--bad">
          Claude isn't available (Claude Code not signed in, no API key), so new papers can't be written and writing can't be marked. Papers already prepared can still be sat.
        </div>
      ) : null}
      {(centre.data?.standings ?? []).map((standing) => (
        <LanguageCard key={standing.language.lang} standing={standing} />
      ))}
    </div>
  );
}

function LanguageCard({ standing }: { standing: LevelStanding }) {
  const { language, certified, placed, next } = standing;
  const [chosen, setChosen] = useState<CefrLevel | null>(null);
  const level = chosen ?? next ?? language.levels[language.levels.length - 1];
  const rank = (l: CefrLevel | null) => (l ? language.levels.indexOf(l) : -1);

  return (
    <section className="card stack" style={{ gap: 14 }}>
      <div className="row row--between row--wrap">
        <div>
          <h2 style={{ margin: 0 }}>{language.name}</h2>
          <div className="faint small">{language.family} · {language.body}</div>
        </div>
        <div className="level-rail" aria-label="Levels">
          {language.levels.map((l) => (
            <span
              key={l}
              className={`level-rail__step${rank(l) <= rank(certified) ? ' is-passed' : ''}${l === next ? ' is-next' : ''}`}
              title={rank(l) <= rank(certified) ? 'Passed' : l === next ? 'Your next exam' : undefined}
            >
              {l}
            </span>
          ))}
        </div>
      </div>

      <p className="dim small" style={{ margin: 0 }}>
        {certified ? `Passed at ${certified}.` : 'No level exam passed yet.'}
        {placed ? ` Placement test put you at ${placed}.` : standing.placedAt ? ' Placement test put you below A1.' : ''}
        {next === null ? ` That is the top of the ${language.family} ladder.` : ''}
      </p>

      {standing.openSittings.map((s) => (
        <div className="notice row row--between row--wrap" key={s.id}>
          <span>
            {s.kind === 'placement' || !s.level ? 'Placement test' : examName(language.lang, s.level)} —{' '}
            {s.status === 'in_progress' ? 'under way' : 'handed in; writing or speaking still to be marked'}
          </span>
          <Link className="button button--primary" to={`/centre/sitting/${s.id}`}>
            {s.status === 'in_progress' ? 'Carry on' : 'Finish marking'}
          </Link>
        </div>
      ))}

      <div className="centre-pair">
        <div className="stack" style={{ gap: 8 }}>
          <div className="row row--between">
            <span className="eyebrow">Level exam</span>
            <select
              className="select"
              style={{ width: 'auto' }}
              value={level}
              onChange={(e) => setChosen(e.target.value as CefrLevel)}
              aria-label="Level"
            >
              {language.levels.map((l) => (
                <option key={l} value={l}>{l}{l === next ? ' — next' : rank(l) <= rank(certified) ? ' — passed' : ''}</option>
              ))}
            </select>
          </div>
          <ExamOffer standing={standing} level={level} />
        </div>
        <div className="stack" style={{ gap: 8 }}>
          <span className="eyebrow">Placement test</span>
          <p className="dim small" style={{ margin: 0 }}>
            {language.levels.length * 10} multiple-choice questions on grammar, vocabulary and reading, in blocks that climb from{' '}
            {language.levels[0]} to {language.levels[language.levels.length - 1]}. About {language.levels.length * 5} minutes; stop when it gets beyond you.
          </p>
          <PaperControls
            standing={standing}
            paper={standing.papers.find((p) => p.kind === 'placement') ?? null}
            kind="placement"
            level={null}
            sitLabel="Take the placement test"
          />
        </div>
      </div>

      {standing.history.length > 0 ? (
        <table className="data">
          <thead><tr><th>Sat</th><th>Exam</th><th>Result</th><th /></tr></thead>
          <tbody>
            {standing.history.map((h) => (
              <tr key={h.id}>
                <td className="faint small">
                  {h.submittedAt ? new Date(h.submittedAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : ''}
                </td>
                <td>{h.kind === 'placement' || !h.level ? 'Placement test' : examName(language.lang, h.level)}</td>
                <td>
                  {h.kind === 'placement'
                    ? h.result?.placedLevel ? `Placed at ${h.result.placedLevel}` : 'Below A1'
                    : h.result
                      ? <><span className={h.result.passed ? 'verdict--correct' : 'verdict--wrong'}>{h.result.passed ? h.result.band ?? 'Pass' : 'Not passed'}</span> · {h.result.earned}/{h.result.total}</>
                      : '—'}
                </td>
                <td style={{ textAlign: 'right' }}><Link to={`/centre/sitting/${h.id}`}>Open</Link></td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
    </section>
  );
}

function ExamOffer({ standing, level }: { standing: LevelStanding; level: CefrLevel }) {
  const [open, setOpen] = useState(false);
  const blueprint = useQuery({
    queryKey: ['level-blueprint', standing.language.lang, level],
    queryFn: () => api.getLevelBlueprint(standing.language.lang, level),
    staleTime: Infinity,
  });
  const b = blueprint.data;
  const minutes = b?.sections.reduce((sum, s) => sum + s.minutes, 0) ?? 0;

  return (
    <>
      <p className="dim small" style={{ margin: 0 }}>
        {b ? (
          <>
            <strong style={{ color: 'var(--ink)' }}>{b.exam}</strong> — {b.sections.length} papers, about{' '}
            {minutes >= 90 ? `${Math.floor(minutes / 60)} h ${minutes % 60 ? `${minutes % 60} min` : ''}` : `${minutes} minutes`}. {b.passRule}{' '}
            <button className="linkish" onClick={() => setOpen((v) => !v)}>{open ? 'Hide the papers' : 'See the papers'}</button>
          </>
        ) : '…'}
      </p>
      {open && b ? <BlueprintOutline blueprint={b} /> : null}
      <PaperControls
        standing={standing}
        paper={standing.papers.find((p) => p.kind === 'level' && p.level === level) ?? null}
        kind="level"
        level={level}
        sitLabel={`Sit ${b?.exam ?? level}`}
      />
    </>
  );
}

export function BlueprintOutline({ blueprint }: { blueprint: LevelExamBlueprint }) {
  return (
    <div className="stack" style={{ gap: 10 }}>
      <table className="data">
        <thead><tr><th>Paper</th><th>Tasks</th><th>Time</th><th>Marks</th></tr></thead>
        <tbody>
          {blueprint.sections.map((s) => (
            <tr key={s.id}>
              <td>
                {s.title}
                <div className="faint small">{s.nativeTitle}</div>
              </td>
              <td className="dim small">{s.tasks.map((t) => t.title).join(' · ')}</td>
              <td className="small" style={{ whiteSpace: 'nowrap' }}>{s.minutes} min</td>
              <td className="small" style={{ whiteSpace: 'nowrap' }}>
                {Math.round(s.marks * 100) / 100}{s.minMarks !== undefined ? <span className="faint"> (min {s.minMarks})</span> : null}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <ul className="faint small" style={{ margin: 0, paddingLeft: 18 }}>
        {blueprint.caveats.map((c) => <li key={c}>{c}</li>)}
      </ul>
    </div>
  );
}

function PaperControls({ standing, paper, kind, level, sitLabel }: {
  standing: LevelStanding; paper: LevelPaper | null; kind: 'level' | 'placement'; level: CefrLevel | null; sitLabel: string;
}) {
  const client = useQueryClient();
  const navigate = useNavigate();
  const refresh = () => client.invalidateQueries({ queryKey: ['level-centre'] });
  const prepare = useMutation({ mutationFn: () => api.prepareLevelPaper(standing.language.lang, kind, level), onSuccess: refresh });
  const retry = useMutation({ mutationFn: (id: string) => api.retryLevelPaper(id), onSuccess: refresh });
  const discard = useMutation({ mutationFn: (id: string) => api.discardLevelPaper(id), onSuccess: refresh });
  const sit = useMutation({
    mutationFn: (id: string) => api.sitLevelPaper(id),
    onSuccess: ({ sittingId }) => navigate(`/centre/sitting/${sittingId}`),
  });
  const error = (prepare.error ?? retry.error ?? sit.error) as Error | null;
  const underWay = standing.openSittings.some((s) => s.kind === kind && s.level === level && s.status === 'in_progress');

  if (!paper) {
    return (
      <div className="row row--wrap">
        <button className="button" disabled={prepare.isPending} onClick={() => prepare.mutate()}>Prepare a paper</button>
        <span className="faint small">
          Claude writes a fresh one — {kind === 'placement' ? 'a few minutes' : 'five to fifteen minutes'}. You can leave this page.
        </span>
        {error ? <span className="notice notice--bad small">{error.message}</span> : null}
      </div>
    );
  }
  if (paper.status === 'generating') {
    return <p className="small" style={{ margin: 0 }}>Writing the paper… <span className="faint">{paper.progress ?? ''}</span></p>;
  }
  if (paper.status === 'failed') {
    return (
      <div className="stack" style={{ gap: 8 }}>
        <div className="notice notice--bad small">{paper.error ?? 'The paper could not be written.'} {paper.progress ? `(${paper.progress}.)` : ''}</div>
        <div className="row">
          <button className="button" disabled={retry.isPending} onClick={() => retry.mutate(paper.id)}>Carry on writing it</button>
          <button className="button button--quiet" onClick={() => discard.mutate(paper.id)}>Discard</button>
        </div>
      </div>
    );
  }
  return (
    <div className="row row--wrap">
      <button className="button button--primary" disabled={sit.isPending} onClick={() => sit.mutate(paper.id)}>
        {underWay ? 'Carry on' : sitLabel}
      </button>
      <span className="faint small">Paper ready.</span>
      {error ? <span className="notice notice--bad small">{error.message}</span> : null}
    </div>
  );
}
