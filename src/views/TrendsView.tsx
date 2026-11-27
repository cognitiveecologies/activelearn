import { useState } from 'react';

import type { Tier } from '../../shared/types.ts';
import { useAppState, useTrends } from '../lib/hooks.ts';

/**
 * The one place progress is visible.
 *
 * Everything here is a trend over weeks, not a count of what is waiting.
 * "Am I getting faster, and is more of it sticking?" is a question worth
 * visiting; "you have 340 cards due" is a question that kills the habit.
 */

const TIER_NAMES: Record<Tier, string> = {
  0: 'Choose it',
  1: 'First and last',
  2: 'First letter',
  3: 'From nothing',
};

export function TrendsView() {
  const { data: state } = useAppState();
  const [window, setWindow] = useState('8w');
  const [deckId, setDeckId] = useState('');
  const { data, isLoading } = useTrends({ window, deckId: deckId || undefined });

  if (isLoading) return <p className="dim">Loading…</p>;
  if (!data) return <p className="dim">No data yet.</p>;

  const answered = data.accuracyByTier.reduce((sum, row) => sum + row.n, 0);

  if (answered === 0) {
    return (
      <div className="column">
        <div className="empty">
          <h2>Nothing to show yet</h2>
          <p>Do a few sessions and this will start to mean something.</p>
        </div>
      </div>
    );
  }

  const free = data.latencyByTier.find((row) => row.tier === 3);
  const freeAccuracy = data.accuracyByTier.find((row) => row.tier === 3);
  const atFree = data.tierDistribution.find((row) => row.tier === 3)?.items ?? 0;
  const totalItems = data.tierDistribution.reduce((sum, row) => sum + row.items, 0);
  const peakWeek = Math.max(1, ...data.attemptsByWeek.map((week) => week.attempts));

  return (
    <div className="column column--wide stack">
      <div className="row row--between row--wrap">
        <div>
          <h1>Trends</h1>
          <p className="dim">{answered} answers over the window.</p>
        </div>
        <div className="row">
          <select className="select" value={deckId} onChange={(event) => setDeckId(event.target.value)} style={{ width: 'auto' }}>
            <option value="">Everything</option>
            {(state?.decks ?? []).map((deck) => (
              <option key={deck.id} value={deck.id}>
                {deck.name}
              </option>
            ))}
          </select>
          <select className="select" value={window} onChange={(event) => setWindow(event.target.value)} style={{ width: 'auto' }}>
            <option value="4w">4 weeks</option>
            <option value="8w">8 weeks</option>
            <option value="26w">6 months</option>
            <option value="52w">A year</option>
          </select>
        </div>
      </div>

      <div className="card">
        <div className="row row--wrap" style={{ gap: 32 }}>
          <div className="stat">
            <span className="stat__value">
              {free && free.medianThinkingMs > 0 ? `${(free.medianThinkingMs / 1000).toFixed(1)}s` : '—'}
            </span>
            <span className="stat__label">Recall time, unaided</span>
          </div>
          <div className="stat">
            <span className="stat__value">
              {freeAccuracy && freeAccuracy.n > 0
                ? `${Math.round(((freeAccuracy.correct + freeAccuracy.almost) / freeAccuracy.n) * 100)}%`
                : '—'}
            </span>
            <span className="stat__label">Right, unaided</span>
          </div>
          <div className="stat">
            <span className="stat__value">{atFree}</span>
            <span className="stat__label">
              {totalItems > 0 ? `of ${totalItems} at free production` : 'at free production'}
            </span>
          </div>
        </div>
        <p className="faint small" style={{ marginTop: 14, marginBottom: 0 }}>
          Thinking time has the typing subtracted, so a long Arabic word and a short French one are comparable.
        </p>
      </div>

      <div className="card">
        <h2 style={{ marginBottom: 12 }}>By rung</h2>
        <table className="data">
          <thead>
            <tr>
              <th>Rung</th>
              <th>Answers</th>
              <th>Right</th>
              <th>Median thinking</th>
            </tr>
          </thead>
          <tbody>
            {data.accuracyByTier.map((row) => {
              const latency = data.latencyByTier.find((l) => l.tier === row.tier);
              const rate = row.n > 0 ? (row.correct + row.almost) / row.n : 0;
              return (
                <tr key={row.tier}>
                  <td>{TIER_NAMES[row.tier]}</td>
                  <td className="dim">{row.n}</td>
                  <td>
                    {row.n > 0 ? (
                      <span className="row" style={{ gap: 8 }}>
                        <span className="bar" style={{ width: 70 }}>
                          <span className="bar__fill bar__fill--good" style={{ width: `${rate * 100}%` }} />
                        </span>
                        <span className="small">{Math.round(rate * 100)}%</span>
                      </span>
                    ) : (
                      <span className="faint">—</span>
                    )}
                  </td>
                  <td className="dim">
                    {latency && latency.n > 0 ? `${(latency.medianThinkingMs / 1000).toFixed(1)}s` : '—'}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <p className="faint small" style={{ marginTop: 10, marginBottom: 0 }}>
          Accuracy is expected to fall as the rungs get harder. That is the ladder working, not you failing.
        </p>
      </div>

      {data.retentionByWeek.length > 0 ? (
        <div className="card">
          <h2 style={{ marginBottom: 4 }}>Retention</h2>
          <p className="dim small" style={{ marginBottom: 12 }}>
            First-try accuracy on items you'd already learned, by how long the gap was.
          </p>
          <table className="data">
            <thead>
              <tr>
                <th>Gap</th>
                <th>Held</th>
                <th>Reviews</th>
              </tr>
            </thead>
            <tbody>
              {collapseBuckets(data.retentionByWeek).map((row) => (
                <tr key={row.bucket}>
                  <td>{row.bucket}</td>
                  <td>
                    <span className="row" style={{ gap: 8 }}>
                      <span className="bar" style={{ width: 70 }}>
                        <span className="bar__fill bar__fill--good" style={{ width: `${row.rate * 100}%` }} />
                      </span>
                      <span className="small">{Math.round(row.rate * 100)}%</span>
                    </span>
                  </td>
                  <td className="dim">{row.n}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="faint small" style={{ marginTop: 10, marginBottom: 0 }}>
            Around 90% is the scheduler working correctly. Much higher and it is being too cautious.
          </p>
        </div>
      ) : null}

      {data.attemptsByWeek.length > 1 ? (
        <div className="card">
          <h2 style={{ marginBottom: 12 }}>Weeks</h2>
          <div className="spark">
            {data.attemptsByWeek.map((week) => (
              <div
                key={week.week}
                className="spark__bar"
                style={{ height: `${(week.attempts / peakWeek) * 100}%` }}
                title={`${week.week}: ${week.attempts} answers, ${week.minutes} min`}
              />
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}

/** One row per interval bucket across the whole window, weighted by volume. */
function collapseBuckets(rows: { intervalBucket: string; firstTryCorrectRate: number; n: number }[]) {
  const order = ['<1d', '1-7d', '7-30d', '30d+'];
  const merged = new Map<string, { bucket: string; weighted: number; n: number }>();
  for (const row of rows) {
    const existing = merged.get(row.intervalBucket) ?? { bucket: row.intervalBucket, weighted: 0, n: 0 };
    existing.weighted += row.firstTryCorrectRate * row.n;
    existing.n += row.n;
    merged.set(row.intervalBucket, existing);
  }
  return [...merged.values()]
    .map((row) => ({ bucket: row.bucket, rate: row.n > 0 ? row.weighted / row.n : 0, n: row.n }))
    .sort((a, b) => order.indexOf(a.bucket) - order.indexOf(b.bucket));
}
