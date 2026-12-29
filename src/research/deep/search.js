// @ts-check
/**
 * One round of searching: every query goes to every source that fits, and the lists are put together by rank.
 */
import { compact, note } from './candidates.js';
import { isOpen } from './coverage.js';
import { languageOf } from './language.js';
import { askForFound, askNames, isForProjects } from './lookups.js';
import { askModel, lineOf, listIn } from './model.js';
import { homesOf } from './names.js';
import { searchPrompt } from './prompts-plan.js';
import { fewQuestions, keyWords, questionQuery, usableQueries } from './queries.js';
import { SIZES } from './shapes.js';
import { BASE, NOT_THIS_ROUND, WEB, takes } from './sources.js';
import { allOf, ask, percentAt, slotsOf, toldKey, waitTeller } from './study.js';

/**
 * @typedef {import('../../types.js').ResearchField} ResearchField
 * @typedef {import('./queries.js').Query} Query
 * @typedef {import('./shapes.js').SlotState} SlotState
 * @typedef {import('./sources.js').SourceTool} SourceTool
 * @typedef {import('./study.js').Candidate} Candidate
 * @typedef {import('./study.js').Study} Study
 */

const RESULTS = 8;
/** So many things of a list get a search of their own for one missing fact. */
const THINGS_SEARCHED = 3;

/* ───────────── what to search for ───────────── */

/**
 * The searches of the first round. The question itself is always one of them, because a plan can miss its point.
 * @param {Study} study
 * @param {Query[]} planned
 * @param {number} most
 * @returns {Query[]}
 */
export function firstQueries(study, planned, most) {
  const { question } = study.brief;
  return usable(study, [{ query: questionQuery(question), slots: [] }, ...inTurn(planned)], most);
}

/**
 * The searches of a later round, for what is still open: the model names them, or code makes them of the open points.
 * @param {Study} study
 * @param {SlotState[]} coverage
 * @param {number} round
 * @returns {Promise<Query[]>}
 */
export async function nextQueries(study, coverage, round) {
  const { brief, desk } = study;
  const most = SIZES[desk.budget.size].queries;
  const slots = slotsOf(study);
  const open = coverage.filter(({ state, without = [] }) => state !== 'filled' || without.length > 0);
  // When everything is filled, a second source is what is still missing, but not where the first one decides. A list
  // may have more things in any case.
  const isList = (/** @type {string} */ slot) => slots.some(({ id, kind }) => id === slot && kind === 'list');
  const more = coverage.filter((state) => isOpen(state) || isList(state.slot));
  const wanted = open.length > 0 ? open : more.length > 0 ? more : coverage;
  const askOf = (/** @type {string} */ id) => slots.find((slot) => slot.id === id)?.ask ?? '';
  const proposed = await askModel(desk, {
    key: `deep:r${round}:gaps`, stage: 'plan', role: 'plan', purpose: 'research.deep.gaps', tries: 1,
    doing: 'Looking at what is still open', percent: percentAt(study, round, 0),
    prompt: () => searchPrompt({
      question: brief.question, today: brief.today, example: wanted[0].slot, tried: triedLines(study),
      table: coverage.map((state) => tableLine(study, state, askOf(state.slot))),
    }),
    use: (value) => {
      const queries = (listIn(value, 'queries') ?? []).map((item) =>
        ({ query: lineOf(item.query), slots: [lineOf(item.slot).toUpperCase()] }))
        .filter(({ query, slots: [slot] }) => query !== '' && wanted.some((state) => state.slot === slot));
      return queries.length > 0 ? queries : null;
    },
  });
  const byCode = wanted.flatMap(({ slot, without = [] }) => {
    const label = slots.find(({ id }) => id === slot)?.label ?? askOf(slot);
    // What is missing is missing for a certain thing, and the words of the question lead to the known ones again.
    const queries = without.length === 0 ? [wordsFor(askOf(slot), study)]
      : without.slice(0, THINGS_SEARCHED).map((thing) => [thing.split('/').at(-1), ...keyWords(label)].join(' '));
    return queries.map((query) => ({ query, slots: [slot] }));
  });
  return usable(study, [...inTurn(proposed ?? []), ...byCode], most);
}

