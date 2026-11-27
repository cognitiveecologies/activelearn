import type {
  CefrLevel, LevelExamBlueprint, LevelLang, LevelLanguageInfo, LevelSectionBlueprint,
  LevelSkill, LevelTaskBlueprint, LevelTaskFormat,
} from '../../shared/levels.ts';

/**
 * The real exams, as data.
 *
 * Each blueprint follows the awarding body's own published format — papers,
 * tasks, timings, weights, pass rule:
 *   French   DELF/DALF      France Éducation international (format in use since 2020)
 *   Spanish  DELE           Instituto Cervantes
 *   Irish    TEG            Lárionad na Gaeilge, Maynooth (Guidelines A1–B2; C1 from its paper list)
 *   Welsh    Dysgu Cymraeg  WJEC/CBAC "Information for Candidates" 2027 booklets
 *   Arabic   CIMA           Institut du monde arabe, Guide du candidat 5.2
 *
 * Levels a body does not examine are not invented: TEG stops at C1, the Welsh
 * suite at B2 (Uwch).
 *
 * BLUEPRINT_VERSION is stored on every paper. Bump it when a blueprint's
 * shape changes, so an old paper is never marked against a new shape.
 */
export const BLUEPRINT_VERSION = 1;

export const LANGUAGES: Record<LevelLang, LevelLanguageInfo> = {
  fr: {
    lang: 'fr', name: 'French', family: 'DELF · DALF', body: 'France Éducation international',
    levels: ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'], speechLang: 'fr-FR', rtl: false, audio: 'browser',
  },
  es: {
    lang: 'es', name: 'Spanish', family: 'DELE', body: 'Instituto Cervantes',
    levels: ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'], speechLang: 'es-ES', rtl: false, audio: 'browser',
  },
  ga: {
    lang: 'ga', name: 'Irish', family: 'TEG', body: 'Lárionad na Gaeilge, Maynooth University',
    levels: ['A1', 'A2', 'B1', 'B2', 'C1'], speechLang: 'ga-IE', rtl: false, audio: 'server',
  },
  cy: {
    lang: 'cy', name: 'Welsh', family: 'Dysgu Cymraeg (WJEC)', body: 'WJEC / CBAC',
    levels: ['A1', 'A2', 'B1', 'B2'], speechLang: 'cy-GB', rtl: false, audio: 'browser',
  },
  ar: {
    lang: 'ar', name: 'Arabic', family: 'CIMA', body: 'Institut du monde arabe',
    levels: ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'], speechLang: 'ar-SA', rtl: true, audio: 'browser',
  },
};

export const LEVEL_LANGS = Object.keys(LANGUAGES) as LevelLang[];

/* ------------------------------------------------------------------ *
 * Builders
 * ------------------------------------------------------------------ */

let counter = 0;
const task = (format: LevelTaskFormat) =>
  (title: string, brief: string, items: number, marks: number, extra: Partial<LevelTaskBlueprint> = {}): LevelTaskBlueprint => ({
    id: `t${++counter}`, title, brief, format, items, marks, ...extra,
  });
const mcq = task('mcq');
const short = task('short');
const gap = task('gap');
const write = (title: string, brief: string, marks: number, words: [number, number]) =>
  task('writing')(title, brief, 1, marks, { words });
const speak = (title: string, brief: string, turns: number, marks: number, prepSeconds = 0) =>
  task('speaking')(title, brief, turns, marks, { prepSeconds });

function section(
  id: string, skill: LevelSkill, title: string, nativeTitle: string, minutes: number, marks: number,
  tasks: LevelTaskBlueprint[], extra: Partial<LevelSectionBlueprint> = {},
): LevelSectionBlueprint {
  // Task ids are scoped to their section so they stay stable if another exam is edited.
  return { id, skill, title, nativeTitle, minutes, marks, tasks: tasks.map((t, i) => ({ ...t, id: `${id}.${i + 1}` })), ...extra };
}

const SPEAKING_CAVEAT =
  'Speaking is answered aloud with dictation where the browser offers it (or typed), and the examiner\'s side is scripted in advance. It is marked on what you said — task, range, accuracy, coherence — never on pronunciation or fluency, which a transcript cannot show.';
const MARKING_CAVEAT =
  'Writing and speaking are marked by Claude against the exam\'s own criteria. A real panel would differ by a mark or two either way, so treat a narrow pass or fail as "about there".';
const PAPER_CAVEAT =
  'The paper is newly written to the official format and syllabus for this level; it is not a past paper.';

/* ------------------------------------------------------------------ *
 * French — DELF A1–B2, DALF C1–C2
 * ------------------------------------------------------------------ */

function delf(level: CefrLevel, sections: LevelSectionBlueprint[]): LevelExamBlueprint {
  const dalf = level === 'C1' || level === 'C2';
  return {
    lang: 'fr', level, exam: `${dalf ? 'DALF' : 'DELF'} ${level}`, body: LANGUAGES.fr.body,
    totalMarks: 100, passMarks: 50,
    passRule: level === 'C2'
      ? '50 out of 100 overall, with at least 10 out of 50 in each of the two papers.'
      : '50 out of 100 overall, with at least 5 out of 25 in each of the four papers.',
    caveats: [PAPER_CAVEAT, SPEAKING_CAVEAT, MARKING_CAVEAT],
    sections: sections.map((s) => ({ ...s, minMarks: level === 'C2' ? 10 : 5 })),
  };
}

