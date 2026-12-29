// @ts-check
/**
 * What a program can check of a report without asking a model: is each quotation on the page it names, was the page
 * opened at all, does each number stand in a quotation, and how many sources are independent of each other?
 *
 * Reasons and limits: docs/MEASURING.md. A swapped pair of true numbers is not seen here; for that there is the judge.
 */
import { isSameNumber, numbersIn } from './numbers.js';
import { siteOf } from './sites.js';
import { plain, quoteIn, readPage, wordRuns } from './text.js';

/**
 * What a finished research run hands over to be measured. `runOutput` in `run-output.js` makes it.
 * @typedef {object} Handover
 * @property {string} report what a person reads, without the list of quotations and without how it was made
 * @property {string} [statements] the report without what the program says about its own search; without it, all of the
 *   report. Only here numbers need a proof
 * @property {Citation[]} citations
 * @property {Record<string, string | string[]>} pages the text of every page that was opened in this run, by its
 *   address; a list when one address had several texts: the summary of a paper and its page, or a page that changed
 * @property {number} calls of a language model
 * @property {string} model name of the model; several are joined with ", "
 * @property {string[]} [silentSources] sources that were asked and did not work
 * @property {boolean} [disturbed] none of the sources on the web worked
 * @property {boolean} [foundNothing] no search on the web had a result. The web search does not say when all of its
 *   engines refuse, so the reason is open
 * @property {boolean} [openedNothing] a search had results, but no page could be opened, and the report quotes nothing.
 *   Here, too, the reason is open: a network that blocks websites, or addresses that do not exist
 *
 * @typedef {{ n: number, url: string, quote: string }} Citation
 *
 * @typedef {object} CodeChecks
 * @property {{ good: number, of: number }} citationsExist pages that were opened, of all citations
 * @property {{ good: number, of: number }} quotesReal
 * @property {{ good: number, of: number }} numbersProven those of the question itself do not count
 * @property {string[]} unprovenNumbers a hint, no verdict: "chapter 3" needs no quotation
 * @property {number} independentSources
 * @property {boolean} foundTheTest a page holds the question itself: the bot may have read the answers
 * @property {string[]} problems in words
 */

/** So many equal words in a row are no accident: one of the two copied from the other, or both from a third. */
const COPIED_WORDS = 8;
/** A page with so many words of the question in a row is a page about this test; short questions count as a whole. */
const TEST_WORDS = { most: 12, least: 8 };