/** @param {Study} study @param {Query[]} queries @param {number} most */
function usable({ brief, searches, documents, claims }, queries, most) {
  const known = [
    ...brief.parts.flatMap(({ question, slots }) => [question, ...slots.map(({ ask: wanted }) => wanted)]),
    ...documents.map(({ page }) => page.title), ...claims.map(({ quote }) => quote),
  ].join('\n');
  return usableQueries(queries, {
    question: brief.question, known, tried: searches.map(({ query }) => query), today: brief.today, most,
  });
}

/**
 * One query of each part after the other, so that a limit leaves no part without any.
 * @param {Query[]} queries
 * @returns {Query[]}
 */
function inTurn(queries) {
  /** @type {Map<string, Query[]>} */
  const byPart = new Map();
  for (const query of queries) {
    const part = query.slots.join();
    byPart.set(part, [...(byPart.get(part) ?? []), query]);
  }
  const lists = [...byPart.values()];
  const longest = Math.max(0, ...lists.map(({ length }) => length));
  return Array.from({ length: longest }, (_, i) => lists.flatMap((list) => list[i] ?? [])).flat();
}

/**
 * An open point in the words of a search, with what the question is about.
 * @param {string} wanted
 * @param {Study} study
 */
function wordsFor(wanted, { brief, packages }) {
  const own = keyWords(wanted);
  const isOwn = (/** @type {string} */ word) => own.some((other) => other.toLowerCase() === word.toLowerCase());
  // The number of a version belongs to one thing in the question, and this may be about another. So may every name when
  // the point has the name of its own package.
  const names = packages.some(({ name }) => isOwn(name.replace(/^@/, ''))) ? [] : keyWords(brief.question)
    .filter((word) => /^\p{Lu}|\d/u.test(word) && !/^v?\d+(?:\.\d+)+$/.test(word) && !isOwn(word));
  return [...names.slice(0, 3), ...own].slice(0, 9).join(' ');
}

/** @param {Study} study @param {SlotState} state @param {string} wanted */
function tableLine({ claims }, { slot, state, why, without = [] }, wanted) {
  const found = claims.filter((claim) => claim.slot === slot && claim.support !== 'no').slice(0, 3)
    .map(({ text }) => text.slice(0, 200)).join(' / ');
  const missing = without.length > 0 ? ` / not found for: ${without.slice(0, 2 * THINGS_SEARCHED).join(', ')}` : '';
  return `${slot} | ${wanted} | ${state} | ${found || why}${missing}`;
}

/** @param {Study} study */
function triedLines({ searches, documents, claims }) {
  return searches.map(({ query, slots }) => {
    const found = new Set(documents.filter(({ queries }) => queries.includes(query)).map(({ page }) => page.id));
    const { length } = claims.filter(({ page, slot }) =>
      found.has(page) && (slots.length === 0 || slots.includes(slot)));
    const brought = length === 0 ? 'nothing usable' : `${length} statement${length === 1 ? '' : 's'}`;
    return `${slots.join(', ') || 'whole question'}: ${query} -> ${brought}`;
  });
}

/* ───────────── searching ───────────── */

/**
 * @param {Study} study
 * @param {Query[]} queries
 * @param {number} round
 * @returns {Promise<boolean>} whether any source gave an answer, also an empty one; the own texts always answer, so
 *   they count only when they have something
 */