const FR: LevelExamBlueprint[] = [
  delf('A1', [
    section('co', 'listening', 'Listening', 'Compréhension de l\'oral', 20, 25, [
      mcq('Annonces et messages', 'Four very short recordings from everyday life (a voicemail, a station or shop announcement, a radio weather or event notice). One or two multiple-choice questions each on the practical facts: a time, a place, a price, what to do.', 6, 9),
      mcq('Courts dialogues', 'Four short dialogues in everyday situations (at the baker\'s, asking the way, arranging to meet). For each, identify the situation or the one fact asked for.', 5, 8),
      mcq('Conversation', 'One slower conversation between two people about plans or daily life, with four multiple-choice questions on who, where, when, what.', 5, 8),
    ], { plays: 2 }),
    section('ce', 'reading', 'Reading', 'Compréhension des écrits', 30, 25, [
      mcq('Comprendre un message', 'A short personal message (email, postcard, text) from a friend. Questions on who wrote, why, and the practical details.', 5, 7),
      mcq('Lire pour s\'orienter', 'Five small ads or notices (flats, lessons, events, opening hours). Match each person\'s need to the right notice.', 5, 6),
      mcq('Suivre des instructions', 'A short set of instructions or a simple programme (a recipe, how to register, a timetable). Questions on what to do and in what order.', 4, 6),
      mcq('Lire pour s\'informer', 'A very short informative text (a leaflet, a poster for an event). Questions on dates, prices, conditions.', 4, 6),
    ]),
    section('pe', 'writing', 'Writing', 'Production écrite', 30, 25, [
      write('Compléter une fiche', 'Fill in a form (hotel registration, club membership, library card) with invented but plausible personal details: name, nationality, date of birth, address, occupation, and two short free answers. Present the form as a labelled list of 10 fields to complete.', 10, [15, 40]),
      write('Rédiger un message simple', 'Write a short postcard, email or message on an everyday subject set by the paper (describe your holiday, invite a friend, tell a colleague about your weekend).', 15, [40, 50]),
    ]),
    section('po', 'speaking', 'Speaking', 'Production orale', 7, 25, [
      speak('Entretien dirigé', 'The examiner asks simple questions about you: name, family, where you live, work or studies, tastes, daily routine.', 5, 8),
      speak('Échange d\'informations', 'You are given five word cards (e.g. "âge ?", "sport ?", "vacances ?"). For each, ask the examiner a correct question using that word. Each turn shows one card.', 5, 8, 600),
      speak('Dialogue simulé', 'A role-play buying something or arranging a service (at the market, a ticket office, a café). The examiner plays the seller; you ask for things, ask prices, pay. Each turn is the seller\'s line.', 4, 9),
    ]),
  ]),
  delf('A2', [
    section('co', 'listening', 'Listening', 'Compréhension de l\'oral', 25, 25, [
      mcq('Annonces publiques', 'Six short public announcements (station, airport, supermarket, museum). One multiple-choice question each on what the listener must do or know.', 6, 6),
      mcq('Émissions de radio', 'Three short radio extracts (news in brief, weather, a what\'s-on slot). Two multiple-choice questions each.', 6, 6),
      mcq('Message sur répondeur', 'One voicemail from a friend or a service changing an arrangement. Questions on the reason, the new time and place, what to bring.', 6, 6),
      mcq('Dialogues', 'Four everyday dialogues. For each, pick the matching situation (asking for information, apologising, complaining, congratulating…) or the key fact.', 7, 7),
    ], { plays: 2 }),
    section('ce', 'reading', 'Reading', 'Compréhension des écrits', 30, 25, [
      mcq('Lire des panneaux et annonces', 'Six signs or small ads. Match each to the person or situation it suits.', 6, 6),
      mcq('Lire une correspondance', 'A personal letter or email (an invitation, news, thanks). Questions on the writer\'s purpose and the details.', 6, 6),
      mcq('Lire des instructions', 'A practical text: house rules, how a service works, a notice for residents. Questions on what is allowed and required.', 6, 6),
      mcq('Lire pour s\'informer', 'A short press article on an everyday topic. Questions on the main points.', 7, 7),
    ]),
    section('pe', 'writing', 'Writing', 'Production écrite', 45, 25, [
      write('Décrire un événement ou une expérience', 'Write to a friend or in a diary about a recent personal experience named by the paper (a trip, a party, a first day in a new job), saying what happened and how you felt.', 13, [60, 80]),
      write('Inviter, remercier, s\'excuser, proposer', 'Reply to a short message printed on the paper: accept or refuse an invitation, thank, apologise, propose something else, ask for details.', 12, [60, 80]),
    ]),
    section('po', 'speaking', 'Speaking', 'Production orale', 8, 25, [
      speak('Entretien dirigé', 'The examiner asks about you, your family, your work, your tastes and habits.', 4, 6),
      speak('Monologue suivi', 'You speak alone about one everyday subject set by the paper (your town, a typical weekend, your best friend), then answer two follow-up questions. The first turn states the subject.', 3, 9, 600),
      speak('Exercice en interaction', 'A role-play to settle a practical situation with the examiner (organise an outing, exchange a purchase, book a room). Each turn is the examiner\'s line.', 4, 10),
    ]),
  ]),
  delf('B1', [
    section('co', 'listening', 'Listening', 'Compréhension de l\'oral', 25, 25, [
      mcq('Conversation', 'A conversation between two native speakers about a decision, a problem or plans. Multiple-choice questions on opinions, reasons and what is agreed.', 6, 8),
      mcq('Émission de radio — information', 'A radio news report or feature of about a minute and a half on a topic of general interest. Questions on the facts and figures given.', 7, 8),
      mcq('Émission de radio — interview', 'A radio interview of about two minutes with someone about their job, project or experience. Questions on their views and the detail.', 7, 9),
    ], { plays: 2 }),
    section('ce', 'reading', 'Reading', 'Compréhension des écrits', 45, 25, [
      mcq('Lire pour s\'orienter', 'Four short descriptions (courses, restaurants, flats, holidays) and a set of five criteria. For each description and criterion, does it fit: yes or no. Then which one fits everything.', 9, 9),
      mcq('Lire pour s\'informer', 'A press article of about 400 words on a social topic. Multiple-choice and true/false questions on the main ideas and the author\'s points.', 8, 8),
      mcq('Lire pour s\'informer — texte argumentatif', 'A second article of about 400 words giving opinions (a column, a forum post, a reader\'s letter). Questions on attitudes, arguments and meaning in context.', 8, 8),
    ]),
    section('pe', 'writing', 'Writing', 'Production écrite', 45, 25, [
      write('Expression d\'une attitude personnelle', 'Write an essay, a letter or an article giving your personal view on a general subject set by the paper (working from home, tourism in your town, phones at school), with reasons and examples.', 25, [160, 180]),
    ]),
    section('po', 'speaking', 'Speaking', 'Production orale', 15, 25, [
      speak('Entretien dirigé', 'Talk about yourself, your activities, interests, past and plans, prompted by the examiner.', 4, 6),
      speak('Exercice en interaction', 'A role-play with a problem to resolve (a noisy neighbour, a faulty purchase, convincing a friend). Each turn is the examiner\'s line.', 4, 8),
      speak('Expression d\'un point de vue', 'You read a short text of a few lines raising a question, then present its subject and give your own opinion in a structured monologue of about three minutes; the examiner then asks two questions. The first turn gives the text.', 3, 11, 600),
    ]),
  ]),
  delf('B2', [
    section('co', 'listening', 'Listening', 'Compréhension de l\'oral', 30, 25, [
      mcq('Document long — interview ou débat', 'A long recording of four to five minutes — a radio interview, a talk or a debate on a social or cultural issue. Multiple-choice questions on the positions taken, the arguments, implied attitudes and specific detail. Heard twice.', 12, 13),
      mcq('Documents courts', 'Three short radio extracts of about a minute each (news item, chronicle, advert-style feature). Questions on purpose, tone and key facts. In the real exam these are heard once.', 9, 12),
    ], { plays: 2 }),
    section('ce', 'reading', 'Reading', 'Compréhension des écrits', 60, 25, [
      mcq('Texte informatif', 'A press article of about 450 words about France or the French-speaking world. Questions on main ideas, detail and vocabulary in context.', 8, 9),
      mcq('Texte argumentatif', 'An opinion piece of about 450 words taking a side on a debated issue. Questions on the thesis, each argument, the writer\'s tone and what is implied.', 8, 9),
      mcq('Points de vue', 'Three or four short opinions from different people on one question. Decide who holds which view.', 6, 7),
    ]),
    section('pe', 'writing', 'Writing', 'Production écrite', 60, 25, [
      write('Prise de position personnelle argumentée', 'Write a formal letter, a contribution to a debate or a critical article defending a position on the situation set by the paper (to a mayor about a closure, to a magazine about an article, to management about a new rule).', 25, [250, 300]),
    ]),
    section('po', 'speaking', 'Speaking', 'Production orale', 20, 25, [
      speak('Défense d\'un point de vue', 'From a short document of a few lines raising a problem, bring out the issue and present a clear, argued opinion as a continuous talk of five to seven minutes. The first turn gives the document.', 1, 13, 1800),
      speak('Débat', 'The examiner challenges your position with counter-arguments and questions; defend, nuance and develop it. Each turn is one challenge.', 4, 12),
    ]),
  ]),
  delf('C1', [
    section('co', 'listening', 'Listening', 'Compréhension de l\'oral', 40, 25, [
      mcq('Document long', 'A long recording of about six to eight minutes — a lecture, a broadcast interview or a discussion at natural speed with digressions. Questions on the line of argument, nuance, attitude and precise detail. Heard twice.', 12, 18),
      mcq('Documents courts', 'Several short radio extracts (flash news, polls, adverts, chronicles). One or two questions each on the gist and function. Heard once in the real exam.', 6, 7),
    ], { plays: 2 }),
    section('ce', 'reading', 'Reading', 'Compréhension des écrits', 50, 25, [
      mcq('Texte d\'idées', 'A literary or journalistic text of ideas of 1,500 to 2,000 words. Questions on structure, argument, implicit meaning, tone, and the sense of expressions in context.', 14, 25),
    ]),
    section('pe', 'writing', 'Writing', 'Production écrite', 150, 25, [
      write('Synthèse de documents', 'Two or three documents of about 1,000 words in total on one theme are printed on the paper. Write an objective synthesis that reorganises their ideas in your own words, with no personal opinion.', 13, [200, 240]),
      write('Essai argumenté', 'On the same theme, write an argued text taking a personal position, in a set context (a letter to an editor, an article for a magazine).', 12, [250, 320]),
    ]),
    section('po', 'speaking', 'Speaking', 'Production orale', 30, 25, [
      speak('Exposé', 'From a short dossier of two documents on one theme, give a structured presentation of about ten minutes with a clear problématique, plan and conclusion. The first turn gives the dossier.', 1, 13, 3600),
      speak('Entretien', 'The examiner questions your presentation and widens the debate. Each turn is one question.', 4, 12),
    ]),
  ]),
  delf('C2', [
    section('cpo', 'speaking', 'Listening and speaking', 'Compréhension et production orales', 30, 50, [
      speak('Compte rendu du document sonore', 'A recording of about fifteen minutes (a debate, lecture or documentary) is heard twice. Give a faithful, ordered account of its content in your own words. The listening script is this task\'s document; the first turn asks for the account.', 1, 20, 3600),
      speak('Développement personnel', 'Starting from the question raised by the recording, present your own structured, argued view as a formal talk of about ten minutes.', 1, 15),
      speak('Débat', 'The examiner debates your position. Each turn is a challenge to answer.', 4, 15),
    ], { plays: 2 }),
    section('cpe', 'writing', 'Reading and writing', 'Compréhension et production écrites', 210, 50, [
      write('Production d\'un texte structuré', 'A dossier of several documents totalling about 2,000 words is printed on the paper. Using it, write a structured text of a set genre (article, editorial, report, speech) for a stated readership, taking and defending a position.', 50, [700, 900]),
    ]),
  ]),
];

