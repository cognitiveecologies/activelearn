import { useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from 'react-router-dom';

import type { ChunkValue, DeckKind, ParseConfirmation, ParseJob } from '../../shared/types.ts';
import { useAppState, useConfirmParse, useHealth, useParseAction, useParseJob, useParseJobs, usePrepareDocument } from '../lib/hooks.ts';

/**
 * The document parser: a whole book in, a domain, a deck, lessons, and two
 * kinds of question out — into triage, never straight into rotation.
 *
 * Every step that spends Claude usage is its own button: preparing a file is
 * free and local; "Read it" skims every part; "Write questions" writes only
 * the lessons kept at the checkpoint.
 */

const ACCEPT = '.pdf,.docx,.doc,.rtf,.odt,.epub,.txt,.md,.markdown';

/** About 2,500 characters to a printed page. Only ever shown as "about". */
const pages = (chars: number) => Math.max(1, Math.round(chars / 2500));

const STATUS_LABEL: Record<ParseJob['status'], string> = {
  prepared: 'ready to read',
  surveying: 'reading',
  synthesizing: 'planning',
  awaiting_review: 'waiting for you',
  writing: 'writing questions',
  done: 'in triage',
  paused: 'paused',
  failed: 'stopped',
  cancelled: 'cancelled',
};

export function ImportView() {
  const { id } = useParams();
  return id ? <JobView id={id} /> : <StartView />;
}

/* ------------------------------------------------------------------ *
 * Start: a file or a paste
 * ------------------------------------------------------------------ */

function StartView() {
  const prepare = usePrepareDocument();
  const { data: jobs } = useParseJobs();
  const { data: health } = useHealth();
  const navigate = useNavigate();
  const fileInput = useRef<HTMLInputElement>(null);
  const [text, setText] = useState('');
  const [name, setName] = useState('');
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const go = async (args: { file: File } | { text: string; sourceName: string | null }) => {
    setError(null);
    try {
      const job = await prepare.mutateAsync(args);
      navigate(`/import/${job.id}`);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <div className="column column--wide stack">
      <div>
        <h1>Import a document</h1>
        <p className="dim">
          A book, a course pack, lecture notes — up to about a thousand pages. Claude reads it, suggests where it belongs,
          and writes two kinds of question: core items that climb from multiple choice to typing from nothing, and
          short-answer questions that unlock once you can type what they build on.
        </p>
      </div>

      {health && !health.aiAvailable ? (
        <div className="notice notice--bad">Claude isn't available. Sign in to Claude Code (run `claude` once) or set ANTHROPIC_API_KEY to read documents.</div>
      ) : null}

      <div
        className={`card card--flat dropzone${dragging ? ' is-dragging' : ''}`}
        onDragOver={(event) => {
          event.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(event) => {
          event.preventDefault();
          setDragging(false);
          const file = event.dataTransfer.files[0];
          if (file) void go({ file });
        }}
      >
        <p style={{ marginBottom: 10 }}>Drop a PDF, Word document, EPUB, text or Markdown file here</p>
        <input
          ref={fileInput}
          type="file"
          accept={ACCEPT}
          style={{ display: 'none' }}
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) void go({ file });
            event.target.value = '';
          }}
        />
        <button className="button" onClick={() => fileInput.current?.click()} disabled={prepare.isPending}>
          {prepare.isPending ? 'Opening…' : 'Choose a file'}
        </button>
        <p className="faint small" style={{ marginTop: 10, marginBottom: 0 }}>
          Scanned PDFs need OCR first. Nothing is sent to Claude until you press “Read it”.
        </p>
      </div>

      <div className="card card--flat stack">
        <div className="field">
          <label htmlFor="doc-text">…or paste the text</label>
          <textarea
            id="doc-text"
            className="textarea"
            style={{ minHeight: 160, fontFamily: 'var(--font)', fontSize: 14 }}
            value={text}
            onChange={(event) => setText(event.target.value)}
            placeholder="Markdown headings (# Chapter) become lessons"
          />
          <span className="faint small">
            {text.length > 0 ? `${text.length.toLocaleString()} characters — about ${pages(text.length)} pages` : ' '}
          </span>
        </div>
        <div className="row">
          <input className="input" placeholder="Title (optional)" value={name} onChange={(event) => setName(event.target.value)} />
          <button
            className="button button--primary"
            onClick={() => void go({ text, sourceName: name.trim() || null })}
            disabled={!text.trim() || prepare.isPending}
          >
            Prepare
          </button>
        </div>
      </div>

      {error ? <div className="notice notice--bad">{error}</div> : null}

      {jobs && jobs.length > 0 ? (
        <div className="stack">
          <h2>Recent documents</h2>
          <div className="list">
            {jobs.map((job) => (
              <Link key={job.id} to={`/import/${job.id}`} className="item-row" style={{ color: 'inherit', textDecoration: 'none' }}>
                <div className="item-row__main">
                  <div className="item-row__term">{job.sourceName ?? 'Pasted text'}</div>
                  <div className="item-row__gloss">
                    about {pages(job.charCount)} pages · {new Date(job.createdAt).toLocaleDateString()}
                  </div>
                </div>
                <span className={`chip${job.status === 'awaiting_review' || job.status === 'paused' ? ' chip--accent' : ''}`}>
                  {STATUS_LABEL[job.status]}
                </span>
              </Link>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * One job, at whichever stage it is in
 * ------------------------------------------------------------------ */

function JobView({ id }: { id: string }) {
  const { data: job, isLoading, error } = useParseJob(id);
  const action = useParseAction();
  const client = useQueryClient();
  const [actionError, setActionError] = useState<string | null>(null);

  // When the job lands its items, the triage count and library must catch up.
  const status = job?.status;
  useEffect(() => {
    if (status === 'done' || status === 'awaiting_review') {
      void client.invalidateQueries({ queryKey: ['state'] });
      void client.invalidateQueries({ queryKey: ['triage'] });
    }
  }, [status, client]);

  if (isLoading) return <p className="dim">Loading…</p>;
  if (error || !job) return <p className="dim">That import doesn't exist.</p>;

  const act = async (kind: 'start' | 'resume' | 'cancel') => {
    setActionError(null);
    try {
      await action.mutateAsync({ id, action: kind });
    } catch (err) {
      setActionError((err as Error).message);
    }
  };

  const surveyed = job.chunks.filter((c) => c.surveyStatus !== 'pending').length;
  const kept = job.chunks.filter((c) => c.keep);
  const written = kept.filter((c) => c.writeStatus !== 'pending').length;

  return (
    <div className="column column--wide stack">
      <div className="row row--between">
        <div>
          <p className="eyebrow">
            <Link to="/import">Import</Link>
          </p>
          <h1>{job.sourceName ?? 'Pasted text'}</h1>
          <p className="dim">
            About {pages(job.charCount)} pages in {job.chunks.length} {job.chunks.length === 1 ? 'part' : 'parts'} ·{' '}
            {STATUS_LABEL[job.status]}
          </p>
        </div>
        {job.status !== 'done' && job.status !== 'cancelled' ? (
          <button className="button button--quiet button--danger" onClick={() => void act('cancel')} disabled={action.isPending}>
            Cancel
          </button>
        ) : null}
      </div>

      {actionError ? <div className="notice notice--bad">{actionError}</div> : null}
      {job.error && job.status !== 'paused' ? (
        <div className={`notice${job.status === 'failed' ? ' notice--bad' : ''}`}>{job.error}</div>
      ) : null}

      {job.status === 'prepared' ? (
        <div className="card stack">
          <p style={{ margin: 0 }}>
            Ready. Reading it skims {job.chunks.length === 1 ? 'it' : `each of the ${job.chunks.length} parts`} with Claude Sonnet, then Claude Opus plans the domain, deck and
            lessons. Nothing is written until you've checked that plan.
          </p>
          <p className="faint small" style={{ margin: 0 }}>
            About {job.chunks.length + 1} calls on your Claude subscription. If you hit your usage limit it pauses and picks up
            later where it stopped.
          </p>
          <div className="row">
            <button className="button button--primary" onClick={() => void act('start')} disabled={action.isPending}>
              Read it
            </button>
          </div>
          <PartList job={job} />
        </div>
      ) : null}

      {job.status === 'surveying' || job.status === 'synthesizing' ? (
        <div className="card stack">
          <p style={{ margin: 0 }}>
            {job.status === 'surveying'
              ? `Reading — ${surveyed} of ${job.chunks.length} ${job.chunks.length === 1 ? 'part' : 'parts'} so far.`
              : 'Planning the domain, deck and lessons…'}
          </p>
          <p className="faint small" style={{ margin: 0 }}>
            You can leave this page; it carries on.
          </p>
          <PartList job={job} />
        </div>
      ) : null}

      {job.status === 'paused' || job.status === 'failed' ? (
        <div className="card stack">
          <p style={{ margin: 0 }}>{job.pauseReason ?? job.error ?? 'Stopped.'}</p>
          <div className="row">
            <button className="button button--primary" onClick={() => void act('resume')} disabled={action.isPending}>
              Resume
            </button>
          </div>
        </div>
      ) : null}

      {job.status === 'awaiting_review' ? <Checkpoint job={job} /> : null}

      {job.status === 'writing' ? (
        <div className="card stack">
          <p style={{ margin: 0 }}>
            Writing and editing questions — {written} of {kept.length} parts so far.
          </p>
          <p className="faint small" style={{ margin: 0 }}>
            Nothing goes to triage until every part is done, so duplicates between chapters can be merged.
          </p>
        </div>
      ) : null}

      {job.status === 'done' && job.result ? (
        <div className="card stack">
          <p style={{ margin: 0 }}>
            {job.result.core} core {job.result.core === 1 ? 'item' : 'items'} and {job.result.deep} short-answer{' '}
            {job.result.deep === 1 ? 'question' : 'questions'} are waiting in triage. None are in rotation yet.
          </p>
          <p className="dim small" style={{ margin: 0 }}>
            {job.result.dropped > 0
              ? `${job.result.dropped} drafts discarded${
                  job.result.reasons
                    ? ` — ${Object.entries(job.result.reasons)
                        .map(([reason, n]) => `${reason}: ${n}`)
                        .join(', ')}`
                    : ''
                }. `
              : ''}
            {job.result.duplicates > 0 ? `${job.result.duplicates} you already have, flagged.` : ''}
          </p>
          <div className="row">
            <Link className="button button--primary" to={`/triage?job=${job.id}`}>
              Review in triage
            </Link>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function PartList({ job }: { job: ParseJob }) {
  return (
    <div className="list">
      {job.chunks.map((chunk) => (
        <div className="item-row" key={chunk.ord}>
          <div className="item-row__main">
            <div className="item-row__term">{chunk.heading ?? `Part ${chunk.ord + 1}`}</div>
            {chunk.summary ? <div className="item-row__gloss">{chunk.summary}</div> : null}
          </div>
          {chunk.value ? <ValueChip value={chunk.value} /> : null}
          <span className="faint small">{chunk.surveyStatus === 'done' ? '✓' : chunk.surveyStatus === 'failed' ? 'couldn’t read' : ''}</span>
        </div>
      ))}
    </div>
  );
}

function ValueChip({ value }: { value: ChunkValue }) {
  return <span className={`chip${value === 'high' ? ' chip--accent' : ''}`}>{value} value</span>;
}

/* ------------------------------------------------------------------ *
 * The checkpoint
 * ------------------------------------------------------------------ */

interface LessonDraft {
  name: string;
  chunkOrds: number[];
  keep: boolean;
  value: ChunkValue;
  why: string;
}

function Checkpoint({ job }: { job: ParseJob }) {
  const proposal = job.proposal!;
  const { data: state } = useAppState();
  const confirm = useConfirmParse();
  const [error, setError] = useState<string | null>(null);

  const domains = state?.domains ?? [];
  const decks = state?.decks ?? [];

  const [domainChoice, setDomainChoice] = useState<string>(proposal.domain.existingId ?? 'new');
  const [domainName, setDomainName] = useState(proposal.domain.newName ?? '');
  const [deckChoice, setDeckChoice] = useState<string>(proposal.deck.existingId ?? 'new');
  const [deckName, setDeckName] = useState(proposal.deck.newName ?? job.sourceName?.replace(/\.[a-z0-9]+$/i, '') ?? '');
  const [deckKind, setDeckKind] = useState<DeckKind>(proposal.deck.kind === 'language' ? 'language' : 'closed');
  const [language, setLanguage] = useState(proposal.deck.answerLanguage ?? '');
  const [focus, setFocus] = useState('');
  const [lessons, setLessons] = useState<LessonDraft[]>(() =>
    proposal.lessons.map((l) => ({ ...l, keep: l.value !== 'low' })),
  );

  const chars = useMemo(() => new Map(job.chunks.map((c) => [c.ord, c.chars])), [job.chunks]);
  const decksInDomain = decks.filter((d) => domainChoice !== 'new' && d.domainId === domainChoice);
  const keptParts = lessons.filter((l) => l.keep).reduce((n, l) => n + l.chunkOrds.length, 0);

  const update = (index: number, patch: Partial<LessonDraft>) =>
    setLessons((all) => all.map((l, i) => (i === index ? { ...l, ...patch } : l)));

  const ready =
    (domainChoice !== 'new' || domainName.trim()) &&
    (deckChoice !== 'new' || (deckName.trim() && (deckKind !== 'language' || /^[a-z]{2,3}$/.test(language.trim())))) &&
    keptParts > 0;

  const submit = async () => {
    setError(null);
    const confirmation: ParseConfirmation = {
      domain: domainChoice === 'new' ? { newName: domainName.trim() } : { id: domainChoice },
      deck:
        deckChoice === 'new'
          ? { newName: deckName.trim(), kind: deckKind, answerLanguage: deckKind === 'language' ? language.trim() : null }
          : { id: deckChoice },
      lessons: lessons.map((l) => ({ name: l.name, chunkOrds: l.chunkOrds, keep: l.keep })),
      focus: focus.trim() || null,
    };
    try {
      await confirm.mutateAsync({ id: job.id, confirmation });
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <div className="stack">
      {proposal.overview ? (
        <div className="card card--flat">
          <p className="eyebrow">What it teaches</p>
          <p style={{ margin: 0 }}>{proposal.overview}</p>
        </div>
      ) : null}

      <div className="card stack">
        <h2>Where it goes</h2>
        <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 14 }}>
          <div className="field">
            <label htmlFor="cp-domain">Domain</label>
            <select
              id="cp-domain"
              className="select"
              value={domainChoice}
              onChange={(event) => {
                setDomainChoice(event.target.value);
                setDeckChoice('new');
              }}
            >
              <option value="new">{proposal.domain.newName ? `New: ${domainName || proposal.domain.newName}` : 'New domain…'}</option>
              {domains.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                  {d.id === proposal.domain.existingId ? ' (suggested)' : ''}
                </option>
              ))}
            </select>
            {domainChoice === 'new' ? (
              <input className="input" value={domainName} onChange={(event) => setDomainName(event.target.value)} placeholder="Name the domain" />
            ) : null}
            {proposal.domain.why ? <span className="faint small">{proposal.domain.why}</span> : null}
          </div>

          <div className="field">
            <label htmlFor="cp-deck">Deck</label>
            <select id="cp-deck" className="select" value={deckChoice} onChange={(event) => setDeckChoice(event.target.value)}>
              <option value="new">New deck</option>
              {decksInDomain.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                  {d.id === proposal.deck.existingId ? ' (suggested)' : ''}
                </option>
              ))}
            </select>
            {deckChoice === 'new' ? (
              <>
                <input className="input" value={deckName} onChange={(event) => setDeckName(event.target.value)} placeholder="Name the deck" />
                <div className="row">
                  <select className="select" value={deckKind} onChange={(event) => setDeckKind(event.target.value as DeckKind)}>
                    <option value="closed">Facts and terms</option>
                    <option value="language">A language (answers typed in it)</option>
                  </select>
                  {deckKind === 'language' ? (
                    <input
                      className="input"
                      style={{ width: 90 }}
                      value={language}
                      onChange={(event) => setLanguage(event.target.value.toLowerCase())}
                      placeholder="fr, ga…"
                    />
                  ) : null}
                </div>
              </>
            ) : null}
          </div>
        </div>
      </div>

      <div className="card stack">
        <div>
          <h2>Lessons</h2>
          <p className="dim small" style={{ margin: 0 }}>
            One per chapter. Untick what you don't want questions from; low-value parts (front matter, anecdote, worked examples)
            start unticked.
          </p>
        </div>
        <div className="list">
          {lessons.map((lesson, index) => {
            const size = lesson.chunkOrds.reduce((n, ord) => n + (chars.get(ord) ?? 0), 0);
            return (
              <div className="item-row" key={lesson.chunkOrds.join('-')} style={{ opacity: lesson.keep ? 1 : 0.55 }}>
                <input
                  type="checkbox"
                  checked={lesson.keep}
                  onChange={(event) => update(index, { keep: event.target.checked })}
                  aria-label={`Keep ${lesson.name}`}
                />
                <div className="item-row__main">
                  <input
                    className="input"
                    value={lesson.name}
                    onChange={(event) => update(index, { name: event.target.value })}
                    aria-label="Lesson name"
                  />
                  {lesson.why ? <div className="faint small">{lesson.why}</div> : null}
                </div>
                <ValueChip value={lesson.value} />
                <span className="faint small" style={{ whiteSpace: 'nowrap' }}>
                  ~{pages(size)} pp
                </span>
              </div>
            );
          })}
        </div>
      </div>

      <div className="card stack">
        <div className="field">
          <label htmlFor="cp-focus">Focus (optional)</label>
          <input
            id="cp-focus"
            className="input"
            value={focus}
            onChange={(event) => setFocus(event.target.value)}
            placeholder="e.g. mechanisms and terminology; skip the history of the research"
          />
        </div>
        {proposal.themes.length > 0 ? (
          <p className="faint small" style={{ margin: 0 }}>
            Threads it found across chapters, for the short-answer questions: {proposal.themes.map((t) => t.name).join(' · ')}
          </p>
        ) : null}
        <p className="faint small" style={{ margin: 0 }}>
          Writing {keptParts} {keptParts === 1 ? 'part' : 'parts'} takes about {keptParts * 2} Claude Opus calls (a writer, then an
          editor, for each).
        </p>
        {error ? <div className="notice notice--bad">{error}</div> : null}
        <div className="row">
          <button className="button button--primary" onClick={() => void submit()} disabled={!ready || confirm.isPending}>
            {confirm.isPending ? 'Starting…' : 'Write questions'}
          </button>
        </div>
      </div>
    </div>
  );
}
