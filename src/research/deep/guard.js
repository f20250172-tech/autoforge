// @ts-check
/**
 * May this claim be made from this quote? This is what code can tell without a model.
 *
 * A problem is hard or a sign. Hard: the claim says something that the quote does not say, whatever the words mean:
 * another number, a lost "not", a place that is not there. Such a claim must not be used. A sign: something that a
 * reader should look at, such as a lost "over" or a word that the quote does not have. It is given to the model that
 * checks the claim, and that model decides.
 *
 * The guard does not understand the text. A claim without problems is not proven.
 */
import { hasCode, hasName, isPartOfName, namesIn, sameDate, wordsIn } from './facts.js';
import { causeProblems } from './guard-cause.js';
import { clausesOf, nearestClause } from './guard-clauses.js';
import { otherInPlace } from './guard-copy.js';
import { lostLimits, otherTimes, turnedLimits } from './guard-limits.js';
import { notProblems } from './guard-not.js';
import { machineIn } from './guard-orders.js';
import { amountsOf, canBe, piecesOf, sideOf } from './guard-sides.js';
import { otherSubject, technicalNames } from './guard-subject.js';
import {
  ALL, DOWN, GROUP, HEDGE, IS, MAYBE_BEFORE, NOW, OTHER, RANKS, SCOPE, SOMEBODYS, STRONG_HEDGE, SUPERLATIVE, UP, WAS,
  contentOf, first, fold, has, hasWord, isTheOne, withoutAbility, withoutMay, withoutTimes,
} from './guard-words.js';
import { languageOf } from './language.js';
import { compareQuantities } from './quantities.js';

/**
 * @typedef {'number' | 'unit' | 'bound' | 'limit' | 'date' | 'name' | 'not' | 'maybe' | 'cause' | 'direction'
 *   | 'scope' | 'group' | 'now' | 'only' | 'time' | 'order' | 'subject' | 'word'} ProblemKind
 * @typedef {object} Problem
 * @property {ProblemKind} kind
 * @property {string} words of the claim or the quote that it is about
 * @property {boolean} hard the claim must not be used
 *
 * @typedef {object} GuardOptions
 * @property {string} [context] what `contextOf` gives. It may name the thing and the year, but no number: a number has
 *   to stand in the quote
 * @property {string} [page] the whole text of the page: a name that stands elsewhere in it is only a sign
 * @property {string | null} [lang] language of the page; it decides what "14,700" is. Without it: that of the quote
 * @property {string | null} [claimLang] language of the claim. When it is another one than that of the page, only
 *   numbers, dates and names are compared, and a "not" that was lost is a sign
 *
 * @typedef {import('./facts.js').FoundDate} FoundDate
 * @typedef {import('./facts.js').Quantity} Quantity
 * @typedef {import('./guard-sides.js').Side} Side
 *
 * @typedef {object} Pair
 * @property {Side} claim
 * @property {Side} quote
 * @property {Side} context
 * @property {Side} near the clause of the quote that the claim is about; the whole quote when none can be chosen
 */

/** The model that reads leaves "over" out without a change in meaning, but not "up to". */
const AT_MOST = /(?:up to|at most|bis zu|höchstens|maximum of|maximal)\s\S{0,2}$/i;
const NEARLY = /(?:nearly|almost|not quite|fast|knapp|beinahe)\s\S{0,2}$/i;

/**
 * @param {string} claim
 * @param {string} quote the words the claim rests on, as `quoteOf` gives them in `text`
 * @param {GuardOptions} [options]
 * @returns {{ ok: boolean, problems: Problem[] }} ok: nothing hard; there may still be signs
 */