/* ------------------------------------------------------------------ *
 * Spanish — DELE
 * ------------------------------------------------------------------ */

function dele(level: CefrLevel, sections: LevelSectionBlueprint[]): LevelExamBlueprint {
  if (level === 'C2') {
    return {
      lang: 'es', level, exam: 'DELE C2', body: LANGUAGES.es.body, totalMarks: 100, passMarks: 60,
      passRule: 'Each of the three papers is worth 33.33 points, and at least 20 is needed in every one.',
      caveats: [PAPER_CAVEAT, SPEAKING_CAVEAT, MARKING_CAVEAT],
      sections: sections.map((s) => ({ ...s, minMarks: 20 })),
    };
  }
  return {
    lang: 'es', level, exam: `DELE ${level}`, body: LANGUAGES.es.body, totalMarks: 100, passMarks: 60,
    groups: [
      { name: 'Grupo 1 — reading and writing', sectionIds: ['cl', 'eie'], minMarks: 30 },
      { name: 'Grupo 2 — listening and speaking', sectionIds: ['ca', 'eio'], minMarks: 30 },
    ],
    passRule: 'APTO needs 30 out of 50 in each group: reading with writing, and listening with speaking. A strong group cannot rescue a weak one.',
    caveats: [PAPER_CAVEAT, SPEAKING_CAVEAT, MARKING_CAVEAT],
    sections,
  };
}

