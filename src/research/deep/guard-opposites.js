// @ts-check
/**
 * Two things that a text tells apart by opposite words: "the older mill" and "the newer one", "men" and "women".
 *
 * What is said of one of them must not be claimed of the other. Such a pair is the plainest sign of what a clause is
 * about, so it is asked before the weaker ones, and it can also clear a claim: "the newer mill employs 140 people" is
 * right for "the newer one has a staff of 140", though the word "people" stands beside the other number.
 */
import { sentencesIn } from './guard-clauses.js';
import { amountsOf, canBe, sideOf } from './guard-sides.js';
import { anyOf, contentOf, first, hasWord } from './guard-words.js';

/** @typedef {import('./guard-sides.js').Side} Side */

const NUMBERED = ['first|erste\\w?', 'second|zweite\\w?', 'third|dritte\\w?', 'fourth|vierte\\w?'];
/** In each line one of the words excludes the others. */
const OPPOSITES = [
  ['old(?:er)?|ältere\\w?|alte\\w?', 'new(?:er)?|younger|neuere\\w?|neue\\w?|jüngere\\w?'],
  ['large[r]?|big(?:ger)?|größere\\w?|große\\w?', 'small(?:er)?|kleinere\\w?|kleine\\w?'], NUMBERED,
  ['former|erstere\\w?', 'latter|letztere\\w?'], ['upper|obere\\w?', 'lower|untere\\w?'],
  ['north(?:ern)?|nördliche\\w?|norden', 'south(?:ern)?|südliche\\w?|süden'],
  ['east(?:ern)?|östliche\\w?|osten', 'west(?:ern)?|westliche\\w?|westen'], ['left|linke\\w?', 'right|rechte\\w?'],
  ['inner|innere\\w?', 'outer|äußere\\w?'],
  ['men|males?|männer\\w?|männliche\\w?', 'women|females?|frauen|weibliche\\w?'],
  ['boys|jungen', 'girls|mädchen'], ['children|kinder\\w?', 'adults|erwachsene\\w?'],
  ['urban|towns?|cities|städte\\w?', 'rural|villages?|dörfer\\w?'], ['summers?|sommer\\w?', 'winters?|wintern?'],
  ['imports?|importe\\w?|einfuhr\\w*', 'exports?|exporte\\w?|ausfuhr\\w*'],
  ['public|öffentliche\\w?', 'private|private\\w?'], ['maximum|höchste\\w?', 'minimum|niedrigste\\w?'],
].map((words) => words.map(anyOf));

/** Whether two words stand on different sides of one line. @param {string} one @param {string} other */
export const areOpposite = (one, other) => OPPOSITES.some((words) => {
  const [side, otherSide] = [one, other].map((word) => words.findIndex((known) => word !== ''
    && first(known, word) === word));
  return side > -1 && otherSide > -1 && side !== otherSide;
});

/** Here the text may go over to the other thing. */
const NEXT_PIECE = /[,;]\s+|\s(?=(?:and|while|whereas|but|und|während|aber)\s)/iu;
/** A sentence that goes on about the thing before. */
const GOES_ON = /^(?:it|they|he|she|its|their|his|her|er|sie|es|dort|there|and|und)(?!\p{L})/iu;

/**
 * @param {Side} claim or a part of it
 * @param {Side} quote
 * @returns {{ wrong: string, isRight: boolean }} `wrong`: what the claim says and the quote says of the other thing;
 *   `isRight`: the number of the claim stands with the thing that the claim names
 */
export function oppositeOf(claim, quote) {
  const unknown = { wrong: '', isRight: false };
  if (quote.text.includes('|')) return unknown;
  for (const words of OPPOSITES) {
    const named = words.flatMap((word, i) => (first(word, claim.text) ? [i] : []));
    if (named.length !== 1) continue;
    const runs = runsOf(quote.text, words);
    const [own, other] = [runs.filter(({ side }) => side === named[0]), runs.filter(({ side }) => side > -1
      && side !== named[0])];
    if (own.length === 0 || other.length === 0) continue;
    const numbers = amountsOf(claim.facts).filter((said) => runs.some((run) => hasNumber(run, said)));
    if (numbers.length > 0) {
      const lost = numbers.find((said) => !own.some((run) => hasNumber(run, said)) && other.some((run) =>
        hasNumber(run, said)) && !runs.some((run) => run.side === -1 && hasNumber(run, said)));
      if (lost) return { wrong: `${lost.text}: not ${first(words[named[0]], claim.text)}`, isRight: false };
      if (numbers.every((said) => own.some((run) => hasNumber(run, said)))) return { wrong: '', isRight: true };
      continue;
    }
    // "The older yard" and "the newer one": the noun is no difference between them.
    const side = [...contentOf(first(words[named[0]], claim.text)), ...own.flatMap(({ text }) =>
      nounsBehind(words[named[0]], text))];
    const told = [...claim.words].filter((word) => !hasWord(side, word));
    const isIn = (/** @type {Run[]} */ some, /** @type {string} */ word) =>
      some.some((run) => hasWord(run.words, word));
    const others = runs.filter((run) => !other.includes(run));
    const wrong = told.filter((word) => isIn(other, word) && !isIn(others, word));
    if (wrong.length > 0 && !told.some((word) => isIn(own, word) && !isIn(other, word))) {
      return { wrong: `${wrong[0]}: not ${first(words[named[0]], claim.text)}`, isRight: false };
    }
  }
  return unknown;
}

/** @param {RegExp} word @param {string} text @returns {string[]} the words that stand right behind the word */
const nounsBehind = (word, text) => [...text.matchAll(word)].flatMap(({ 0: { length }, index }) =>
  [...contentOf(/^\s+[\p{L}-]+/u.exec(text.slice(index + length))?.[0] ?? '')]);

/** @typedef {Side & { side: number }} Run -1: about neither of the two */

/** @param {Run} run @param {import('./facts.js').Quantity} said */
const hasNumber = ({ facts }, said) => amountsOf(facts).some((known) => canBe(said, known));

/**
 * The pieces of a text, each joined with the ones behind it that go on about the same thing.
 * @param {string} text
 * @param {RegExp[]} words the opposites
 * @returns {Run[]}
 */
function runsOf(text, words) {
  /** @type {{ text: string, side: number }[]} */
  const runs = [];
  for (const sentence of sentencesIn(text)) {
    for (const [i, piece] of sentence.split(NEXT_PIECE).entries()) {
      const named = words.flatMap((word, side) => (first(word, piece) ? [side] : []));
      const last = runs.at(-1);
      if (named.length === 0 && last && (i > 0 || GOES_ON.test(piece))) last.text += ` ${piece}`;
      else runs.push({ text: piece, side: named.length === 1 ? named[0] : -1 });
    }
  }
  return runs.map((run) => ({ ...sideOf(run.text, null), side: run.side }));
}
