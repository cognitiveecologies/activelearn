import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';

import type {
  AttemptResult,
  PresentedItem,
  SessionScope,
  SessionSummary,
  Tier,
} from '../../shared/types.ts';
import * as api from '../lib/api.ts';
import { Ladder } from '../components/Ladder.tsx';
import { HoldHint, useHoldAccent } from '../lib/useHoldAccent.tsx';

/**
 * The drill.
 *
 * Two rules govern everything here, both learned from the sibling app Verbio:
 * the input never loses focus and Enter both submits and advances, because the
 * thing being built is a reflex; and feedback appears without moving the
 * layout, because a card that resizes on every answer costs more attention
 * than the answer does.
 *
 * There is no counter, no progress bar and no score, and the server never sends
 * enough information to draw one. The session ends when the time is up.
 */

type Phase = 'answering' | 'feedback' | 'retyping';

export function DrillView() {
  const [params] = useSearchParams();
  const scope = useMemo<SessionScope>(() => {
    const kind = (params.get('scope') ?? 'everything') as SessionScope['kind'];
    return {
      kind,
      id: params.get('id') ?? undefined,
      strictDue: params.get('due') === '1',
    };
  }, [params]);

  const [sessionId, setSessionId] = useState<string | null>(null);
  const [queue, setQueue] = useState<PresentedItem[]>([]);
  const [cursor, setCursor] = useState(0);
  const [phase, setPhase] = useState<Phase>('answering');
  const [answer, setAnswer] = useState('');
  const [result, setResult] = useState<AttemptResult | null>(null);
  const [summary, setSummary] = useState<SessionSummary | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const inputRef = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  const presentedAt = useRef<string>(new Date().toISOString());
  const startedTyping = useRef<number>(Date.now());
  const deadline = useRef<number>(Number.POSITIVE_INFINITY);
  /** Cleared whenever the tab is hidden or the field is pasted into. */
  const timingClean = useRef(true);

  const current = queue[cursor] ?? null;
  const hold = useHoldAccent(current?.answerLang, answer, setAnswer, inputRef);

  /* ---------------------------------------------------------------- *
   * Starting
   * ---------------------------------------------------------------- */

  /**
   * Guarded by a ref rather than a cancelled flag: React StrictMode runs this
   * effect twice in development, and a cancelled flag would still have created
   * two server-side sessions — one of them an orphan with no attempts.
   */
  const startedKey = useRef<string | null>(null);

  useEffect(() => {
    const key = JSON.stringify(scope);
    if (startedKey.current === key) return;
    startedKey.current = key;

    void (async () => {
      try {
        // ?minutes= — a link (from the class app, say) asking for a set stretch.
        const minutes = Number(params.get('minutes'));
        const started = await api.startSession(
          scope,
          Number.isFinite(minutes) && minutes >= 1 && minutes <= 120 ? minutes : undefined,
        );
        if (startedKey.current !== key) return; // scope changed while in flight
        if (!started.sessionId) {
          setMessage(started.message ?? 'Nothing to do here.');
          return;
        }
        setSessionId(started.sessionId);
        setQueue(started.queue);
        deadline.current = Date.now() + (started.budgetSeconds ?? 600) * 1000;
      } catch (err) {
        if (startedKey.current === key) setError((err as Error).message);
      }
    })();
  }, [scope]);

  /** A hidden tab means the clock kept running but the person did not. */
  useEffect(() => {
    const onHide = () => {
      if (document.hidden) timingClean.current = false;
    };
    document.addEventListener('visibilitychange', onHide);
    return () => document.removeEventListener('visibilitychange', onHide);
  }, []);

  /**
   * The input never loses focus — including on the very first item, which is
   * the case that matters most and the one a [phase, cursor] dependency list
   * misses: neither changes when the queue arrives, so the input mounted
   * unfocused and the first keystrokes of every session went nowhere.
   */
  const currentId = current?.itemId ?? null;
  useEffect(() => {
    if (phase !== 'feedback') inputRef.current?.focus();
  }, [phase, cursor, currentId]);

  const resetClock = useCallback(() => {
    presentedAt.current = new Date().toISOString();
    startedTyping.current = Date.now();
    timingClean.current = true;
  }, []);

  useEffect(() => {
    resetClock();
  }, [cursor, resetClock]);

  /* ---------------------------------------------------------------- *
   * Finishing
   * ---------------------------------------------------------------- */

  const finish = useCallback(
    async (reason: 'budget' | 'queue_exhausted' | 'abandoned') => {
      if (!sessionId) return;
      try {
        const ended = await api.endSession(sessionId, reason);
        setSummary(ended.summary);
      } catch (err) {
        setError((err as Error).message);
      }
    },
    [sessionId],
  );

  /** The clock is checked between items only — an item in progress finishes. */
  const advance = useCallback(() => {
    const next = cursor + 1;
    if (next >= queue.length) {
      void finish('queue_exhausted');
      return;
    }
    if (Date.now() > deadline.current) {
      void finish('budget');
      return;
    }
    setCursor(next);
    setPhase('answering');
    setAnswer('');
    setResult(null);
  }, [cursor, queue.length, finish]);

  /* ---------------------------------------------------------------- *
   * Answering
   * ---------------------------------------------------------------- */

  const submit = useCallback(
    async (given: string, choiceIndex: number | null) => {
      if (!sessionId || !current || busy) return;
      setBusy(true);
      try {
        const outcome = await api.submitAttempt(sessionId, {
          itemId: current.itemId,
          tier: current.tier,
          attemptIndex: 0,
          given,
          choiceIndex,
          presentedAt: presentedAt.current,
          latencyMs: Date.now() - startedTyping.current,
          inputMethod: choiceIndex !== null ? 'clicked' : 'typed',
          latencyValid: timingClean.current,
        });
        setResult(outcome);

        // A miss at the bottom rung cannot demote, so it comes back later in
        // this same session instead of simply vanishing.
        if (outcome.requeue) {
          setQueue((q) => {
            const copy = [...q];
            const reinsert = Math.min(copy.length, cursor + 4);
            copy.splice(reinsert, 0, current);
            return copy;
          });
        }

        if (outcome.requireRetype) {
          setPhase('retyping');
          setAnswer('');
        } else {
          setPhase('feedback');
        }
      } catch (err) {
        setError((err as Error).message);
      } finally {
        setBusy(false);
      }
    },
    [sessionId, current, busy, cursor],
  );

  /** "I don't know this": shows the answer, sends the item back a rung. */
  const dontKnow = useCallback(async () => {
    if (!sessionId || !current || busy) return;
    setBusy(true);
    try {
      const outcome = await api.dontKnowItem(sessionId, {
        itemId: current.itemId,
        tier: current.tier,
        presentedAt: presentedAt.current,
        latencyMs: Date.now() - startedTyping.current,
      });
      setResult(outcome);
      if (outcome.requeue) {
        setQueue((q) => {
          const copy = [...q];
          copy.splice(Math.min(copy.length, cursor + 4), 0, current);
          return copy;
        });
      }
      if (outcome.requireRetype) {
        setPhase('retyping');
        setAnswer('');
      } else {
        setPhase('feedback');
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }, [sessionId, current, busy, cursor]);

  /** The retype is motor practice; the server never grades it. */
  const submitRetype = useCallback(async () => {
    if (!sessionId || !current || !result) return;
    try {
      await api.submitAttempt(sessionId, {
        itemId: current.itemId,
        tier: current.tier,
        attemptIndex: 1,
        given: answer,
        choiceIndex: null,
        presentedAt: presentedAt.current,
        latencyMs: Date.now() - startedTyping.current,
        inputMethod: 'typed',
        latencyValid: false,
      });
    } catch {
      // A failed practice rep must not cost the session.
    }
    advance();
  }, [sessionId, current, result, answer, advance]);

  /* ---------------------------------------------------------------- *
   * Keyboard
   * ---------------------------------------------------------------- */

  /**
   * One listener on the window rather than on the input, because at the
   * multiple-choice rung there IS no input — binding to it meant "esc"
   * and "enter for the next one" silently did nothing on exactly the screens
   * that have no text field.
   *
   * The handler reads everything through a ref that is refreshed on every
   * render, and the listener itself is registered once. A native window
   * listener sits outside React's event system, so React does not flush a
   * pending effect before delivering the next key: with the listener re-bound
   * in an effect, a fast typist hitting Enter straight after the last letter
   * reached a handler that still saw the previous, empty answer. In an app
   * whose whole point is typing fast, that is the worst place for a stale
   * closure.
   */
  const latest = useRef({ phase, current, answer, advance, submit, submitRetype, dontKnow });
  latest.current = { phase, current, answer, advance, submit, submitRetype, dontKnow };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const { phase, current, answer, advance, submit, submitRetype, dontKnow } = latest.current;

      if (event.key === 'Enter') {
        // A short-answer question is sentences: Shift+Enter is a new line.
        if (event.shiftKey && phase === 'answering' && current?.kind === 'deep') return;
        event.preventDefault();
        if (phase === 'feedback') advance();
        else if (phase === 'retyping') void submitRetype();
        else if (current && !current.choices && answer.trim()) void submit(answer, null);
        return;
      }

      if (event.key === 'Escape' && phase === 'answering') {
        event.preventDefault();
        void dontKnow();
        return;
      }

      // Number keys pick an option without reaching for the mouse.
      if (phase === 'answering' && current?.choices) {
        const index = Number(event.key) - 1;
        if (Number.isInteger(index) && index >= 0 && index < current.choices.length) {
          event.preventDefault();
          void submit(current.choices[index], index);
        }
      }
    };

    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  /* ---------------------------------------------------------------- *
   * Render
   * ---------------------------------------------------------------- */

  if (error) {
    return (
      <div className="column">
        <div className="notice notice--bad">{error}</div>
        <p style={{ marginTop: 16 }}>
          <Link to="/">Back to the library</Link>
        </p>
      </div>
    );
  }

  if (summary) return <Summary summary={summary} />;

  if (message) {
    return (
      <div className="column">
        <div className="empty">
          <h2>{message}</h2>
          <p className="dim">
            {/* A sentence, never a zero. */}
            Nothing is being withheld — there is simply nothing that needs you right now.
          </p>
          <p style={{ marginTop: 20 }}>
            <Link className="button" to="/">
              Back to the library
            </Link>
          </p>
        </div>
      </div>
    );
  }

  if (!current) {
    return (
      <div className="column">
        <p className="dim">Building a session…</p>
      </div>
    );
  }

  const deep = current.kind === 'deep';
  const verdict = result?.verdict;
  const stateClass =
    verdict === 'correct' ? 'is-correct' : verdict === 'almost' ? 'is-almost' : verdict === 'wrong' ? 'is-wrong' : '';

  return (
    <div className="drill">
      <div className="row row--between" style={{ marginBottom: 26 }}>
        <Ladder tier={current.tier} />
        <button className="button button--quiet small" onClick={() => void finish('abandoned')}>
          End session
        </button>
      </div>

      <div className="drill__prompt">{current.prompt}</div>
      <div className="drill__meta">
        <span className="faint small">
          {deep ? 'explain it in a sentence or three' : current.tier === 0 ? 'which one?' : current.tier === 3 ? 'type it' : 'fill it in'}
        </span>
      </div>

      {current.choices ? (
        <div className="drill__choices">
          {current.choices.map((choice, index) => {
            const chosen = result !== null && phase !== 'answering';
            const isAnswer = chosen && choice === result?.expected;
            const isMine = chosen && choice === answerOfRecord(result, choice);
            return (
              <button
                key={choice}
                className={`choice${current.rtl ? ' choice--ar' : ''}${isAnswer ? ' is-correct' : isMine && !isAnswer ? ' is-wrong' : ''}`}
                dir={current.rtl ? 'rtl' : undefined}
                lang={current.answerLang ?? undefined}
                disabled={phase !== 'answering' || busy}
                onClick={() => void submit(choice, index)}
              >
                {choice}
                {current.choiceTranslit?.[choice] ? (
                  <span className="translit" dir="ltr" lang="en">{current.choiceTranslit[choice]}</span>
                ) : null}
              </button>
            );
          })}
        </div>
      ) : deep ? (
        <textarea
          ref={inputRef}
          className={`textarea drill__answer drill__answer--long ${stateClass}`}
          value={answer}
          onChange={(event) => setAnswer(event.target.value)}
          onPaste={() => {
            timingClean.current = false;
          }}
          autoComplete="off"
          spellCheck
          disabled={busy || phase !== 'answering'}
        />
      ) : (
        <>
          <div className="drill__hint">{phase === 'retyping' ? result?.expected : current.hint}</div>
          {phase === 'answering' && current.formsNeeded ? (
            <div className="faint small" style={{ textAlign: 'center' }}>
              {current.formsNeeded === 'one'
                ? 'any one of the forms is enough'
                : 'all the forms, in order, separated by ·'}
            </div>
          ) : null}
          <div style={{ position: 'relative' }}>
          <HoldHint hint={hold.hint} />
          <input
            ref={inputRef}
            {...hold.handlers}
            className={`input drill__answer ${stateClass}`}
            dir={current.rtl ? 'rtl' : 'ltr'}
            lang={current.answerLang ?? undefined}
            value={answer}
            onChange={(event) => setAnswer(event.target.value)}
            onPaste={() => {
              // Pasting is not recall. The answer still counts; the timing does not.
              timingClean.current = false;
            }}
            placeholder={phase === 'retyping' ? 'type it out' : ''}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            disabled={busy}
          />
          </div>
        </>
      )}

      {/* Fixed height: a verdict appearing must not shift anything above it. */}
      <div className={`drill__feedback${deep ? ' drill__feedback--long' : ''}`}>
        {result && phase !== 'answering' && deep ? (
          <DeepFeedback result={result} />
        ) : result && phase !== 'answering' ? (
          <>
            <div className={`verdict verdict--${result.verdict}`}>
              {result.verdict === 'correct'
                ? 'yes'
                : result.verdict === 'almost'
                  ? 'almost — the accents'
                  : result.verdict === 'skip'
                    ? 'later'
                    : result.verdict === 'revealed'
                      ? "that's fine — it goes back a step"
                      : 'not quite'}
            </div>
            {result.verdict !== 'correct' ? (
              <div className={`reveal${current.rtl ? ' reveal--ar' : ''}`} dir={current.rtl ? 'rtl' : undefined} lang={current.answerLang ?? undefined}>
                <Revealed text={result.expected} gaps={result.accentGaps} />
              </div>
            ) : null}
            {result.translit ? <div className="translit translit--reveal">{result.translit}</div> : null}
            {result.note ? <div className="drill__note">{result.note}</div> : null}
          </>
        ) : null}
      </div>

      <div className="drill__actions">
        {phase === 'answering' ? (
          <>
            <button className="button button--quiet" onClick={() => void dontKnow()} disabled={busy}>
              I don't know this
            </button>
            {!current.choices ? (
              <button
                className="button button--primary"
                onClick={() => void submit(answer, null)}
                disabled={busy || !answer.trim()}
              >
                {busy && deep ? 'Marking…' : 'Check'}
              </button>
            ) : null}
          </>
        ) : phase === 'retyping' ? (
          <button className="button button--primary" onClick={() => void submitRetype()}>
            Continue
          </button>
        ) : (
          <button className="button button--primary" onClick={advance}>
            Next
          </button>
        )}
      </div>

      <p className="faint small" style={{ textAlign: 'center', marginTop: 20 }}>
        {phase === 'feedback'
          ? 'enter for the next one'
          : phase === 'retyping'
            ? 'enter to continue'
            : deep
              ? "enter to check · shift-enter for a new line · esc if you don't know it"
              : `${current.choices ? 'press 1–4' : 'enter to check'} · esc if you don't know it`}
      </p>
    </div>
  );
}

/**
 * After a short-answer question: the model answer, always, and which key
 * points the answer covered and missed. A list, never a score.
 */
function DeepFeedback({ result }: { result: AttemptResult }) {
  const unmarked = result.feedback?.unmarked;
  return (
    <div style={{ textAlign: 'left' }}>
      <div className={`verdict verdict--${result.verdict}`} style={{ textAlign: 'center' }}>
        {unmarked
          ? "couldn't mark this one"
          : result.verdict === 'correct'
            ? 'yes'
            : result.verdict === 'almost'
              ? 'partly'
              : result.verdict === 'skip'
                ? 'later'
                : result.verdict === 'revealed'
                  ? "that's fine — it goes back a step"
                  : 'not quite'}
      </div>
      <div className="reveal" style={{ textAlign: 'left', fontSize: 15 }}>
        {result.expected}
      </div>
      {result.feedback && !unmarked && result.feedback.covered.length > 0 ? (
        <ul className="points points--covered">
          {result.feedback.covered.map((point) => (
            <li key={point}>{point}</li>
          ))}
        </ul>
      ) : null}
      {result.feedback && result.feedback.missing.length > 0 ? (
        <>
          {!unmarked ? <div className="faint small" style={{ marginTop: 6 }}>Missing:</div> : null}
          <ul className="points points--missing">
            {result.feedback.missing.map((point) => (
              <li key={point}>{point}</li>
            ))}
          </ul>
        </>
      ) : null}
      {result.note ? <div className="drill__note">{result.note}</div> : null}
    </div>
  );
}

/** Which option the learner actually picked, for colouring it red. */
function answerOfRecord(result: AttemptResult | null, choice: string): string | null {
  if (!result) return null;
  return result.matched === choice ? choice : null;
}

function Revealed({ text, gaps }: { text: string; gaps: number[] }) {
  if (gaps.length === 0) return <>{text}</>;
  const set = new Set(gaps);
  return (
    <>
      {Array.from(text).map((char, index) => (
        <span key={index} className={set.has(index) ? 'reveal__gap' : undefined}>
          {char}
        </span>
      ))}
    </>
  );
}

/**
 * What you saw, in order. Deliberately not a score — the moment this reads
 * "11 of 14", the drill has one.
 */
function Summary({ summary }: { summary: SessionSummary }) {
  return (
    <div className="column">
      <div className="stack">
        <div>
          <h1>Done</h1>
          <p className="dim">That's the session. Here's what came up.</p>
        </div>

        <div className="list">
          {summary.items.map((row, index) => (
            <div className="item-row" key={index}>
              <div className="item-row__main">
                <div className="item-row__term">{row.expected}</div>
                <div className="item-row__gloss">{row.prompt}</div>
              </div>
              <span className={`verdict verdict--${row.verdict} small`}>
                {row.verdict === 'correct'
                  ? 'yes'
                  : row.verdict === 'almost'
                    ? 'almost'
                    : row.verdict === 'skip'
                      ? 'later'
                      : row.verdict === 'revealed'
                        ? "didn't know"
                        : 'missed'}
              </span>
            </div>
          ))}
        </div>

        <div className="row">
          <Link className="button button--primary" to="/">
            Library
          </Link>
          <Link className="button" to="/trends">
            Trends
          </Link>
        </div>
      </div>
    </div>
  );
}

export type { Tier };
