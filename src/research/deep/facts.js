// @ts-check
/**
 * Numbers, dates and names in a text, in a form that can be compared: "1.2 million" is 1,200,000, "twelve" is 12, and
 * "April 24, 2024" is the same day as "2024-04-24". Weak models change exactly these when they reword a text.
 *
 * What cannot be read for certain is left out, or is given in every reading, so that no check rests on a guess.
 * Everything that compares texts asks here; quantities.js and number-words.js are the parts that read the amounts.
 */

import { blankOut, takeOut } from './number-words.js';
import { LANGUAGES, phrasesOf } from './phrases.js';
import { isMeasured, readQuantities, unitOf, yearAsQuantity } from './quantities.js';

/**
 * @typedef {import('./quantities.js').Quantity} Quantity
 *
 * @typedef {{ year: number, month: number, day: number, text: string, at: number, end: number }} FoundDate 0: not said.
 *   A year alone is a date too. Dates with the same `at` are readings of one date, and one of them is right
 * @typedef {{ text: string, at: number, end: number }} Code a name with digits: "QX-99", "GPT-4", "5:2"
 * @typedef {{ text: string, dates: FoundDate[], quantities: Quantity[], codes: Code[], rest: string }} Facts
 *   `text` is the form that `at` and `end` count in; `rest` is the same text with spaces for its dates and quantities
 * @typedef {{ word: string, key: string, initials: string }} Name `initials` of the run of capitals it stands in
 * @typedef {{ keys: Set<string>, capitals: string[], initials: string[] }} WordBook
 */

/* ───────────── dates ───────────── */

/** A capital here means that the name needs one in a text: "may" and "march" are no months. */
const MONTH_OF = new Map([
  'January Jan Januar Jänner janvier enero', 'February Feb Februar février febrero', 'March Mar März mars marzo',
  'April Apr avril abril', 'May Mai mai mayo', 'June Jun Juni juin junio', 'July Jul Juli juillet julio',
  'August Aug août agosto', 'September Sept Sep septembre septiembre', 'October Oct Oktober Okt octobre octubre',
  'November Nov novembre noviembre', 'December Dec Dezember Dez décembre diciembre',
].flatMap((names, i) => names.split(' ').map((name) => /** @type {[string, number]} */ ([name, i + 1]))));

/** @param {string} word @returns {number} 1 to 12, or 0 when it is no month */
export function monthOf(word) {
  const start = word.slice(0, 1) + word.slice(1).toLowerCase();
  return MONTH_OF.get(word) ?? MONTH_OF.get(start) ?? MONTH_OF.get(word.toLowerCase()) ?? 0;
}

const MONTH = `(${[...MONTH_OF.keys()].sort((a, b) => b.length - a.length).join('|')})(?!\\p{L})\\.?`;
const DAY = '(\\d{1,2})(?:st|nd|rd|th|\\.)?';
const YEAR = '(1[5-9]\\d\\d|20\\d\\d)';
/** A month alone counts only with a word for time before it, because "May" and "March" are more than months. */
const TIME_WORD = '(?<=(?<!\\p{L})(?:in|since|until|till|by|from|to|of|early|late|mid|during|im|seit|ab|Anfang|Mitte'
  + '|Ende)[ -])';

/**
 * What is read is [year, month, day], and the place in the match where a second date of a range begins.
 * @type {Array<{ form: RegExp, read: (m: RegExpExecArray) => number[][] }>}
 */
