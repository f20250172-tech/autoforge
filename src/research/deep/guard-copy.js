// @ts-check
/**
 * A claim that repeats the words of its quote and changes one thing between them: "the vote has been lost" from "the
 * vote has not been lost", "the mill of 1550 has two wheels" from "the mill of 1559 has two wheels". Where three words
 * around it are the same, code is certain, whatever the rest of the quote says.
 */
import { namesIn } from './facts.js';
import { sentencesIn } from './guard-clauses.js';
import { areOpposite } from './guard-opposites.js';
import { NOT, contentOf, first, fold, withoutFalseNot } from './guard-words.js';

/** Between two sentences, so that no word of the next one is a neighbour. */
const GAP = ['', '', ''];

/** @param {string} text @returns {string[]} its words and numbers in their order */
const tokensOf = (text) => sentencesIn(withoutFalseNot(text)).flatMap((sentence) =>
  [...fold(sentence).match(/\d+(?:[.,]\d+)*|\p{L}[\p{L}\p{N}'’-]*/gu) ?? [], ...GAP]);

const isNumber = (/** @type {string} */ token) => /^\d/.test(token);
/** "1,900" and "1.900" are written for the same. @param {string} token */
const digitsOf = (token) => token.replace(/[.,]/g, '');
const hasMeaning = (/** @type {string} */ token) => isNumber(token) || contentOf(token).size > 0;

/**
 * Whether the same words stand on both sides of two places: at least three with one that carries a meaning, or five.
 * Where the first text begins or ends at the place, three words on the other side have to be the same, two of them with
 * a meaning.
 * @param {string[]} one @param {number} left the last word before the place in the first text
 * @param {number} right the first word behind it
 * @param {string[]} other @param {number} otherLeft @param {number} otherRight
 */
function isSamePlace(one, left, right, other, otherLeft, otherRight) {
  const isEdge = !one[left] || !one[right];
  if ((!one[left] && !one[right]) || (one[left] && one[left] !== other[otherLeft])
    || (one[right] && one[right] !== other[otherRight])) return false;
  /** @type {string[]} */
  const both = [];
  for (const [at, otherAt, step] of [[left, otherLeft, -1], [right, otherRight, 1]]) {
    for (let far = 0; far < (isEdge ? 6 : 3) && one[at + far * step] && other[otherAt + far * step]; far++) {
      const word = one[at + far * step];
      if (word === other[otherAt + far * step]) both.push(word);
      else if (isEdge) break;
      else return false;
    }
  }
  const told = both.filter((word) => contentOf(word).size > 0).length;
  return both.length > 4 || (both.length > 2 && told > (isEdge ? 1 : 0));
}

/**
 * @param {string} text
 * @param {string} other
 * @returns {string} a "not" of the first text that the second leaves out between the same words, or ''
 */
export function notLeftOut(text, other) {
  const [line, there] = [tokensOf(text), tokensOf(other)];
  const isNot = (word = '') => word !== '' && first(NOT, word) === word;
  return line.find((word, i) => {
    if (!isNot(word)) return false;
    const isKept = there.some((known, at) => isNot(known) && isSamePlace(line, i - 1, i + 1, there, at - 1, at + 1));
    return !isKept && there.some((known, at) => !isNot(known) && !isNot(there[at + 1])
      && isSamePlace(line, i - 1, i + 1, there, at, at + 1));
  }) ?? '';
}

/** Words that turn a statement round when one takes the place of the other. */
const TURNS = [
  ['more', 'less fewer'], ['higher', 'lower'], ['highest most', 'lowest least'], ['before', 'after'],
  ['first', 'last'], ['increased rose grew gained', 'decreased fell shrank declined lost dropped'],
  ['increase rise growth', 'decrease decline drop loss'], ['above over', 'below under'], ['early', 'late'],
  ['larger bigger longer', 'smaller shorter'], ['largest biggest longest', 'smallest shortest'], ['always', 'never'],
  ['faster', 'slower'], ['fastest', 'slowest'], ['best better', 'worst worse'], ['all', 'some many'],
  ['mehr', 'weniger'], ['hoher großer', 'niedriger kleiner geringer'], ['vor', 'nach'],
  ['erste ersten', 'letzte letzten'],
  ['stieg stiegen', 'sank sanken fiel fielen'], ['uber', 'unter'], ['schneller', 'langsamer'], ['immer', 'nie'],
  ['alle', 'einige viele'], ['hochste hochsten großte großten', 'niedrigste niedrigsten kleinste kleinsten'],
].map((sides) => sides.map((words) => words.split(' ')));

/** @param {string} said @param {string} known */
const isOpposite = (said, known) => areOpposite(said, known) || TURNS.some(([one, other]) =>
  (one.includes(said) && other.includes(known)) || (other.includes(said) && one.includes(known)));

/**
 * @param {string} claim
 * @param {string} quote
 * @param {boolean} hasNames whether a capital inside a sentence makes a name, which is not so in German
 * @returns {string} the number, name or opposite word that the quote has in the place of one of the claim, or ''
 */
export function otherInPlace(claim, quote, hasNames) {
  const [line, known] = [tokensOf(claim), tokensOf(quote)];
  const namesOf = (/** @type {string} */ text) => new Set(hasNames ? namesIn(text).map(({ word }) => fold(word)) : []);
  const [said, there] = [namesOf(claim), namesOf(quote)];
  const isSame = (/** @type {string} */ one, /** @type {string} */ other) =>
    one === other || (isNumber(one) && isNumber(other) && digitsOf(one) === digitsOf(other));
  // "401 (44%) are of brick": the claim may leave the brackets out.
  const texts = [known, tokensOf(quote.replace(/\s?\([^()]*\)/g, ''))];
  const isRival = (/** @type {string} */ one, /** @type {string} */ other) => (isNumber(one) && isNumber(other))
    || (said.has(one) && there.has(one) && there.has(other)) || isOpposite(one, other);
  for (const [i, word] of line.entries()) {
    if (word === '') continue;
    const placesIn = (/** @type {string[]} */ text) => [...text.keys()]
      .filter((at) => isSamePlace(line, i - 1, i + 1, text, at - 1, at + 1));
    const rival = placesIn(known).find((at) => isRival(word, known[at]) && !isSame(word, known[at]));
    if (rival === undefined || texts.some((text) => placesIn(text).some((at) => isSame(text[at], word)))) continue;
    // "The yard had 12 workers in 1990 and 45 in 2010": for the 45 the claim must repeat the words before the 12.
    const own = [...known.keys()].filter((at) => isSame(known[at], word));
    const isBeside = (/** @type {number} */ at) => line.some((other, place) => place !== i && place !== at
      && isRival(word, other) && Math.abs(place - at) < Math.abs(i - at));
    const isOwn = own.length > 0 && line.some((token, at) => hasMeaning(token) && !isSame(token, word) && !isBeside(at)
      && isNearer(token, own, [rival], known));
    if (!isOwn) return `${known[rival]}, not ${word}`;
  }
  return '';
}

/**
 * Whether a word stands in the quote, and always nearer to the first places than to the others.
 * @param {string} word @param {number[]} some @param {number[]} others @param {string[]} known
 */
function isNearer(word, some, others, known) {
  // In another sentence it is far away.
  const far = (/** @type {number[]} */ places, /** @type {number} */ from) => Math.min(...places.map((at) =>
    (known.slice(Math.min(at, from), Math.max(at, from)).includes('') ? Infinity : Math.abs(at - from))));
  const found = [...known.keys()].filter((at) => known[at] === word);
  return found.length > 0 && found.every((at) => far(some, at) < far(others, at));
}
