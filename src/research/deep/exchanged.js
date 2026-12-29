// @ts-check
/**
 * Two facts that changed places: "9 euros at the Northbath and 6 euros at the Southbath", where the statements have it
 * the other way round. Every figure and every name in such a sentence stands in its statements, so that nothing else
 * finds it. It is looked for only where things and figures take turns, because there no reader can take it otherwise.
 */
import { words } from './agreement.js';
import { factsIn, sameDate } from './facts.js';
import { languageOf } from './language.js';
import { sameQuantity } from './quantities.js';

/**
 * @typedef {import('./shapes.js').Claim} Claim
 * @typedef {import('./facts.js').Facts} Facts
 *
 * @typedef {{ at: number, text: string, isFigure: boolean, owner: number }} Mark something in a sentence that only one
 *   of its claims has; `owner`: which one
 */

const WORD = /\p{L}[\p{L}\p{M}\p{N}]*/gu;

/**
 * @param {string} text a finished sentence
 * @param {Claim[]} claims that it rests on
 * @returns {Array<{ thing: string, figure: string }>} what stands together there and in no claim; empty when it is
 *   right, or when code cannot tell
 */
export function exchangedIn(text, claims) {
  const lang = languageOf(text);
  if (claims.length < 2 || claims.some((claim) => (languageOf(claim.text) ?? claim.lang ?? lang) !== lang)) return [];
  const pairs = inTurn(marksIn(factsIn(text, { lang }), claims.map((claim) => ({
    facts: factsIn(claim.text, { lang }), words: new Set(words(`${claim.thing ?? ''}\n${claim.text}`)),
  }))));
  // With the same owners on both sides nothing is missing, it only stands in the wrong place.
  const owners = (/** @type {0 | 1} */ side) => pairs.map((pair) => pair[side].owner).toSorted().join();
  if (pairs.length < 2 || owners(0) !== owners(1)) return [];
  return pairs.filter(([thing, figure]) => thing.owner !== figure.owner)
    .map(([thing, figure]) => ({ thing: thing.text, figure: figure.text }));
}

/**
 * @param {Facts} said
 * @param {Array<{ facts: Facts, words: Set<string> }>} sources one for each claim
 * @returns {Mark[]} in the order of the sentence
 */
function marksIn(said, sources) {
  /** @type {(at: number, text: string, isFigure: boolean, has: (source: typeof sources[0]) => boolean) => Mark[]} */
  const markOf = (at, text, isFigure, has) => {
    const owners = sources.flatMap((source, i) => (has(source) ? [i] : []));
    return owners.length === 1 ? [{ at, text, isFigure, owner: owners[0] }] : [];
  };
  const dates = said.dates.filter(({ month }) => month > 0);
  const isInDate = (/** @type {number} */ at) => dates.some((date) => at >= date.at && at < date.end);
  // The 7 of "Karo 7" is a part of the name.
  const quantities = said.quantities.filter(({ at, named }) => !named && !isInDate(at));
  const isInFigure = (/** @type {number} */ at) =>
    isInDate(at) || said.quantities.some((quantity) => at >= quantity.at && at < quantity.end);
  return [
    ...dates.flatMap((date) => markOf(date.at, date.text, true, ({ facts }) =>
      facts.dates.some((other) => sameDate(date, other)))),
    ...quantities.flatMap((quantity) => markOf(quantity.at, quantity.text, true, ({ facts }) =>
      facts.quantities.some((other) => sameQuantity(quantity, other)))),
    ...[...said.text.matchAll(WORD)].filter(({ index }) => !isInFigure(index)).flatMap(({ index, 0: word }) =>
      markOf(index, word, false, (source) => words(word).some((one) => source.words.has(one)))),
  ].toSorted((a, b) => a.at - b.at);
}

/**
 * @param {Mark[]} marks
 * @returns {Array<[thing: Mark, figure: Mark]>} what stands together, when things and figures take turns through the
 *   whole sentence, or first all things and then all figures stand there; otherwise empty
 */
function inTurn(marks) {
  // Several words of one claim in a row are one thing: "the Quick programme".
  const row = marks.filter((mark, i) =>
    i === 0 || mark.isFigure !== marks[i - 1].isFigure || mark.owner !== marks[i - 1].owner);
  const things = row.filter(({ isFigure }) => !isFigure);
  const figures = row.filter(({ isFigure }) => isFigure);
  if (things.length !== figures.length) return [];
  const takesTurns = row.every(({ isFigure }, i) => i === 0 || isFigure !== row[i - 1].isFigure);
  const isTwoRows = row.slice(0, things.length).every(({ isFigure }) => !isFigure);
  return takesTurns || isTwoRows ? things.map((thing, i) => [thing, figures[i]]) : [];
}