const ES: LevelExamBlueprint[] = [
  dele('A1', [
    section('cl', 'reading', 'Reading', 'Comprensión de lectura', 45, 25, [
      mcq('Tarea 1 — mensaje personal', 'A short email or postcard to a friend. Five three-option questions on its content.', 5, 5),
      mcq('Tarea 2 — notas y carteles', 'Nine short notes, signs and notices; match six statements to the right one.', 6, 6),
      mcq('Tarea 3 — anuncios', 'Short ads (flats, jobs, classes, restaurants) and six people looking for something; match each person to an ad.', 6, 6),
      mcq('Tarea 4 — información práctica', 'An informative text with practical data (a programme, a timetable, a list of services). Eight questions completing statements about it.', 8, 8),
    ]),
    section('ca', 'listening', 'Listening', 'Comprensión auditiva', 25, 25, [
      mcq('Tarea 1 — diálogos breves', 'Five very short dialogues; for each, choose which of three described pictures or situations matches.', 5, 5),
      mcq('Tarea 2 — avisos', 'Five short announcements or messages; match each to a described image or situation.', 5, 5),
      mcq('Tarea 3 — conversación', 'A conversation in which someone describes eight people or things; match each to a statement.', 8, 8),
      mcq('Tarea 4 — monólogo', 'A short monologue giving personal information; complete seven statements.', 7, 7),
    ], { plays: 2 }),
    section('eie', 'writing', 'Writing', 'Expresión e interacción escritas', 25, 25, [
      write('Tarea 1 — formulario', 'Fill in a form with personal details and short answers (a gym registration, a language-exchange profile). Present it as a labelled list of fields.', 10, [20, 40]),
      write('Tarea 2 — mensaje', 'Write a short email, postcard or note following four content points given on the paper.', 15, [30, 40]),
    ]),
    section('eio', 'speaking', 'Speaking', 'Expresión e interacción orales', 10, 25, [
      speak('Tarea 1 — presentación personal', 'Introduce yourself in a short prepared monologue: name, age, nationality, where you live, languages, work or studies.', 1, 7, 600),
      speak('Tarea 2 — exposición de un tema', 'Speak briefly about one everyday topic from options given (your family, your home, your free time, your daily routine).', 1, 6),
      speak('Tarea 3 — conversación', 'The examiner asks questions about your presentation and topic.', 4, 6),
      speak('Tarea 4 — diálogos con láminas', 'Short exchanges from cards: the examiner asks and you answer, then you ask from a prompt word. Each turn is one card.', 4, 6),
    ]),
  ]),
  dele('A2', [
    section('cl', 'reading', 'Reading', 'Comprensión de lectura', 60, 25, [
      mcq('Tarea 1 — correo personal', 'A personal email or letter. Five three-option questions.', 5, 5),
      mcq('Tarea 2 — anuncios y avisos', 'Eight short public texts (notices, adverts, labels); one three-option question on each.', 8, 8),
      mcq('Tarea 3 — textos descriptivos', 'Three short texts by three people on one subject (their holidays, their neighbourhood); six statements to attribute to the right person.', 6, 6),
      mcq('Tarea 4 — texto informativo', 'A longer informative or narrative text (a biography, a blog entry, a news item). Six three-option questions.', 6, 6),
    ]),
    section('ca', 'listening', 'Listening', 'Comprensión auditiva', 40, 25, [
      mcq('Tarea 1 — conversaciones breves', 'Six short conversations in shops, offices, between friends; one three-option question each.', 6, 6),
      mcq('Tarea 2 — anuncios de radio', 'Six short radio adverts or news items; one three-option question each.', 6, 6),
      mcq('Tarea 3 — conversación', 'An informal conversation between two friends; six statements to attribute to him, her, or neither.', 6, 6),
      mcq('Tarea 4 — mensajes', 'Seven voicemail or public-address messages; match each to one of ten statements.', 7, 7),
    ], { plays: 2 }),
    section('eie', 'writing', 'Writing', 'Expresión e interacción escritas', 45, 25, [
      write('Tarea 1 — carta o correo', 'Reply to a short message from a friend printed on the paper, covering the points asked (greet, explain, propose, say goodbye).', 12, [60, 70]),
      write('Tarea 2 — texto narrativo o descriptivo', 'Write about a personal experience or describe something from your life, from one of two options (a trip you remember, how your town has changed).', 13, [70, 80]),
    ]),
    section('eio', 'speaking', 'Speaking', 'Expresión e interacción orales', 12, 25, [
      speak('Tarea 1 — monólogo', 'Speak for two to three minutes on a prepared everyday topic chosen from two (a memorable trip, your routine, a person important to you), following the content points.', 1, 9, 720),
      speak('Tarea 2 — descripción de una fotografía', 'Describe a photograph of an everyday scene for two to three minutes: the people, the place, what they are doing and feeling. The turn describes the scene in words in place of the photo.', 1, 8),
      speak('Tarea 3 — conversación en situación simulada', 'A role-play that follows from the photograph\'s situation (in a shop, at a station, at the doctor\'s). Each turn is the examiner\'s line.', 4, 8),
    ]),
  ]),
  dele('B1', [
    section('cl', 'reading', 'Reading', 'Comprensión de lectura', 70, 25, [
      mcq('Tarea 1 — relacionar personas y textos', 'Six people each say what they want, and nine short ads or reviews; match each person to one text.', 6, 5),
      mcq('Tarea 2 — texto informativo', 'An informative text of about 400 words (a news story, a report). Six three-option questions.', 6, 5),
      mcq('Tarea 3 — tres textos', 'Three people write about the same kind of experience; six questions asking which person says what.', 6, 5),
      mcq('Tarea 4 — completar un texto', 'A text of about 400 words with six sentences removed; choose from eight which sentence fills each gap.', 6, 5),
      mcq('Tarea 5 — gramática en contexto', 'A short letter or email with six gaps testing grammar (tenses, subjunctive, prepositions, pronouns); three options each.', 6, 5),
    ]),
    section('ca', 'listening', 'Listening', 'Comprensión auditiva', 40, 25, [
      mcq('Tarea 1 — mensajes breves', 'Six short monologues (adverts, voicemail, announcements); one three-option question each.', 6, 5),
      mcq('Tarea 2 — monólogo largo', 'One person talks about an experience for about two minutes; six three-option questions.', 6, 5),
      mcq('Tarea 3 — noticias', 'A radio news bulletin of six items; one three-option question per item.', 6, 5),
      mcq('Tarea 4 — monólogos breves', 'Six people speak briefly on one theme; match each to one of nine statements.', 6, 5),
      mcq('Tarea 5 — conversación', 'An informal conversation between two people; six statements to attribute to him, her, or neither.', 6, 5),
    ], { plays: 2 }),
    section('eie', 'writing', 'Writing', 'Expresión e interacción escritas', 60, 25, [
      write('Tarea 1 — interacción', 'Reply to a letter, email or forum post printed on the paper, with description, narration and the points requested.', 12, [100, 120]),
      write('Tarea 2 — composición', 'Write a composition, diary or blog entry with opinion and personal experience, from one of two options.', 13, [130, 150]),
    ]),
    section('eio', 'speaking', 'Speaking', 'Expresión e interacción orales', 15, 25, [
      speak('Tarea 1 — presentación de un tema', 'Speak for two to three minutes on a prepared topic from two options, following the guiding points.', 1, 7, 900),
      speak('Tarea 2 — conversación', 'The examiner asks follow-up questions on your topic.', 3, 6),
      speak('Tarea 3 — descripción de una fotografía', 'Describe a photograph and imagine the situation for two to three minutes, then answer a question about your own experience. The turn describes the scene in words in place of the photo.', 2, 6),
      speak('Tarea 4 — situación simulada', 'A role-play arising from the photograph (make a complaint, change a booking, ask a favour). Each turn is the examiner\'s line.', 3, 6),
    ]),
  ]),
  dele('B2', [
    section('cl', 'reading', 'Reading', 'Comprensión de lectura', 70, 25, [
      mcq('Tarea 1 — texto informativo complejo', 'A text of about 450 words from the press or a specialist source. Six three-option questions on main ideas and detail.', 6, 6),
      mcq('Tarea 2 — cuatro textos', 'Four people give opinions or experiences on one subject; ten statements to attribute to the right person.', 10, 7),
      mcq('Tarea 3 — texto incompleto', 'A text of about 450 words with six fragments removed; choose from eight which fragment fills each gap.', 6, 6),
      mcq('Tarea 4 — cloze gramatical y léxico', 'A literary or historical text with fourteen gaps; three options each, testing grammar and vocabulary.', 14, 6),
    ]),
    section('ca', 'listening', 'Listening', 'Comprensión auditiva', 40, 25, [
      mcq('Tarea 1 — conversaciones breves', 'Six short conversations; one three-option question each on intention, attitude or fact.', 6, 5),
      mcq('Tarea 2 — conversación', 'A conversation between two people; six statements to attribute to him, her, or neither.', 6, 5),
      mcq('Tarea 3 — entrevista', 'A radio or television interview; six three-option questions.', 6, 5),
      mcq('Tarea 4 — monólogos breves', 'Six people give advice or tell an experience on one theme; match each to one of nine statements.', 6, 5),
      mcq('Tarea 5 — monólogo extenso', 'A talk, lecture or speech; six three-option questions.', 6, 5),
    ], { plays: 2 }),
    section('eie', 'writing', 'Writing', 'Expresión e interacción escritas', 80, 25, [
      write('Tarea 1 — carta a partir de un audio', 'A short news item or announcement is given as this task\'s document (in the real exam it is heard). Write a formal letter or email reacting to it, giving your opinion and making a request or proposal.', 12, [150, 180]),
      write('Tarea 2 — artículo de opinión o reseña', 'From one of two options — survey data described on the paper to comment on, or a review of a book, film or event — write an article or review for a blog or newspaper.', 13, [150, 180]),
    ]),
    section('eio', 'speaking', 'Speaking', 'Expresión e interacción orales', 20, 25, [
      speak('Tarea 1 — valorar propuestas', 'A problem and five or six proposed solutions are given. Speak for three to four minutes weighing their advantages and drawbacks, then answer the examiner\'s questions.', 3, 9, 1200),
      speak('Tarea 2 — describir una situación', 'From a described photograph, imagine and describe the situation and how the people feel for two to three minutes, then converse about the theme.', 3, 8),
      speak('Tarea 3 — opinar sobre datos', 'Survey results are given in words. Give your own answers, compare them with the data and discuss informally.', 3, 8),
    ]),
  ]),
  dele('C1', [
    section('cl', 'reading', 'Reading and use of language', 'Comprensión de lectura y uso de la lengua', 90, 25, [
      mcq('Tarea 1 — texto especializado', 'A long text from a professional or public domain (a contract, a report, instructions). Six three-option questions.', 6, 5),
      mcq('Tarea 2 — texto incompleto', 'A long text with six paragraphs removed; choose from seven which paragraph fills each gap.', 6, 5),
      mcq('Tarea 3 — texto de opinión', 'A long article or essay. Six three-option questions on attitude, implication and argument.', 6, 5),
      mcq('Tarea 4 — reseñas', 'Six short abstracts or reviews; eight statements to match to the right one.', 8, 5),
      mcq('Tarea 5 — cloze', 'A complex text with fourteen gaps; three options each, on grammar and precise vocabulary.', 14, 5),
    ]),
    section('ca', 'listening', 'Listening and use of language', 'Comprensión auditiva y uso de la lengua', 50, 25, [
      mcq('Tarea 1 — conferencia', 'A lecture or talk; complete six notes, choosing each missing phrase from twelve options.', 6, 6),
      mcq('Tarea 2 — conversaciones', 'Four conversations; two three-option questions each on attitude and intention.', 8, 6),
      mcq('Tarea 3 — entrevista o debate', 'A broadcast interview or debate; six three-option questions.', 6, 6),
      mcq('Tarea 4 — diálogos breves', 'Ten very short dialogues rich in idiom; one three-option question each on what the speaker means.', 10, 7),
    ], { plays: 2 }),
    section('eie', 'writing', 'Writing', 'Expresión e interacción escritas', 80, 25, [
      write('Tarea 1 — texto a partir de una conferencia', 'A talk is given as this task\'s document (in the real exam it is heard, with note-taking). Write an expository-argumentative text summarising its main points and giving your considered opinion.', 13, [220, 250]),
      write('Tarea 2 — texto formal', 'From one of two options, write a formal text: a letter to an institution, a report, a review or an article.', 12, [180, 220]),
    ]),
    section('eio', 'speaking', 'Speaking', 'Expresión e interacción orales', 20, 25, [
      speak('Tarea 1 — monólogo a partir de un texto', 'From a text of about 800 words given on the paper, speak for three to five minutes: summarise it and give your view.', 1, 9, 1200),
      speak('Tarea 2 — debate', 'The examiner debates the text\'s theme with you in a formal register. Each turn is one question.', 4, 8),
      speak('Tarea 3 — negociación', 'From four described photographs, negotiate with the examiner which best fits a stated purpose (a campaign poster, a magazine cover). Each turn is the examiner\'s line.', 3, 8),
    ]),
  ]),
  dele('C2', [
    section('p1', 'use', 'Use of language, reading and listening', 'Uso de la lengua, comprensión de lectura y auditiva', 105, 33.33, [
      mcq('Tarea 1 — cloze léxico', 'A demanding text with twelve gaps; three options each, on precise vocabulary and collocation.', 12, 5),
      mcq('Tarea 2 — texto incompleto', 'A long text with six fragments removed; choose from seven.', 6, 5),
      mcq('Tarea 3 — textos breves', 'Six short specialised texts; eight statements to match to the right one.', 8, 5),
      mcq('Tarea 4 — conferencia (audio)', 'A lecture, given as the script of a recording; choose the five statements, out of twelve, that summarise it. Present as five questions each asking which statement is supported.', 5, 5),
      mcq('Tarea 5 — conversaciones (audio)', 'Two speakers discuss an issue; fifteen statements to attribute to him, her, or neither.', 15, 7),
      mcq('Tarea 6 — entrevista (audio)', 'A long broadcast interview; six three-option questions.', 6, 6.33),
    ], { plays: 2 }),
    section('p2', 'writing', 'Integrated skills: listening, reading and writing', 'Destrezas integradas: comprensión auditiva y de lectura y expresión escrita', 150, 33.33, [
      write('Tarea 1 — texto a partir de varias fuentes', 'Several sources on one theme are given as documents (one would be heard in the real exam). Write an article, report or formal letter that brings them together and argues a position.', 14, [400, 450]),
      write('Tarea 2 — reescritura', 'A badly written or wrong-register text is given. Rewrite it as the genre requested, correcting, reorganising and adapting the register.', 10, [150, 250]),
      write('Tarea 3 — texto a partir de datos', 'Data from graphs or tables are described on the paper. Write a report or article that interprets them.', 9.33, [200, 250]),
    ]),
    section('p3', 'speaking', 'Integrated skills: reading and speaking', 'Destrezas integradas: comprensión de lectura y expresión e interacción orales', 20, 33.33, [
      speak('Tarea 1 — presentación', 'From several texts and a graphic given on the paper, give a formal presentation of six to eight minutes on the theme.', 1, 14, 1800),
      speak('Tarea 2 — conversación formal', 'The examiner discusses your presentation in depth. Each turn is one question.', 4, 10),
      speak('Tarea 3 — conversación informal', 'Newspaper headlines on a current theme are given; comment and converse spontaneously.', 3, 9.33),
    ]),
  ]),
];