/** [3], [1, 2] and [1-3] */
const MARK = /\[(\d+(?:\s*[,;\u2013-]\s*\d+)*)\]/g;
/** The sign of a heading and the number in a list are no statements, but "1873. It was built then" is one. */
const LINE_START = /^\s*(?:#{1,6}\s+)?(?:(?:\d{1,3}[.)]|[-*+])\s+)?/;
/** More sources than this are never meant by a range: [1890-1920] is a remark. */
const MOST_IN_A_RANGE = 20;

/**
 * @param {Pick<Handover, 'report' | 'statements' | 'citations' | 'pages'>} run
 * @param {string} question its own numbers need no proof
 * @returns {CodeChecks}
 */
export function checkByCode({ report, statements = report, citations, pages }, question) {
  /** @type {string[]} */
  const problems = [];
  /** @type {Map<number, Citation>} */
  const real = new Map();
  /** @type {Record<string, import('./text.js').Page[]>} */
  const read = Object.fromEntries(Object.entries(pages).map(([url, texts]) => [url, [texts].flat().map(readPage)]));
  let opened = 0;
  for (const citation of citations) {
    if (!Object.hasOwn(pages, citation.url)) {
      problems.push(`[${citation.n}] the page was never opened`);
      continue;
    }
    opened += 1;
    if (read[citation.url].some((page) => quoteIn(citation.quote, page))) real.set(citation.n, citation);
    else problems.push(`[${citation.n}] the quotation is not on the page`);
  }
  const listed = new Set(citations.map(({ n }) => n));
  for (const n of new Set(marksIn(report))) {
    if (!listed.has(n)) problems.push(`[${n}] stands in the report, but there is no such source`);
  }
  const unlisted = problems.filter((text) => text.includes('no such source')).length;
  const testPages = pagesWithTheTest(question, read);
  for (const url of testPages) problems.push(`the question itself stands on ${url}`);
  const { proven, unproven } = numbersOf(statements, real, question);
  return {
    citationsExist: { good: opened, of: citations.length + unlisted },
    quotesReal: { good: real.size, of: citations.length + unlisted },
    numbersProven: { good: proven.length, of: proven.length + unproven.length },
    unprovenNumbers: unproven,
    independentSources: countSources([...real.values()]),
    foundTheTest: testPages.length > 0,
    problems,
  };
}

/** @param {CodeChecks} checks @returns {boolean} whether every citation and every quotation is real */
export const isEvidenceReal = ({ citationsExist, quotesReal }) => citationsExist.good === citationsExist.of
  && quotesReal.good === quotesReal.of;

/** @param {string} text @returns {number[]} */
const marksIn = (text) => [...text.matchAll(MARK)].flatMap(([, names]) => names.split(/[,;]/).flatMap((name) => {
  const [first, last = first] = name.split(/[\u2013-]/).map(Number);
  const count = last - first + 1;
  return count >= 1 && count <= MOST_IN_A_RANGE ? Array.from({ length: count }, (_, i) => first + i) : [];
}));

/**
 * A number needs a quotation once, not every time it is repeated.
 * @param {string} report
 * @param {Map<number, { quote: string }>} real
 * @param {string} question
 * @returns {{ proven: string[], unproven: string[] }}
 */
function numbersOf(report, real, question) {
  const asked = numbersIn(question);
  const all = [...real.values()];
  /** @type {Set<string>} */
  const proven = new Set();
  /** @type {Set<string>} */
  const open = new Set();
  for (const line of report.split('\n').filter((text) => text.trim() !== '')) {
    const marks = marksIn(line);
    const text = line.replace(MARK, ' ').replace(/https?:\S+/g, ' ').replace(LINE_START, '');
    // A line with marks has to be proven by just these sources.
    const sources = marks.length > 0 ? marks.flatMap((n) => real.get(n) ?? []) : all;
    const quoted = sources.flatMap(({ quote }) => numbersIn(quote, { hasWords: true }));
    for (const number of numbersIn(text)) {
      if (asked.some((other) => isSameNumber(number, other))) continue;
      (quoted.some((other) => isSameNumber(number, other)) ? proven : open).add(number.name);
    }
  }
  return { proven: [...proven], unproven: [...open].filter((name) => !proven.has(name)) };
}

/**
 * Pages of one site count once, and so do texts that were copied from each other.
 * @param {Array<{ url: string, quote: string }>} citations
 */
function countSources(citations) {
  /** @type {Array<{ sites: Set<string>, runs: Set<string> }>} */
  let groups = [];
  for (const { url, quote } of citations) {
    const site = siteOf(url);
    const runs = wordRuns(quote, COPIED_WORDS);
    const isRelated = (/** @type {{ sites: Set<string>, runs: Set<string> }} */ group) => group.sites.has(site)
      || [...runs].some((run) => group.runs.has(run));
    // One quotation can connect two groups that had nothing in common before.
    const related = groups.filter(isRelated);
    groups = [
      ...groups.filter((group) => !related.includes(group)),
      {
        sites: new Set([site, ...related.flatMap((group) => [...group.sites])]),
        runs: new Set([...runs, ...related.flatMap((group) => [...group.runs])]),
      },
    ];
  }
  return groups.length;
}

/** @param {string} question @param {Record<string, import('./text.js').Page[]>} pages @returns {string[]} */
function pagesWithTheTest(question, pages) {
  const words = plain(question).split(' ').length;
  const runs = [...wordRuns(question, Math.max(TEST_WORDS.least, Math.min(TEST_WORDS.most, words)))];
  return Object.entries(pages).filter(([, texts]) => texts.some(({ forms: [{ text }] }) => (
    runs.some((run) => text.includes(run))))).map(([url]) => url);
}
