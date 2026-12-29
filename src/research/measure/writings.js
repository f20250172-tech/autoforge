// @ts-check
/**
 * The same fact as other people write it. A pattern that knows only one of these forms calls a right answer wrong, so
 * `set-check.js` tries all of them with the text of every point.
 */

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October',
  'November', 'December'];
const DATE = new RegExp(String.raw`\b(\d{1,2}) (${MONTHS.join('|')}) (\d{4})\b`, 'g');
const ENDINGS = ['th', 'st', 'nd', 'rd'];

/** @param {number} day */
const ordinal = (day) => `${day}${(day >= 11 && day <= 13 ? 'th' : ENDINGS[day % 10] ?? 'th')}`;
const two = (/** @type {string | number} */ number) => String(number).padStart(2, '0');

/** @type {Array<(day: number, month: string, year: string) => string>} */
const DATES = [
  (day, month, year) => `${month} ${day}, ${year}`,
  (day, month, year) => `${month} ${ordinal(day)}, ${year}`,
  (day, month, year) => `${month.slice(0, 3)}. ${day}, ${year}`,
  (day, month, year) => `${ordinal(day)} of ${month} ${year}`,
  (day, month, year) => `${year}-${two(MONTHS.indexOf(month) + 1)}-${two(day)}`,
  (day, month, year) => `${two(day)}.${two(MONTHS.indexOf(month) + 1)}.${year}`,
];
const RAISED = [...'\u2070\u00b9\u00b2\u00b3\u2074\u2075\u2076\u2077\u2078\u2079'];

/** "8 KiB (8192 bytes)": the second form would hide that the pattern does not know the first one. */
const withoutBytes = (/** @type {string} */ text) => text.replace(/ ?\(\d+ bytes\)/g, '');

/** @type {Array<(text: string) => string>} */
const CHANGES = [
  ...DATES.map((write) => (/** @type {string} */ text) => (
    text.replace(DATE, (_, day, month, year) => write(Number(day), month, year)))),
  (text) => text.replace(/\bNode\.js (?=\d)/g, 'Node.js v'),
  ...['kB', 'kilobytes', 'kibibytes'].map((unit) => (/** @type {string} */ text) => withoutBytes(text)
    .replace(/(?<=\d ?)KiB\b/g, unit)),
  (text) => text.replace(/(?<=\d) (?=%)/g, ''),
  ...['percent', 'per cent'].map((word) => (/** @type {string} */ text) => text.replace(/(?<=\d) ?%/g, ` ${word}`)),
  (text) => text.replace(/(?<=\d) (?=km\b)/g, '-'),
  (text) => text.replace(/(?<=\d) km\b/g, ' kilometres'),
  (text) => text.replace(/(?<=\d)\.(?=\d+ (?:km|%))/g, ','),
  (text) => text.replace(/ x 10\^(\d+)/g, (_, power) => (
    ` × 10${[...power].map((digit) => RAISED[Number(digit)]).join('')}`)),
  (text) => text.replace(/ x 10\^(\d+)/g, 'e$1'),
  (text) => text.replace(/(\d+(?:\.\d+)?) x 10\^(18|19|20)\b/g, (_, number, power) => (
    `${Math.round(Number(number) * 10 ** (Number(power) - 18))} quintillion`)),
];

/** @param {string} text @returns {string[]} without those where nothing changed */
export function otherWritings(text) {
  return [...new Set(CHANGES.map((change) => change(text)))].filter((changed) => changed !== text);
}
