// @ts-check
/**
 * What a plan looks for: one thing in each point.
 *
 * Models join what they want to know: "version, licence and price of Mossy" is one point in their plan. It counts as
 * answered as soon as a page says one of the three, and then nobody looks for the others. And what a question demands
 * of every thing it asks for ("free", "actively maintained") is easily lost between the plan and the pages, so it
 * becomes a fact that is looked for about each of them.
 */
import { words } from './agreement.js';
import { isShownByDate } from './conditions.js';
import { fold } from './guard-words.js';
import { languageOf } from './language.js';
import { keyWords, tellingWords } from './queries.js';

/** @typedef {import('./shapes.js').SlotKind} SlotKind */

/** More points than this out of one cannot be meant: then it is a sentence with commas. */
const MOST_PIECES = 6;
const MAX_DEMAND = 40;
const MOST_DEMANDS = 2;

/* ───────────── one point for one thing ───────────── */

/** Here the things on both sides of an "and" belong together, or the list says what something does. */
const TOGETHER = new RegExp([
  String.raw`(?<!\p{L})(?:whether|if|between|both|versus|vs|like|including|that|which|who|how|why|what|to)(?!\p{L})`,
  String.raw`(?<!\p{L})(?:such as|for example|e\.g|ob|zwischen|warum|wie|was|beide[rs]?|wer|zum beispiel)(?!\p{L})`,
  String.raw`(?<!\p{L})(?:compar|differ|unterschied|vergleich|verglich)`,
  String.raw`, (?:die|der|das|welche[rs]?)(?!\p{L})`,
].join('|'), 'iu');
/** What is asked about a thing. Two of them that an "and" joins are two points; "salt and pepper" is one. */
const ASKED_OF = new RegExp(String.raw`(?<!\p{L})(?:${[
  'versions?|licen[cs]es?|prices?|costs?|dates?|days?|years?|numbers?|counts?|stars?|downloads?|size|height|length',
  'width|weight|age|authors?|makers?|owners?|maintainers?|names?|address|hours|phone|population|area|speed|language',
  'platforms?|stores?|storage|database|requirements?|dependenc(?:y|ies)|releases?|status|activity|popularity',
  'frequency|changes?',
  'commits?|repository|website|colou?r|duration|location|material|rating',
  'lizenz(?:en)?|preise?|kosten|datum|tag|jahr|anzahl|zahl|sterne|größe|höhe|länge|breite|gewicht|alter|farbe',
  String.raw`autor(?:en)?|hersteller|adresse|öffnungszeiten|telefon\w*|einwohner\w*|fläche|sprache|datenbank|dauer`,
  'ort|voraussetzung(?:en)?|abhängigkeit(?:en)?|änderung(?:en)?|bewertung',
].join('|')})(?!\p{L})`, 'iu');
/** "Date of release" is about nothing but itself. */
const EVENT = /^(?:the |a |first |last )*(?:release|opening|publication|birth|death|construction|start|end|version)\b/i;
/** "Support for Windows" is one thing. */
const NEEDS_IT = /(?:support|need|reason|request|use|case|room|unterstützung|bedarf|grund)s?$/i;
const JOINT = /\s*[,;]\s+(?:(?:and|und|sowie|as well as|&)\s+)?|\s+(?:and|und|sowie|as well as|&)\s+/iu;
const SUBJECT = /\s+(of|for|von|vom|für|des|der)\s+(.+)$/iu;

/**
 * The single points in one that asks for several: "version, licence and price of Mossy" are "version of Mossy",
 * "licence of Mossy" and "price of Mossy". Only what is plainly a list is taken apart.
 * @param {string} ask
 * @param {string} question
 * @returns {Array<{ ask: string, label: string }>} `ask` alone when it asks for one thing; `label`: without the thing
 *   that all of them are about, for the head of a column; '' when nothing is left out
 */