export async function searchAll(study, queries, round) {
  const searching = study.sources.filter(({ role, asks }) => role === 'research.search' && asks !== 'name');
  /** A source that has to rest is not asked again in this round. @type {Set<string>} */
  const resting = new Set();
  let answered = await askNames(study, round);
  for (const [i, query] of queries.entries()) {
    const asked = fitting(study, query, searching, queries).filter(({ id }) => !resting.has(id));
    study.searches.push(query);
    const doing = `Searching ${i + 1} of ${queries.length}: ${query.query}`;
    const percent = percentAt(study, round, 0.2 * (i / queries.length));
    const onWait = waitTeller(study, doing, percent);
    const all = await Promise.allSettled(asked.map((source, at) => askInWords(study, source, query, {
      key: `deep:r${round}:search:${i + 1}:${source.id}`, onWait, ...(at === 0 && { doing, percent }),
    })));
    for (const [at, said] of allOf(all).entries()) {
      for (const { answer, isAgain } of said) {
        if (answer.ok) answered ||= asked[at].id !== BASE || answer.value.results.length > 0;
        if (answer.ok) note(study, asked[at], query, answer.value.results, isAgain);
        else if (NOT_THIS_ROUND.has(answer.why)) resting.add(asked[at].id);
        else if (answer.why === 'busy') study.waiting.push({ source: asked[at], query });
      }
    }
  }
  await askForFound(study, round);
  return answered;
}

/**
 * The searches for which a source had no time. Reading a few pages takes longer than its pause, so most of them can be
 * done later in the same round. What still has to wait stays in the list, and the report counts it.
 * @param {Study} study
 * @param {string} key of this turn; the same turn has the same searches when a run goes on
 * @param {number} percent
 */
export async function searchWaiting(study, key, percent) {
  const waiting = study.waiting.splice(0);
  /** @type {Set<string>} */
  const busy = new Set();
  for (const [i, { source, query }] of waiting.entries()) {
    if (busy.has(source.id)) {
      study.waiting.push({ source, query });
      continue;
    }
    const doing = `Searching what had to wait, ${i + 1} of ${waiting.length}: ${query.query}`;
    // It is counted again when the source has no time now either.
    const use = study.uses.get(source.id);
    if (use?.skipped) study.uses.set(source.id, { ...use, skipped: use.skipped - 1 });
    const said = await askInWords(study, source, query, {
      key: `${key}:${i + 1}:${source.id}`, onWait: waitTeller(study, doing, percent), doing, percent,
    });
    for (const { answer, isAgain } of said) {
      if (answer.ok) note(study, source, query, answer.value.results, isAgain);
      else busy.add(source.id);
      if (!answer.ok && answer.why === 'busy') study.waiting.push({ source, query });
    }
  }
}

/**
 * One query to one source. A source that only finds what has every word gets few, for each thing that the query names a
 * question of its own, and when that was too much still fewer.
 * @param {Study} study
 * @param {SourceTool} source
 * @param {Query} query
 * @param {{ key: string, doing?: string, percent?: number, onWait: (ms: number, title: string) => void }} options
 * @returns {Promise<Said[]>} one for each question that the source gave something for, or the last one
 *
 * @typedef {{ answer: import('./sources.js').Answer, isAgain: boolean }} Said `isAgain`: it was asked the same before
 */
async function askInWords(study, source, query, options) {
  const things = source.asks === 'few words' ? fewQuestions(query.query, {
    names: thingsKnown(study), homes: isForProjects(source) ? homesOf(study) : new Map(),
  }) : [[query.query]];
  /** @type {Said[]} */
  const said = [];
  for (const [at, questions] of things.entries()) {
    const key = at === 0 ? options.key : `${options.key}:${at + 1}`;
    for (const [n, question] of questions.entries()) {
      const one = await askOnce(study, source, query, question, { ...options, key: n === 0 ? key : `${key}:fewer` });
      if (one.answer.ok && one.answer.value.results.length === 0 && n < questions.length - 1) continue;
      said.push(one);
      break;
    }
    // A source that has to rest has no time for the next name either.
    if (said.some(({ answer }) => !answer.ok)) break;
  }
  return said;
}

/**
 * @param {Study} study
 * @param {SourceTool} source
 * @param {Query} query
 * @param {string} question in the form that this source wants
 * @param {Parameters<typeof ask>[3]} options
 * @returns {Promise<Said>}
 */
