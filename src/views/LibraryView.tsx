import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';

import type { DeckSummary, DomainSummary, Tier } from '../../shared/types.ts';
import { useAppState, useCreateDeck, useCreateDomain, useMoveDeck } from '../lib/hooks.ts';

/** Everything you could revise, and the ways in. */
export function LibraryView() {
  const { data, isLoading } = useAppState();
  const [creating, setCreating] = useState(false);
  const [addingDomain, setAddingDomain] = useState(false);
  const navigate = useNavigate();

  if (isLoading) return <p className="dim">Loading…</p>;

  const decks = data?.decks ?? [];
  const domains = data?.domains ?? [];
  const unsorted = decks.filter((deck) => !deck.domainId);
  const pending = data?.triagePending ?? 0;
  const total = decks.reduce((sum, deck) => sum + deck.itemCount, 0);

  return (
    <div className="column column--wide stack">
      <div className="row row--between">
        <div>
          <h1>Library</h1>
          <p className="dim">
            {total > 0 ? `${total} ${total === 1 ? 'item' : 'items'} in rotation` : 'Nothing in rotation yet'}
          </p>
        </div>
        <div className="row">
          <Link className="button" to="/import" title="Turn a book or long document into lessons and questions">
            Import a document
          </Link>
          <button className="button" onClick={() => setAddingDomain(true)}>
            New domain
          </button>
          <button className="button" onClick={() => setCreating(true)}>
            New deck
          </button>
          {total > 0 ? (
            <button className="button button--primary" onClick={() => navigate('/drill?scope=everything')}>
              Revise
            </button>
          ) : null}
        </div>
      </div>

      {pending > 0 ? (
        <div className="notice">
          {pending} {pending === 1 ? 'item is' : 'items are'} waiting in{' '}
          <Link to="/triage">triage</Link>. Nothing enters rotation until you say so.
        </div>
      ) : null}

      {decks.length === 0 && domains.length === 0 ? (
        <div className="empty">
          <h2>Start with a domain</h2>
          <p>
            A domain is a whole area — a language, a science, general knowledge. Decks (a book, a lecture series, a
            chapter) live inside it.
          </p>
          <button className="button button--primary" onClick={() => setAddingDomain(true)} style={{ marginTop: 12 }}>
            New domain
          </button>
        </div>
      ) : (
        <>
          {domains.length > 0 ? (
            <div className="grid">
              {domains.map((domain) => (
                <DomainCard key={domain.id} domain={domain} />
              ))}
            </div>
          ) : null}

          {unsorted.length > 0 ? (
            <div className="stack" style={{ marginTop: 10 }}>
              <div>
                <div className="eyebrow">Unsorted</div>
                <p className="faint small" style={{ marginTop: 2 }}>
                  These decks aren't in a domain yet. Pick one to file each under.
                </p>
              </div>
              <div className="grid">
                {unsorted.map((deck) => (
                  <DeckCard key={deck.id} deck={deck} sortable />
                ))}
              </div>
            </div>
          ) : null}
        </>
      )}

      {total > 0 ? (
        <div className="row row--wrap" style={{ marginTop: 6 }}>
          <Link className="button button--quiet small" to="/drill?scope=everything&due=1">
            Only what's due
          </Link>
          {data?.classApp ? (
            <Link className="button button--quiet small" to="/test">
              Sit a test
            </Link>
          ) : null}
        </div>
      ) : null}

      {creating ? <NewDeckDialog onClose={() => setCreating(false)} /> : null}
      {addingDomain ? <NewDomainDialog onClose={() => setAddingDomain(false)} /> : null}
    </div>
  );
}

/** A rung histogram as one line, shared by domain and deck cards. */
function Rungs({ histogram, itemCount }: { histogram: Record<Tier, number>; itemCount: number }) {
  // How much has actually reached free production — the only "progress" worth
  // a bar, because it is a property of the material.
  const free = histogram[3] ?? 0;
  return (
    <>
      <div className="bar" title={`${free} of ${itemCount} at free production`}>
        <div className="bar__fill bar__fill--good" style={{ width: `${(free / (itemCount || 1)) * 100}%` }} />
      </div>
      <p className="faint small" style={{ marginTop: 6 }}>
        {([0, 1, 2, 3] as Tier[]).map((tier) => `${histogram[tier] ?? 0}`).join(' · ')} across the rungs
      </p>
    </>
  );
}

function DomainCard({ domain }: { domain: DomainSummary }) {
  return (
    <Link className="card card--link" to={`/domain/${domain.id}`} style={{ textDecoration: 'none' }}>
      <div className="row row--between" style={{ marginBottom: 8 }}>
        <h2>{domain.name}</h2>
        {domain.pendingTriage > 0 ? <span className="chip chip--accent">{domain.pendingTriage} to triage</span> : null}
      </div>
      <p className="dim small" style={{ marginBottom: 12 }}>
        {domain.deckCount} {domain.deckCount === 1 ? 'deck' : 'decks'} · {domain.itemCount}{' '}
        {domain.itemCount === 1 ? 'item' : 'items'}
      </p>
      <Rungs histogram={domain.tierHistogram} itemCount={domain.itemCount} />
    </Link>
  );
}