const DATE_FORMS = [
  {
    // "2010-11" is a month or two years.
    form: /(?<![\d-])(\d{4})-(\d{2})(?:-(\d{2}))?(?![\d-])/gu,
    read: ([, year, month, day]) =>
      [[Number(year), Number(month), Number(day ?? 0)], ...(day ? [] : yearsOf(year, month))],
  },
  {
    form: new RegExp(`(?<![\\p{L}\\d.,-])${DAY} ?(?:to|until|and|bis|und|-) ?${DAY} ${MONTH}`
      + '(?:,? (\\d{4})(?!\\d))?', 'giu'),
    read: ([all, first, last, month, year]) => [first, last].map((day) =>
      [Number(year ?? 0), monthOf(month), Number(day), day === first ? 0 : all.indexOf(last, first.length)]),
  },
  {
    form: new RegExp(`(?<![\\p{L}\\d.,])${DAY}\\s{1,3}(?:of )?${MONTH}(?:,?\\s{1,3}(\\d{4})(?!\\d))?`, 'giu'),
    read: ([, day, month, year]) => [[Number(year ?? 0), monthOf(month), Number(day)]],
  },
  {
    form: new RegExp(`(?<!\\p{L})${MONTH}\\s{1,3}(\\d{1,2})(?:st|nd|rd|th)?(?![\\d:%]|[.,]\\d)`
      + '(?:,?\\s{1,3}(\\d{4})(?!\\d))?', 'giu'),
    read: ([, month, day, year]) => [[Number(year ?? 0), monthOf(month), Number(day)]],
  },
  {
    form: new RegExp(`(?<!\\p{L})${MONTH},?\\s{1,3}(\\d{4})(?!\\d)`, 'giu'),
    read: ([, month, year]) => [[Number(year), monthOf(month), 0]],
  },
  // With slashes some countries write the day first and others the month: both readings are given.
  {
    form: /(?<![\d./])(\d{1,2})([./])(\d{1,2})\2(\d{4})(?![\d/]|\.\d)/gu,
    read: ([, first, sign, second, year]) => [[Number(year), Number(second), Number(first)],
      ...(sign === '/' ? [[Number(year), Number(first), Number(second)]] : [])],
  },
  {
    form: new RegExp(`${TIME_WORD}${MONTH}`, 'gu'),
    read: ([, month]) => [[0, monthOf(month), 0]],
  },
  {
    form: new RegExp(`(?<![\\d.,:/-])${YEAR} ?- ?(\\d{2}|1[5-9]\\d\\d|20\\d\\d)(?![\\d%]|[.,]\\d)`, 'gu'),
    read: ([all, first, last]) => yearsOf(first, last).map((date, i) => [...date, i === 0 ? 0 : all.lastIndexOf(last)]),
  },
  {
    form: new RegExp(`(?<![\\d.,:/$€£-]|(?:about|over|than|least|to|some) )${YEAR}(?![\\d%/]|[.,:]\\d)`, 'gu'),
    read: ({ 1: year, index, input }) => (isMeasured(input.slice(index + 4, index + 40)) ? [] : [[Number(year), 0, 0]]),
  },
];

/** "2019-20", "1998-2003". @param {string} first @param {string} last @returns {number[][]} none if it is no range */
function yearsOf(first, last) {
  const end = Number(last.length === 2 ? first.slice(0, 2) + last : last);
  return end > Number(first) ? [[Number(first), 0, 0], [end, 0, 0]] : [];
}

/** @param {string} text @returns {{ dates: FoundDate[], rest: string }} */
function readDates(text) {
  /** @type {FoundDate[]} */
  const dates = [];
  let rest = text;
  for (const { form, read } of DATE_FORMS) {
    rest = takeOut(rest, form, (match) => {
      const readings = read(match).filter(([year, month, day]) =>
        month <= 12 && day <= 31 && (month > 0 || (year > 0 && day === 0)));
      const end = match.index + match[0].length;
      dates.push(...readings.map(([year, month, day, from = 0]) =>
        ({ year, month, day, text: match[0].slice(from), at: match.index + from, end })));
      return readings.length > 0;
    });
  }
  return { dates: dates.sort((a, b) => a.at - b.at), rest };
}

/* ───────────── names with digits ───────────── */

/** Chinese, Japanese and Thai have no spaces, so that there every number would stand in a "word". */
const LETTER = String.raw`[\p{L}--[\p{sc=Han}\p{sc=Hira}\p{sc=Kana}\p{sc=Thai}]]`;
const TOKEN = new RegExp(String.raw`(?<![${LETTER}\p{N}_])[${LETTER}\p{N}][${LETTER}\p{N}\p{M}_.\^\-]{0,80}`
  + String.raw`(?:(?<=\d):\d+)*`, 'gv');
/** "Mid-2019", "top-10", "ca.4", "No.5", "v22.0.0" and "m^2" are amounts, whatever stands before the digits. */
const AMOUNT = /^(?:(?:mid|pre|post|sub|top|over|under|ca|approx|no|nr|usd|eur|gbp|jpy)[-.]?\d|[ckm]?m\^?[23]$)|^v\d/i;

/** @param {string} text without its dates @returns {Code[]} names and times, whose digits are no amounts */
function readCodes(text) {
  return [...text.matchAll(TOKEN)].flatMap(({ 0: token, index: at }) => {
    const word = token.replace(/[_.^-]+$/, '');
    const isCode = /^\p{L}/u.test(word) ? /\d/.test(word) && !AMOUNT.test(word) : /^\d+(?::\d+|\^-?\d)/.test(word);
    return isCode ? [{ text: word, at, end: at + word.length }] : [];
  });
}

/**
 * Whether a text has a name with digits, however it is joined: "GPT-4" is "GPT 4", and "QX-9" is not "QX-99".
 * @param {string} code
 * @param {string} text
 */
export function hasCode(code, text) {
  const parts = code.match(/[\p{L}\p{N}]+/gu) ?? [];
  return parts.length > 0
    && new RegExp(`(?<![\\p{L}\\p{N}])${parts.join('[^\\p{L}\\p{N}]?')}(?![\\p{L}\\p{N}])`, 'iu').test(text);
}

