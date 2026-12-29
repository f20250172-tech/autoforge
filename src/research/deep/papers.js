// @ts-check
/**
 * Whether the papers that a report rests on still stand.
 *
 * A paper that was withdrawn keeps being cited for years, and its page often says nothing about it. "missing" means
 * only that this source does not know the paper.
 */
import { sha256 } from '../../core/util.js';
import { takes } from './sources.js';
import { ask } from './study.js';

/** @typedef {import('./study.js').Study} Study */

const DOI = /^10\.\d{4,9}\/[^\s?#]+$/;

/**
 * The DOI of a paper, from a doi.org address or from a DOI that stands alone. A number inside a text or another address
 * may belong to a paper that is only mentioned there.
 * @param {string} text
 * @returns {string} '' without one
 */
export function doiOf(text) {
  const written = text.trim().replace(/^(?:https?:\/\/(?:dx\.|www\.)?doi\.org\/|doi:\s*)/i, '');
  try {
    const doi = decodeURIComponent(written).toLowerCase();
    return DOI.test(doi) ? doi : '';
  } catch {
    return ''; // a "%" that is no escape
  }
}

/**
 * Looks up the papers that carry a claim and marks those that were withdrawn.
 * @param {Study} study
 * @param {number} percent
 */
export async function checkPapers(study, percent) {
  // An archive of web pages has the same role, and does not know what a DOI is.
  const checkers = study.sources.filter((source) => source.role === 'research.check' && takes(source, 'id'));
  const used = new Set(study.claims.filter(({ support }) => support !== 'no').map(({ page }) => page));
  const pages = study.documents.map(({ page }) => page)
    .filter(({ id, doi }) => doi !== '' && used.has(id) && !study.papers.has(doi));
  for (const doi of new Set(pages.map((page) => page.doi))) {
    study.papers.add(doi);
    const same = pages.filter((page) => page.doi === doi);
    for (const source of checkers) {
      if (same[0].warning === 'withdrawn') break;
      const answer = await ask(study, source, { id: doi }, {
        key: `deep:paper:${sha256(doi).slice(0, 12)}:${source.id}`,
        doing: `Looking up whether a paper was withdrawn: ${same[0].title}`, percent,
      });
      if (!answer.ok) continue;
      const { state, date } = /** @type {{ state: string, date?: string }} */ (answer.value);
      if (state !== 'found' && state !== 'withdrawn') continue;
      for (const page of same) {
        if (state === 'withdrawn') page.warning = 'withdrawn';
        if (date && !page.date) Object.assign(page, { date, dateFrom: source.title });
      }
      break;
    }
  }
}
