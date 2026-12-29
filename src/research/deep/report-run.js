// @ts-check
/** The last part of the report: how it was made, so that a reader can judge what may be missing. */
import { callsUsed } from './budget.js';
import { readableDate } from './facts.js';
import { languageOf } from './language.js';
import { frameOf, problemText, storedText, toolName } from './phrases.js';
import { hostOf, safeLink, safeText } from './safe-text.js';
import { SIZES } from './shapes.js';

/** @typedef {import('./shapes.js').ReportInput} ReportInput */
/** @typedef {import('./shapes.js').RunFacts} RunFacts */
/** @typedef {import('./phrases.js').Phrases} Phrases */

const STAGES = /** @type {const} */ (['plan', 'read', 'check', 'write']);

/** @param {ReportInput} input @param {Phrases} [phrases] @returns {string[]} */
export function runLines({ brief, pages, run }, phrases = frameOf(languageOf(brief.question))) {
  const { made, lang } = phrases;
  return [
    `- **${made.date}:** ${readableDate(brief.today, lang)}`,
    searches(run, phrases), sources(run, phrases), notAsked(run, phrases), pagesRead(pages.length, run, phrases),
    dropped(run, phrases), calls(run, phrases), `- **${made.who}:** ${made.whoSays}`,
  ].filter(Boolean);
}

/** @param {string[]} queries */
const quoted = (queries) => queries.map((query) => `“${safeText(query)}”`).join(', ');

/** @param {RunFacts} run @param {Phrases} phrases */
function searches({ searches: all, rounds }, { made }) {
  const queries = [...new Set(all.map(({ query }) => query))];
  if (queries.length === 0) return `- **${made.searches}:** ${made.none}`;
  return `- **${made.searches}:** ${made.rounds(queries.length, rounds)}: ${quoted(queries)}`;
}

/** @param {RunFacts} run @param {Phrases} phrases */
function sources({ sources: all }, phrases) {
  const { made } = phrases;
  const asked = all.filter(({ calls: n }) => n > 0);
  if (asked.length === 0) return `- **${made.sources}:** ${made.none}`;
  const names = asked.map(({ title, results }) =>
    `${safeText(toolName(phrases, title))} (${made.results(results)})`).join(', ');
  const own = asked.filter(({ built }) => built).map(({ title }) => safeText(toolName(phrases, title))).join(', ');
  return `- **${made.sources}:** ${names}${own && `. ${made.built(own)}`}`;
}

/** @param {RunFacts} run @param {Phrases} phrases */
function notAsked({ sources: all }, phrases) {
  const problems = (/** @type {import('./study.js').Use[]} */ (all)).flatMap(({ title, problem, skipped = 0 }) => {
    const said = [problem !== '' && problemText(phrases, problem), skipped > 0 && phrases.made.skipped(skipped)]
      .filter((one) => one !== false);
    return said.length === 0 ? [] : [`${safeText(toolName(phrases, title))}: ${safeText(said.join(', '))}`];
  });
  return problems.length === 0 ? '' : `- **${phrases.made.problems}:** ${problems.join('; ')}`;
}

/** @param {number} read @param {RunFacts} run @param {Phrases} phrases */
function pagesRead(read, { failed, copies }, phrases) {
  const { made } = phrases;
  const same = Object.values(copies).flat().length;
  const reasons = failed
    .map(({ url, why }) => `${safeLink(hostOf(url), url)} (${safeText(storedText(phrases, why))})`).join(', ');
  return [
    `- **${made.pages}:** ${made.read(read)}`, same > 0 && made.copies(same),
    failed.length > 0 && made.failed(failed.length, reasons),
  ].filter(Boolean).join('; ');
}

/** @param {RunFacts} run @param {Phrases} phrases */
function dropped({ dropped: reasons }, phrases) {
  if (reasons.length === 0) return '';
  /** @type {Map<string, number>} */
  const often = new Map();
  for (const why of reasons) often.set(why, (often.get(why) ?? 0) + 1);
  const list = [...often].sort((a, b) => b[1] - a[1])
    .map(([why, n]) => safeText(storedText(phrases, why)) + (often.size > 1 ? ` (${n})` : ''));
  return `- **${phrases.made.dropped}:** ${reasons.length}, ${phrases.made.because(list)}`;
}

/** @param {RunFacts} run @param {Phrases} phrases */
function calls({ budget, models }, { made }) {
  const parts = STAGES.filter((stage) => budget.used[stage] > 0)
    .map((stage) => `${budget.used[stage]} ${made.stages[stage]}`);
  const by = models.length > 0 ? `, ${made.by(models.map(safeText).join(', '))}` : '';
  return `- **${made.calls}:** ${made.used(callsUsed(budget), SIZES[budget.size].calls)}${
    parts.length > 0 ? ` (${parts.join(', ')})` : ''}${by}`;
}