/**
 * Whether a number is only the second half of a name that a text has: "4" in "GPT 4", when the text says "GPT-4".
 * @param {Quantity} quantity
 * @param {Facts} said the text it stands in
 * @param {string} known
 */
export function isPartOfName({ plain, written, at }, said, known) {
  const word = /(?<!\p{L})\p{L}{1,30}[ -]?$/u.exec(said.text.slice(Math.max(0, at - 32), at))?.[0];
  return plain && word !== undefined && hasCode(`${word} ${written}`, known);
}

/* ───────────── all of them ───────────── */

/**
 * @param {string} text
 * @param {{ lang?: string | null }} [options] the language of the text ("en", "de"), which decides what "14,700" is;
 *   without it a number is read as in English, and its other reading is kept
 * @returns {Facts} the years of dates are among the quantities too, their days and months are not
 */
export function factsIn(text, { lang = null } = {}) {
  const flat = plainForm(text);
  const { dates, rest } = readDates(flat);
  const codes = readCodes(rest);
  const quantities = readQuantities(blankOut(rest, codes), lang);
  const years = dates.filter(({ year, at }, i) => year > 0 && (dates[i - 1]?.at !== at || dates[i - 1].year !== year));
  return {
    text: flat, dates, codes, rest: blankOut(rest, quantities),
    quantities: [...quantities, ...years.map(yearAsQuantity)].sort((a, b) => a.at - b.at),
  };
}

/** @type {Record<string, string>} */
const FRACTIONS = { '½': '.5', '¼': '.25', '¾': '.75' };

/** One form for signs that mean the same; powers stay apart from the number before them. @param {string} text */
export function plainForm(text) {
  return text
    .replace(/(\d?) ?([½¼¾])/g, (_, whole, part) => (whole || '0') + FRACTIONS[part])
    .replace(/[\u2070\u00b9\u00b2\u00b3\u2074-\u2079\u207b]+/g, (power) => `^${power.normalize('NFKC')}`)
    .normalize('NFKC')
    .replace(/(?<=[\p{L})])[\u2014\u2015](?=\d)/gu, ' - ') // "times—121 on side A" is no name such as "QX-99"
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/[\u2018\u2019\u00b4]/g, "'")
    .replace(/\s/g, ' ')
    // Powers as others write them: "10 ^6-8", "10^{6-8}", and the second half of "10^6-^8".
    .replace(/\^\{(-?\d[\d,.-]{0,20})\}/g, '^$1')
    .replace(/(?<=(?<![\d.,])10) {1,3}(?=\^-?\d)/g, '');
}

/**
 * @param {FoundDate} said
 * @param {FoundDate} known
 * @returns {boolean} true when everything that was said is known: "April 2024" agrees with 24 April 2024
 */
export function sameDate(said, known) {
  return said.month === known.month && (said.day === 0 || said.day === known.day)
    && (said.year === 0 || said.year === known.year);
}

/** @param {Pick<FoundDate, 'year' | 'month' | 'day'>} date @returns {string} "2024-04-24", "2024-04" or "2024" */
export const isoOf = ({ year, month, day }) =>
  [year, month, day].filter(Boolean).map((part) => String(part).padStart(2, '0')).join('-');

/**
 * The only date of a text, when it can be read in one way only. "11/02/2025" is a day in February for some readers and
 * one in November for others, so it is no date that can be compared or written in another way.
 * @param {string} text
 * @returns {string} an ISO date; '' without one, with several, and for a date with two readings
 */
export function onlyDate(text) {
  const days = new Set(factsIn(text).dates.map(isoOf));
  const [day = ''] = days;
  return days.size === 1 && /^\d{4}/.test(day) ? day : '';
}

/**
 * An ISO date as a person writes it.
 * @param {string} date "2024-04-24", "2024-04" or "2024"
 * @param {string} [lang] of the text it stands in
 */
export function readableDate(date, lang = 'en') {
  const { months, dayEnd } = phrasesOf(lang);
  const [, year, month, day] = /^(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?/.exec(date) ?? [];
  if (!year) return date;
  return [day && `${Number(day)}${dayEnd}`, month && months[Number(month) - 1], year].filter(Boolean).join(' ');
}

/** Not a part of a name, a number or an address. */
const ISO_DATE =
  /(?<![\p{L}\p{N}/.-])[12]\d{3}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])(?![\p{L}\p{N}/-]|\.\d)/gu;

/**
 * The ISO dates of a sentence as a person writes them. Programs give dates in this form, and models copy it.
 * @param {string} text
 * @param {string | null} lang of the text; in one without own names of months nothing changes
 */
