// @ts-check
/** The pages that searches found, and how much each of them promises. */
import { words } from './agreement.js';
import { doiOf } from './papers.js';
import { classOf, productIn } from './source-class.js';

/**
 * @typedef {import('./queries.js').Query} Query
 * @typedef {import('./sources.js').SourceTool} SourceTool
 * @typedef {import('./study.js').Study} Study
 */

/** What is stored of a text that a tool delivers. More than this is never read of one page. */
const MAX_TEXT = 30_000;
/** Reciprocal rank fusion: a page that several sources name early comes first. */
const RANK_OFFSET = 60;
/** @type {Partial<Record<import('./shapes.js').SourceClass, number>>} */
const CLASS_WEIGHT = { authority: 1.3, study: 1.3, data: 1.3, maker: 1.3, reference: 1.2, shop: 0.6 };
/** No program of ours reads these. A tool that delivers their text may still name them. */
const NOT_A_PAGE = /\.(?:pdf|zip|gz|tgz|exe|dmg|jpe?g|png|gif|webp|svg|mp[34]|avi|mov|docx?|xlsx?|pptx?)(?:[?#]|$)/i;

/** Somebody's problem with one program does not tell which programs there are. */
const IS_REPORT = /^https?:\/\/github\.com\/[^/]+\/[^/]+\/(?:issues|pull|discussions)\//i;
const REPORT_WEIGHT = 0.5;

/** @param {{ results: Array<Record<string, any>> }} answer */
export const compact = ({ results }) => ({
  results: results.map((result) => ({ ...result, ...(result.text && { text: result.text.slice(0, MAX_TEXT) }) })),
});

/**
 * @param {Study} study
 * @param {SourceTool} source
 * @param {Query} query
 * @param {Array<{ title: string, url: string, snippet: string, date?: string, kind?: string, text?: string,
 *   warning?: string, sourceId?: string, id?: string }>} results
 * @param {boolean} [isAgain] the source has said the same before, which makes no page better
 */
export function note({ candidates, brief }, source, { query, slots }, results, isAgain = false) {
  const wanted = [...new Set(words(`${query} ${brief.question}`))];
  const product = productIn(brief);
  for (const [rank, result] of results.entries()) {
    const { url, title, snippet, text = '', date = '', kind = '', warning = '', sourceId = '', id = '' } = result;
    if (text === '' && sourceId === '' && NOT_A_PAGE.test(url)) continue;
    const said = new Set(words(`${title} ${snippet} ${text.slice(0, 1000)}`));
    const overlap = wanted.filter((word) => said.has(word)).length / Math.max(1, wanted.length);
    const weight = (CLASS_WEIGHT[classOf({ url, kind, question: product })] ?? 1)
      * (brief.kind === 'list' && IS_REPORT.test(url) ? REPORT_WEIGHT : 1);
    const score = isAgain ? 0 : (0.3 + overlap) * weight / (RANK_OFFSET + rank + 1);
    const key = sourceId || url;
    const known = candidates.get(key);
    if (!known) {
      candidates.set(key, {
        url, title: title || source.title, snippet, tool: source.id, kind, date, warning, text, sourceId, slots, score,
        doi: doiOf(id) || doiOf(url), queries: [query],
      });
      continue;
    }
    // Two sources know different things about one page. It stays the same candidate, also when it was read already.
    Object.assign(known, {
      score: known.score + score, date: known.date || date, warning: known.warning || warning,
      kind: known.kind || kind, text: known.text.length >= text.length ? known.text : text,
      sourceId: known.sourceId || sourceId, doi: known.doi || doiOf(id),
      slots: [...new Set([...known.slots, ...slots])], queries: [...new Set([...known.queries, query])],
    });
  }
}
