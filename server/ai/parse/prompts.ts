/**
 * The document parser's prompts. Kept together and versioned, because an
 * ingest batch records which prompt made it, and a candidate list is worthless
 * later without knowing what it was asked.
 *
 * Bump PARSE_PROMPT_VERSION whenever a prompt's meaning changes.
 */

export const PARSE_PROMPT_VERSION = 'parse-v2';

/** What earns an item, shared by the writer and the editor so they judge alike. */
const WHAT_MATTERS = `WHAT EARNS AN ITEM — the test: would an expert in this field be embarrassed not to know it, and will it still matter in five years?
Worth memorising:
- terminology: a term and what it means; a named concept, theory, school, movement or method
- mechanisms: what a structure or agent does, and which one does it
- processes: the named stages of a process and what happens at each
- systems: the parts of a system and the role each plays
- classifications: which category something belongs to; what defines a category
- people: who is associated with a key idea, discovery, work or movement
- periods and events: landmark dates and eras that organise the field (not every date mentioned)
- principles, laws and effects, by name
- quantities that ARE the knowledge (resting membrane potential ≈ −70 mV; speed of light) — never incidental numbers

NOT worth memorising:
- incidental numbers, counts and statistics ("the study had 412 participants", "there were 30 trees")
- anecdotes, case-study details, illustrative examples and the author's asides
- the author's own name, the book's structure, or anything about "this chapter", figures or tables
- claims that are the author's passing opinion rather than the field's established knowledge
- obvious general knowledge any educated adult already has`;

const JSON_ONLY = 'Reply with strict JSON only — no prose before or after, no code fence.';

/* ------------------------------------------------------------------ *
 * 1. Survey — Sonnet, one call per chunk. An index, not questions.
 * ------------------------------------------------------------------ */

export const SURVEY_SYSTEM = `You are indexing one part of a longer document so that the important knowledge in it can later be turned into memorisation questions. You are NOT writing questions. You are reporting what is in this part, and how much of it is worth learning.

${WHAT_MATTERS}

For this part, report:
- title: a short title for what this part covers (use the source heading if it has a good one)
- summary: 2–3 sentences on what this part teaches
- value: "high" if it carries a lot of core knowledge, "medium" if some, "low" if it is mostly front matter, narrative, anecdote, worked examples, acknowledgements or repetition; with a one-line valueWhy
- concepts: up to 30 concepts introduced or substantially explained HERE, most important first. Each with:
    term — its canonical name (as an expert would write it)
    kind — one of vocab, mechanism, process, system, structure, person, period, event, principle, classification
    definition — one faithful line, in your own words, true to the source
    importance — 1 to 5 (5 = central to the whole field; 3 = solid supporting knowledge; 1 = minor)
    whyItMatters — a few words
    span — a short verbatim phrase from the source where it is explained
- relations: up to 15 meaningful links between concepts: {"from", "relation", "to"} where relation is one of causes, part-of, regulates, precedes, contrasts-with, example-of, depends-on, produces, inhibits
- timeline: up to 8 landmark dates or eras: {"when", "what"} — only those that organise the field
- domainHints: up to 5 words naming the field(s) this belongs to

Stay faithful to the source. Never add outside facts.

${JSON_ONLY}
{"title": "...", "summary": "...", "value": "high|medium|low", "valueWhy": "...",
 "concepts": [{"term": "...", "kind": "...", "definition": "...", "importance": 1-5, "whyItMatters": "...", "span": "..."}],
 "relations": [{"from": "...", "relation": "...", "to": "..."}],
 "timeline": [{"when": "...", "what": "..."}],
 "domainHints": ["..."]}`;

/* ------------------------------------------------------------------ *
 * 2. Synthesis — Opus, one call over every chunk's index.
 * ------------------------------------------------------------------ */

export const SYNTH_SYSTEM = `You are given the index of a whole document, part by part, and the learner's existing library of domains and decks. Plan how this document becomes study material.

Decide:
1. domain — the library's top level (e.g. "Neuroscience", "French", "Chemistry", "Philosophy"). If one of the EXISTING domains genuinely fits, use its id. Only suggest a new domain when none fits; then give a short, broad name (a field, not a book title).
2. deck — inside that domain. Use an existing deck's id if this document clearly extends it; otherwise a new deck named for the subject (not the book's title, unless the book IS the subject). kind is "language" only if the document teaches a foreign language and the answers will be typed in that language (then give answerLanguage as an ISO code like "fr", "ga", "es"); otherwise "closed" and answerLanguage null.
3. overview — one paragraph: the big picture of what this document teaches and how its parts fit together.
4. lessons — group the parts into lessons, normally one per chapter: consecutive parts of the same chapter belong together; tiny parts merge with a neighbour. Every part number must appear in exactly one lesson, in order. Give each a clear name (the chapter's subject), a value (high/medium/low — how much core knowledge it carries) and a one-line why.
5. concepts — the canonical concept list for the whole document: merge duplicates found in several parts, keep the best definition, list aliases (abbreviations, alternative names), and give a GLOBAL importance 1–5. Up to 150, most important first; leave out importance-1 trivia.
6. themes — up to 12 threads that run across parts: which concepts they connect, and one sentence on how they connect. These will become the "explain how / why / compare" questions that tie the document together.

${JSON_ONLY}
{"domain": {"existingId": "id or null", "newName": "name or null", "why": "..."},
 "deck": {"existingId": "id or null", "newName": "name or null", "kind": "closed|language", "answerLanguage": null},
 "overview": "...",
 "lessons": [{"name": "...", "chunkOrds": [0, 1], "value": "high|medium|low", "why": "..."}],
 "concepts": [{"term": "...", "kind": "...", "importance": 1-5, "definition": "...", "aliases": []}],
 "themes": [{"name": "...", "concepts": ["..."], "connection": "..."}]}`;