export function withReadableDates(text, lang) {
  if (lang === null || !Object.hasOwn(LANGUAGES, lang)) return text;
  return text.replace(ISO_DATE, (date) => readableDate(date, lang));
}

/* ───────────── "not", and names ───────────── */

/** "Not only" denies nothing, and "no. 5" is a number. */
const NEGATIVE = new RegExp(`\\b(?:not(?!\\s+only)|no(?!\\.\\s*\\d)|${[
  'never', 'none', 'nobody', 'nothing', 'neither', 'nor', 'without', 'cannot', 'nicht', 'kein\\w*', 'niemals', 'ohne',
  'pas', 'jamais',
].join('|')})\\b|n['’]t\\b`, 'iu');

/** Whether a text denies something. @param {string} text */
export const isNegative = (text) => NEGATIVE.test(text);

const WORD = /[\p{L}\p{N}\p{M}]+(?:['’.][\p{L}\p{N}\p{M}]+)*/gu;
/** Before the first word of a sentence. After "J." or "Dr." a name goes on. */
const SENTENCE_START = /(?:^|[\p{L}\p{N}]{3}[.!?:]["'”’)]*\s+)["'“„«(]*$/u;

/** @param {string} word */
const keyOf = (word) => word.replace(/['’]s$/i, '').normalize('NFKD').replace(/[^\p{L}\p{N}]/gu, '').toLowerCase();

/**
 * @param {string} text
 * @returns {Array<{ word: string, key: string, starts: boolean, capital: boolean, run: number }>}
 */
function readWords(text) {
  const words = [];
  let run = 0;
  let [last, lastWasCapital] = [0, false];
  for (const match of text.matchAll(WORD)) {
    const word = match[0].replace(/['’]s$/i, '');
    const unit = /\d[\s-]?$/.test(text.slice(Math.max(0, match.index - 2), match.index)) && unitOf(word) !== undefined;
    const capital = /\p{Lu}/u.test(word) && !unit;
    const between = text.slice(last, match.index);
    const joins = /^(?:of|and|for|the|de|der|und|für)$/.test(word);
    if (!(lastWasCapital && /^[\s-]*$/.test(between) && (capital || joins))) run++;
    const starts = SENTENCE_START.test(text.slice(Math.max(0, match.index - 12), match.index));
    words.push({ word, key: keyOf(word), starts, capital, run });
    [last, lastWasCapital] = [match.index + match[0].length, capital || (lastWasCapital && joins)];
  }
  return words;
}

/**
 * The first letters of every run of capitals: "fda" for "Food and Drug Administration".
 * @param {ReturnType<typeof readWords>} words
 */
function initialsOf(words) {
  /** @type {Map<number, string>} */
  const runs = new Map();
  for (const { capital, run, key } of words) if (capital) runs.set(run, (runs.get(run) ?? '') + key.slice(0, 1));
  return runs;
}

/**
 * Words with a capital that are not the first of a sentence. The first word has a capital whether it is a name or not.
 * @param {string} text
 * @returns {Name[]}
 */
export function namesIn(text) {
  const words = readWords(text);
  const initials = initialsOf(words);
  return words.filter(({ word, capital, starts }) => capital && !starts && word.length > 1)
    .map(({ word, key, run }) => ({ word, key, initials: initials.get(run) ?? '' }));
}

/** @param {string} text @returns {WordBook} every word of a text, for `hasName` */
export function wordsIn(text) {
  const words = readWords(text);
  return {
    keys: new Set(words.map(({ key }) => key)), capitals: words.filter(({ capital }) => capital).map(({ key }) => key),
    initials: [...initialsOf(words).values()].filter((run) => run.length > 1),
  };
}

/** "Swedish", "Japanese", "Norwegian": the form of a name that says where something is from. */
const ORIGIN = /(?:ish|ese|ian)$/;

/**
 * Whether a text has a name: as it is, as a related form (Italian, Italy), or shortened to its first letters.
 * @param {Pick<Name, 'word' | 'key' | 'initials'>} name
 * @param {WordBook} words
 */
export function hasName({ word, key, initials }, words) {
  if (words.keys.has(key)) return true;
  if (/^\p{Lu}{2,6}$/u.test(word) && words.initials.some((run) => run.includes(key))) return true;
  if (initials.length > 1 && words.keys.has(initials)) return true;
  const isFrom = (/** @type {string} */ other) =>
    (ORIGIN.test(key) || ORIGIN.test(other)) && key.slice(0, 3) === other.slice(0, 3);
  if (words.capitals.some(isFrom)) return true;
  return [...words.keys].some((other) => {
    const [short, long] = key.length < other.length ? [key, other] : [other, key];
    return short.length >= 5 && long.startsWith(short.slice(0, -1));
  });
}