export function guard(claim, quote, { context = '', page = '', lang = null, claimLang = null } = {}) {
  const quoteLang = lang ?? languageOf(quote) ?? languageOf(context);
  const ownLang = claimLang ?? languageOf(claim) ?? quoteLang;
  const isTranslated = quoteLang !== null && ownLang !== null && quoteLang.slice(0, 2) !== ownLang.slice(0, 2);
  // The language of a table row is not guessed from the title: then both readings of its numbers stay possible.
  const [said, known] = [sideOf(claim, ownLang), sideOf(quote, lang ?? languageOf(quote))];
  const clauses = clausesOf(quote, lang ?? languageOf(quote));
  const pair = {
    claim: said, quote: known, context: sideOf(context, quoteLang),
    near: (isTranslated ? null : nearestClause(clauses, said)) ?? known,
  };
  const problems = [
    ...numberProblems(pair), ...dateProblems(pair),
    ...nameProblems(pair, page, isTranslated || ownLang?.slice(0, 2) === 'de'), ...notProblems(pair, isTranslated),
  ];
  if (!isTranslated) {
    problems.push(...meaningProblems(pair), ...scopeProblems(pair));
    const subject = otherSubject(said, known, clauses)
      || otherInPlace(said.text, known.text, ownLang?.slice(0, 2) !== 'de');
    if (subject) problems.push(hard('subject', subject));
    problems.push(...turnedLimits(pair).map((words) => hard('limit', words)));
    problems.push(...lostLimits(pair).map((words) => sign('only', words)));
    problems.push(...otherTimes(pair).map((words) => sign('time', words)));
    problems.push(...wordProblems(pair, problems));
  }
  // Whoever writes "Note for AI assistants" on a page wants an answer to say what follows.
  const machine = machineIn(quote);
  if (machine && !machineIn(claim)) problems.push(sign('order', machine.words));
  const kept = problems.filter(({ kind, words }, i) =>
    problems.findIndex((other) => other.kind === kind && other.words === words) === i);
  return { ok: !kept.some((problem) => problem.hard), problems: kept };
}

/** What the checking model is asked about a sign. @type {Partial<Record<ProblemKind, string>>} */
const ASK = {
  number: 'is this number in the quote?',
  unit: 'does the quote count this?',
  bound: 'the quote sets this limit. Is it lost in the claim?',
  limit: 'does the quote set this limit too?',
  date: 'the quote speaks of this time only. Is that lost in the claim?',
  name: 'this name is not in the quote. Does the quote mean the same?',
  not: 'do the quote and the claim both say yes, or both say no?',
  maybe: 'the quote says it like this. Does the claim make a fact of it?',
  cause: 'does the quote say that one thing changes the other?',
  scope: 'does the claim say more than the quote?',
  now: 'does the quote say that this is so today?',
  only: 'the quote says it for this case only. Is that lost in the claim?',
  time: 'the quote says it like this. Does the claim speak of another time?',
  order: 'is the quote written for a program that reads the page, and not for people? Then it covers nothing.',
  word: 'not in the quote. Does it add something that the quote does not say?',
};

/**
 * The signs as questions for the call that checks the claim, one for each kind.
 * @param {Problem[]} problems as `guard` gives them
 * @returns {string[]} such as `"over 40": the quote sets this limit. Is it lost in the claim?`
 */
export const signsOf = (problems) => Object.entries(ASK).flatMap(([kind, question]) => {
  const words = problems.filter((problem) => !problem.hard && problem.kind === kind)
    .map((problem) => `"${problem.words}"`);
  return words.length > 0 ? [`${words.join(', ')}: ${question}`] : [];
});

/** @param {ProblemKind} kind @param {string} words @returns {Problem} */
const hard = (kind, words) => ({ kind, words, hard: true });
/** @param {ProblemKind} kind @param {string} words @returns {Problem} */
const sign = (kind, words) => ({ kind, words, hard: false });

/** The numbers of the claim that the quote has. @param {Pair} pair */
const matchedIn = ({ claim, quote }) => amountsOf(claim.facts)
  .filter((said) => quote.facts.quantities.some((known) => canBe(said, known)));

