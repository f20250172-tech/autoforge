// @ts-check
/**
 * Whether two claims about the same slot say the same.
 *
 * There are three answers and not two: "16 KiB" and "16", or "2024" and "24 April 2024", are neither proof that two
 * sources agree nor a disagreement. Two statements that are joined by mistake look like better evidence than there is,
 * and two that are kept apart only make the report a line longer. So only what is plainly the same is joined.
 */
import { factsIn, isNegative, sameDate } from './facts.js';
import { GROUP, anyOf, first, fold, withoutFalseNot } from './guard-words.js';
import { sameQuantity, unitsIn } from './quantities.js';

/** @typedef {import('./shapes.js').Claim} Claim */
/** @typedef {import('./shapes.js').SlotKind} SlotKind */
/** @typedef {import('./facts.js').FoundDate} FoundDate */
/** @typedef {'same' | 'unclear' | 'different'} Verdict */

/** Words that change nothing: "a day" is "per day", and "carried" is "has carried". "not" is looked at by itself. */
const FILLERS = new Set(`a an the this that these those its their of per in on at to by for with as is are was were be
  been being do does did has have had it there and der die das ein eine ist sind war waren im in auf von zu und le la
  les un une des du est et`.split(/\s+/));
const MIN_WORDS = 3;
/** Words that say no without a "not". */
const FORBIDS = anyOf(`forb[aio]\\w*|prohibit\\w*|ban(?:s|ned)?|outlawed|illegal\\w*|unlawful|untersag\\w*
  unzulässig|verbot\\w*|verbiete[nt]|rechtswidrig`);
/** Behind these it is said for whom, until when or on what condition something holds. */
const STRICT = `for|until|till|since|before|after|during|between|if|when|while|unless|except|only|without|für|bis|seit
  vor|nach|während|zwischen|wenn|falls|sofern|außer|nur|ohne`.split(/[|\s]+/);
/** Behind these it is said where, how or when, and as often something that limits nothing. */
const LOOSE = `in|on|at|around|near|under|over|within|inside|outside|from|with|im|am|an|auf|bei|beim|um|unter|innerhalb
  außerhalb|von|vom|ab|mit`.split(/[|\s]+/);
const LIMIT = new RegExp(`(?<!\\p{L})(?<!as )(${[...STRICT, ...LOOSE].join('|')})`
  + '(?! (?:example|instance|free|sale)(?!\\p{L}))(?=((?:\\s[^\\s.,;:()]+){1,3}))', 'giu');
/** "From 5 pm", "from May": a time or an amount. "According to data from the town" is none, nor is "legt es ab und". */
const FROM = /^(?:from|von|vom|ab)$/i;

/**
 * @param {Claim} a
 * @param {Claim} b
 * @param {SlotKind} kind of their slot
 * @param {string} [ask] what the slot asks for: what stands there need not stand in both
 * @returns {Verdict} about what they say; the time and the place are looked at by `sameContext`
 */
export function compareClaims(a, b, kind, ask = '') {
  const [x, y] = [a.value ?? '', b.value ?? ''];
  if (kind === 'explanation' || x === '' || y === '') return compareWords(a.text, b.text);
  const answers = kind === 'yes or no' ? compareAnswers(x, y) : null;
  if (answers === 'same') return sameAnswer(a, b, ask);
  if (kind === 'yes or no') return answers ?? compareWords(a.text, b.text);
  const verdict = kind === 'number'
    ? compareNumbers(a, b)
    : (kind === 'date' && compareDates(x, y)) || compareNames(x, y);
  return verdict === 'same' && (isNegative(a.text) !== isNegative(b.text) || differentGroup(a, b)
    || differentLimits(a, b, ask)) ? 'unclear' : verdict;
}

/**
 * Two times "no" are the same only when the same thing is denied: "not anywhere in the forest" is another answer than
 * "it is forbidden in the reserve around the lake". And with the same value one statement can still be the opposite of
 * the other, because the model gives the value.
 * @param {Claim} a
 * @param {Claim} b
 * @param {string} ask
 * @returns {Verdict}
 */