export function singlePoints(ask, question) {
  // "Zod: version and licence", "Zod's version and licence"
  const [, owner = '', rest = ask] = /^([^,:]{1,40}?)(?::|['’]s)\s+(.+)$/u.exec(ask) ?? [];
  // What stands in brackets explains the word before it.
  const open = rest.replace(/\([^)]*\)/g, (part) => part.replace(/[,&]|(?<= )(?:and|und)(?= )/g, '\u0000'));
  const whole = [{ ask, label: '' }];
  if (TOGETHER.test(open)) return whole;
  let from = 0;
  const pieces = open.split(new RegExp(JOINT, 'giu')).map((piece) => {
    const at = open.indexOf(piece, from);
    from = at + piece.length;
    return rest.slice(at, from).trim();
  }).filter((piece) => /\p{L}/u.test(piece));
  if (pieces.length < 2 || pieces.length > MOST_PIECES) return whole;

  const isGerman = languageOf(question) === 'de';
  const isAsked = pieces.map((piece) => ASKED_OF.test(piece));
  const isName = pieces.map((piece, i) => !isAsked[i] && piece.split(/\s+/).every((word) => /^\p{Lu}|\d/u.test(word)));
  const [first, ...others] = pieces;
  // "Licence of Mossy, Kelp and Fern"
  const head = isAsked[0] && isName.slice(1).every(Boolean) ? SUBJECT.exec(first) : null;
  if (head) {
    return [first, ...others.map((name) => `${first.slice(0, head.index)} ${head[1]} ${name}`)]
      .map((one) => ({ ask: one, label: '' }));
  }
  // In German every noun has a capital, so only words that are known tell a list of points from one of names.
  const isList = isAsked.every(Boolean) || (pieces.length > 2 && !isGerman && !isName.some(Boolean));
  if (!isList) return whole;

  const found = pieces.map((piece) => subjectOf(piece, question)).filter((one) => one !== '');
  const subject = owner !== '' ? ` of ${owner}` : new Set(found).size === 1 ? found[0] : '';
  return pieces.map((piece) => {
    const label = subject !== '' && piece.endsWith(subject) ? piece.slice(0, -subject.length) : piece;
    return { ask: label + subject, label };
  });
}

/**
 * What a point is about, when all others in the same line may be about it too.
 * @param {string} piece
 * @param {string} question
 * @returns {string} " of Mossy"; '' when nothing tells that
 */
function subjectOf(piece, question) {
  const tail = SUBJECT.exec(piece);
  if (!tail || EVENT.test(tail[2]) || NEEDS_IT.test(piece.slice(0, tail.index))) return '';
  const asked = new Set(words(question));
  const isAsked = /^(?:each|every|all|jede[rsmn]?|alle[rs]?)\b/iu.test(tail[2])
    || words(tail[2]).some((word) => asked.has(word)) || /\p{Lu}|\d/u.test(tail[2].slice(0, 1));
  return isAsked ? tail[0] : '';
}

const IS_DATE = new RegExp([
  String.raw`(?<!\p{L})(?:dates?|days?|when|datum|tag|wann)(?!\p{L})`,
  String.raw`(?<!\p{L})(?:last|latest) (?:change|commit|release|update|publication)(?!\p{L})`,
  String.raw`(?<!\p{L})letzte[rsn]? (?:änderung|veröffentlichung)(?!\p{L})`,
].join('|'), 'iu');
const IS_NUMBER = new RegExp(String.raw`(?<!\p{L})(?:${[
  'counts?|numbers?|stars|downloads|prices?|costs?|size|height|length|width|weight|population',
  'anzahl|zahl|sterne|preise?|kosten|größe|höhe|länge|breite|gewicht',
].join('|')})(?!\p{L})`, 'iu');

/**
 * The form of an answer to one of several points: the plan gave one form for all of them.
 * @param {string} piece
 * @param {SlotKind} kind of the whole
 * @returns {SlotKind}
 */
export function formOfPiece(piece, kind) {
  if (IS_DATE.test(piece)) return 'date';
  if (IS_NUMBER.test(piece)) return 'number';
  return kind === 'name' ? kind : 'explanation';
}

/* ───────────── the things of a list ───────────── */

/** "Which open source job queues for Node.js are …": what stands between is the kind of thing that is asked for. */
const KIND_IN_QUESTION = new RegExp(String.raw`^\s*(?:which|what|welche[rsnm]?)\s+([^,?]{3,90}?)\s+(?:${[
  'is|are|was|were|can|could|do|does|did|has|have|had|should|would|will|exist|offer|run|work|need|allow|support',
  'ist|sind|war|waren|gibt|können|kann|könnten|haben|hat|hatten|werden|wird|stehen|liegen|bieten|laufen|brauchen',
  'unterstützen',
].join('|')})(?!\p{L})`, 'iu');
/** Where the first noun of a point ends: "licence | of the program", "date | when it was published". */
const FIRST_NOUN = new RegExp(String.raw`^(.*?)(?=\s(?:${[
  'of|for|by|in|on|at|to|from|with|that|which|when|where|who|required|needed|used|per|as',
  'des|der|die|das|von|vom|für|mit|zum|zur|zu|auf|an|wann|jede[rsnm]?|eine[rsnm]?|pro|benötigt\\w*',
].join('|')})(?!\p{L})|$)`, 'iu');
const ANY_THING = new RegExp(String.raw`^(?:${[
  'things?|items?|options?|entr(?:y|ies)|products?|programs?|tools?|apps?|applications?|software|packages?|projects?',
  'librar(?:y|ies)|solutions?|services?|modules?|frameworks?|ding(?:e|en)?|programme?n?|werkzeuge?n?|pakete?[ns]?',
  'bibliothek(?:en)?|projekte?[ns]?|produkte?[ns]?|dienste?[ns]?|anwendung(?:en)?',
].join('|')})$`, 'iu');
const NAMES = /^(?:the |all |full |die |der )*(?:names?|namen?|list|liste|titles?|titel)(?!\p{L})/iu;

/**
 * The point that names the things of a list. Models forget it when the question asks for facts about them: "store of
 * each job queue, licence of each job queue". Then the first fact became the list, and a program for moving data was
 * a "job queue" because it speaks of a store.
 * @param {Array<{ ask: string, kind: SlotKind }>} wanted
 * @param {string} question
 * @returns {number | { ask: string, kind: SlotKind }} which of them it is, or a new one when all of them are facts
 */
export function pointOfThings(wanted, question) {
  const kind = KIND_IN_QUESTION.exec(question)?.[1] ?? '';
  const noun = lastWord(FIRST_NOUN.exec(kind)?.[1] ?? '');
  const isFact = (/** @type {{ ask: string, kind: SlotKind }} */ one) => {
    const about = one.ask.replace(NAMES, '').replace(/^\s*(?:of|von|der|des)\s+/iu, '').trim();
    const first = FIRST_NOUN.exec(about)?.[1] ?? '';
    if (one.kind === 'yes or no') return true;
    if (first === '' || (noun !== '' && first.split(/[\s-]+/).some((word) => isOneNoun(word, noun)))) return false;
    // "Name of the maintainer" is a fact as well, and "name of the tool" is not, whatever the question calls it.
    return ASKED_OF.test(lastWord(first)) || (noun !== '' && about !== one.ask && !ANY_THING.test(lastWord(first)));
  };
  const at = wanted.findIndex((one) => !isFact(one));
  if (at >= 0) return at;
  const isGerman = languageOf(question) === 'de';
  const things = kind || question.replace(/[?\s]+$/, '');
  return { kind: 'list', ask: isGerman ? `Namen der gesuchten Dinge (${things})`
    : kind ? `names of ${kind}` : `names of the things that are asked for (${things})` };
}

/** Where a question goes on to what it wants to know about the things. */
const GOES_ON =
  /[,;?]|\s(?:and|und|sowie)\s+(?=(?:which|what|when|how|who|where|welche|was|wann|wie|wer|wo)(?!\p{L}))/iu;

/**
 * "Name of the package" fits every package, and then each one that was found was on the list. What the question says
 * about the things has to be in the point that names them, because the reader and the check see only that.
 * @param {string} ask of the point that names the things
 * @param {string} question
 * @param {string[]} demands what is looked for in a column of its own
 */
export function withKind(ask, question, demands) {
  const first = question.split(GOES_ON)[0].trim();
  const known = words([ask, ...demands].join(' '));
  const telling = tellingWords(first).flatMap((word) => words(word));
  const missing = telling.filter((word) => !known.some((other) => isOneNoun(word, other)));
  if (missing.length * 2 <= telling.length) return ask;
  return `${ask} (${languageOf(question) === 'de' ? `„${first}“` : `“${first}”`})`;
}

const lastWord = (/** @type {string} */ text) => text.trim().split(/[\s-]+/).pop() ?? '';

/** "Queue" and "queues", "Leuchtturms" and "Leuchttürme". @param {string} a @param {string} b */
function isOneNoun(a, b) {
  const [short, long] = [a, b].map(fold).sort((x, y) => x.length - y.length);
  if (short.length < 3 || long.length - short.length > 2) return false;
  // Of a long word also the end may differ: that is how German makes its cases.
  return long.startsWith(short.length > 7 ? short.slice(0, -1) : short);
}

/* ───────────── what is demanded of every thing ───────────── */

/** That something goes on is shown by a day: no register says "yes, it is maintained". */
const SHOWS_GOING_ON = new RegExp(['maint(?:ain|enance)', 'activ', 'aktiv', 'gepflegt', 'gewartet', 'letzte', 'zuletzt',
  String.raw`\b(?:last|latest)\b.*\b(?:change|commit|release|updat|publi)`].join('|'), 'iu');
/** The words before a demand: "are actively maintained", "that must be free". */
const LEAD_IN =
  /^(?:(?:that|which|it|they|is|are|be|must|should|has to|have to|sind|ist|werden|wird|müssen|die|das)\s+)+/iu;
/** What a question says itself, when the plan does not repeat it. */
const IN_QUESTION = [
  /(?<!\p{L})(?:(?:actively|still|well) )?maintained(?!\p{L})/iu,
  /(?<!\p{L})(?:(?:aktiv|noch|noch aktiv) )?(?:gepflegt|gewartet|weiterentwickelt)(?!\p{L})/iu,
  /(?<![-\p{L}])(?:free of charge|for free|kostenlos\p{L}*|gratis)(?!\p{L})/iu,
  /(?<![-\p{L}])free(?= (?:\p{L}+ ){0,2}(?:programs?|apps?|tools?|services?|software|editors?|librar|packages?))/iu,
  /(?<!\p{L})(?:runs? on|works? on|for|on|für|unter) (?:windows|macos|linux|android|ios|iphone)(?!\p{L})/iu,
];

/**
 * What the question demands of every thing it asks for, in its own words.
 * @param {string[]} proposed by the plan
 * @param {string} question
 * @returns {string[]}
 */
export function demandsOf(proposed, question) {
  const asked = new Set(words(question));
  const said = proposed.map((demand) => demand.replace(LEAD_IN, '').replace(/[.\s]+$/, ''))
    .filter((demand) => demand.length <= MAX_DEMAND && keyWords(demand).length > 0
      // The words of the model would be a demand that nobody made.
      && words(demand).every((word) => asked.has(word)) && !OF_THE_KIND.test(demand));
  const own = IN_QUESTION.flatMap((pattern) => pattern.exec(question)?.[0] ?? []);
  const all = [...said, ...own];
  const isIn = (/** @type {string} */ a, /** @type {string} */ b) => words(a).every((word) => words(b).includes(word));
  return all.filter((demand, i) => !all.some((other, at) => at !== i && isIn(demand, other)
    && (at < i || !isIn(other, demand)))).slice(0, MOST_DEMANDS);
}

/** This says which things are meant and is no property that one of them may lack: "npm packages", "for Node.js". */
const OF_THE_KIND = new RegExp(String.raw`(?<!\p{L})(?:${[
  String.raw`npm|pypi|node(?:\.?js)?|javascript|typescript|python3?|java|rust|ruby|php|go|golang|kotlin|swift`,
  'open[- ]source|quelloffene?[rsn]?',
].join('|')})(?!\p{L})`, 'iu');

/**
 * The fact that shows for each thing whether it fits a demand.
 * @param {string} demand
 * @param {string} question whose language the reader knows
 * @returns {{ ask: string, kind: SlotKind, label: string, condition: string }}
 */
export function factFor(demand, question) {
  const isGerman = languageOf(question) === 'de';
  const goesOn = isShownByDate(demand);
  const label = goesOn ? (isGerman ? 'Letzte Änderung' : 'Last change') : demand[0].toUpperCase() + demand.slice(1);
  const ask = goesOn
    ? (isGerman ? `Tag der letzten Änderung oder der neuesten Version (zeigt, ob es ${demand} ist)`
      : `day of the last change or of the newest version (shows whether it is ${demand})`)
    : (isGerman ? `ob auf dieses Ding zutrifft: „${demand}“` : `whether this is true of it: “${demand}”`);
  return { ask, kind: goesOn ? 'date' : 'yes or no', label, condition: demand };
}

/**
 * Whether a point of the plan asks for that already.
 * @param {string} ask
 * @param {string} demand
 */
export function asksFor(ask, demand) {
  if (isShownByDate(demand)) return SHOWS_GOING_ON.test(ask);
  const said = new Set(words(ask));
  return words(demand).every((word) => said.has(word));
}

/**
 * The points of a plan of which only some can be looked for. A comparison has the same points about each thing, first
 * all about one and then all about the next. Cut at the end, it would know six things about the first and two about the
 * second, which compares nothing. So a point goes for all the things or for none.
 * @param {string[]} asks
 * @param {number} most
 * @returns {Set<string>} those that stay
 */
export function mostUseful(asks, most) {
  if (asks.length <= most) return new Set(asks);
  const all = asks.map((ask) => words(ask));
  /** What one point has and the other has not. @param {number} one @param {number} other */
  const only = (one, other) => all[one].filter((word) => !all[other].includes(word)).join(' ');
  for (let step = 2; step <= asks.length / 2; step++) {
    const things = asks.length / step;
    if (!Number.isInteger(things) || things > most) continue;
    // In each block the same name stands where the first block has its own: "price of A", "weight of A", "price of B".
    // The name is at the end. In "price of A", "price of B", "weight of A" the blocks are the facts.
    const isBlock = asks.every((_, i) => {
      const [first, start] = [i % step, i - (i % step)];
      const name = only(start, 0);
      return i < step || (name !== '' && only(i, first) === name && only(first, i) === only(0, start)
        && all[i].join(' ').endsWith(` ${name}`));
    });
    if (isBlock) return new Set(asks.filter((_, i) => i % step < Math.floor(most / things)));
  }
  return new Set(asks.slice(0, most));
}