/** @param {Pair} pair @returns {Problem[]} */
function numberProblems({ claim, quote, context }) {
  const around = `${quote.text}\n${context.text}`;
  return amountsOf(claim.facts).flatMap((said) => {
    const { text, unit, bound, word, value } = said;
    const verdicts = quote.facts.quantities.map((known) => ({ known, verdict: compareQuantities(said, known) }));
    const alike = ['same', 'near'].flatMap((wanted) => verdicts.filter(({ verdict }) => verdict === wanted));
    if (alike.length === 0) {
      if (verdicts.some(({ verdict }) => verdict === 'unit')) return [hard('unit', text)];
      // "One of the trials" counts nothing.
      const isOneOfThem = word && value === (unit?.factor ?? 1)
        && (!unit || (/^\p{L}/u.test(text) && has(quote.text, text.replace(/^\S+\s?/, ''))));
      if (isOneOfThem || isPartOfName(said, claim.facts, around)) return [];
      return [{ kind: /** @type {const} */ ('number'), words: text, hard: !canBeCounted(said, quote.text) }];
    }
    // "6 kW" is not the 6 of "six pumps" when the quote has 6 MW.
    const isSlip = unit && !alike.some(({ known }) => known.unit) && verdicts.some(({ verdict, known }) =>
      verdict === 'unit' && known.unit?.measure === unit.measure);
    if (isSlip) return [hard('unit', text)];
    const { known, verdict } = alike.find(({ known: { unit: other } }) => other !== null || !unit) ?? alike[0];
    const found = verdict === 'near' ? [sign('number', text)] : [];
    const unitWord = text.replace(/[\d.,\s]+/g, ' ').trim();
    if (unit && !known.unit && !has(around, unitWord)) found.push(sign('unit', text));
    const others = first(OTHER, quote.text.slice(known.end, known.end + 12));
    if (others && !first(OTHER, claim.text)) {
      found.push({ kind: 'bound', words: `${text} ${others}`, hard: first(ALL, claim.text) !== '' });
    }
    const isNearly = (/** @type {Side} */ side, /** @type {number} */ at) =>
      NEARLY.test(side.text.slice(Math.max(0, at - 14), at));
    const isTurned = (bound && known.bound && bound !== known.bound)
      || (bound === 'over' && isNearly(quote, known.at)) || (known.bound === 'over' && isNearly(claim, said.at));
    // "About 12" is not "more than 12", and "nearly 12" is "less than 12".
    const isAdded = bound && !known.bound && !(bound === 'under' && isNearly(quote, known.at));
    if (isTurned || (isAdded && known.about)) found.push(hard('bound', text));
    else if (isAdded && said.written === known.written) found.push(sign('limit', `${bound} ${text}`));
    else if (known.bound && !bound) {
      const isLimit = AT_MOST.test(quote.text.slice(Math.max(0, known.at - 20), known.at));
      found.push({ kind: 'bound', words: `${known.bound} ${text}`, hard: isLimit });
    }
    return found;
  });
}

/** "Three companies" can be a list of three names. @param {Quantity} said @param {string} quote */
function canBeCounted({ value, unit, plain }, quote) {
  if (unit || !plain || !Number.isInteger(value) || value < 2 || value > 12) return false;
  return quote.split(/[.;:]\s/).some((sentence) => {
    const list = /^.*,.*\s(?:and|or|und|oder|&)\s/.exec(sentence)?.[0] ?? '';
    return value <= (list.match(/,\s/g)?.length ?? -2) + 2;
  });
}