function sameAnswer(a, b, ask) {
  if (isDenied(a.text) !== isDenied(b.text)) {
    return compareWords(a.text, b.text) === 'different' ? 'different' : 'unclear';
  }
  return ownLimits(a, b, ask).length > 0 || ownLimits(b, a, ask).length > 0 || differentGroup(a, b)
    ? 'unclear' : 'same';
}

/**
 * The limits of a statement: for whom, until when, on what condition, where.
 * @param {string} text
 * @returns {Array<{ said: string, words: string[], isStrict: boolean }>} `isStrict`: they hold it to a part of all
 *   cases, whatever stands behind them
 */
export function limitsIn(text) {
  const { text: plain, all } = placesOfWords(text);
  return [...plain.matchAll(LIMIT)].map(({ index, 1: head, 2: rest }) => ({
    said: `${head}${rest}`,
    // Of the whole text: cut off after "for Northbath is 6", the 6 would be another word than "6 euros".
    words: all.filter(({ at }) => at >= index + head.length && at < index + head.length + rest.length)
      .map(({ word }) => word),
    isStrict: STRICT.includes(head.toLowerCase()) || (FROM.test(head) && isTimeOrAmount(rest)),
  }));
}

/** @param {string} text */
const isTimeOrAmount = (text) => /\d/.test(text) || factsIn(`3${text}`).dates.length > 0;

/**
 * What limits one statement and stands neither in the other one nor in the question.
 * @param {Claim} one
 * @param {Claim} other
 * @param {string} ask
 */
function ownLimits(one, other, ask) {
  const known = [...words(ask), ...words(other.text)];
  return limitsIn(one.text).filter((limit) => limit.words.some((word) => !known.includes(word)));
}

/**
 * Whether two statements hold for different cases: "6 euros on weekdays" and "6 euros after 5 pm" are two prices that
 * happen to be equal, and nobody confirms the other. Words of two languages cannot be compared: there only a limit
 * counts to which the other statement has no counterpart at all.
 * @param {Claim} a
 * @param {Claim} b
 * @param {string} [ask]
 */
export function differentLimits(a, b, ask = '') {
  const [x, y] = [ownLimits(a, b, ask), ownLimits(b, a, ask)];
  const isStrict = (/** @type {typeof x} */ limits) => limits.some((limit) => limit.isStrict);
  if (a.lang === b.lang) return isStrict(x) || isStrict(y) || (x.length > 0 && y.length > 0);
  return isStrict(limitsIn(a.text)) !== isStrict(limitsIn(b.text));
}

/**
 * Whether two answers are for two cases, so that both can be right: each has a limit that the other one lacks, or one
 * of them is told of the past or of a plan. One limit alone does not explain a difference: "8 euros" can be the price
 * for adults as well.
 * @param {Claim} a
 * @param {Claim} b
 * @param {string} [ask]
 */
export const areOtherCases = (a, b, ask = '') => (a.when ?? 'now') !== (b.when ?? 'now')
  || (a.lang === b.lang && ownLimits(a, b, ask).length > 0 && ownLimits(b, a, ask).length > 0);

/** The size of the number that a claim answers with, NaN when it has none or several. @param {Claim} claim */
export function amountOf(claim) {
  const { quantities } = measured(claim);
  return quantities.length === 1 ? quantities[0].value * (quantities[0].unit?.factor ?? 1) : Number.NaN;
}

/** @param {string} text */
export const forbids = (text) => first(FORBIDS, text) !== '';

/** Whether a text says no: with a "not" or with a word such as "forbidden", but not with both. @param {string} text */
export const isDenied = (text) => isNegative(withoutFalseNot(text)) !== forbids(text);

