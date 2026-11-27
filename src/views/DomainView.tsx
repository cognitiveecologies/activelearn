import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';

import { useAppState, useDeleteDomain, useRenameDomain } from '../lib/hooks.ts';
import { DeckCard, NewDeckDialog } from './LibraryView.tsx';

/** One domain: its decks, and the choice to revise all of it or just one deck. */
export function DomainView() {
  const { id } = useParams<{ id: string }>();
  const { data, isLoading } = useAppState();
  const rename = useRenameDomain();
  const remove = useDeleteDomain();
  const navigate = useNavigate();
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);

  if (isLoading) return <p className="dim">Loading…</p>;
  const domain = data?.domains.find((d) => d.id === id);
  if (!domain) return <p className="dim">No such domain.</p>;

  const decks = data!.decks.filter((deck) => deck.domainId === domain.id);

  const saveName = async () => {
    if (editing && editing.trim() && editing.trim() !== domain.name) {
      await rename.mutateAsync({ id: domain.id, name: editing.trim() });
    }
    setEditing(null);
  };

  const deleteDomain = async () => {
    const note = decks.length > 0 ? ` Its ${decks.length === 1 ? 'deck goes' : `${decks.length} decks go`} back to Unsorted.` : '';
    if (!window.confirm(`Delete the domain "${domain.name}"?${note} No items are removed.`)) return;
    await remove.mutateAsync(domain.id);
    navigate('/');
  };

  return (
    <div className="column column--wide stack">
      <div className="row row--between">
        <div>
          <Link to="/" className="eyebrow" style={{ textDecoration: 'none' }}>
            ← Library
          </Link>
          {editing !== null ? (
            <input
              className="input"
              value={editing}
              autoFocus
              onChange={(event) => setEditing(event.target.value)}
              onBlur={() => void saveName()}
              onKeyDown={(event) => {
                if (event.key === 'Enter') void saveName();
                if (event.key === 'Escape') setEditing(null);
              }}
            />
          ) : (
            <h1>{domain.name}</h1>
          )}
          <p className="dim">
            {domain.deckCount} {domain.deckCount === 1 ? 'deck' : 'decks'} · {domain.itemCount}{' '}
            {domain.itemCount === 1 ? 'item' : 'items'}
          </p>
        </div>
        <div className="row">
          <button className="button button--quiet" onClick={() => setEditing(domain.name)}>
            Rename
          </button>
          <button className="button button--quiet" onClick={() => void deleteDomain()}>
            Delete
          </button>
          <button className="button" onClick={() => setCreating(true)}>
            New deck
          </button>
          {domain.itemCount > 0 ? (
            <Link className="button button--primary" to={`/drill?scope=domain&id=${domain.id}`}>
              Revise all of {domain.name}
            </Link>
          ) : null}
        </div>
      </div>

      {decks.length === 0 ? (
        <div className="empty">
          <h2>No decks in {domain.name} yet</h2>
          <p>Make a new deck here, or file an unsorted one from the Library.</p>
        </div>
      ) : (
        <div className="grid">
          {decks.map((deck) => (
            <DeckCard key={deck.id} deck={deck} />
          ))}
        </div>
      )}

      {creating ? <NewDeckDialog defaultDomainId={domain.id} onClose={() => setCreating(false)} /> : null}
    </div>
  );
}