/* ------------------------------------------------------------------ *
 * Irish — TEG
 * ------------------------------------------------------------------ */

function teg(level: CefrLevel, sections: LevelSectionBlueprint[], caveats: string[] = []): LevelExamBlueprint {
  const c1 = level === 'C1';
  return {
    lang: 'ga', level,
    exam: `TEG ${level}`, body: LANGUAGES.ga.body,
    totalMarks: 100, passMarks: c1 ? 60 : 50,
    passRule: c1
      ? '60% overall, with at least 10 out of 20 in each of the five papers.'
      : '50% overall. There is no minimum in any single paper.',
    bands: c1
      ? [{ label: 'Pass with distinction', from: 80 }, { label: 'Pass', from: 60 }]
      : [{ label: 'Pass with distinction', from: 80 }, { label: 'Pass with merit', from: 65 }, { label: 'Pass', from: 50 }],
    caveats: [
      PAPER_CAVEAT,
      'Listening is read by abair.ie\'s Conamara voice — one synthetic voice, where TEG uses several speakers and dialects. The text of each recording is sent to abair.ie to be spoken.',
      'Tasks that use pictures in the real paper (a drawing, a picture story) are given as a written description of the scene.',
      SPEAKING_CAVEAT, MARKING_CAVEAT, ...caveats,
    ],
    sections: c1 ? sections.map((s) => ({ ...s, minMarks: 10 })) : sections,
  };
}