/** "8% of children" and "8% of adults". Words of two languages are not compared. @param {Claim} a @param {Claim} b */
function differentGroup(a, b) {
  const groups = (/** @type {Claim} */ { text }) => (text.match(GROUP) ?? []).map((word) => fold(word).slice(0, 4));
  const [x, y] = [groups(a), groups(b)];
  return a.lang === b.lang && x.length > 0 && y.length > 0 && !x.some((group) => y.includes(group));
}

/**
 * Whether two claims can be about the same time and the same place.
 * @param {Claim} a
 * @param {Claim} b
 * @param {SlotKind} [kind] of their slot
 */
export const sameContext = (a, b, kind) => !differentTime(a, b, kind) && !differentPlace(a, b);

/**
 * @param {Claim} a
 * @param {Claim} b
 * @param {SlotKind} [kind] of their slot. Where a date is asked for, the year is the answer and explains nothing
 */
export function differentTime(a, b, kind) {
  if (kind === 'date') return false;
  const years = (/** @type {string} */ text) => [...text.matchAll(/\d{4}/g)].map(String);
  const [x, y] = [years(a.year ?? ''), years(b.year ?? '')];
  return x.length > 0 && y.length > 0 && !x.some((year) => y.includes(year));
}

/** "Oslo" and "Oslo, Norway" can be the same place. @param {Claim} a @param {Claim} b */
export function differentPlace(a, b) {
  const [x, y] = [(a.place ?? '').toLowerCase(), (b.place ?? '').toLowerCase()];
  return x !== '' && y !== '' && !x.includes(y) && !y.includes(x);
}

/**
 * Whether two numbers count different things: percent and days, or cars a day and cars a year.
 * @param {Claim} a
 * @param {Claim} b
 */
export function differentUnit(a, b) {
  const [x, y] = [measured(a), measured(b)];
  if (x.own && y.own && x.own !== y.own) return true;
  return x.rest !== '' && y.rest !== '' && x.rest !== y.rest;
}

/**
 * @param {Claim} claim
 * @returns {{ quantities: import('./facts.js').Quantity[], own: string, rest: string }} `own`: what is measured, which
 *   can be converted; `rest`: the other known units in the phrase, "per hour"
 */
function measured({ value = '', unit = '', lang }) {
  const { quantities } = factsIn(`${value} ${unit}`, { lang });
  const own = quantities[0]?.unit?.measure ?? '';
  // "km/h" is one measure and not a rate.
  const units = own === 'speed' ? [] : unitsIn(unit).map(({ measure, factor }) => `${measure} ${factor}`);
  return { quantities, own, rest: units.slice(own && units[0]?.startsWith(own) ? 1 : 0).join(', ') };
}

/** @param {Claim} a @param {Claim} b @returns {Verdict} */
function compareNumbers(a, b) {
  const [x, y] = [measured(a), measured(b)];
  if (x.quantities.length !== 1 || y.quantities.length !== 1) return 'unclear'; // "5 to 10", "many"
  if (differentUnit(a, b)) return 'different';
  const [[said], [known]] = [x.quantities, y.quantities];
  const equal = sameQuantity(said, known) || sameQuantity(known, said) || said.value === known.value;
  if (!equal) return 'different';
  // Another word for what is counted can mean the same or not: "16 KiB" and "16 objects", "cars" and "vehicles".
  const counted = (/** @type {Claim} */ { unit }) => words(`1 ${unit ?? ''}`).slice(1).join(' ');
  const sameUnit = x.own === y.own && x.rest === y.rest && (x.own !== '' || counted(a) === counted(b));
  return sameUnit ? 'same' : 'unclear';
}

/** @param {string} a @param {string} b @returns {Verdict | null} null when one is no date */
function compareDates(a, b) {
  const [x, y] = [factsIn(a).dates, factsIn(b).dates];
  if (x.length === 0 || y.length === 0) return null;
  const areEqual = (/** @type {FoundDate} */ said, /** @type {FoundDate} */ known) =>
    sameDate(said, known) && sameDate(known, said);
  // "04/05/2024" has two readings, "2019-20" is two dates.
  const isCertain = [x, y].every((dates) => dates.every(({ at }, i) => dates[i - 1]?.at !== at));
  if (isCertain && x.length === y.length && x.every((said, i) => areEqual(said, y[i]))) return 'same';
  const readings = x.flatMap((said) => y.map((known) => ({ said, known })));
  if (readings.every(({ said, known }) => areEqual(said, known))) return 'same';
  const canBe = readings.some(({ said, known }) => /** @type {const} */ (['year', 'month', 'day'])
    .every((part) => said[part] === 0 || known[part] === 0 || said[part] === known[part]));
  return canBe ? 'unclear' : 'different';
}

