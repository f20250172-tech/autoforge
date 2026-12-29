// @ts-check
/**
 * A claim, a quote or a piece of one, with what was read in it, for all parts of the guard.
 */
import { factsIn } from './facts.js';
import { contentOf } from './guard-words.js';
import { compareQuantities } from './quantities.js';

/**
 * @typedef {import('./facts.js').Facts} Facts
 * @typedef {import('./facts.js').Quantity} Quantity
 * @typedef {object} Side a text with what was read in it
 * @property {string} text
 * @property {Facts} facts
 * @property {Set<string>} words that carry the meaning, without numbers and dates
 */

/** @param {string} text @param {string | null} lang @returns {Side} */
export function sideOf(text, lang) {
  const facts = factsIn(text, { lang });
  return { text: facts.text, facts, words: contentOf(facts.rest) };
}

/** Numbers that are no years. @param {Facts} facts */
export const amountsOf = (facts) => facts.quantities.filter(({ year }) => !year);

/** Whether two numbers can be the same. @param {Quantity} said @param {Quantity} known */
export const canBe = (said, known) => ['same', 'near'].includes(compareQuantities(said, known));

/** The parts of a clause that can say yes, no and maybe each for itself. @param {string} text */
export const piecesOf = (text) => text.split(/,\s|\s?[()]\s?|\s(?:and|or|but|und|oder|aber)\s/).filter(Boolean);

/** Here the next thing of a claim may begin; it does when it has a number of its own. */
const NEXT_STATEMENT = /[;,]\s|\s(?=(?:and|or|but|while|whereas|und|oder|aber|während|sowie)\s)/giu;

/**
 * A claim about two things as two claims: "Alda weighs 95 kg, while Brenn weighs 70 kg".
 * @param {Side} claim
 * @param {Quantity[]} matched numbers of the claim that the quote has
 * @param {{ from: number, to: number }[]} [whole] names that must not be cut: "sqlite and sqlite3"
 * @returns {Side[]} each with one or more of these numbers; words without one stand with the number behind them
 */
export function partsOf(claim, matched, whole = []) {
  const cuts = [...claim.text.matchAll(NEXT_STATEMENT)].map(({ index }) => index)
    .filter((index) => !whole.some(({ from, to }) => from < index && index < to));
  /** @type {[number, number][]} */
  const ranges = [];
  let start = 0;
  for (const end of [...cuts, claim.text.length]) {
    if (!matched.some(({ at }) => at >= start && at < end)) continue;
    ranges.push([start, end]);
    start = end;
  }
  if (ranges.length < 2) return [claim];
  ranges[ranges.length - 1][1] = claim.text.length;
  return ranges.map(([from, to]) => cut(claim, from, to));
}

/** @param {Side} side @param {number} from @param {number} to @returns {Side} */
function cut({ text, facts }, from, to) {
  /** @template {{ at: number, end: number }} T @param {T[]} found @returns {T[]} */
  const inside = (found) => found.filter(({ at }) => at >= from && at < to)
    .map((one) => ({ ...one, at: one.at - from, end: one.end - from }));
  const [part, rest] = [text.slice(from, to), facts.rest.slice(from, to)];
  return {
    text: part, words: contentOf(rest), facts: {
      text: part, rest, dates: inside(facts.dates), codes: inside(facts.codes), quantities: inside(facts.quantities),
    },
  };
}