const GA: LevelExamBlueprint[] = [
  teg('A1', [
    section('cl', 'listening', 'Listening', 'Cluastuiscint', 25, 25, [
      short('Cuid 1 — eolas pearsanta', 'Two informal monologues in which people introduce themselves. Write down key personal information as one word or a number (job, number of children, pastime, where they live).', 12, 12),
      mcq('Cuid 2 — fógraí', 'Three short semi-formal announcements (a shop, a class, an event). Two questions each on times, days, prices, places.', 6, 12),
      mcq('Cuid 3 — comhráite gearra', 'Three short conversations between friends or with a shop assistant. Two questions each identifying what is wanted or arranged.', 6, 12),
      mcq('Cuid 4 — teachtaireachtaí', 'Three voicemail messages. Two questions each identifying who, when and what to do.', 6, 12),
    ], { plays: 2 }),
    section('lt', 'reading', 'Reading', 'Léamhthuiscint', 60, 25, [
      mcq('Cuid 1 — abairtí a chríochnú', 'Five sentences on one theme, each to complete with the right word. Four options each.', 5, 10),
      mcq('Cuid 2 — comhráite a chríochnú', 'Five short conversational exchanges: choose the right response. Three options each.', 5, 10),
      mcq('Cuid 3 — fógraí agus comharthaí', 'Six signs or short notices; match each to its meaning.', 6, 12),
      mcq('Cuid 4 — fógra nó bileog', 'An advertisement or leaflet (a course, a festival, a house to let). Six questions finding specific information.', 6, 12),
      mcq('Cuid 5 — téacs gearr', 'A short personal text (an email, a profile). Seven questions on its content.', 7, 14),
    ]),
    section('sc', 'writing', 'Writing', 'Scríobh', 30, 10, [
      gap('Cuid 1 — triail líonta bearnaí', 'An informal email or note with ten gaps, one word each, no options. Tests the right word, structure and spelling — a misspelt word earns nothing.', 10, 10),
      mcq('Cuid 2 — triail líonta bearnaí (ilrogha)', 'A second informal email or note with eight gaps and options for each, testing grammatical and structural accuracy (prepositional pronouns, verb forms, mutations).', 8, 16),
    ]),
    section('lb', 'speaking', 'Speaking', 'Labhairt', 10, 40, [
      speak('Cuid 1 — ceisteanna', 'Questions about your daily life: home, family, work, hobbies, holidays and travel.', 6, 16),
      speak('Cuid 2 — rólghlacadh', 'Role-play from a card showing an advertisement (evening classes, a new restaurant, a house to let). First answer the examiner\'s questions about time, date, place, cost, phone number; then ask the examiner the same kinds of question about a similar advert. The first turn prints the card.', 6, 14, 300),
      speak('Cuid 3 — pictiúr a chur síos', 'Describe a drawing of an everyday scene (given here in words) after one minute to look at it.', 1, 10, 60),
    ]),
  ]),
  teg('A2', [
    section('cl', 'listening', 'Listening', 'Cluastuiscint', 25, 25, [
      short('Cuid 1 — fógraí', 'Three short announcements. Two questions each, answered with one word, a number or a phrase.', 6, 12),
      short('Cuid 2 — comhráite neamhfhoirmiúla', 'Three short informal conversations. Two questions each for simple factual information, answered with a word, number or phrase.', 6, 12),
      mcq('Cuid 3 — teachtaireachtaí', 'Three voicemail messages. Three true-or-false style questions each.', 9, 9),
      mcq('Cuid 4 — comhrá níos faide', 'A longer conversation about plans or a recent event. Six multiple-choice questions.', 6, 12),
    ], { plays: 2 }),
    section('lt', 'reading', 'Reading', 'Léamhthuiscint', 55, 25, [
      mcq('Ceist 1 — comhrá', 'A dialogue between friends or relatives with six lines missing; choose each from nine possible lines.', 6, 12),
      mcq('Ceist 2 — ráitis ghearra', 'Six short statements or questions; choose the right answer or meaning from three.', 6, 12),
      mcq('Ceist 3 — fógraí', 'Short advertisements and notices; six questions finding specific information.', 6, 12),
      mcq('Ceist 4 — ríomhphost nó litir', 'A personal email or letter; six questions on its content.', 6, 12),
      mcq('Ceist 5 — alt gearr', 'A short article or profile; twelve true/false/not-stated questions.', 12, 12),
    ]),
    section('sc', 'writing', 'Writing', 'Scríobh', 35, 15, [
      write('Ceist 1 — alt gearr ó phictiúir', 'Write a short paragraph telling the story shown in a series of pictures (given here as a numbered list of what each picture shows), in the past tense.', 12, [40, 60]),
      write('Ceist 2 — ríomhphost nó nóta', 'Write an email or informal note guided by points on the paper (invite someone, explain a change of plan, thank a friend).', 12, [40, 60]),
      gap('Ceist 3 — líon na bearnaí', 'A short text with ten gaps, one word each, testing verb forms, prepositional pronouns and mutations.', 10, 10),
    ]),
    section('lb', 'speaking', 'Speaking', 'Labhairt', 12, 35, [
      speak('Cuid 1 — ceisteanna', 'Questions about your daily life: where you live, family, work, hobbies, holidays, travel.', 6, 14),
      speak('Cuid 2 — rólghlacadh', 'Role-play from a card of key words about an event (planning a holiday, describing a weekend). First answer the examiner\'s questions on dates, places, price, journeys; then ask the examiner about theirs. The first turn prints the card.', 6, 12, 300),
      speak('Cuid 3 — scéal ó phictiúir', 'Tell the story in six pictures (given here in words) after one minute to look.', 1, 9, 60),
    ]),
  ]),
  teg('B1', [
    section('cl', 'listening', 'Listening', 'Cluastuiscint', 30, 25, [
      mcq('Ceist 1 — míreanna gearra', 'Three short items (announcements, adverts). Two questions each identifying the main point.', 6, 12),
      short('Ceist 2 — comhráite gearra', 'Three short conversations. Two short-answer questions each for specific information, answered in Irish.', 6, 12),
      short('Ceist 3 — agallamh raidió', 'An interview from a radio programme. Six short-answer questions, answered in Irish.', 6, 12),
      mcq('Ceist 4 — píosa níos faide', 'A longer conversation or report. Six multiple-choice questions for detailed understanding.', 6, 12),
    ], { plays: 2 }),
    section('lt', 'reading', 'Reading', 'Léamhthuiscint', 45, 25, [
      mcq('Ceist 1 — téacsanna gearra', 'Five short texts (notices, messages, adverts); one multiple-choice question each.', 5, 10),
      mcq('Ceist 2 — litir, suíomh gréasáin nó sliocht', 'An informal letter, a website or a passage; seven questions on content and the writer\'s attitude.', 7, 14),
      mcq('Ceist 3 — alt nuachtáin', 'A newspaper or magazine article; eight questions on main points and detail.', 8, 16),
    ]),
    section('sc', 'writing', 'Writing', 'Scríobh', 45, 20, [
      gap('Ceist 1 — líon na bearnaí', 'An email, short letter or note with ten gaps, one word each. The right initial mutation and spelling are required.', 10, 10),
      write('Ceist 2 — nóta nó ríomhphost', 'Write an email or informal note on the situation given. Marks are lost for ignoring the word count.', 15, [45, 55]),
      write('Ceist 3 — litir neamhfhoirmiúil', 'Part of a letter from a friend is printed on the paper. Write a reply dealing with the questions and points in it.', 25, [110, 130]),
    ]),
    section('lb', 'speaking', 'Speaking', 'Labhairt', 15, 30, [
      speak('Cuid 1 — ceisteanna', 'Questions about your daily life, with opinions: where you live, family, work, hobbies, plans for holidays and study.', 6, 12),
      speak('Cuid 2 — rólghlacadh', 'Role-play from a card of key words about an event, plan or experience, read for one minute. Answer the examiner\'s questions about it, then ask the examiner about a similar one. The first turn prints the card.', 6, 10, 60),
      speak('Cuid 3 — ábhar a phlé', 'Speak about a familiar topic set by the examiner (a place you know well, a film or book, learning Irish), then answer two follow-up questions.', 3, 8),
    ]),
  ]),
  teg('B2', [
    section('cl', 'listening', 'Listening', 'Cluastuiscint', 35, 25, [
      mcq('Ceist 1 — míreanna nuachta', 'Three national or international news items. Two questions each for specific information.', 6, 12),
      mcq('Ceist 2 — téacsanna éagsúla', 'Six different short texts (conversations, extracts from radio programmes, announcements). One question each on the gist or the speaker\'s attitude.', 6, 12),
      short('Ceist 3 — agallamh', 'A radio interview. Six short-answer questions for detail, answered in Irish.', 6, 12),
      mcq('Ceist 4 — plé nó tuairisc', 'A discussion or report, heard once in the real exam. Six multiple-choice questions.', 6, 12),
    ], { plays: 2 }),
    section('lt', 'reading', 'Reading', 'Léamhthuiscint', 60, 25, [
      mcq('Ceist 1 — meaitseáil', 'A factual paragraph or opinion piece from a newspaper or magazine, or an extract from a diary or book, in six parts; match each to one of eight headings or summaries.', 6, 12),
      mcq('Ceist 2 — alt', 'An article. Seven questions on specific information and the meaning of words and phrases in context.', 7, 14),
      mcq('Ceist 3 — píosa tuairimíochta', 'An opinion piece. Seven questions on the argument and the writer\'s stance.', 7, 14),
    ]),
    section('sc', 'writing', 'Writing and use of Irish', 'Scríbhneoireacht agus Úsáid na Gaeilge', 105, 25, [
      write('Tasc 1 — scríbhneoireacht threoraithe', 'Read a letter, note, message or email printed on the paper and reply — formal or informal letter, email, report or application — developing its key points in your own words.', 30, [160, 180]),
      write('Tasc 2 — scríbhneoireacht oscailte', 'Write a letter, review, description, story, article or essay on the subject given.', 30, [160, 180]),
      short('Tasc 3 — eagarthóireacht', 'A newspaper-style text is printed with numbered lines and fifteen errors of grammar or spelling. Each question quotes one line; write the corrected word or phrase.', 15, 30),
      short('Tasc 4 — aistriúchán', 'Translate six short English sentences into Irish, each built around a point of grammar (the genitive, conditional, copula, indirect relative, numbers, prepositions).', 6, 30),
    ]),
    section('lb', 'speaking', 'Speaking', 'Labhairt', 18, 25, [
      speak('Cuid 1 — ceisteanna ginearálta', 'Questions on general topics — background, hobbies, work, learning Irish — where answers are developed with reasons and examples.', 5, 9),
      speak('Cuid 2 — rólghlacadh', 'A role-play with a problem to sort out or something to negotiate. Each turn is the examiner\'s line.', 4, 8, 60),
      speak('Cuid 3 — plé ar ábhar', 'Present your view on a topical subject for two to three minutes, then defend it against two questions.', 3, 8, 120),
    ]),
  ]),
  teg('C1', [
    section('lt', 'reading', 'Reading', 'Léamhthuiscint', 75, 20, [
      mcq('Ceist 1 — alt fada', 'A long article or essay from serious journalism or academic writing. Eight questions on argument, implication and tone.', 8, 16),
      mcq('Ceist 2 — téacs liteartha nó stairiúil', 'A literary or historical extract, which may show dialect features. Seven questions on meaning, register and reference.', 7, 14),
      mcq('Ceist 3 — meaitseáil', 'Five short specialised texts; six statements to match to the right one.', 6, 10),
    ]),
    section('sc', 'writing', 'Writing', 'Scríbhneoireacht', 90, 20, [
      write('Tasc 1 — téacs foirmiúil', 'Write a formal text — a report, a proposal, a formal letter or a submission — from material printed on the paper.', 20, [250, 300]),
      write('Tasc 2 — aiste nó alt', 'Write an essay or opinion article on one of the subjects given, in a polished, accurate register.', 20, [300, 350]),
    ]),
    section('ug', 'use', 'Use of Irish', 'Úsáid na Gaeilge', 60, 20, [
      short('Ceist 1 — eagarthóireacht', 'A text with fifteen errors of grammar, spelling or idiom. Each question quotes one line; write the corrected word or phrase.', 15, 15),
      short('Ceist 2 — aistriúchán', 'Translate eight English sentences into accurate, idiomatic Irish, each turning on an advanced point (the genitive after compound prepositions, the autonomous verb, indirect speech, the copula, numerals).', 8, 16),
      gap('Ceist 3 — líon na bearnaí', 'A text with ten gaps, one word each, testing precise vocabulary and idiom.', 10, 10),
    ]),
    section('cl', 'listening', 'Listening', 'Cluastuiscint', 40, 20, [
      mcq('Ceist 1 — clár raidió', 'An extract from a current-affairs radio programme at natural speed. Seven questions on argument and attitude.', 7, 14),
      short('Ceist 2 — léacht nó caint', 'A lecture or talk. Six short-answer questions, answered in Irish.', 6, 12),
      mcq('Ceist 3 — plé', 'A discussion among several speakers. Six questions on who holds which view.', 6, 12),
    ], { plays: 2 }),
    section('lb', 'speaking', 'Speaking', 'Labhairt', 20, 20, [
      speak('Cuid 1 — agallamh', 'A searching interview about your background, work and interests, in which answers are developed at length.', 4, 7),
      speak('Cuid 2 — cur i láthair', 'Give a structured presentation of four to five minutes on a subject from the paper.', 1, 7, 600),
      speak('Cuid 3 — plé', 'The examiner debates the subject with you. Each turn is one challenge.', 4, 6),
    ]),
  ], ['TEG publishes the C1 papers (Reading, Writing, Use of Irish, Listening, Oral) and its 60% / 10-out-of-20 rule; the tasks inside each paper here are modelled on its sample papers\' list rather than a full specification.']),
];

/* ------------------------------------------------------------------ *
 * Welsh — WJEC Dysgu Cymraeg
 * ------------------------------------------------------------------ */

function wjec(level: CefrLevel, name: string, sections: LevelSectionBlueprint[], caveats: string[] = []): LevelExamBlueprint {
  return {
    lang: 'cy', level, exam: `${name} (${level})`, body: LANGUAGES.cy.body,
    totalMarks: 100, passMarks: 60,
    passRule: '60% of the marks overall is usually a pass; 80% is a Distinction (Rhagoriaeth).',
    bands: [{ label: 'Rhagoriaeth — Distinction', from: 80 }, { label: 'Llwyddo — Pass', from: 60 }],
    caveats: [
      PAPER_CAVEAT,
      'macOS has no Welsh voice. If this browser has none either, each listening text is shown to read for a limited time instead of being played, which is easier than hearing it.',
      'Tasks that use a picture or a partner in the real exam are given as a written scene or a scripted interviewer.',
      SPEAKING_CAVEAT, MARKING_CAVEAT, ...caveats,
    ],
    sections,
  };
}