/** @param {string} a @param {string} b @returns {Verdict} */
function compareNames(a, b) {
  const [x, y] = [words(a), words(b)];
  if (x.length === 0 || y.length === 0) return 'unclear';
  if (x.join(' ') === y.join(' ')) return 'same';
  // "Lind" for "Marta Lind", or one of several.
  const [short, long] = x.length < y.length ? [x, y] : [y, x];
  return short.every((word) => long.includes(word)) ? 'unclear' : 'different';
}

/** @param {string} a @param {string} b @returns {Verdict | null} null when one is neither yes nor no */
function compareAnswers(a, b) {
  const answer = (/** @type {string} */ text) =>
    (/^\W*(?:yes|ja|oui|sí|true)\b/i.test(text) ? 'yes' : /^\W*(?:no|nein|non|false)\b/i.test(text) ? 'no' : null);
  const [x, y] = [answer(a), answer(b)];
  if (x === null || y === null) return null;
  return x === y ? 'same' : 'different';
}

/**
 * The same words in the same order, or not: "Korea was lower than Japan" has the same words as its opposite, and "in
 * mice" is a small difference in letters only. Two statements that differ in nothing but a "not" contradict each other.
 * @param {string} a
 * @param {string} b
 * @returns {Verdict}
 */
function compareWords(a, b) {
  const [x, y] = [words(a), words(b)];
  if (x.length < MIN_WORDS || x.join(' ') !== y.join(' ')) return 'unclear';
  return isNegative(a) === isNegative(b) ? 'same' : 'different';
}

/**
 * The words that carry the meaning, in a form that does not depend on spelling: numbers and dates as values, the rest
 * without endings.
 * @param {string} text
 * @returns {string[]}
 */
export const words = (text) => placesOfWords(text).all.map(({ word }) => word);

/** @param {string} text @returns {{ text: string, all: Array<{ at: number, end: number, word: string }> }} */
function placesOfWords(text) {
  const facts = factsIn(text);
  const marks = [
    ...facts.quantities.map(({ value, written, unit, at, end }) =>
      ({ at, end, word: `${Number.isNaN(value) ? written : value} ${unit?.measure ?? ''}` })),
    // A year alone is among the quantities.
    ...facts.dates.filter(({ month }) => month > 0)
      .map(({ at, end, year, month, day }) => ({ at, end, word: `${year}-${month}-${day}` })),
  ];
  const others = [...facts.text.matchAll(/[\p{L}\p{M}\p{N}]+(?:'\p{L}+)?/gu)]
    .map((match) => ({ at: match.index, end: match.index + match[0].length, word: plainWord(match[0].toLowerCase()) }))
    .filter(({ at, end, word }) => word !== '' && !marks.some((mark) => at < mark.end && end > mark.at));
  return { text: facts.text, all: [...marks, ...others].sort((x, y) => x.at - y.at) };
}

/** @param {string} full @returns {string} '' for a word that says nothing by itself, and for "not" */
function plainWord(full) {
  const word = full.replace(/(?:n't|'s)$/, '');
  if (FILLERS.has(word) || /^(?:not|no|cannot|never|nicht|kein\p{L}*)$/u.test(word)) return '';
  return word.replace(/(?<=\p{L}{3})(?:ies|ied)$/u, 'y').replace(/(?<=\p{L}{3})(?:ing|ed|es|s)$/u, '')
    .replace(/(?<=\p{L}{3})e$/u, '');
}
