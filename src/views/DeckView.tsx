import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';

import type { Tier, UnitSummary } from '../../shared/types.ts';
import type { QuickEntry } from '../lib/api.ts';
import { Ladder } from '../components/Ladder.tsx';
import {
  useAppState,
  useCreateUnit,
  useDeck,
  useDeleteUnit,
  useDraftQuickAdd,
  useExtractProse,
  useHealth,
  useImportCsv,
  useItemAction,
  useItems,
  useMoveDeck,
  useRenameUnit,
  useSaveQuickAdd,
} from '../lib/hooks.ts';

/** One deck: what is in it, how far up the ladder it has got, and how to add more. */
export function DeckView() {
  const { id } = useParams<{ id: string }>();
  const { data, isLoading } = useDeck(id);
  const { data: items } = useItems({ deckId: id, limit: 300 });
  const [importing, setImporting] = useState(false);
  const [extracting, setExtracting] = useState(false);
  const [quickAdding, setQuickAdding] = useState(false);
  const [addingUnit, setAddingUnit] = useState(false);
  const { data: health } = useHealth();
  const [query, setQuery] = useState('');
  const [unitFilter, setUnitFilter] = useState('');
  const action = useItemAction();
  const { data: appState } = useAppState();
  const move = useMoveDeck();

  if (isLoading) return <p className="dim">Loading…</p>;
  if (!data) return <p className="dim">No such deck.</p>;

  const { deck, units } = data;
  const domain = appState?.domains.find((d) => d.id === deck.domainId) ?? null;
  const unitName = new Map(units.map((u) => [u.id, u.name]));
  const shown = (items ?? []).filter(
    (item) =>
      (!query ||
        item.expected.toLowerCase().includes(query.toLowerCase()) ||
        item.prompt.toLowerCase().includes(query.toLowerCase())) &&
      (!unitFilter || item.unitId === unitFilter),
  );

  return (
    <div className="column column--wide stack">
      <div className="row row--between">
        <div>
          <Link
            to={domain ? `/domain/${domain.id}` : '/'}
            className="eyebrow"
            style={{ textDecoration: 'none' }}
          >
            ← {domain ? domain.name : 'Library'}
          </Link>
          <h1>{deck.name}</h1>
          <p className="dim">
            {items?.length ?? 0} {items?.length === 1 ? 'item' : 'items'}
            {deck.langB ? ` · answers in ${deck.langB}` : ''}
          </p>
        </div>
        <div className="row">
          <select
            className="select"
            aria-label="Domain"
            value={deck.domainId ?? ''}
            disabled={move.isPending}
            onChange={(event) => move.mutate({ id: deck.id, domainId: event.target.value || null })}
          >
            <option value="">Unsorted</option>
            {(appState?.domains ?? []).map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </select>
          <button className="button button--primary" onClick={() => setQuickAdding(true)}>
            Quick add
          </button>
          <button
            className="button"
            onClick={() => setExtracting(true)}
            disabled={!health?.aiAvailable}
            title={health?.aiAvailable ? 'Have Claude draft questions from pasted notes' : "Claude isn't available (sign in to Claude Code or set an API key)"}
          >
            Paste notes
          </button>
          <button className="button" onClick={() => setImporting(true)}>
            Import CSV
          </button>
          {(items?.length ?? 0) > 0 ? (
            <Link className="button button--primary" to={`/drill?scope=deck&id=${deck.id}`}>
              Revise
            </Link>
          ) : null}
        </div>
      </div>

      <div className="card stack">
        <div className="row row--between">
          <div>
            <h2>Lessons</h2>
            <p className="dim small" style={{ marginTop: 2 }}>
              A named slice of this deck — a particular book, a term's worth of material. Practising a lesson stays
              inside it; the "Revise" button above always covers every lesson.
            </p>
          </div>
          {!addingUnit ? (
            <button className="button button--quiet small" onClick={() => setAddingUnit(true)}>
              New lesson
            </button>
          ) : null}
        </div>

        {addingUnit ? (
          <NewLessonRow deckId={deck.id} onDone={() => setAddingUnit(false)} />
        ) : units.length === 0 ? (
          <p className="faint small">None yet — everything here is just "the whole deck" until you add one.</p>
        ) : null}

        {units.length > 0 ? (
          <div className="list">
            {units.map((unit) => (
              <UnitRow key={unit.id} unit={unit} />
            ))}
          </div>
        ) : null}
      </div>

      {(items?.length ?? 0) === 0 ? (
        <div className="empty">
          <h2>Nothing in here yet</h2>
          <p>Import a CSV of terms and their meanings. You'll approve each one before it enters rotation.</p>
          <button className="button button--primary" onClick={() => setImporting(true)} style={{ marginTop: 12 }}>
            Import CSV
          </button>
        </div>
      ) : (
        <>
          <div className="row">
            <input
              className="input"
              placeholder="Search this deck"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            {units.length > 0 ? (
              <select
                className="select"
                style={{ width: 'auto' }}
                value={unitFilter}
                onChange={(event) => setUnitFilter(event.target.value)}
              >
                <option value="">All lessons</option>
                {units.map((unit) => (
                  <option key={unit.id} value={unit.id}>
                    {unit.name}
                  </option>
                ))}
              </select>
            ) : null}
          </div>
          <div className="list">
            {shown.map((item) => (
              <div className="item-row" key={item.id}>
                <Ladder tier={item.tier as Tier} />
                <div className="item-row__main">
                  <div className="item-row__term" dir={deck.rtlAnswer ? 'rtl' : 'ltr'}>
                    {item.expected}
                  </div>
                  <div className="item-row__gloss">{item.prompt}</div>
                </div>
                {item.unitId && unitName.has(item.unitId) ? <span className="chip">{unitName.get(item.unitId)}</span> : null}
                {item.kind === 'deep' ? <span className="chip chip--accent">short answer</span> : null}
                {item.suspendedAt ? (
                  item.suspendReason === 'prereq' ? (
                    <span className="chip" title="Unlocks once the terms it builds on are learned (a conjugated form: once its verb is past multiple choice)">
                      locked
                    </span>
                  ) : (
                    <span className="chip">suspended</span>
                  )
                ) : null}
                <button
                  className="button button--quiet small"
                  title="Back to the bottom rung and a fresh schedule"
                  onClick={() => action.mutate({ id: item.id, action: 'reset' })}
                >
                  Reset
                </button>
                <button
                  className="button button--quiet button--danger small"
                  onClick={() => action.mutate({ id: item.id, action: 'archive' })}
                >
                  Remove
                </button>
              </div>
            ))}
          </div>
        </>
      )}

      {quickAdding ? (
        <QuickAddDialog deckId={deck.id} deckName={deck.name} units={units} onClose={() => setQuickAdding(false)} />
      ) : null}
      {extracting ? (
        <ExtractDialog deckId={deck.id} deckName={deck.name} units={units} onClose={() => setExtracting(false)} />
      ) : null}
      {importing ? <ImportDialog deckId={deck.id} isIrish={(deck.langB ?? deck.langA ?? '').toLowerCase().startsWith('ga')} units={units} onClose={() => setImporting(false)} /> : null}
    </div>
  );
}

/** Inline "new lesson" control — a name and nothing else. */
function NewLessonRow({ deckId, onDone }: { deckId: string; onDone: () => void }) {
  const createUnit = useCreateUnit();
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    if (!name.trim()) return;
    setError(null);
    try {
      await createUnit.mutateAsync({ deckId, name: name.trim() });
      onDone();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <div className="stack">
      <div className="row">
        <input
          className="input"
          autoFocus
          placeholder="e.g. Book 2, or Michaelmas vocab"
          value={name}
          onChange={(event) => setName(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') void submit();
            if (event.key === 'Escape') onDone();
          }}
        />
        <button className="button button--primary" onClick={() => void submit()} disabled={!name.trim() || createUnit.isPending}>
          Add
        </button>
        <button className="button button--quiet" onClick={onDone}>
          Cancel
        </button>
      </div>
      {error ? <div className="notice notice--bad">{error}</div> : null}
    </div>
  );
}

function UnitRow({ unit }: { unit: UnitSummary }) {
  const rename = useRenameUnit();
  const del = useDeleteUnit();
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(unit.name);

  const save = async () => {
    if (name.trim() && name.trim() !== unit.name) await rename.mutateAsync({ id: unit.id, name: name.trim() });
    setEditing(false);
  };

  return (
    <div className="item-row">
      <div className="item-row__main">
        {editing ? (
          <input
            className="input"
            autoFocus
            value={name}
            onChange={(event) => setName(event.target.value)}
            onBlur={() => void save()}
            onKeyDown={(event) => {
              if (event.key === 'Enter') void save();
              if (event.key === 'Escape') {
                setName(unit.name);
                setEditing(false);
              }
            }}
          />
        ) : (
          <button className="item-row__term" style={{ all: 'unset', cursor: 'text' }} onClick={() => setEditing(true)}>
            {unit.name}
          </button>
        )}
        <div className="item-row__gloss">
          {unit.itemCount} {unit.itemCount === 1 ? 'item' : 'items'}
        </div>
      </div>
      {unit.pendingTriage > 0 ? <span className="chip chip--accent">{unit.pendingTriage} to triage</span> : null}
      {unit.itemCount > 0 ? (
        <Link className="button small" to={`/drill?scope=unit&id=${unit.id}`}>
          Practice
        </Link>
      ) : null}
      <button
        className="button button--quiet button--danger small"
        title="Items stay in the deck; they just stop belonging to this lesson"
        onClick={() => del.mutate(unit.id)}
      >
        Remove
      </button>
    </div>
  );
}

interface ImportDialogProps {
  deckId: string;
  isIrish: boolean;
  units: UnitSummary[];
  onClose: () => void;
}

function ImportDialog({ deckId, isIrish, units, onClose }: ImportDialogProps) {
  const runImport = useImportCsv();
  const [csv, setCsv] = useState('');
  const [hasHeader, setHasHeader] = useState(true);
  const [merge, setMerge] = useState(true);
  const [allNouns, setAllNouns] = useState(false);
  const [unitId, setUnitId] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{
    candidates: number;
    duplicates: number;
    previouslyRejected: number;
    alreadyPending: number;
    merged: number;
  } | null>(null);

  const submit = async () => {
    setError(null);
    try {
      const result = await runImport.mutateAsync({
        deckId,
        csv,
        hasHeader,
        mergeSameMeaning: merge,
        irishNouns: allNouns ? 'all' : 'marked',
        unitId: unitId || null,
        sourceName: name || null,
      });
      setDone(result);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    setName(file.name);
    setCsv(await file.text());
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(event) => event.stopPropagation()}>
        <h2 className="modal__title">Import</h2>

        {done ? (
          <>
            <p>
              {done.candidates} {done.candidates === 1 ? 'row' : 'rows'} added to triage.
            </p>
            <ul className="dim small">
              {done.merged > 0 ? <li>{done.merged} shared a meaning with another row and now count as alternatives.</li> : null}
              {done.duplicates > 0 ? (
                <li>
                  {done.duplicates} already {done.duplicates === 1 ? 'exists' : 'exist'} elsewhere in this deck —
                  keeping {done.duplicates === 1 ? 'it' : 'them'} in triage links the existing entry into this lesson
                  instead of duplicating it.
                </li>
              ) : null}
              {done.alreadyPending > 0 ? <li>{done.alreadyPending} were already waiting in triage.</li> : null}
              {done.previouslyRejected > 0 ? (
                <li>{done.previouslyRejected} you rejected before, so they weren't offered again.</li>
              ) : null}
            </ul>
            <div className="modal-actions">
              <button className="button button--quiet" onClick={onClose}>
                Close
              </button>
              <Link className="button button--primary" to="/triage" onClick={onClose}>
                Go to triage
              </Link>
            </div>
          </>
        ) : (
          <>
            <div className="modal-row field">
              <label htmlFor="csv-file">File</label>
              <input
                id="csv-file"
                className="input"
                type="file"
                accept=".csv,.tsv,.txt"
                onChange={(event) => void onFile(event.target.files?.[0])}
              />
            </div>

            <div className="modal-row field">
              <label htmlFor="csv-text">…or paste it</label>
              <textarea
                id="csv-text"
                className="textarea"
                value={csv}
                onChange={(event) => setCsv(event.target.value)}
                placeholder={'Term,Meaning\neau,water\npain,bread'}
              />
              <span className="faint small">
                The columns are detected from the header. Alternative answers go in one cell, separated by semicolons.
              </span>
            </div>

            {units.length > 0 ? (
              <div className="modal-row field">
                <label htmlFor="csv-unit">Lesson</label>
                <select id="csv-unit" className="select" value={unitId} onChange={(event) => setUnitId(event.target.value)}>
                  <option value="">Whole deck — no particular lesson</option>
                  {units.map((unit) => (
                    <option key={unit.id} value={unit.id}>
                      {unit.name}
                    </option>
                  ))}
                </select>
                <span className="faint small">
                  A word already elsewhere in this deck won't be duplicated — it's linked into this lesson too.
                </span>
              </div>
            ) : null}

            <label className="check modal-row">
              <input type="checkbox" checked={hasHeader} onChange={(event) => setHasHeader(event.target.checked)} />
              First row is a header
            </label>
            <label className="check modal-row">
              <input type="checkbox" checked={merge} onChange={(event) => setMerge(event.target.checked)} />
              Words with the same meaning are alternatives — accept any of them
            </label>
            {isIrish ? (
              <>
                <div className="faint small modal-row">
                  Rows tagged nm / nf (or noun) get their article and eclipsis forms, and a word that arrives already
                  lenited or eclipsed is traced back to its dictionary form.
                </div>
                <label className="check modal-row">
                  <input type="checkbox" checked={allNouns} onChange={(event) => setAllNouns(event.target.checked)} />
                  Every row is a noun, tagged or not (gender is guessed from the ending, or left out)
                </label>
              </>
            ) : null}

            {error ? <div className="notice notice--bad">{error}</div> : null}

            <div className="modal-actions">
              <button className="button button--quiet" onClick={onClose}>
                Cancel
              </button>
              <button
                className="button button--primary"
                onClick={() => void submit()}
                disabled={!csv.trim() || runImport.isPending}
              >
                Import
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

/**
 * Extraction from prose. Nothing happens until the button is pressed, and the
 * result goes to triage — Claude drafts, you decide.
 */
interface ExtractDialogProps {
  deckId: string;
  deckName: string;
  units: UnitSummary[];
  onClose: () => void;
}

function ExtractDialog({ deckId, deckName, units, onClose }: ExtractDialogProps) {
  const extract = useExtractProse();
  const [text, setText] = useState('');
  const [focus, setFocus] = useState('');
  const [unitId, setUnitId] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ candidates: number; dropped: number; duplicates: number } | null>(null);

  const run = async () => {
    setError(null);
    try {
      setDone(await extract.mutateAsync({ deckId, text, focus: focus.trim() || null, unitId: unitId || null }));
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <div className="modal-backdrop" onClick={extract.isPending ? undefined : onClose}>
      <div className="modal" onClick={(event) => event.stopPropagation()}>
        <h2 className="modal__title">Paste notes into {deckName}</h2>

        {done ? (
          <>
            <p>
              Claude drafted {done.candidates} {done.candidates === 1 ? 'question' : 'questions'}. None are in
              rotation yet.
            </p>
            {done.dropped > 0 || done.duplicates > 0 ? (
              <p className="dim small">
                {done.dropped > 0 ? `${done.dropped} discarded (answer leaked into the question, or too long). ` : ''}
                {done.duplicates > 0 ? `${done.duplicates} you already have, flagged.` : ''}
              </p>
            ) : null}
            <div className="modal-actions">
              <button className="button button--quiet" onClick={onClose}>
                Close
              </button>
              <Link className="button button--primary" to="/triage" onClick={onClose}>
                Review in triage
              </Link>
            </div>
          </>
        ) : (
          <>
            <div className="modal-row field">
              <label htmlFor="prose">Notes, a chapter, a lecture transcript</label>
              <textarea
                id="prose"
                className="textarea"
                style={{ minHeight: 200, fontFamily: 'var(--font)', fontSize: 14 }}
                value={text}
                onChange={(event) => setText(event.target.value)}
                disabled={extract.isPending}
              />
              <span className="faint small">{text.length.toLocaleString()} / 40,000 characters</span>
            </div>

            <div className="modal-row field">
              <label htmlFor="focus">Focus on (optional)</label>
              <input
                id="focus"
                className="input"
                value={focus}
                onChange={(event) => setFocus(event.target.value)}
                placeholder="e.g. key terms and who coined them"
                disabled={extract.isPending}
              />
            </div>

            {units.length > 0 ? (
              <div className="modal-row field">
                <label htmlFor="prose-unit">Lesson</label>
                <select id="prose-unit" className="select" value={unitId} onChange={(event) => setUnitId(event.target.value)}>
                  <option value="">Whole deck — no particular lesson</option>
                  {units.map((unit) => (
                    <option key={unit.id} value={unit.id}>
                      {unit.name}
                    </option>
                  ))}
                </select>
              </div>
            ) : null}

            <p className="faint small">
              This sends the text to Claude once, when you press the button, using your Claude subscription. Nothing is sent otherwise.
            </p>

            {error ? <div className="notice notice--bad">{error}</div> : null}

            <div className="modal-actions">
              <button className="button button--quiet" onClick={onClose} disabled={extract.isPending}>
                Cancel
              </button>
              <button
                className="button button--primary"
                onClick={() => void run()}
                disabled={!text.trim() || text.length > 40_000 || extract.isPending}
              >
                {extract.isPending ? 'Asking Claude…' : 'Extract with Claude'}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

/**
 * Quick add: paste something from the internet, check the terms it became,
 * and save them straight into this deck. The preview is the review, so these
 * skip triage. A tidy "term – meaning" list is read locally; anything else is
 * read by Claude, only when the button is pressed.
 */
function QuickAddDialog({
  deckId,
  deckName,
  units,
  onClose,
}: {
  deckId: string;
  deckName: string;
  units: UnitSummary[];
  onClose: () => void;
}) {
  const draft = useDraftQuickAdd();
  const save = useSaveQuickAdd();
  const [text, setText] = useState('');
  const [rows, setRows] = useState<QuickEntry[] | null>(null);
  const [source, setSource] = useState<'list' | 'claude'>('list');
  const [unitId, setUnitId] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<{ saved: number; merged: number } | null>(null);

  const busy = draft.isPending || save.isPending;

  const read = async () => {
    setError(null);
    try {
      const result = await draft.mutateAsync({ deckId, text });
      if (result.items.length === 0) setError('Nothing worth saving in that.');
      else {
        setRows(result.items);
        setSource(result.source);
      }
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const commit = async () => {
    if (!rows) return;
    setError(null);
    const items = rows.filter((r) => r.term.trim() && r.gloss.trim());
    try {
      setSaved(await save.mutateAsync({ deckId, unitId: unitId || null, items }));
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const edit = (index: number, patch: Partial<QuickEntry>) =>
    setRows((current) => current?.map((r, i) => (i === index ? { ...r, ...patch } : r)) ?? null);

  return (
    <div className="modal-backdrop" onClick={busy ? undefined : onClose}>
      <div className="modal" onClick={(event) => event.stopPropagation()}>
        <h2 className="modal__title">Quick add to {deckName}</h2>

        {saved ? (
          <>
            <p>
              Added {saved.saved} {saved.saved === 1 ? 'term' : 'terms'} to {deckName}
              {saved.merged > 0 ? ` (${saved.merged} already here, merged)` : ''}.
            </p>
            <div className="modal-actions">
              <button
                className="button button--quiet"
                onClick={() => {
                  setSaved(null);
                  setRows(null);
                  setText('');
                }}
              >
                Add more
              </button>
              <button className="button button--primary" onClick={onClose}>
                Done
              </button>
            </div>
          </>
        ) : rows ? (
          <>
            <p className="dim small">
              {source === 'claude' ? 'Claude read this.' : 'Read as a list.'} Fix anything, remove what you don't
              want, then save.
            </p>
            <div className="stack" style={{ maxHeight: 340, overflow: 'auto' }}>
              {rows.map((row, index) => (
                <div key={index} className="row">
                  <input
                    className="input"
                    aria-label="Term"
                    value={row.term}
                    onChange={(event) => edit(index, { term: event.target.value })}
                  />
                  <input
                    className="input"
                    aria-label="Meaning"
                    value={row.gloss}
                    onChange={(event) => edit(index, { gloss: event.target.value })}
                  />
                  <button
                    className="button button--quiet small"
                    aria-label="Remove"
                    onClick={() => setRows((current) => current?.filter((_, i) => i !== index) ?? null)}
                  >
                    ✕
                  </button>
                </div>
              ))}
            </div>

            {units.length > 0 ? (
              <div className="modal-row field">
                <label htmlFor="quick-unit">Lesson</label>
                <select id="quick-unit" className="select" value={unitId} onChange={(event) => setUnitId(event.target.value)}>
                  <option value="">Whole deck — no particular lesson</option>
                  {units.map((unit) => (
                    <option key={unit.id} value={unit.id}>
                      {unit.name}
                    </option>
                  ))}
                </select>
              </div>
            ) : null}

            {error ? <div className="notice notice--bad">{error}</div> : null}

            <div className="modal-actions">
              <button className="button button--quiet" onClick={() => setRows(null)} disabled={busy}>
                Back
              </button>
              <button
                className="button button--quiet"
                onClick={() => setRows((current) => current?.map((r) => ({ ...r, term: r.gloss, gloss: r.term })) ?? null)}
                disabled={busy}
                title="Swap which side is the term and which is the meaning"
              >
                Swap sides
              </button>
              <button className="button button--primary" onClick={() => void commit()} disabled={busy || rows.length === 0}>
                {save.isPending ? 'Saving…' : `Save ${rows.length} to deck`}
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="modal-row field">
              <label htmlFor="quick-text">Paste a word, a list, or a bit of a web page</label>
              <textarea
                id="quick-text"
                className="textarea"
                style={{ minHeight: 180, fontFamily: 'var(--font)', fontSize: 14 }}
                value={text}
                onChange={(event) => setText(event.target.value)}
                disabled={busy}
                autoFocus
                placeholder={'maison – house\nchat – cat\n…or paste a dictionary entry or glossary'}
              />
              <span className="faint small">
                Lines like "term – meaning" are read directly; anything else is read by Claude when you press the button.
              </span>
            </div>
            {error ? <div className="notice notice--bad">{error}</div> : null}
            <div className="modal-actions">
              <button className="button button--quiet" onClick={onClose} disabled={busy}>
                Cancel
              </button>
              <button className="button button--primary" onClick={() => void read()} disabled={!text.trim() || busy}>
                {draft.isPending ? 'Reading…' : 'Make terms'}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
