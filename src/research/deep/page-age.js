// @ts-check
/**
 * How old a page is, where only its title, its heading or its address tells.
 *
 * "Fennwick pools: prices 2019" gives a price without a year, and beside a source of today nobody sees that it is from
 * another time. So the year goes with the claim.
 */
import { factsIn } from './facts.js';

/** What is no older than this counts as recent: a page about last year is still read. */
const RECENT_YEARS = 1;
/** An earlier year is one of the thing itself: "The Orm Tower (built 1874)". There were no pages then. */
const FIRST_PAGES = 1995;
const WRITTEN_ONCE = new Set(['community', 'press']);
/** Not in "A4 1998g", in "120195" or in "2019-0042", which are no years. */
const YEAR = /(?<![\p{L}\d]|\d[-.,])((?:19|20)\d{2})(?:\s?[-–/]\s?((?:19|20)?\d{2}))?(?![\p{L}\d]|[.,]\d)/gu;
/** "/2011/05/", "news-2011.html". */
const YEAR_IN_ADDRESS = /(?<![\p{L}\d])((?:19|20)\d{2})(?![\p{L}\d])/gu;

/**
 * @param {{ page: import('./shapes.js').Page, heading: string, text: string, question: string,
 *   today: string }} claim
 *   `heading`: the one over the sentence; `text`: claim, value and quotation; without `today` nothing is old
 * @returns {string} the year of an old page, '' when the page is not old, says nothing, or the claim says it itself
 */
export function asOfOf({ page, heading, text, question, today }) {
  if (page.live || !today) return '';
  const thisYear = Number(today.slice(0, 4));
  if (yearsIn(text).length > 0 || factsIn(text).dates.some(({ year }) => year > 0)) return '';
  const ofOld = (/** @type {number} */ year) =>
    (year < thisYear - RECENT_YEARS && !yearsIn(question).includes(year) ? String(year) : '');
  const address = URL.canParse(page.url) ? decode(new URL(page.url).pathname) : '';
  // The nearest one counts: under "Prices 2026" a page of 2011 was brought up to date.
  for (const years of [yearsIn(heading), yearsIn(page.title), yearsIn(address, YEAR_IN_ADDRESS)]) {
    const past = years.filter((year) => year >= FIRST_PAGES && year <= thisYear + 1);
    if (past.length === 0) continue;
    return ofOld(Math.max(...past));
  }
  // What somebody wrote into a forum or a newspaper holds for that day. A manual is kept up to date.
  return WRITTEN_ONCE.has(page.class) && page.date ? ofOld(Number(page.date.slice(0, 4))) : '';
}

/** @param {string} text @param {RegExp} [form] @returns {number[]} of a range also the last one */
const yearsIn = (text, form = YEAR) => [...text.matchAll(form)].flatMap(([, first, last]) => [
  Number(first), ...(last ? [Number(last.length === 2 ? first.slice(0, 2) + last : last)] : []),
]);

/** @param {string} path */
function decode(path) {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}