export function DeckCard({ deck, sortable = false }: { deck: DeckSummary; sortable?: boolean }) {
  const { data } = useAppState();
  const move = useMoveDeck();
  const navigate = useNavigate();

  return (
    <div className="card card--link" role="link" tabIndex={0} onClick={() => navigate(`/deck/${deck.id}`)}
      onKeyDown={(event) => {
        if (event.target === event.currentTarget && event.key === 'Enter') navigate(`/deck/${deck.id}`);
      }}
    >
      <div className="row row--between" style={{ marginBottom: 8 }}>
        <h2>{deck.name}</h2>
        {deck.pendingTriage > 0 ? <span className="chip chip--accent">{deck.pendingTriage} to triage</span> : null}
      </div>
      <p className="dim small" style={{ marginBottom: 12 }}>
        {deck.itemCount} {deck.itemCount === 1 ? 'item' : 'items'}
        {deck.langB ? ` · ${deck.langA ?? 'en'} → ${deck.langB}` : ` · ${deck.kind}`}
      </p>
      <Rungs histogram={deck.tierHistogram} itemCount={deck.itemCount} />
      {sortable ? (
        <select
          className="select"
          style={{ marginTop: 12 }}
          aria-label={`Sort ${deck.name} into a domain`}
          value=""
          disabled={move.isPending}
          onClick={(event) => event.stopPropagation()}
          onChange={(event) => {
            if (event.target.value) move.mutate({ id: deck.id, domainId: event.target.value });
          }}
        >
          <option value="">Sort into…</option>
          {(data?.domains ?? []).map((domain) => (
            <option key={domain.id} value={domain.id}>
              {domain.name}
            </option>
          ))}
        </select>
      ) : null}
    </div>
  );
}

const LANGUAGES = [
  { code: '', label: 'Not a language' },
  { code: 'fr', label: 'French' },
  { code: 'es', label: 'Spanish' },
  { code: 'ga', label: 'Irish' },
  { code: 'ar', label: 'Arabic' },
];

export function NewDeckDialog({ onClose, defaultDomainId = '' }: { onClose: () => void; defaultDomainId?: string }) {
  const { data } = useAppState();
  const create = useCreateDeck();
  const navigate = useNavigate();

  const [name, setName] = useState('');
  const [langB, setLangB] = useState('');
  const [kind, setKind] = useState<'closed' | 'open' | 'language'>('closed');
  const [classId, setClassId] = useState('');
  const [domainId, setDomainId] = useState(defaultDomainId);

  const submit = async () => {
    if (!name.trim()) return;
    const deck = await create.mutateAsync({
      name: name.trim(),
      kind: langB ? 'language' : kind,
      langA: 'en',
      langB: langB || null,
      schoolClassId: classId || null,
      domainId: domainId || null,
    });
    onClose();
    navigate(`/deck/${deck.id}`);
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(event) => event.stopPropagation()}>
        <h2 className="modal__title">New deck</h2>

        <div className="modal-row field">
          <label htmlFor="deck-name">Name</label>
          <input
            id="deck-name"
            className="input"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="French vocabulary, Neurotransmitters, Cell biology ch. 3"
            autoFocus
          />
        </div>

        <div className="modal-row field">
          <label htmlFor="deck-domain">Domain</label>
          <select id="deck-domain" className="select" value={domainId} onChange={(event) => setDomainId(event.target.value)}>
            <option value="">Unsorted — decide later</option>
            {(data?.domains ?? []).map((domain) => (
              <option key={domain.id} value={domain.id}>
                {domain.name}
              </option>
            ))}
          </select>
        </div>

        <div className="modal-row field">
          <label htmlFor="deck-lang">Answer language</label>
          <select id="deck-lang" className="select" value={langB} onChange={(event) => setLangB(event.target.value)}>
            {LANGUAGES.map((lang) => (
              <option key={lang.code} value={lang.code}>
                {lang.label}
              </option>
            ))}
          </select>
        </div>

        {!langB ? (
          <div className="modal-row field">
            <label htmlFor="deck-kind">Answers are</label>
            <select
              id="deck-kind"
              className="select"
              value={kind}
              onChange={(event) => setKind(event.target.value as 'closed' | 'open')}
            >
              <option value="closed">One exact term — a name, a word, a date</option>
              <option value="open">A short phrase in your own words</option>
            </select>
            <span className="faint small">
              Exact terms are graded by comparison. Phrases are judged on meaning, which needs an API key.
            </span>
          </div>
        ) : null}

        {(data?.classes.length ?? 0) > 0 ? (
          <div className="modal-row field">
            <label htmlFor="deck-class">Class</label>
            <select id="deck-class" className="select" value={classId} onChange={(event) => setClassId(event.target.value)}>
              <option value="">None</option>
              {data!.classes.map((cls) => (
                <option key={cls.id} value={cls.id}>
                  {cls.name}
                </option>
              ))}
            </select>
          </div>
        ) : null}

        <div className="modal-actions">
          <button className="button button--quiet" onClick={onClose}>
            Cancel
          </button>
          <button className="button button--primary" onClick={() => void submit()} disabled={!name.trim() || create.isPending}>
            Create
          </button>
        </div>
      </div>
    </div>
  );
}

export function NewDomainDialog({ onClose }: { onClose: () => void }) {
  const create = useCreateDomain();
  const navigate = useNavigate();
  const [name, setName] = useState('');

  const submit = async () => {
    if (!name.trim()) return;
    const domain = await create.mutateAsync(name.trim());
    onClose();
    navigate(`/domain/${domain.id}`);
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={(event) => event.stopPropagation()}>
        <h2 className="modal__title">New domain</h2>
        <div className="modal-row field">
          <label htmlFor="domain-name">Name</label>
          <input
            id="domain-name"
            className="input"
            value={name}
            onChange={(event) => setName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') void submit();
            }}
            placeholder="French, Biology, General knowledge"
            autoFocus
          />
        </div>
        <div className="modal-actions">
          <button className="button button--quiet" onClick={onClose}>
            Cancel
          </button>
          <button className="button button--primary" onClick={() => void submit()} disabled={!name.trim() || create.isPending}>
            Create
          </button>
        </div>
      </div>
    </div>
  );
}
