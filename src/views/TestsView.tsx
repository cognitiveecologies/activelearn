import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';

import * as api from '../lib/api.ts';
import { useAppState } from '../lib/hooks.ts';

/**
 * Where tests are sat. The optional class app sets them, and they wait here
 * with the date they are due, until they are sat. The marks go back to the
 * class app by themselves. Only shown when a class app is configured.
 *
 * A due date and a score are allowed here and nowhere else in the app: this
 * is test mode, where a number is the point. There is still no count of what
 * is outstanding and no streak.
 */
export function TestsView() {
  const { data: state } = useAppState();
  const pending = useQuery({ queryKey: ['scheduled-tests', 'pending'], queryFn: () => api.getScheduledTests('pending') });
  const sat = useQuery({ queryKey: ['tests-sat'], queryFn: () => api.getTestsSat(20) });
  const scheduledSat = useQuery({ queryKey: ['scheduled-tests', 'sat'], queryFn: () => api.getScheduledTests('sat') });

  const className = (id: string) => state?.classes.find((c) => c.id === id)?.name ?? id;
  const titleFor = (testId: string) => scheduledSat.data?.find((s) => s.testId === testId)?.title ?? null;
  const today = new Date().toISOString().slice(0, 10);
  const when = (iso: string) =>
    new Date(`${iso}T12:00:00`).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });

  return (
    <div className="column stack">
      <div>
        <h1>Tests</h1>
        <p className="dim">
          Set by your classes in the class app. Each mark goes back to its own class.
        </p>
      </div>

      <h2 className="eyebrow">Set for you</h2>
      {pending.data && pending.data.length === 0 ? (
        <div className="empty"><p>Nothing set. When a class asks for a test, it appears here.</p></div>
      ) : null}
      {(pending.data ?? []).map((t) => (
        <div className="card stack" key={t.id} style={{ gap: 8 }}>
          <div className="row row--between row--wrap">
            <div>
              <div className="eyebrow">{className(t.schoolClassId)} · {t.kind}</div>
              <h2 style={{ margin: '2px 0 0' }}>{t.title}</h2>
            </div>
            {t.dueDate ? (
              <span className={t.dueDate < today ? 'notice notice--bad small' : 'dim small'} style={{ margin: 0 }}>
                {t.dueDate < today ? 'was due' : 'due'} {when(t.dueDate)}
              </span>
            ) : null}
          </div>
          {t.note ? <p className="dim small" style={{ margin: 0 }}>{t.note}</p> : null}
          <div className="row row--wrap">
            {t.ready ? (
              <Link className="button button--primary" to={`/test?scheduled=${t.id}`}>Sit it</Link>
            ) : (
              <span className="faint small">
                Not ready yet — the words it covers are still being learned. Keep drilling them.
              </span>
            )}
            <span className="faint small">{t.itemCount} questions</span>
          </div>
        </div>
      ))}

      <h2 className="eyebrow" style={{ marginTop: 18 }}>Sat</h2>
      {sat.data && sat.data.length === 0 ? <p className="faint small">Nothing sat yet.</p> : null}
      {sat.data && sat.data.length > 0 ? (
        <div className="card">
          <table className="data">
            <thead>
              <tr><th>Class</th><th>Test</th><th>Mark</th><th>Class app</th></tr>
            </thead>
            <tbody>
              {sat.data.map((t) => (
                <tr key={t.id}>
                  <td>{className(t.schoolClassId)}</td>
                  <td className="dim">
                    {titleFor(t.id) ?? 'Sat by choice'}
                    <div className="faint small">
                      {t.submittedAt ? new Date(t.submittedAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) : ''}
                    </div>
                  </td>
                  <td>{t.score !== null ? `${(t.score * 10).toFixed(1)}/10` : '—'}</td>
                  <td className="faint small">{t.postedAt ? 'sent' : t.postError ? 'not sent — open to retry' : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      <p className="faint small">
        <Link to="/test">Sit a test of your own choosing</Link> — drawn from anything a class already has at the top two rungs.
      </p>
    </div>
  );
}
