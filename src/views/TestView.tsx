import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';

import type { PresentedItem, TestResult } from '../../shared/types.ts';
import * as api from '../lib/api.ts';
import { useAppState } from '../lib/hooks.ts';
import { HoldHint, useHoldAccent } from '../lib/useHoldAccent.tsx';

/**
 * Sitting a test.
 *
 * The one screen in this app that produces a number, because here a number is
 * the point. Two things make it different from a drill: it never moves an
 * item's rung and never touches its schedule — a test measures, it does not
 * teach — and it is the only thing that writes a mark to the class app.
 */
export function TestView() {
  const { data: state } = useAppState();
  // A test the class app set (from the Tests page) rather than one chosen here.
  const [params] = useSearchParams();
  const scheduledId = params.get('scheduled');
  const [title, setTitle] = useState<string | null>(null);
  const [classId, setClassId] = useState('');
  const [started, setStarted] = useState<api.StartedTest | null>(null);
  const [cursor, setCursor] = useState(0);
  const [answer, setAnswer] = useState('');
  const [result, setResult] = useState<TestResult | null>(null);
  const [posted, setPosted] = useState<{ posted: boolean; error?: string; alreadyPosted?: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const inputRef = useRef<HTMLInputElement>(null);
  const presentedAt = useRef(new Date().toISOString());
  const startedAt = useRef(Date.now());

  useEffect(() => {
    if (started && !result) inputRef.current?.focus();
  }, [started, cursor, result]);

  const current: PresentedItem | null = started?.queue[cursor] ?? null;
  const hold = useHoldAccent(current?.answerLang, answer, setAnswer, inputRef);

  const begin = async () => {
    setError(null);
    setBusy(true);
    try {
      if (scheduledId) {
        const test = await api.startScheduledTest(scheduledId);
        setTitle(test.title);
        setStarted(test);
      } else {
        setStarted(await api.startTest(classId));
      }
      presentedAt.current = new Date().toISOString();
      startedAt.current = Date.now();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const next = useCallback(async () => {
    if (!started || !current || busy) return;
    setBusy(true);
    try {
      await api.submitAttempt(started.sessionId, {
        itemId: current.itemId,
        tier: current.tier,
        attemptIndex: 0,
        given: answer,
        choiceIndex: current.choices ? current.choices.indexOf(answer) : null,
        presentedAt: presentedAt.current,
        latencyMs: Date.now() - startedAt.current,
        inputMethod: current.choices ? 'clicked' : 'typed',
        latencyValid: true,
      });

      if (cursor + 1 >= started.queue.length) {
        const submitted = await api.submitTest(started.testId);
        setResult(submitted);
        // The mark goes to the class app on submit; this is what came back.
        if (submitted.posted) setPosted(submitted.posted);
      } else {
        setCursor(cursor + 1);
        setAnswer('');
        presentedAt.current = new Date().toISOString();
        startedAt.current = Date.now();
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }, [started, current, answer, cursor, busy]);

  /* ---------------------------------------------------------------- */

  if (result && started) {
    return (
      <div className="column stack">
        <div>
          {title ? <div className="eyebrow">{title}</div> : null}
          <h1>{Math.round(result.score * 100)}%</h1>
          <p className="dim">
            {result.correct} of {result.total} correct.
          </p>
        </div>

        <div className="notice">
          This test sampled {result.total} of the items already at the top two rungs —{' '}
          {Math.round(result.coverage * 100)}% coverage. Everything new and everything still hard was
          excluded, so read the mark with that in mind.
        </div>

        {result.perDeck.length > 1 ? (
          <div className="card">
            <table className="data">
              <thead>
                <tr>
                  <th>Deck</th>
                  <th>Score</th>
                </tr>
              </thead>
              <tbody>
                {result.perDeck.map((row) => (
                  <tr key={row.deckId}>
                    <td>{row.deckName}</td>
                    <td className="dim">
                      {row.correct}/{row.total}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}

        {posted?.posted ? (
          <div className="notice">Sent to the class app as a test mark, with the coverage noted.</div>
        ) : posted && !posted.posted ? (
          <div className="notice notice--bad">
            Couldn't reach the class app: {posted.error}. The mark is saved here — try again whenever.
          </div>
        ) : null}

        <div className="row">
          <Link className="button" to={scheduledId ? '/tests' : '/'}>
            {scheduledId ? 'Tests' : 'Library'}
          </Link>
          {!posted?.posted ? (
            <button
              className="button button--primary"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                setPosted(await api.postTestGrade(started.testId));
                setBusy(false);
              }}
            >
              Send the mark to the class app
            </button>
          ) : null}
        </div>
      </div>
    );
  }

  if (started && current) {
    return (
      <div className="drill">
        <div className="row row--between" style={{ marginBottom: 26 }}>
          <span className="eyebrow">
            {/* A test has a length, and you are allowed to know where you are in it. */}
            Question {cursor + 1} of {started.queue.length}
          </span>
        </div>

        <div className="drill__prompt">{current.prompt}</div>
        <div className="drill__meta" />

        {current.choices ? (
          <div className="drill__choices">
            {current.choices.map((choice) => (
              <button
                key={choice}
                className={`choice${answer === choice ? ' is-correct' : ''}`}
                onClick={() => setAnswer(choice)}
              >
                {choice}
              </button>
            ))}
          </div>
        ) : (
          <>
            <div className="drill__hint">{current.hint}</div>
            <div style={{ position: 'relative' }}>
              <HoldHint hint={hold.hint} />
              <input
                ref={inputRef}
                className="input drill__answer"
                dir={current.rtl ? 'rtl' : 'ltr'}
                value={answer}
                onChange={(event) => setAnswer(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    void next();
                    return;
                  }
                  hold.handlers.onKeyDown(event);
                }}
                onKeyUp={hold.handlers.onKeyUp}
                onBlur={hold.handlers.onBlur}
                autoComplete="off"
                spellCheck={false}
              />
            </div>
          </>
        )}

        <div className="drill__actions">
          <button className="button button--primary" onClick={() => void next()} disabled={busy}>
            {cursor + 1 >= started.queue.length ? 'Finish' : 'Next'}
          </button>
        </div>
        <p className="faint small" style={{ textAlign: 'center', marginTop: 20 }}>
          No feedback until the end. Nothing here changes your schedule.
        </p>
      </div>
    );
  }

  if (scheduledId) {
    return (
      <div className="column stack">
        <div>
          <h1>Sit the test</h1>
          <p className="dim">
            Set by your class. No feedback until the end, and nothing here changes any schedule. The mark goes
            back to the class by itself.
          </p>
        </div>
        {error ? <div className="notice notice--bad">{error}</div> : null}
        <div className="row">
          <Link className="button" to="/tests">Not now</Link>
          <button className="button button--primary" onClick={() => void begin()} disabled={busy}>
            Begin
          </button>
        </div>
      </div>
    );
  }

  const classes = (state?.classes ?? []).filter((cls) =>
    (state?.decks ?? []).some((deck) => deck.schoolClassId === cls.id),
  );

  return (
    <div className="column stack">
      <div>
        <h1>Sit a test</h1>
        <p className="dim">
          A real mark, drawn from what you can already produce. It doesn't change any schedule, and the
          result belongs to the subject's own class.
        </p>
      </div>

      {classes.length === 0 ? (
        <div className="empty">
          <h2>No class to test</h2>
          <p>Attach a deck to a class first, in the deck's settings.</p>
        </div>
      ) : (
        <div className="card stack">
          <div className="field">
            <label htmlFor="class">Class</label>
            <select id="class" className="select" value={classId} onChange={(event) => setClassId(event.target.value)}>
              <option value="">Choose one</option>
              {classes.map((cls) => (
                <option key={cls.id} value={cls.id}>
                  {cls.name}
                </option>
              ))}
            </select>
          </div>
          {error ? <div className="notice notice--bad">{error}</div> : null}
          <div className="row">
            <button className="button button--primary" onClick={() => void begin()} disabled={!classId || busy}>
              Begin
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
