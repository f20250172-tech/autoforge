// @ts-check
/**
 * Turns a finished deep research into what the checks need. This is the only file that knows how the research bot
 * stores its result: when `src/research/deep/` changes, change it here.
 *
 * Needed from the run: `answerMd`, `citations` with the exact quotation and the id of the stored page, `report` with
 * the number of calls, the models and the sources, `pages` with every page that was opened, and the text of every page
 * in the research base. The parts of a report are found by their headings, in every language that a report can have.
 * What is missing makes this fail with a message: a check that quietly finds nothing would be worse than
 * none.
 */
import { ValidationError } from '../../core/errors.js';
import { headingsOf } from '../deep/phrases.js';

/** @typedef {import('./code-checks.js').Handover} Handover */
/** @typedef {import('../../types.js').Services} Services */

/**
 * The parts below hold every quotation, the words of the question and its searches. In front of a judge they would
 * prove whatever they quote, although the report itself does not say it.
 */
const APPENDIX = [...headingsOf('evidence'), ...headingsOf('made')];
/** What the program says about its own search: the numbers here are counts, and the words are those of the search. */
const ABOUT_THE_SEARCH = [...headingsOf('sure'), ...headingsOf('missing')];
const PAGE_READER = 'builtin.page';
/** They open what others found, or read an empty research base, so they do not tell how the web was. */
const NOT_A_SEARCH = [PAGE_READER, 'builtin.base'];

const PER_PAGE = 500;

/**
 * @param {{ id: string, output: any, input: any }} run a finished run of kind "research" with depth "deep"
 * @param {Pick<Services, 'research' | 'db'>} services of the home where it ran
 * @returns {Handover}
 */
export function runOutput({ id, output, input }, { research, db }) {
  if (typeof output?.answerMd !== 'string' || !Array.isArray(output.citations) || !output.report) {
    throw new ValidationError('This research has no report that can be measured. Only a deep research has one.');
  }
  const { answerMd, citations, report } = output;
  // One address can have several texts: the summary that a tool gives for a paper and the page itself, or a page that
  // changed between two links to it.
  /** @type {Record<string, string[]>} */
  const pages = {};
  for (const { id: sourceId, uri, text } of storedPages(research, input?.collection, id)) {
    (pages[uri || sourceId] ??= []).push(text);
  }
  // A page that was in the research base before keeps the name of the run that stored it, but it was opened here, too.
  // Runs from before 28 December 2026 have no such list.
  for (const { url, sourceId } of output.pages ?? []) {
    const { text = '' } = research.getSource(sourceId) ?? {};
    if (text !== '' && !pages[url]?.includes(text)) (pages[url] ??= []).push(text);
  }
  for (const { uri, sourceId } of citations) {
    // A citation names its text. The same text under two addresses is stored once, under the first of them, but the
    // page of the citation was opened as well.
    const source = research.getSource(sourceId);
    if (source?.meta?.runId === id) pages[uri] = [...new Set([source.text, ...(pages[uri] ?? [])])];
  }
  const asked = report.sources.filter((/** @type {any} */ { tool, calls }) => (
    calls > 0 && !NOT_A_SEARCH.includes(tool)));
  const silent = report.sources.filter((/** @type {any} */ { tool, results, problem }) => results === 0
    && problem !== '' && !NOT_A_SEARCH.includes(tool));
  // The bot notes no problem of the page reader, because a page that cannot be read says nothing about the others.
  const blind = report.sources.filter((/** @type {any} */ { tool, calls, results }) => tool === PAGE_READER && calls > 0
    && results === 0);
  const foundNothing = !asked.some((/** @type {any} */ { results }) => results > 0);
  const visible = withoutEscapes(withoutSections(answerMd, APPENDIX, citations.length > 0));
  return {
    report: visible,
    statements: withoutSections(visible, ABOUT_THE_SEARCH),
    citations: citations.map((/** @type {any} */ { n, uri, quote = '' }) => ({ n, url: uri, quote })),
    pages,
    calls: callsIn(db, id) || report.modelCalls,
    model: report.models.join(', '),
    silentSources: [...silent, ...blind].map((/** @type {any} */ { title }) => title),
    disturbed: silent.length > 0 && !asked.some((/** @type {any} */ { results, problem }) => results > 0
      || problem === ''),
    foundNothing,
    // Some tools give the text together with the address. A report that quotes such texts did not come to nothing.
    openedNothing: !foundNothing && blind.length > 0 && citations.length === 0,
  };
}

/**
 * @param {Services['research']} research
 * @param {string | undefined} collection
 * @param {string} runId
 * @returns {Array<{ id: string, uri: string, text: string }>}
 */
function storedPages(research, collection, runId) {
  /** @type {Array<{ id: string, uri: string, text: string }>} */
  const found = [];
  for (let offset = 0; ; offset += PER_PAGE) {
    const sources = research.listSources({ collection, limit: PER_PAGE, offset });
    for (const { id, uri, meta } of sources) {
      if (meta?.runId === runId) found.push({ id, uri: uri ?? '', text: research.getSource(id)?.text ?? '' });
    }
    if (sources.length < PER_PAGE) return found;
  }
}

/** Every request counts, also one that failed: that is what a free model has a limit for. */
const callsIn = (/** @type {Services['db']} */ db, /** @type {string} */ runId) => Number(
  db.get('SELECT COUNT(*) AS calls FROM llm_calls WHERE run_id = ? AND cached = 0', [runId])?.calls ?? 0,
);

/**
 * @param {string} markdown
 * @param {string[]} titles
 * @param {boolean} [areNeeded] whether it is an error when none of them is there
 */
function withoutSections(markdown, titles, areNeeded = false) {
  const [first, ...sections] = markdown.split(/^(?=## )/m);
  const kept = sections.filter((section) => !titles.includes(section.slice(3, section.indexOf('\n')).trim()));
  if (areNeeded && kept.length === sections.length) {
    throw new ValidationError(`The report has no part "${titles[0]}", so its form has changed. `
      + 'src/research/measure/run-output.js has to be corrected, or quotations would count as statements.');
  }
  return [first, ...kept].join('').trim();
}

/** Signs that only keep Markdown from being read as such. A person does not see them, a judge does not copy them. */
const withoutEscapes = (/** @type {string} */ markdown) => markdown.replace(/\\([!-/:-@[-`{-~])/g, '$1');