const CY: LevelExamBlueprint[] = [
  wjec('A1', 'Mynediad', [
    section('gw', 'listening', 'Listening comprehension', 'Gwrando a Deall', 25, 20, [
      short('Deialog', 'A simple dialogue between two people. Eight simple factual questions about it, answered in a word or short phrase.', 8, 12),
      short('Bwletin tywydd', 'A simple weather bulletin for different parts of Wales and days. Complete a grid: each question asks for the weather or temperature for one place or day.', 6, 8),
    ], { plays: 3 }),
    section('si', 'speaking', 'Speaking', 'Siarad', 8, 55, [
      speak('Darllen yn uchel', 'Read a short dialogue aloud with the interviewer after two minutes to look at it. The first turn prints the dialogue; say your part.', 1, 10, 120),
      speak('Ateb cwestiynau', 'The interviewer asks simple personal questions — name, where you live, work, family, what you did yesterday, what you like.', 8, 20),
      speak('Ateb cwestiynau am lun', 'Questions about a picture of a person and their day (given here in words), answered in complete sentences.', 5, 12),
      speak('Gofyn cwestiynau', 'Five written words or phrases are shown one at a time (e.g. "byw", "gwaith", "neithiwr"); ask a correct question using each.', 5, 13),
    ]),
    section('da', 'reading', 'Reading comprehension and gap-filling', 'Darllen a Deall, a Llenwi Bylchau', 30, 15, [
      short('Hysbysebion', 'Short notices or adverts with questions based on them, needing short answers. Spelling and grammar are not penalised here.', 6, 5),
      short('Deialog', 'A dialogue to read, with questions on the information in it, answered briefly.', 6, 5),
      gap('Llenwi bylchau', 'Ten sentences with a gap in each: a verb form, a preposition, a mutation, a possessive. One word each; here accuracy counts.', 10, 5),
    ]),
    section('ys', 'writing', 'Writing', 'Ysgrifennu', 30, 10, [
      write('Cerdyn post', 'Write a postcard using the five words or phrases given on the paper.', 5, [35, 55]),
      write('Portread byr', 'Write a short portrait of a person from a picture and a few facts about them (given here in words).', 5, [35, 55]),
    ]),
  ]),
  wjec('A2', 'Sylfaen', [
    section('gw', 'listening', 'Listening comprehension', 'Gwrando a Deall', 50, 20, [
      short('Negeseuon ffôn', 'Three telephone messages. Note the main points of each: who, about what, what to do, when.', 9, 10),
      mcq('Deialog', 'A dialogue between two people making arrangements or discussing an event. Eight questions on it.', 8, 10),
    ], { plays: 3 }),
    section('si', 'speaking', 'Speaking', 'Siarad', 12, 50, [
      speak('Cael gwybodaeth', 'An advertisement with five pieces of information missing is shown. Ask the interviewer a question to get each one. The first turn prints the advert; each further turn names a gap.', 5, 15, 60),
      speak('Siarad am bynciau', 'Five topics are on the card (work, holidays, family, interests, the weekend). Say something about each, then answer follow-up questions on one of them.', 7, 20),
      speak('Holi\'r cyfwelydd', 'Ask the interviewer questions on a topic from the card, with follow-up questions based on their answers. Each turn is the interviewer\'s reply to respond to.', 4, 15),
    ]),
    section('da', 'reading', 'Reading and gap-filling', 'Darllen a Llenwi Bylchau', 40, 15, [
      mcq('Erthygl', 'A short article; questions on the information in it.', 6, 5),
      mcq('Negeseuon e-bost', 'Four email messages and six possible headings; choose the heading that gives the gist of each message.', 4, 4),
      gap('Llenwi bylchau', 'Twelve sentences with a gap in each, one word, testing tenses, prepositions and mutations.', 12, 6),
    ]),
    section('ys', 'writing', 'Writing', 'Ysgrifennu', 40, 15, [
      write('Nodyn neu neges', 'Write a note or message on the topic given (to a neighbour, a colleague, a friend).', 6, [50, 70]),
      write('Llythyr', 'Write a short letter or email on a personal subject set by the paper, using past and future.', 9, [80, 100]),
    ]),
  ]),
  wjec('B1', 'Canolradd', [
    section('gw', 'listening', 'Listening', 'Gwrando a Deall', 50, 15, [
      short('Deialog', 'A dialogue between two people discussing a problem or plans. Questions on it, answered in Welsh; spelling is not penalised.', 8, 8),
      short('Bwletin newyddion', 'A news bulletin of several items. Questions on each item, answered in Welsh.', 8, 7),
    ], { plays: 3 }),
    section('ts', 'speaking', 'Speaking — conversation task', 'Siarad — Tasg Sgwrsio', 5, 15, [
      speak('Tasg sgwrsio', 'In the real exam you record a five-minute unscripted conversation with a fluent speaker. Here the other speaker\'s side is given: keep the conversation going, respond to what they say and ask them questions back.', 6, 15),
    ]),
    section('si', 'speaking', 'Speaking test', 'Prawf Siarad', 25, 40, [
      speak('Trafod pwnc', 'Discuss one topic from the candidate\'s sheet, prepared for thirty minutes. Present your view for about five minutes, then answer the interviewer\'s questions on it.', 4, 22, 1800),
      speak('Cwestiynau cyffredinol', 'The interviewer asks about your background, work, interests, experiences and plans.', 6, 18),
    ]),
    section('da', 'reading', 'Reading and gap-filling', 'Darllen a Llenwi Bylchau', 60, 15, [
      mcq('Erthygl', 'An article; questions that summarise parts of it — choose which summary is right.', 7, 5),
      mcq('Negeseuon e-bost', 'Two email messages; multiple-choice questions on their content and the writers\' attitudes.', 6, 5),
      gap('Llenwi bylchau', 'A text or extended dialogue with ten gaps, one word each.', 10, 5),
    ]),
    section('ys', 'writing', 'Writing', 'Ysgrifennu', 75, 15, [
      write('Llythyr', 'Write a letter on the specific topic given.', 7, [90, 110]),
      write('Ffurflen', 'Fill in a form such as a questionnaire, with longer answers to its open questions. The paper lists the questions.', 8, [140, 160]),
    ]),
  ]),
  wjec('B2', 'Uwch', [
    section('gw', 'listening', 'Listening', 'Gwrando a Deall', 50, 15, [
      short('Cyfweliad radio', 'A radio interview at natural speed. Questions answered in Welsh.', 8, 8),
      mcq('Trafodaeth', 'A discussion between speakers with different views, in different registers. Questions on who thinks what, and why.', 7, 7),
    ], { plays: 3 }),
    section('tt', 'speaking', 'Speaking — discussion tasks', 'Siarad — Tasgau Trafod', 10, 15, [
      speak('Tasgau trafod', 'In the real exam two discussions are recorded beforehand. Here the other speakers\' contributions are given: respond, argue your view and move the discussion on.', 6, 15),
    ]),
    section('si', 'speaking', 'Speaking test', 'Prawf Siarad', 25, 30, [
      speak('Crynhoi testun', 'Summarise aloud a complex text given on the paper, then give your reaction to it.', 1, 12, 1200),
      speak('Trafod', 'The interviewer discusses the text\'s themes and wider topics with you. Each turn is one question.', 5, 18),
    ]),
    section('da', 'reading', 'Reading', 'Darllen a Deall', 60, 15, [
      mcq('Testun ffeithiol', 'A complex factual text; questions on its content and vocabulary.', 7, 8),
      mcq('Testunau mewn cyweiriau gwahanol', 'Two texts of different kinds and registers on one theme (formal and informal); questions comparing them.', 7, 7),
    ]),
    section('ys', 'writing', 'Writing', 'Ysgrifennu', 90, 15, [
      write('Llythyr ffurfiol', 'Write a formal letter replying to a letter writer or an organisation, in the formal register.', 7, [180, 220]),
      write('Erthygl neu adolygiad', 'Write an article or review on one of the subjects given.', 8, [220, 260]),
    ]),
    section('gi', 'use', 'Knowledge of language', 'Gwybodaeth o Iaith', 30, 10, [
      short('Newid cywair', 'Sentences in informal spoken Welsh to rewrite in the formal register (and the reverse).', 5, 3),
      short('Cywiro', 'Sentences each containing one error; write the corrected word or phrase.', 8, 3),
      gap('Llenwi bylchau testun', 'A text with ten gaps, one word each.', 10, 4),
    ]),
  ], ['The Uwch booklet gives the papers and their weights; durations and the tasks inside each paper here are modelled on its outline.']),
];

