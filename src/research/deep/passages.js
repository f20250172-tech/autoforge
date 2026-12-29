// @ts-check
/**
 * What a model gets to read of a page that is too long for one call.
 *
 * The sentences keep their numbers, so that a quote is found in the whole page. A word that stands in few places says
 * more about a passage than one that stands everywhere.
 */
import { numbered } from './sentences.js';

/** @typedef {import('./sentences.js').Unit} Unit */

/** The beginning says what the page is about. */
const HEAD_CHARS = 3_000;
const STEM = 6;
/** The place around a sentence counts too: an answer often follows the sentence that has the words. */
const NEAR = 2;

/**
 * @param {Unit[]} units all of the page
 * @param {string[]} wanted the question and the open points
 * @param {number} maxChars
 * @returns {string} "[12] text", one in each line
 */
export function passagesFor(units, wanted, maxChars) {
  const whole = numbered(units, { maxChars });
  if (whole.next === null) return whole.text;
  const terms = new Set(wanted.flatMap(stemsOf));
  const found = units.map(({ text }) => new Set(stemsOf(text).filter((stem) => terms.has(stem))));
  /** @type {Map<string, number>} */
  const often = new Map();
  for (const stems of found) for (const stem of stems) often.set(stem, (often.get(stem) ?? 0) + 1);
  const scores = found.map((stems) =>
    [...stems].reduce((sum, stem) => sum + Math.log(1 + units.length / /** @type {number} */ (often.get(stem))), 0));
  const near = scores.map((own, i) => own
    + scores.slice(Math.max(0, i - NEAR), i + NEAR + 1).reduce((sum, score) => sum + score, 0) / (2 * NEAR + 1));

  /** @type {Set<number>} */
  const chosen = new Set();
  let size = 0;
  /** @param {number} n number of a unit @param {number} limit */
  const take = (n, limit) => {
    const unit = units[n - 1];
    // A row needs the names of its columns, and "Default: 5" needs its heading.
    const together = [...new Set([unit.under ?? n, unit.head ?? n, n])].filter((one) => !chosen.has(one));
    const cost = together.reduce((sum, one) => sum + units[one - 1].text.length + 9, 0);
    if (size + cost > limit) return;
    size += cost;
    for (const one of together) chosen.add(one);
  };
  for (const { n } of units) {
    if (size >= HEAD_CHARS) break;
    take(n, HEAD_CHARS + 1_000);
  }
  const best = units.map(({ n }) => n).sort((a, b) => near[b - 1] - near[a - 1] || a - b);
  for (const n of best) if (near[n - 1] > 0) take(n, maxChars);
  return [...chosen].sort((a, b) => a - b).map((n) => `[${n}] ${units[n - 1].text}`).join('\n');
}

/** The beginnings of the words, so that "bans" finds "banned". @param {string} text */
const stemsOf = (text) => (text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []).map((word) => word.slice(0, STEM));