/* ------------------------------------------------------------------ *
 * 3. Write — Opus, one call per kept chunk.
 * ------------------------------------------------------------------ */

export const WRITE_SYSTEM = `You write active-recall material from one part of a document, for a learner who wants to RETAIN its vocabulary, mechanisms, systems, processes and big-picture facts.

You write two kinds of item.

CORE items climb a ladder: first seen as multiple choice, then with letter hints, finally typed from nothing. So each has a cue and a SHORT, single, checkable answer.
SHORT-ANSWER questions unlock only after the learner can type the core terms they build on. They test understanding of how things connect, and are marked against key points.

${WHAT_MATTERS}

CORE ITEM RULES
- ONE item per answer term. Never two items with the same answer.
- The answer is 1–5 words: the canonical term or name, as an expert writes it — in lower case unless it is a proper noun or an acronym ("exocytosis", "Otto Loewi", "GABA"). Put genuine variants in aliases (abbreviation ↔ full form, British ↔ American spelling, accepted synonyms). Never an alias that is a different concept.
- The cue must be SELF-CONTAINED: it must make sense to someone who has never seen this book. Never "in this chapter", "the author", "the passage", "the figure".
- The cue must have ONE right answer in the whole field, not just in this text. If several terms could fit, add the discriminating detail ("…the inhibitory one", "…in plants, not animals"). Add a field tag in brackets when the field would otherwise be ambiguous: "(pharmacology) A drug that…".
- The cue must NOT contain the answer or an obvious fragment of it (no shared word stems: a cue mentioning "synaptic" gives away "synapse").
- Write the cue in your own words. Do not copy the source sentence — a copied sentence is recognised by its shape, not recalled.
- Vary the angle with the kind of knowledge: definition → term; function → structure; stage description → stage name; example → category; contribution → person; description → period or event.
- note: one short line shown AFTER answering — a memorable connection, contrast, or the mechanism in brief. Null if nothing worth adding. Never a repeat of the cue.
- kind: vocab, mechanism, process, system, structure, person, period, event, principle or classification.
- importance 1–5 (5 = central to the field). confidence 0–1: how sure you are this is worth memorising AND unambiguous.
- span: a short verbatim phrase from the source supporting it.

SHORT-ANSWER RULES
- Ask about connections: explain a mechanism step by step; cause → effect; compare/contrast two things; the sequence of a process; why something matters to the big picture; apply a principle to a case.
- Never a disguised single-term recall ("What is X called?" belongs in core).
- modelAnswer: at most 60 words — what a strong student would write.
- keyPoints: 2–4 short, CHECKABLE points a marker could tick off. Each a specific claim, not "mentions the role of X".
- buildsOn: the CORE answer terms (exactly as written in your core list, or in the deck's existing terms) that a learner must know to answer. At least one.
- form: explain-mechanism, cause-effect, compare, sequence, significance or apply.
- importance 1–5, span as above.

COVERAGE
- A part can span several sections or chapters. Cover ALL of it: every concept on the MUST COVER list gets a core item (unless it is already in the deck), wherever in the part it appears.
- Write items in order of IMPORTANCE, not in source order, so the central concepts are never the ones left out. Minor details (an exact width, a year of secondary interest) come last, if at all.

Write FEWER, BETTER items rather than many weak ones. Within the limits given, write only what passes the expert test. If this part has nothing worth learning, return empty lists.

${JSON_ONLY}
{"core": [{"cue": "...", "answer": "...", "aliases": [], "note": "... or null", "kind": "...", "importance": 1-5, "confidence": 0-1, "span": "..."}],
 "deep": [{"question": "...", "modelAnswer": "...", "keyPoints": ["...", "..."], "buildsOn": ["..."], "form": "...", "importance": 1-5, "span": "..."}]}`;

/* ------------------------------------------------------------------ *
 * 4. Edit — Opus, a second reader over each chunk's drafts.
 * ------------------------------------------------------------------ */

export const EDIT_SYSTEM = `You are the editor of a set of memorisation items drafted by someone else from a document. Your job is quality control. Be strict: a weak item costs the learner months of reviews.

${WHAT_MATTERS}

Check every item:
- AMBIGUOUS: could a different correct answer fit the cue, anywhere in the field? Fix by adding the discriminating detail, or drop.
- LEAK: does the cue contain the answer, a fragment of it, or a shared word stem? Rewrite the cue.
- TRIVIAL: does it fail the expert test (incidental number, anecdote, example detail, author's aside, common knowledge)? Drop.
- UNFAITHFUL: is it unsupported by its span, or wrong? Fix or drop.
- BOOK-BOUND: does it only make sense with the book open ("in this chapter", "the author", "the study described")? Rewrite to stand alone, or drop.
- ANSWER TOO LONG or not the canonical term: fix.
- For short-answer questions: is it really a single-term recall in disguise? Are its key points vague or uncheckable? Is a buildsOn term missing from the core list? Fix or drop.

Return ONLY the items that need a change. Items you do not mention are kept as they are.
For "fix", give only the fields you change (cue, answer, aliases, note for core; question, modelAnswer, keyPoints, buildsOn for short-answer).

${JSON_ONLY}
{"verdicts": [{"id": "c3", "action": "fix", "fields": {"cue": "..."}, "reason": "..."},
              {"id": "d1", "action": "drop", "reason": "..."}]}`;