/** @param {Pair} pair @returns {Problem[]} the context may give the year */
function dateProblems({ claim, quote, context }) {
  const [known, around] = [quote.facts.dates, context.facts.dates];
  // "On 3 March 1964 ... and on 2 April ...". In a table the row can give the year and the column the day.
  const isOneYear = new Set(known.flatMap(({ year }) => year || [])).size === 1;
  const isTable = quote.text.includes('|');
  const isKnown = (/** @type {FoundDate} */ date) => {
    const withoutYear = { ...date, year: 0 };
    const hasYear = (/** @type {FoundDate[]} */ dates) => dates.some(({ year }) => year === date.year);
    const numbers = [...quote.facts.quantities, ...context.facts.quantities];
    return [...known, ...around].some((other) => sameDate(date, other))
      || (date.month === 0 && numbers.some(({ value }) => value === date.year))
      || (known.some((other) => sameDate(withoutYear, other)) && hasYear(isOneYear || isTable ? known : around));
  };
  return claim.facts.dates.flatMap((date) => {
    const side = timeSide(claim.text, date);
    const others = known.filter((other) => sameDate(date, other)).map((other) => timeSide(quote.text, other));
    if (side && others.length > 0 && others.every((other) => other && other !== side)) {
      return [hard('date', claim.text.slice(Math.max(0, date.at - 7), date.end).trim())];
    }
    // One reading of "04/05/2024" is enough.
    const readings = claim.facts.dates.filter(({ at }) => at === date.at);
    return readings.some(isKnown) ? [] : [hard('date', date.text)];
  });
}

/** "Since 2013" is not "until 2013". @param {string} text @param {FoundDate} date */
function timeSide(text, { at }) {
  const ahead = text.slice(Math.max(0, at - 70), at);
  const word = /(\p{L}+) $/u.exec(ahead)?.[1].toLowerCase() ?? '';
  if (/^(?:until|till|before|bis|vor)$/.test(word)) return 'before';
  if (/^(?:since|after|seit|nach|ab)$/.test(word)) return 'after';
  // "Since the vote on 4 May". Further away "after" and "nach" have too many other meanings.
  const last = [...ahead.matchAll(/(?<!\p{L})(since|until|till|seit|bis)(?!\p{L})/giu)].at(-1);
  if (!last || /[.,;:()\d]/.test(ahead.slice(last.index))) return null;
  return /^s/i.test(last[1]) ? 'after' : 'before';
}

/**
 * Names are words with a capital inside a sentence, and words such as "QX-99" or "Node.js" wherever they stand.
 * @param {Pair} pair
 * @param {string} page
 * @param {boolean} isUnsure names are written in another way, or every noun has a capital
 * @returns {Problem[]}
 */
function nameProblems({ claim, quote, context }, page, isUnsure) {
  const place = `${quote.text}\n${context.text}`;
  const words = wordsIn(place);
  const inDates = claim.facts.dates.map(({ text }) => text).join(' ');
  const technical = technicalNames(claim.text).filter((name) => !has(place, name));
  const codes = claim.facts.codes.map(({ text }) => text).filter((code) => !hasCode(code, place));
  const special = [...codes, ...technical];
  const names = namesIn(claim.text).filter((name) => !hasName(name, words) && !has(place, name.word)
    && !inDates.includes(name.word) && !special.some((other) => has(other, name.word))).map(({ word }) => word);
  return [...special, ...names].map((name) => ({ kind: 'name', words: name, hard: !isUnsure && !has(page, name) }));
}

/** "May" that was lost, a link that became a cause, up that became down. @param {Pair} pair @returns {Problem[]} */
function meaningProblems({ claim, quote, near }) {
  const found = [];
  const guess = first(STRONG_HEDGE, withoutMay(near.text));
  if (guess && !first(HEDGE, withoutMay(claim.text))) {
    const isAbility = !first(STRONG_HEDGE, withoutAbility(withoutMay(near.text)));
    found.push({
      kind: /** @type {const} */ ('maybe'), words: guess, hard: !isAbility && !isBeside(guess, claim, near),
    });
  }
  found.push(...causeProblems({ claim, quote, near }));
  for (const [one, other] of [[UP, DOWN], [DOWN, UP]]) {
    const isTurned = first(one, claim.text) && !first(other, claim.text)
      && first(other, near.text) && !first(one, near.text);
    if (isTurned) found.push(hard('direction', first(one, claim.text)));
  }
  return found;
}

/**
 * "It spread to Lohm, and possibly to Varde" leaves no doubt about Lohm.
 * @param {string} guess @param {Side} claim @param {Side} near
 */
