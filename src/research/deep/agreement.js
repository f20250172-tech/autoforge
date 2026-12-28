// @ts-check
/**
 * Whether two claims about the same slot say the same.
 *
 * There are three answers and not two: "16 KiB" and "16", or "2024" and "24 April 2024", are neither proof that two
 * sources agree nor a disagreement. Two statements that are joined by mistake look like better evidence than there is,
 * and two that are kept apart only make the report a line longer. So only what is plainly the same is joined.
 */
import { factsIn, isNegative, sameDate, sameQuantity, unitsIn } from './facts.js';

/** @typedef {import('./shapes.js').Claim} Claim */
/** @typedef {import('./shapes.js').SlotKind} SlotKind */
/** @typedef {'same' | 'unclear' | 'different'} Verdict */

/** Words that change nothing: "a day" is "per day", and "carried" is "has carried". "not" is looked at by itself. */
const FILLERS = new Set(`a an the this that these those its their of per in on at to by for with as is are was were be
  been being do does did has have had it there and der die das ein eine ist sind war waren im in auf von zu und le la
  les un une des du est et`.split(/\s+/));
const MIN_WORDS = 3;

/**
 * @param {Claim} a
 * @param {Claim} b
 * @param {SlotKind} kind of their slot
 * @returns {Verdict} about what they say; the time and the place are looked at by `sameContext`
 */
export function compareClaims(a, b, kind) {
  const [x, y] = [a.value ?? '', b.value ?? ''];
  if (kind === 'explanation' || x === '' || y === '') return compareWords(a.text, b.text);
  if (kind === 'yes or no') return compareAnswers(x, y) ?? compareWords(a.text, b.text);
  const verdict = kind === 'number'
    ? compareNumbers(a, b)
    : (kind === 'date' && compareDates(x, y)) || compareNames(x, y);
  return verdict === 'same' && isNegative(a.text) !== isNegative(b.text) ? 'unclear' : verdict;
}

/** Whether two claims can be about the same time and the same place. @param {Claim} a @param {Claim} b */
export const sameContext = (a, b) => !differentTime(a, b) && !differentPlace(a, b);

/** @param {Claim} a @param {Claim} b */
export function differentTime(a, b) {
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
function measured({ value = '', unit = '' }) {
  const { quantities } = factsIn(`${value} ${unit}`);
  const own = quantities[0]?.unit?.measure ?? '';
  const units = unitsIn(unit).map(({ measure, factor }) => `${measure} ${factor}`);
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
  const [x, y] = [a, b].map((text) => {
    const { dates, quantities } = factsIn(text);
    return dates.length > 0 ? dates : quantities.filter(({ written }) => /^\d{4}$/.test(written))
      .map(({ value }) => ({ year: value, month: 0, day: 0, text, at: 0, end: 0 }));
  });
  if (x.length === 0 || y.length === 0) return null;
  // "04/05/2024" has two readings.
  const readings = x.flatMap((said) => y.map((known) => ({ said, known })));
  if (readings.every(({ said, known }) => sameDate(said, known) && sameDate(known, said))) return 'same';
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
export function words(text) {
  const facts = factsIn(text);
  const marks = [
    ...facts.quantities.map(({ value, written, unit, at, end }) =>
      ({ at, end, word: `${Number.isNaN(value) ? written : value} ${unit?.measure ?? ''}` })),
    ...facts.dates.map(({ at, end, year, month, day }) => ({ at, end, word: `${year}-${month}-${day}` })),
  ];
  const others = [...facts.text.matchAll(/[\p{L}\p{M}\p{N}]+(?:'\p{L}+)?/gu)]
    .map((match) => ({ at: match.index, end: match.index + match[0].length, word: plainWord(match[0].toLowerCase()) }))
    .filter(({ at, end, word }) => word !== '' && !marks.some((mark) => at < mark.end && end > mark.at));
  return [...marks, ...others].sort((x, y) => x.at - y.at).map(({ word }) => word);
}

/** @param {string} full @returns {string} '' for a word that says nothing by itself, and for "not" */
function plainWord(full) {
  const word = full.replace(/(?:n't|'s)$/, '');
  if (FILLERS.has(word) || /^(?:not|no|cannot|never|nicht|kein\p{L}*)$/u.test(word)) return '';
  return word.replace(/(?<=\p{L}{3})(?:ies|ied)$/u, 'y').replace(/(?<=\p{L}{3})(?:ing|ed|es|s)$/u, '')
    .replace(/(?<=\p{L}{3})e$/u, '');
}
