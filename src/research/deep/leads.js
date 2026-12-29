// @ts-check
/**
 * Names that the model remembers: leads, never facts.
 *
 * A search in a register or on a site for code finds a well-known program only by its name, and a question for "job
 * queues" names none. So the plan may say which ones it knows, and each is looked up. What it remembers can be wrong or
 * old: a thing gets into the report only when its page says that it is what was asked for.
 * Decision: docs/design/research-bot/DECISIONS.md, R14.
 */
import { hasCode } from './facts.js';
import { lineOf, listIn } from './model.js';
import { bareName, isNameOf, isSamePackage, ownNameOf, placeFor, placesIn } from './names.js';
import { keyWords, tellingWords } from './queries.js';

/**
 * @typedef {import('./names.js').Package} Package
 * @typedef {import('./names.js').Register} Register
 * @typedef {import('./shapes.js').Brief} Brief
 * @typedef {import('./shapes.js').Suggested} Suggested
 * @typedef {import('./study.js').Study} Study
 *
 * @typedef {{ name: string, place: string }} Lead `place`: the register it is looked up in; '' when it is in none
 */

const MOST_LEADS = 8;
const MAX_NAME = 60;
/**
 * What our own tools for registers and GitHub say about everything, in the same words each time. "The repository X was
 * created on 2019-01-02." must not make a shop for shirts fit "Which packages create PDF files?".
 */
const OWN_WORDS = new RegExp([
  'The (?:description|licence|main language|code|(?:first|newest|last|number of) (?:day|versions?)) of',
  'The makers of', 'gave it the (?:keywords|topics)', 'The repository', 'The address(?= https?:)',
  'holds the source code of', '(?:was )?(?:created|published|last changed) on', 'stars on GitHub',
].map((words) => `(?<![\\p{L}"])${words}(?!\\p{L})`).join('|'), 'gu');
/** Who asks for the best of a kind wants to know which ones there are, too. */
const ASKS_FOR_BEST = new RegExp([
  String.raw`(?<!\p{L})(?:best|top|most popular|recommend\p{L}*|good)(?!\p{L})`,
  String.raw`(?<!\p{L})(?:which|what) .{2,80} (?:should|can|could) (?:i|we|one)(?!\p{L})`,
  String.raw`(?<!\p{L})(?:beste[rnsm]?|empfehl\p{L}*|empfiehl\p{L}*|gute[rsn]?|geeignet\p{L}*)(?!\p{L})`,
  String.raw`(?<!\p{L})welche[rsnm]? .{2,80} (?:soll|kann|könnte|nehme|eignet)`,
].join('|'), 'iu');

/**
 * The names that a plan suggests, as far as they can be looked up.
 * @param {unknown} answer of the model
 * @param {{ brief: Brief, packages: Package[], registers: Register[] }} context
 * @returns {Lead[]} the best known first, as the model gives them
 */
export function leadsOf(answer, { brief: { question, kind }, packages, registers }) {
  // Two things that the question names are compared, and nobody asked for a third.
  const isOpen = kind === 'list' || (kind !== 'comparison' && packages.length === 0 && ASKS_FOR_BEST.test(question));
  if (!isOpen) return [];
  const spoken = placesIn(question);
  /** @type {Lead[]} */
  const leads = [];
  for (const item of listIn(answer, 'suggested') ?? []) {
    const said = lineOf(item.name).replace(/["'`]/g, '').trim();
    const known = registers.find(({ place }) => spoken.length === 1 && place === spoken[0])?.place;
    const place = placeFor(lineOf(item.place), registers, question) ?? known ?? '';
    // "Graphile Worker" is "graphile-worker" in a register.
    const name = placesIn(place).length > 0 ? said.replace(/\s+/g, '-') : said;
    if (!/\p{L}/u.test(name) || name.length > MAX_NAME || hasCode(name, question)) continue;
    if (!leads.some((other) => isOneName(other, { name, place }))) leads.push({ name, place });
  }
  return leads.slice(0, MOST_LEADS);
}

/** In one register "xlsx" and "node-xlsx" are two packages. @param {Lead} a @param {Lead} b */
const isOneName = (a, b) => isSamePackage(a.name, b.name)
  || ((a.place === '' || a.place !== b.place) && bareName(a.name) === bareName(b.name));

/**
 * Whether an entry can be about a thing of the kind that was asked for. A register also has something else under a name
 * that the model remembers, and then its description has no word of the question or of the planned searches.
 * @param {Study} study
 * @param {{ title: string, snippet: string, text?: string }} entry
 */
export function isOfKind({ brief, planned, leads }, { title, snippet, text = '' }) {
  const names = leads.map(({ name }) => name.toLowerCase());
  const asked = [brief.question, ...brief.parts.flatMap(({ slots }) => slots)
    .flatMap(({ ask, kind }) => (kind === 'list' ? [ask] : [])), ...planned];
  // "PDF-Dateien" is also "PDF".
  const plain = asked.map((text) => text.replace(/node\.js/gi, 'node').replace(/(?<=\p{L})[-_/.](?=\p{L})/gu, ' '));
  const wanted = [...new Set(plain.flatMap(tellingWords).map((word) => word.toLowerCase()))]
    .filter((word) => placesIn(word).length === 0 && !names.includes(word));
  if (wanted.length === 0) return true;
  // The name itself is no sign: what is called "tide" can be about shirts.
  const own = [title.split(/\s/)[0], ...leads.map(({ name }) => name).filter((name) => hasCode(name, title))];
  const theirs = `${snippet} ${text.replace(OWN_WORDS, ' ')}`;
  const about = own.filter(Boolean).reduce((rest, name) => rest.replaceAll(name, ' '), theirs);
  const said = keyWords(about).map((word) => word.toLowerCase());
  return wanted.some((word) => said.some((other) => isRelated(word, other)));
}

/** "Queue" and "queueing", "job" and "jobs", "read" and "reader". @param {string} a @param {string} b */
function isRelated(a, b) {
  const [short, long] = a.length < b.length ? [a, b] : [b, a];
  if (short.length < 3) return a === b;
  if (short.length >= 5) return long.startsWith(short.slice(0, 5));
  return long.startsWith(short) && long.length - short.length < 4;
}

/**
 * What became of the names, for the last part of the report.
 * @param {Study} study
 * @returns {Suggested[]}
 */
export function suggestedIn(study) {
  const { leads, candidates, documents, claims, looked } = study;
  const giving = new Set(claims.filter(({ support }) => support !== 'no').map(({ page }) => page));
  return leads.map((lead) => {
    // A register has each name once, and a project may leave out a part of it.
    const isIt = (/** @type {{ kind: string, title: string, about?: string }} */ page) =>
      (page.kind === 'package' ? isSamePackage(ownNameOf(page), lead.name) : isNameOf(lead.name, page));
    const read = documents.filter(({ page }) => isIt(page));
    const found = [...candidates.values()].filter(isIt);
    /** @type {Suggested['state']} */
    const state = read.some(({ page }) => giving.has(page.id)) ? 'used'
      : read.length > 0 || (found.length > 0 && found.every((entry) => !isOfKind(study, entry))) ? 'not fitting'
        : found.length > 0 ? 'not read' : looked.has(lead.name) ? 'nothing found' : 'not asked';
    return { name: lead.name, state };
  });
}

