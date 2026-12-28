// @ts-check
/** The last part of the report: how it was made, so that a reader can judge what may be missing. */
import { callsUsed } from './budget.js';
import { readableDate } from './facts.js';
import { hostOf, safeLink, safeText } from './safe-text.js';
import { SIZES } from './shapes.js';

/** @typedef {import('./shapes.js').ReportInput} ReportInput */
/** @typedef {import('./shapes.js').RunFacts} RunFacts */

/** @type {Array<[import('./shapes.js').Stage, string]>} */
const STAGES = [['plan', 'planning'], ['read', 'reading'], ['check', 'checking'], ['write', 'writing']];

/** @param {ReportInput} input @returns {string[]} */
export function runLines({ brief, pages, run }) {
  return [
    `- **Date:** ${readableDate(brief.today)}`,
    searches(run), sources(run), notAsked(run), pagesRead(pages.length, run), dropped(run), calls(run),
    '- **Who wrote what:** A language model chose the sentences in the pages and worded the statements. The program '
    + 'copied the quotations, links and dates from the pages itself, and compared numbers, dates and names with them. '
    + 'To be sure, read the quotation next to a statement.',
  ].filter(Boolean);
}

/** @param {number} n @param {string} one @param {string} [many] */
const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** @param {string[]} queries */
const quoted = (queries) => queries.map((query) => `“${safeText(query)}”`).join(', ');

/** @param {RunFacts} run */
function searches({ searches: all, rounds }) {
  const queries = [...new Set(all.map(({ query }) => query))];
  if (queries.length === 0) return '- **Searches:** none';
  return `- **Searches:** ${queries.length} in ${count(rounds, 'round')}: ${quoted(queries)}`;
}

/** @param {RunFacts} run */
function sources({ sources: all }) {
  const asked = all.filter(({ calls: n }) => n > 0);
  if (asked.length === 0) return '- **Sources asked:** none';
  const names = asked.map(({ title, results }) => `${safeText(title)} (${count(results, 'result')})`).join(', ');
  const own = asked.filter(({ built }) => built).map(({ title }) => safeText(title)).join(', ');
  return `- **Sources asked:** ${names}${own && `. The tools for these were built by AutoForge: ${own}`}`;
}

/** @param {RunFacts} run */
function notAsked({ sources: all }) {
  const problems = all.filter(({ problem }) => problem !== '')
    .map(({ title, problem }) => `${safeText(title)}: ${safeText(problem)}`);
  return problems.length === 0 ? '' : `- **Sources with problems:** ${problems.join('; ')}`;
}

/** @param {number} read @param {RunFacts} run */
function pagesRead(read, { failed, copies }) {
  const same = Object.values(copies).flat().length;
  const reasons = failed.map(({ url, why }) => `${safeLink(hostOf(url), url)} (${safeText(why)})`).join(', ');
  return [
    `- **Pages:** ${read} read`,
    same > 0 && `${count(same, 'copy', 'copies')} of the same text left out`,
    failed.length > 0 && `${failed.length} could not be read: ${reasons}`,
  ].filter(Boolean).join('; ');
}

/** @param {RunFacts} run */
function dropped({ dropped: reasons }) {
  if (reasons.length === 0) return '';
  /** @type {Map<string, number>} */
  const often = new Map();
  for (const why of reasons) often.set(why, (often.get(why) ?? 0) + 1);
  const list = [...often].sort((a, b) => b[1] - a[1])
    .map(([why, n]) => safeText(why) + (often.size > 1 ? ` (${n})` : ''));
  return `- **Statements left out:** ${reasons.length}, because ${list.join(' or because ')}`;
}

/** @param {RunFacts} run */
function calls({ budget, models }) {
  const parts = STAGES.filter(([stage]) => budget.used[stage] > 0)
    .map(([stage, word]) => `${budget.used[stage]} for ${word}`);
  const by = models.length > 0 ? `, by ${models.map(safeText).join(', ')}` : '';
  return `- **Questions to the language model:** ${callsUsed(budget)} of at most ${SIZES[budget.size].calls}${
    parts.length > 0 ? ` (${parts.join(', ')})` : ''}${by}`;
}