/* ------------------------------------------------------------------ *
 * Arabic — CIMA
 * ------------------------------------------------------------------ */

function cima(level: CefrLevel): LevelExamBlueprint {
  const low = level === 'A1' || level === 'A2';
  return {
    lang: 'ar', level, exam: `CIMA — ${level}`, body: LANGUAGES.ar.body,
    totalMarks: 100, passMarks: 60,
    passRule:
      'The real CIMA is one sitting that reports a level for each skill and does not have a pass mark. Here, holding the level means 60 out of 100 with at least 12 out of 25 in every paper.',
    caveats: [
      'The real CIMA is a single multi-level test of 44 + 44 questions spanning A1 to C2. This sitting keeps its four papers, task types, timings in proportion and single hearing, but aims every question at one level, with 22 questions per comprehension paper. The placement test is the closer match to how CIMA actually reports.',
      PAPER_CAVEAT,
      'Modern Standard Arabic throughout, unvocalised as in the press' + (low ? ' — except that at this level key words carry their vowels.' : '.'),
      SPEAKING_CAVEAT, MARKING_CAVEAT,
    ],
    sections: [
      section('co', 'listening', 'Listening', 'فهم المسموع', 30, 25, [
        mcq('أسئلة قصيرة', 'Twelve very short recordings (a sentence, a brief exchange, an announcement), each with one four-option question, heard once.', 12, 12),
        mcq('وثائق مسموعة', 'Four longer recordings (a conversation, a radio item, a short talk) with two or three four-option questions each, heard once.', 10, 13),
      ], { plays: 1, minMarks: 12 }),
      section('ce', 'reading', 'Reading', 'فهم المقروء', 30, 25, [
        mcq('نصوص قصيرة', 'Twelve short texts (a sign, a message, a sentence to complete, a headline), each with one four-option question.', 12, 12),
        mcq('نصوص طويلة', 'Three longer texts (a letter, a press article, an informative passage) with three or four four-option questions each.', 10, 13),
      ], { minMarks: 12 }),
      section('pe', 'writing', 'Writing', 'التعبير الكتابي', 60, 25, [
        write('المهمة 1 — رسالة قصيرة', 'Write a short practical message (describe yourself or something familiar, invite, inform). A word is a unit between spaces; no vowelling is expected.', 8, [40, 60]),
        write('المهمة 2 — سرد أو وصف', 'Recount an experience or describe a situation set by the paper.', 8, [50, 100]),
        write('المهمة 3 — رأي', 'Take a position on a question: compare two points of view and draw a conclusion.', 9, [50, 100]),
      ], { minMarks: 12 }),
      section('po', 'speaking', 'Speaking', 'التعبير الشفوي', 11, 25, [
        speak('المهمة 1 — مقابلة موجَّهة', 'A guided interview without preparation, two minutes at most: who you are, your surroundings, your activities.', 4, 8),
        speak('المهمة 2 — تفاعل (تمثيل أدوار)', 'A role-play after two minutes\' preparation, three minutes at most: you ask the examiner questions to get what you need (e.g. you want to rent a flat). The first turn states the situation; later turns are the examiner\'s replies.', 4, 8, 120),
        speak('المهمة 3 — رأي', 'Give and justify an opinion on a question put by the examiner, four minutes at most.', 2, 9),
      ], { minMarks: 12 }),
    ],
  };
}

const AR: LevelExamBlueprint[] = LANGUAGES.ar.levels.map(cima);

/* ------------------------------------------------------------------ *
 * Lookup
 * ------------------------------------------------------------------ */

const ALL: LevelExamBlueprint[] = [...FR, ...ES, ...GA, ...CY, ...AR];

export function blueprintFor(lang: LevelLang, level: CefrLevel): LevelExamBlueprint | null {
  return ALL.find((b) => b.lang === lang && b.level === level) ?? null;
}

export function allBlueprints(): LevelExamBlueprint[] {
  return ALL;
}

export function isLevelLang(value: string): value is LevelLang {
  return value in LANGUAGES;
}

/* ------------------------------------------------------------------ *
 * What each level covers — the syllabus the paper writer works from
 * ------------------------------------------------------------------ */

/** The CEFR's own scope for each level: themes, functions, grammar range. */
export const LEVEL_SCOPE: Record<CefrLevel, string> = {
  A1: 'Breakthrough. Themes: self, family, home, daily routine, food and drink, shopping, time, weather, directions, simple leisure. Functions: greet, introduce, ask and give basic personal facts, ask prices and times, express likes. Language: present tense of common verbs, basic questions and negation, numbers, simple connectors (and, but). Very short, slow, concrete texts of high-frequency words. Vocabulary of roughly the first 500–700 words.',
  A2: 'Waystage. Themes: work and study, travel and transport, health, holidays, past experiences, plans, town and services. Functions: describe people and places, narrate simple past events, invite, accept, refuse, apologise, compare, arrange. Language: past and near-future tenses, object pronouns, comparatives, common modal verbs, simple subordination (because, when). Short simple texts and exchanges on familiar matters; vocabulary of roughly 1,000–1,500 words.',
  B1: 'Threshold. Themes: education, working life, media, environment, travel problems, relationships, culture. Functions: narrate with detail, give and justify opinions, express wishes, hopes, obligations and hypotheses, complain, advise. Language: the full range of past tenses, future, conditional, the commonest subjunctive or dependent-clause forms, relative clauses, reported speech. Clear standard language at normal speed; straightforward factual and opinion texts.',
  B2: 'Vantage. Themes: contemporary social issues, work, science and technology, culture, the media. Functions: argue a case, weigh advantages and disadvantages, speculate, nuance, concede, summarise. Language: complex sentences, the full mood and tense system, passive and impersonal forms, a wide range of connectors, some idiom. Extended speech and articles with a point of view, including abstract topics; implied meaning begins to matter.',
  C1: 'Effective operational proficiency. Themes: any academic, professional or cultural subject. Functions: develop a structured argument, synthesise sources, handle irony, register and implication, reformulate. Language: sophisticated syntax, precise and idiomatic vocabulary, register shifts, rhetorical devices. Long, complex, dense texts and natural-speed speech with digression.',
  C2: 'Mastery. Any subject, including specialised and literary. Functions: convey fine shades of meaning, mediate between sources and registers, persuade a specific readership. Language: near-native precision, idiom, allusion, stylistic control. Texts with implicit meaning, regional or historical colour, and demanding structure.',
};

/** What the paper writer must respect for each language. */
export const LANGUAGE_NOTES: Record<LevelLang, string> = {
  fr: 'Standard French of France. Contexts from France and the French-speaking world.',
  es: 'Standard Spanish; like the DELE, mix peninsular and Latin American settings and accept both norms.',
  ga: 'Standard Irish (An Caighdeán Oifigiúil) with natural Conamara-leaning vocabulary where there is a choice. Every initial mutation, every genitive and every prepositional pronoun must be correct — check each sentence. Settings in Ireland and the Gaeltacht. Write the whole paper, including task instructions, in Irish, as TEG does.',
  cy: 'Welsh as taught by Dysgu Cymraeg: natural spoken forms at Mynediad, Sylfaen and Canolradd (choose South Wales forms consistently — "dw i", "mae e", "nawr"), with formal written forms introduced at Uwch. Every mutation must be correct. Settings in Wales.',
  ar: 'Modern Standard Arabic only, no dialect. Never let an answer depend on the gender or number of an unspecified speaker or subject — either state who is speaking or keep both forms out of the options. Unvocalised as in the press, except that at A1 and A2 you may add vowels to words a beginner could misread. Settings across the Arab world. Answer options and questions are in Arabic.',
};

const ORDER: CefrLevel[] = ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'];

/** The level after `level` that this language's exam family actually offers. */
export function nextLevel(lang: LevelLang, level: CefrLevel | null): CefrLevel | null {
  const offered = LANGUAGES[lang].levels;
  if (level === null) return offered[0];
  const later = ORDER.slice(ORDER.indexOf(level) + 1).find((l) => offered.includes(l));
  return later ?? null;
}
