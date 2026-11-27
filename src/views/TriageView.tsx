import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';

import type { TriageCandidate } from '../../shared/types.ts';
import type { TriageFilter } from '../lib/api.ts';
import { useAppState, useBulkTriage, useDeck, useTriage, useTriageCount, useTriageDecision } from '../lib/hooks.ts';

/**
 * The gate.
 *
 * Importing something does not make it drillable — promotion is an explicit
 * act. A bad chapter that slipped straight into rotation would quietly shape
 * months of scheduling before you noticed.
 *
 * `?job=<id>` narrows the screen to one imported document, grouped by lesson,
 * with ways to keep a whole lesson or only its most important items.
 */
export function TriageView() {
  const [params] = useSearchParams();
  const jobId = params.get('job') ?? undefined;
  const filter: TriageFilter = jobId ? { jobId } : {};
  const { data, isLoading, error } = useTriage(filter, jobId ? 500 : 200);
  const { data: count } = useTriageCount(filter);
  const { data: state } = useAppState();
  const decide = useTriageDecision();
  const bulk = useBulkTriage();
  const [editing, setEditing] = useState<TriageCandidate | null>(null);

  const candidates = data ?? [];
  // A document's lessons are units of one deck; their names come from it.
  const { data: deck } = useDeck(jobId ? candidates[0]?.deckId : undefined);

  if (isLoading) return <p className="dim">Loading…</p>;
  // A failed load is not an empty queue.
  if (error) return <div className="column notice notice--bad">Couldn't load triage: {(error as Error).message}</div>;

  // The screen loads a page of rows; the real number waiting can be far larger.
  const waiting = Math.max(candidates.length, count?.count ?? (jobId ? 0 : state?.triagePending ?? 0));

  if (candidates.length === 0) {
    return (
      <div className="column">
        <div className="empty">
          <h2>Nothing waiting</h2>
          <p>{jobId ? 'Everything from that document has been dealt with.' : "Everything you've imported has been dealt with."}</p>
          <Link className="button" to={jobId ? '/triage' : '/'} style={{ marginTop: 12 }}>
            {jobId ? 'All of triage' : 'Back to the library'}
          </Link>
        </div>
      </div>
    );
  }

  const keepAll = (extra: TriageFilter = {}) => bulk.mutate({ all: true, filter: { ...filter, ...extra }, action: 'promote' });
  const hasImportance = candidates.some((c) => c.importance !== null);

  // Grouped by lesson when the screen is one document; flat otherwise.
  const groups: { unitId: string | null; name: string | null; rows: TriageCandidate[] }[] = [];
  if (jobId) {
    const unitNames = new Map((deck?.units ?? []).map((u) => [u.id, u.name]));
    for (const candidate of candidates) {
      let group = groups.find((g) => g.unitId === candidate.unitId);
      if (!group) {
        group = { unitId: candidate.unitId, name: candidate.unitId ? unitNames.get(candidate.unitId) ?? 'Lesson' : 'No lesson', rows: [] };
        groups.push(group);
      }
      group.rows.push(candidate);
    }
  } else {
    groups.push({ unitId: null, name: null, rows: candidates });
  }

  return (
    <div className="column column--wide stack">
      <div className="row row--between">
        <div>
          <h1>Triage</h1>
          <p className="dim">
            {waiting} waiting{waiting > candidates.length ? ` — showing the first ${candidates.length}` : ''}
            {jobId && deck ? ` from ${deck.deck.name}` : ''}. Nothing enters rotation until you keep it.
            {jobId ? (
              <>
                {' '}
                <Link to="/triage">Show everything</Link>
              </>
            ) : null}
          </p>
        </div>
        <div className="row">
          {hasImportance ? (
            <button
              className="button"
              onClick={() => keepAll({ minImportance: 4 })}
              disabled={bulk.isPending}
              title="Keep only the items rated 4 or 5 out of 5 for importance"
            >
              Keep importance 4+
            </button>
          ) : null}
          <button className="button" onClick={() => keepAll()} disabled={bulk.isPending}>
            {bulk.isPending ? 'Keeping…' : `Keep all ${waiting}`}
          </button>
        </div>
      </div>

      {candidates.some((c) => c.kind === 'deep') ? (
        <p className="faint small" style={{ margin: 0 }}>
          Short-answer questions stay locked after you keep them, until every term they build on can be typed from nothing.
        </p>
      ) : null}

      {groups.map((group) => (
        <div key={group.unitId ?? 'none'}>
          {group.name ? (
            <div className="lesson-head">
              <h2>{group.name}</h2>
              <div className="row">
                {group.unitId && hasImportance ? (
                  <button
                    className="button button--quiet small"
                    onClick={() => keepAll({ unitId: group.unitId!, minImportance: 4 })}
                    disabled={bulk.isPending}
                  >
                    Keep importance 4+
                  </button>
                ) : null}
                {group.unitId ? (
                  <button className="button small" onClick={() => keepAll({ unitId: group.unitId! })} disabled={bulk.isPending}>
                    Keep this lesson
                  </button>
                ) : null}
              </div>
            </div>
          ) : null}
          <div className="list">
            {group.rows.map((candidate) => (
              <CandidateRow
                key={candidate.id}
                candidate={candidate}
                onEdit={() => setEditing(candidate)}
                onDrop={() => decide.mutate({ id: candidate.id, action: 'reject' })}
                onKeep={() => decide.mutate({ id: candidate.id, action: 'promote' })}
              />
            ))}
          </div>
        </div>
      ))}

      {editing ? <EditDialog candidate={editing} onClose={() => setEditing(null)} /> : null}
    </div>
  );
}

