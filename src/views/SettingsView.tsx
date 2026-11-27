import { useEffect, useState } from 'react';

import type { Settings } from '../../shared/types.ts';
import { useAppState, useHealth, useSaveSettings, useSyncClasses } from '../lib/hooks.ts';

export function SettingsView() {
  const { data: state } = useAppState();
  const { data: health } = useHealth();
  const save = useSaveSettings();
  const sync = useSyncClasses();
  const [draft, setDraft] = useState<Settings | null>(null);

  useEffect(() => {
    if (state?.settings && !draft) setDraft(state.settings);
  }, [state, draft]);

  if (!draft) return <p className="dim">Loading…</p>;

  const set = <K extends keyof Settings>(key: K, value: Settings[K]) => {
    setDraft({ ...draft, [key]: value });
    save.mutate({ [key]: value } as Partial<Settings>);
  };

  return (
    <div className="column stack">
      <h1>Settings</h1>

      <div className="card stack">
        <h2>Sessions</h2>
        <div className="field">
          <label htmlFor="budget">Session length — {draft.budgetMinutes} minutes</label>
          <input
            id="budget"
            type="range"
            min={2}
            max={40}
            value={draft.budgetMinutes}
            onChange={(event) => set('budgetMinutes', Number(event.target.value))}
          />
          <span className="faint small">
            A session is a time budget, not a number of items. Reviews that are due come first; leftover time goes to words you haven't met, and only once those run out does it pull revision forward. When the time is up, the rest is not today's problem.
          </span>
        </div>

      </div>

      <div className="card stack">
        <h2>Grading</h2>
        <label className="check">
          <input
            type="checkbox"
            checked={draft.strictAccents}
            onChange={(event) => set('strictAccents', event.target.checked)}
          />
          Accents must be exact
        </label>
        <span className="faint small">
          Off, a missing accent counts as "almost" and you retype it. On, it is simply wrong. Arabic is unaffected —
          undiacritized spelling is always accepted there, because that is how Arabic is written.
        </span>

        <label className="check" style={{ marginTop: 10 }}>
          <input
            type="checkbox"
            checked={draft.aiJudge}
            onChange={(event) => set('aiJudge', event.target.checked)}
            disabled={!health?.aiAvailable}
          />
          Judge open answers on meaning
        </label>
        <span className="faint small">
          {health?.aiAvailable
            ? 'Runs on your Claude subscription. Only affects decks whose answers are phrases in your own words. Exact-term decks are always compared directly.'
            : "Claude isn't available (Claude Code not signed in, no API key), so open answers fall back to exact comparison."}
        </span>

        <label className="check" style={{ marginTop: 10 }}>
          <input
            type="checkbox"
            checked={draft.showShapeAtFree}
            onChange={(event) => set('showShapeAtFree', event.target.checked)}
          />
          Show the word count at the top rung
        </label>
        <span className="faint small">Off by default — it is still a scaffold.</span>
      </div>

      {state?.classApp ? (
      <div className="card stack">
        <h2>Class app</h2>
        <div className="row row--between">
          <div>
            <p style={{ marginBottom: 2 }}>
              {health?.schoolReachable ? 'Connected' : 'Not reachable'}
              <span className="faint small"> · {state?.classes.length ?? 0} classes cached</span>
            </p>
            <span className="faint small">
              Drills never post a mark. Only sitting a test does, and it goes to the subject's own class.
            </span>
          </div>
          <button className="button" onClick={() => sync.mutate()} disabled={sync.isPending}>
            {sync.isPending ? 'Syncing…' : 'Sync classes'}
          </button>
        </div>
        {sync.data && !sync.data.synced ? (
          <div className="notice notice--bad">
            {sync.data.error} — the cached list is still being used.
          </div>
        ) : null}

        <div className="field">
          <label htmlFor="pool">Smallest pool a test may draw from — {draft.minTestPool}</label>
          <input
            id="pool"
            type="range"
            min={5}
            max={60}
            value={draft.minTestPool}
            onChange={(event) => set('minTestPool', Number(event.target.value))}
          />
          <span className="faint small">A mark drawn from four items is not one to act on.</span>
        </div>
      </div>
      ) : null}
    </div>
  );
}