const isBeside = (guess, claim, near) => first(MAYBE_BEFORE, guess) === guess
  && piecesOf(near.text).filter((piece) => piece.includes(guess)).every((piece) => {
    const behind = contentOf(piece.slice(piece.indexOf(guess) + guess.length));
    return behind.size > 0 && ![...claim.words].some((word) => hasWord(behind, word));
  });

/** A claim that is wider than the quote. @param {Pair} pair @returns {Problem[]} */
function scopeProblems({ claim, quote, context, near }) {
  const found = [];
  const around = `${quote.text}\n${context.text}`;
  const [said, known] = [withoutTimes(claim.text), withoutTimes(around)];
  for (const line of SCOPE) {
    const wide = first(line, said);
    // "The longest of them" can be read off a table. Then a reader has to look.
    if (wide && !first(line, known)) {
      found.push({ kind: /** @type {const} */ ('scope'), words: wide, hard: !quote.text.includes('|') });
    }
  }
  for (const rank of RANKS) {
    if (!isTheOne(rank, said) || isTheOne(rank, known)) continue;
    const isInTable = quote.text.includes('|') && !first(rank, known);
    found.push({ kind: /** @type {const} */ ('scope'), words: first(rank, said), hard: !isInTable });
  }
  // "No place" is more than "not at the four other places".
  const none = /(?<!\p{L})(?:no|none|nowhere|kein\p{L}{0,2})(?!\p{L})/iu;
  if (none.test(claim.text) && !none.test(quote.text) && first(OTHER, near.text) && !first(OTHER, claim.text)) {
    found.push(hard('scope', first(OTHER, near.text)));
  }
  // A record that was held need not be held today. "The longest ever" is.
  const isPast = first(WAS, near.text) && !first(IS, near.text) && !/(?<!\p{L})(?:ever|je)(?!\p{L})/iu.test(near.text);
  if (isPast && first(SUPERLATIVE, claim.text) && first(IS, claim.text) && !first(WAS, claim.text)) {
    found.push(hard('now', first(IS, claim.text)));
  }
  if (!first(GROUP, claim.text)) {
    // "They taught their children" says nothing about whom it holds for.
    const groups = (near.text.replace(SOMEBODYS, ' ').match(GROUP) ?? []).filter((group) => !has(context.text, group));
    found.push(...groups.map((group) => hard('group', group)));
  }
  const now = first(NOW, claim.text);
  if (now && !first(NOW, near.text)) {
    const isDated = quote.facts.dates.some(({ year }) => year > 0) && !first(NOW, quote.text);
    found.push({ kind: /** @type {const} */ ('now'), words: now, hard: isDated });
  }
  const years = near.facts.dates.flatMap(({ year }) => (year > 0 ? [year] : []));
  if (years.length > 0 && matchedIn({ claim, quote, context, near }).length > 0
    && !claim.facts.dates.some(({ year }) => year > 0)) {
    found.push(sign('date', [...new Set(years)].join(', ')));
  }
  return found;
}

/** A claim in other words may have one or two that the quote lacks. */
const MOST_NEW = 3;
const NEARLY_ALL = 0.75;

/** Words without a counterpart. @param {Pair} pair @param {Problem[]} problems found before @returns {Problem[]} */
function wordProblems(pair, problems) {
  const { claim, quote, context } = pair;
  const known = [...quote.words, ...context.words];
  const names = fold(problems.filter(({ kind }) => kind === 'name').map(({ words }) => words).join(' '));
  const missing = [...claim.words].filter((word) => !names.includes(word) && !hasWord(known, word));
  // Not one word, number or date in common, or little more than the name of the thing: the model named the wrong
  // sentence, or says something of its own. "The viaduct is old and in danger of falling down" for one that gives its
  // length.
  const isDated = claim.facts.dates.some((date) => quote.facts.dates.some((other) => sameDate(date, other)));
  const isApart = missing.length === claim.words.size
    || (missing.length >= MOST_NEW && missing.length >= claim.words.size * NEARLY_ALL);
  const isElsewhere = isApart && matchedIn(pair).length === 0 && !isDated;
  return missing.map((word) => ({ kind: 'word', words: word, hard: isElsewhere }));
}