function Importance({ value }: { value: number }) {
  return (
    <span className="importance" title={`Importance ${value} of 5`}>
      {'●'.repeat(value)}
      <span style={{ opacity: 0.3 }}>{'●'.repeat(5 - value)}</span>
    </span>
  );
}

function CandidateRow({
  candidate,
  onEdit,
  onDrop,
  onKeep,
}: {
  candidate: TriageCandidate;
  onEdit: () => void;
  onDrop: () => void;
  onKeep: () => void;
}) {
  const deep = candidate.kind === 'deep';
  return (
    <div className="item-row">
      <div className="item-row__main">
        {deep ? (
          <>
            <div className="item-row__term">{candidate.gloss}</div>
            <div className="item-row__gloss">{candidate.term}</div>
            {candidate.keyPoints.length > 0 ? (
              <ul className="points">
                {candidate.keyPoints.map((point) => (
                  <li key={point}>{point}</li>
                ))}
              </ul>
            ) : null}
            {candidate.buildsOn.length > 0 ? (
              <div className="faint small">Unlocks after: {candidate.buildsOn.join(', ')}</div>
            ) : null}
          </>
        ) : (
          <>
            <div className="item-row__term">{candidate.term}</div>
            {candidate.translit ? <div className="faint small">{candidate.translit}</div> : null}
            <div className="item-row__gloss">{candidate.gloss}</div>
            {candidate.aliases.length > 0 ? <div className="faint small">Also: {candidate.aliases.join(', ')}</div> : null}
            {candidate.note ? <div className="faint small">{candidate.note}</div> : null}
          </>
        )}
      </div>
      {deep ? <span className="chip chip--accent">short answer</span> : candidate.category ? <span className="chip">{candidate.category}</span> : null}
      {candidate.importance !== null ? <Importance value={candidate.importance} /> : null}
      {candidate.duplicateOfFactId ? (
        <span className="chip" title="You already have this one">
          already have
        </span>
      ) : null}
      {candidate.aiConfidence !== null && candidate.importance === null ? (
        <span className="chip">{Math.round(candidate.aiConfidence * 100)}%</span>
      ) : null}
      <button className="button button--quiet small" onClick={onEdit}>
        Edit
      </button>
      <button className="button button--quiet button--danger small" onClick={onDrop}>
        Drop
      </button>
      <button className="button small" onClick={onKeep}>
        Keep
      </button>
    </div>
  );
}

/** Edits are applied before the item is created, not patched on afterwards. */
function EditDialog({ candidate, onClose }: { candidate: TriageCandidate; onClose: () => void }) {
  const decide = useTriageDecision();
  const deep = candidate.kind === 'deep';
  const [term, setTerm] = useState(candidate.term);
  const [gloss, setGloss] = useState(candidate.gloss);
  const [note, setNote] = useState(candidate.note ?? '');
  const [aliases, setAliases] = useState(candidate.aliases.join('; '));
  const [points, setPoints] = useState(candidate.keyPoints.join('\n'));

  const keyPoints = points
    .split('\n')
    .map((p) => p.trim())
    .filter(Boolean);

  const save = async () => {
    await decide.mutateAsync({
      id: candidate.id,
      action: 'promote',
      edits: deep
        ? { term: term.trim(), gloss: gloss.trim(), keyPoints }
        : {
            term: term.trim(),
            gloss: gloss.trim(),
            note: note.trim() || null,
            aliases: aliases
              .split(';')
              .map((a) => a.trim())
              .filter(Boolean),
          },
    });
    onClose();
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(event) => event.stopPropagation()}>
        <h2 className="modal__title">Edit before keeping</h2>

        {deep ? (
          <>
            <div className="modal-row field">
              <label htmlFor="t-gloss">Question</label>
              <input id="t-gloss" className="input" value={gloss} onChange={(event) => setGloss(event.target.value)} autoFocus />
            </div>
            <div className="modal-row field">
              <label htmlFor="t-term">Model answer, shown after you answer</label>
              <textarea
                id="t-term"
                className="textarea"
                style={{ minHeight: 90, fontFamily: 'var(--font)', fontSize: 14 }}
                value={term}
                onChange={(event) => setTerm(event.target.value)}
              />
            </div>
            <div className="modal-row field">
              <label htmlFor="t-points">Key points it's marked on, one per line</label>
              <textarea
                id="t-points"
                className="textarea"
                style={{ minHeight: 90, fontFamily: 'var(--font)', fontSize: 14 }}
                value={points}
                onChange={(event) => setPoints(event.target.value)}
              />
            </div>
          </>
        ) : (
          <>
            <div className="modal-row field">
              <label htmlFor="t-term">Answer</label>
              <input id="t-term" className="input" value={term} onChange={(event) => setTerm(event.target.value)} autoFocus />
            </div>
            <div className="modal-row field">
              <label htmlFor="t-gloss">Question</label>
              <input id="t-gloss" className="input" value={gloss} onChange={(event) => setGloss(event.target.value)} />
            </div>
            <div className="modal-row field">
              <label htmlFor="t-alias">Also accept</label>
              <input
                id="t-alias"
                className="input"
                value={aliases}
                onChange={(event) => setAliases(event.target.value)}
                placeholder="separated by semicolons"
              />
            </div>
            <div className="modal-row field">
              <label htmlFor="t-note">Note, shown after you answer</label>
              <input id="t-note" className="input" value={note} onChange={(event) => setNote(event.target.value)} />
            </div>
          </>
        )}

        <div className="modal-actions">
          <button className="button button--quiet" onClick={onClose}>
            Cancel
          </button>
          <button
            className="button button--primary"
            onClick={() => void save()}
            disabled={!term.trim() || !gloss.trim() || (deep && keyPoints.length === 0)}
          >
            Keep it
          </button>
        </div>
      </div>
    </div>
  );
}
