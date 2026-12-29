// @ts-check
/**
 * Where the sentences of a quotation stand on their page, and what stands between them.
 *
 * "The Northbath has a sauna. [...] A day ticket costs 9 euros." reads like two statements about one pool. Between the
 * two there may be a heading, or a sentence about the pool next door. So a heading that was passed over becomes a part
 * of the quotation, and the sentence before each later piece is shown to the call that checks the claim.
 */
import { namesIn } from './facts.js';

/** @typedef {import('./sentences.js').Unit} Unit */

/** So many sentences before a piece can still tell what "it" is. */
const NEARBY = 3;
const MOST_SHOWN = 3;
const MAX_SHOWN = 150;

/**
 * The numbers of a quotation, with the heading of every section that it goes on to. The first section needs none: its
 * heading stands above the quotation anyway.
 * @param {Unit[]} units of the page
 * @param {number[]} numbers of the sentences
 * @returns {number[]} in the order of the page
 */
export function withHeadings(units, numbers) {
  const wanted = [...new Set(numbers)].filter((n) => units[n - 1]).sort((a, b) => a - b);
  const [first] = wanted;
  const passed = wanted.flatMap((n) => {
    const { kind, under } = units[n - 1];
    return kind !== 'heading' && under && under > first ? [under] : [];
  });
  return [...new Set([...wanted, ...passed])].sort((a, b) => a - b);
}

/** The program that writes the entries of registers begins like this. */
const DESCRIBES = /^The description of \S/;

/**
 * For a statement that puts the entry of a register on a list: with the sentence that tells what the thing is. "The
 * newest version of dock is 1.2" shows nobody that dock is a queue for jobs.
 * @param {Unit[]} units of the entry
 * @param {number[]} numbers
 * @returns {number[]}
 */
export function withDescription(units, numbers) {
  const found = units.find(({ text }) => DESCRIBES.test(text));
  return !found || numbers.includes(found.n) ? numbers : [found.n, ...numbers];
}

/**
 * The pieces of a quotation: sentences that follow each other.
 * @param {number[]} numbers sorted
 * @returns {number[][]}
 */
export function piecesOf(numbers) {
  /** @type {number[][]} */
  const pieces = [];
  for (const n of numbers) {
    if (pieces.at(-1)?.at(-1) === n - 1) pieces.at(-1)?.push(n);
    else pieces.push([n]);
  }
  return pieces;
}

/**
 * What a sentence can mean by "it": the sentences before it in the same section, the nearest one first.
 * @param {Unit[]} units
 * @param {number} n
 * @param {number} [most]
 * @returns {Unit[]}
 */
export function beforeIn(units, n, most = NEARBY) {
  const { under, head } = units[n - 1] ?? {};
  const from = head ?? n;
  return units.slice(Math.max(0, from - 1 - most), from - 1)
    .filter((unit) => unit.under === under && unit.kind !== 'heading' && unit.kind !== 'code').reverse();
}

/**
 * What was left out before each later piece, as far as "it" can reach back: "Plan B opened in 1990. It has two halls."
 * The rows of a table explain themselves by its head.
 * @param {Unit[]} units
 * @param {number[]} numbers sorted
 * @returns {string[]}
 */
export function leftOutIn(units, numbers) {
  return piecesOf(numbers).slice(1).flatMap(([start]) => {
    if (['row', 'heading'].includes(units[start - 1].kind)) return [];
    const before = beforeIn(units, start);
    const own = before.findIndex(({ n }) => numbers.includes(n));
    const gap = (own < 0 ? before : before.slice(0, own)).map(({ text }) => cut(text)).reverse();
    return gap.length > 0 ? [gap.join(' ')] : [];
  }).slice(0, MOST_SHOWN);
}

/** @param {string} text */
const cut = (text) => (text.length > MAX_SHOWN ? `${text.slice(0, MAX_SHOWN)} …` : text);

/**
 * The name of something else that stands nearer to a sentence than the thing it is taken to be about: "The Harbour
 * Pool lies next door. A day ticket costs 9 euros." Whether the sentence is about it needs reading.
 * @param {Unit[]} units
 * @param {number[]} numbers sorted
 * @param {{ isWanted: (text: string) => boolean, known: string, lang: string | null }} about `isWanted`: whether a text
 *   names what the claim is about; `known`: question and title, whose names are no other things
 * @returns {string} '' when there is none
 */
export function nearerName(units, numbers, { isWanted, known, lang }) {
  // Every noun of a German sentence looks like a name.
  if (lang?.startsWith('de')) return '';
  for (const piece of piecesOf(numbers)) {
    const own = piece.map((n) => units[n - 1]);
    if (own.some(({ kind, text }) => kind === 'row' || isWanted(text))) continue;
    // The heading over a sentence became a part of the quotation, and says for whom the sentence is.
    const above = own.find(({ kind, text }) => kind === 'heading' && otherName(text, known) !== '');
    if (above) return otherName(above.text, known);
    if (own.some(({ text }) => otherName(text, known) !== '')) continue;
    for (const { text } of beforeIn(units, piece[0])) {
      if (isWanted(text)) break;
      const other = otherName(text, known);
      if (other !== '') return other;
    }
  }
  return '';
}

/** A name with all its words, as long as one of them is new. @param {string} text @param {string} known */
function otherName(text, known) {
  const told = known.toLowerCase();
  const found = namesIn(text).map(({ word }) => word).find((word) => !told.includes(word.toLowerCase()));
  return found ? wholeName(found, text) : '';
}

/**
 * "Harbour Pool" for "Harbour": a name with all the words that belong to it.
 * @param {string} word
 * @param {string} text
 */
export function wholeName(word, text) {
  const capital = String.raw`\p{Lu}[\p{L}\p{N}'’.-]*`;
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const whole = new RegExp(`(?:${capital} )*${escaped}(?: ${capital})*`, 'u').exec(text)?.[0] ?? word;
  return whole.replace(/^(?:The|An?|In|At|On|For) /, '').replace(/[.]$/, '');
}

/** So the tools for npm, PyPI and GitHub say under which words somebody wants a package to be found. */
const FOUND_UNDER = /^The makers of .{1,200} gave it the (?:keywords|topics) /;
const ASKS_FOR_WORDS = /keyword|topic|(?<!\p{L})tags?(?!\p{L})|schlagw|schlüsselw|stichw/iu;

/**
 * The sentences that can answer a point. "redis" among the keywords stands on packages that need Redis and on those
 * that only can work with it: such a list may put a thing on the list of a report, and shows nothing else about it.
 * @param {Unit[]} units
 * @param {number[]} numbers
 * @param {import('./shapes.js').Slot} slot
 */
export const thatAnswer = (units, numbers, { kind, ask }) => (kind === 'list' || ASKS_FOR_WORDS.test(ask) ? numbers
  : numbers.filter((n) => !FOUND_UNDER.test(units[n - 1]?.text ?? '')));