async function askOnce(study, source, query, question, options) {
  const known = study.told.get(toldKey(source, question));
  if (known) return { answer: { ok: true, value: { results: known } }, isAgain: true };
  const answer = await ask(study, source, inputFor(study, source, query, question), { ...options, keep: compact });
  if (answer.ok) study.told.set(toldKey(source, question), answer.value.results);
  return { answer, isAgain: false };
}

/** Names from the question, from the model, and of the things that the pages told of. @param {Study} study */
const thingsKnown = ({ packages, leads, claims }) =>
  [...packages, ...leads].map(({ name }) => name).concat(claims.flatMap(({ thing }) => thing ?? []));

/**
 * A site with the problem reports of projects: each tells what went wrong with one program, and none of them which
 * programs there are. For a list they cost a pause of seconds for each question and a call for each page.
 * @param {SourceTool} source
 */
const holdsReports = ({ asks, goodFor }) => asks === 'few words' && goodFor.includes('experience');
const ASKS_FOR_TROUBLE =
  /problem|issue|\bbugs?\b|crash|error|complain|experience|trouble|fehler|ärger|absturz|abstürz|erfahrung|beschwer/iu;

/**
 * The sources for one query. The web search and the own texts of the person always count as fitting. Of the others
 * those that know the field, and those first that were asked least so far: with a fixed order the last ones would never
 * be asked.
 * @param {Study} study
 * @param {Query} query
 * @param {SourceTool[]} searching
 * @param {Query[]} queries of this round
 */
function fitting({ brief, desk, uses }, { slots }, searching, queries) {
  const parts = brief.parts.filter((part) => part.slots.some(({ id }) => slots.includes(id)));
  const fields = [...new Set((parts.length > 0 ? parts : brief.parts.slice(0, 1)).flatMap((part) => part.fields))]
    .filter((field) => field !== 'general');
  const own = searching.filter(({ id }) => id === WEB || id === BASE);
  const isWhole = slots.length === 0;
  // The words of a part say more than the few that would be left of the whole question.
  const hasParts = isWhole && queries.some((query) => query.slots.length > 0);
  const isUnfit = (/** @type {SourceTool} */ source) => (hasParts && source.asks === 'few words')
    || (brief.kind === 'list' && holdsReports(source) && !ASKS_FOR_TROUBLE.test(brief.question));
  const tools = searching.filter((source) => !own.includes(source) && !isUnfit(source));
  const callsOf = (/** @type {SourceTool} */ { id }) => uses.get(id)?.calls ?? 0;
  const inTurnOf = (/** @type {SourceTool[]} */ list) => list.toSorted((a, b) => callsOf(a) - callsOf(b));
  // Without a hint what the question is about, every tool may know something.
  const matching = inTurnOf(tools.filter(({ goodFor }) => goodFor.some((field) =>
    field !== 'general' && (fields.length === 0 || fields.includes(field)))));
  const general = inTurnOf(tools.filter((tool) => !matching.includes(tool) && tool.goodFor.includes('general')));
  // What the whole question is about stands in a reference work, details stand in the special sources.
  const first = isWhole || fields.length === 0 ? general.splice(0, 1) : [];
  return [...own, ...[...first, ...matching, ...general].slice(0, SIZES[desk.budget.size].tools - 1)];
}

/**
 * @param {Study} study
 * @param {SourceTool} source
 * @param {Query} query
 * @param {string} question in the form that this source wants
 */
function inputFor({ brief }, source, { query, slots }, question) {
  const since = brief.kind === 'latest' ? { since: String(Number(brief.today.slice(0, 4)) - 1) } : {};
  // Each language has its own reference work. Whether the name in a query is a German one, nobody can tell.
  const language = source.schema && takes(source, 'language')
    ? languageOf(slots.length === 0 ? brief.question : query) : null;
  return { query: question, limit: RESULTS, ...since, ...(language && { language }) };
}
