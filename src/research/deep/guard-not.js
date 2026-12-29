// @ts-check
/** A "not" that was lost on the way from a quote to its claim, or added. */
import { notLeftOut } from './guard-copy.js';
import { piecesOf } from './guard-sides.js';
import { ALL, DENIES, EXCEPT, NOT, contentOf, first, hasWord, ruledOut, withoutFalseNot } from './guard-words.js';

/**
 * @typedef {import('./guard.js').Problem} Problem
 * @typedef {import('./guard-sides.js').Side} Side
 */

const WITHOUT = /(?<!\p{L})(?:without|ohne)(?!\p{L})/giu;

/** @param {RegExp} words @param {string} text */
const countOf = (words, text) => text.match(words)?.length ?? 0;

/** @param {Side} claim @param {Iterable<string>} words @returns {number} how many words of the claim are among them */
const sharedWith = (claim, words) => [...claim.words].filter((word) => hasWord(words, word)).length;

/**
 * @param {{ claim: Side, quote: Side, near: Side }} pair near: the clause of the quote that the claim is about
 * @param {boolean} isTranslated the claim is in another language than the quote
 * @returns {Problem[]}
 */
export function notProblems({ claim, quote, near }, isTranslated) {
  // "All but Halm have lifts" does say that Halm has no lift.
  const isExcept = first(EXCEPT, quote.text) !== '';
  const copied = isTranslated ? ''
    : notLeftOut(quote.text, claim.text) || (isExcept ? '' : notLeftOut(claim.text, quote.text));
  if (copied) return [{ kind: 'not', words: copied, hard: true }];
  const own = first(NOT, withoutFalseNot(claim.text));
  if (own) {
    if (isExcept || first(NOT, quote.text)) return isTranslated ? [] : notTwice(claim, near);
    // A zero in a table is a "no", and what "was suspended" "did not run". "Ohne Strom" can be "plugs-out".
    const isDenied = countOf(DENIES, near.text) > countOf(DENIES, claim.text)
      || (isTranslated && !first(NOT, withoutFalseNot(claim.text).replace(WITHOUT, ' ')));
    return [{ kind: 'not', words: own, hard: !isDenied && !quote.facts.quantities.some(({ value }) => value === 0) }];
  }
  const notThis = ruledOut(withoutFalseNot(quote.text));
  const [out, rest] = [contentOf(notThis), contentOf(quote.text.replace(notThis, ' '))];
  if (!isTranslated && [...claim.words].some((word) => hasWord(out, word) && !hasWord(rest, word))) {
    return [{ kind: 'not', words: `not ${notThis}`, hard: true }];
  }
  const lost = isTranslated ? lostSomewhere(quote) : lostIn(near, claim);
  const exception = first(EXCEPT, near.text);
  if (!exception || first(EXCEPT, claim.text)) return lost;
  return [...lost, { kind: 'scope', words: exception, hard: !isTranslated && first(ALL, claim.text) !== '' }];
}

/** @param {Side} quote @returns {Problem[]} */
function lostSomewhere({ text }) {
  const lost = first(NOT, withoutFalseNot(text));
  return lost ? [{ kind: 'not', words: lost, hard: false }] : [];
}

/** @param {Side & { sentence?: string }} near @param {Side} claim @returns {Problem[]} */
function lostIn(near, claim) {
  const text = withoutFalseNot(near.text);
  const withNot = (/** @type {string[]} */ pieces) => pieces.filter((piece) => first(NOT, piece)
    && sharedWith(claim, contentOf(piece)) * 2 >= claim.words.size);
  // "It is made of brick and has no roof" says no only to the roof.
  const [own] = withNot(piecesOf(text));
  const [piece] = own ? [own] : withNot(text.split(/,\s/));
  if (!piece) return deniedOutside(near, claim);
  const isLost = own !== undefined && countOf(DENIES, claim.text) <= countOf(DENIES, own);
  return [{ kind: 'not', words: first(NOT, piece), hard: isLost }];
}

/** "That the tower is in danger, is not proven", "it is not known whether the tower is safe". */
const SAID_OF = /^(.*?)(?<!\p{L})(?:that|whether|if|dass|daß|ob)(?!\p{L})\s(.*?)(?:,\s(.*))?$/isu;

/**
 * A "not" about the statement and not in it. "It is not the first time that the tower was closed" denies nothing, so
 * this needs reading.
 * @param {Side & { sentence?: string }} near @param {Side} claim @returns {Problem[]}
 */
function deniedOutside({ text, sentence = text }, claim) {
  const [, before = '', said = '', after = ''] = SAID_OF.exec(withoutFalseNot(sentence)) ?? [];
  const denial = first(NOT, before) || first(NOT, after);
  const isOfIt = denial !== '' && sharedWith(claim, contentOf(said)) * 2 >= claim.words.size;
  return isOfIt ? [{ kind: 'not', words: denial, hard: false }] : [];
}

/** Words that deny in the same way. "Failed to" and "lacks" are left out: they are often said in other words. */
const WAYS_TO_DENY = [
  /^(?:not|cannot|nicht|.*n't)$/, /^(?:no|none|kein.*)$/, /^(?:without|ohne)$/, /^(?:never|nie|niemals)$/,
];

/**
 * "They could not leave without a fee" for "they could leave without a fee": both say "without", and only one "not".
 * @param {Side} claim @param {Side} near @returns {Problem[]}
 */
function notTwice(claim, near) {
  const waysIn = (/** @type {string} */ text) => new Set((withoutFalseNot(text).toLowerCase().match(NOT) ?? [])
    .flatMap((word) => WAYS_TO_DENY.find((way) => way.test(word)) ?? []));
  const [said, known] = [waysIn(claim.text), waysIn(near.text)];
  const [more, less] = [[...said].filter((way) => !known.has(way)), [...known].filter((way) => !said.has(way))];
  if (said.size === 0 || known.size === 0 || more.length + less.length !== 1) return [];
  return [{
    kind: 'not', words: first(NOT, more.length > 0 ? claim.text : near.text),
    hard: sharedWith(claim, near.words) * 3 >= claim.words.size * 2,
  }];
}
