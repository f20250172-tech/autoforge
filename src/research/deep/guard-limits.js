// @ts-check
/**
 * Limits and times that get lost on the way from a quote to a claim.
 *
 * "Until 2019 the Rialto belonged to the Marlow family" becomes "belongs", and "free for two hours, if you spend 20
 * pounds" becomes "free for two hours". No word is wrong there, something is missing. Whether it matters needs reading,
 * so all of this is a sign and nothing is hard.
 */
import { limitsIn } from './agreement.js';
import { IS, WAS, contentOf, first, fold, hasWord } from './guard-words.js';

/** @typedef {import('./guard.js').Pair} Pair */

/** What is so before a time, and what is so after it. */
const SIDES = [/^(?:until|till|before|bis|vor)$/i, /^(?:since|after|from|seit|nach|ab)$/i];
const SHORTEST = 4;

/**
 * The limits of the quoted clause of which the claim has no word.
 * @param {Pair} pair
 * @returns {string[]}
 */
export function lostLimits({ claim, near, context }) {
  const known = [...claim.words, ...context.words];
  const lost = limitsIn(near.text).filter(({ said, isStrict }) => {
    const wanted = [...contentOf(said)];
    const numbers = said.match(/\d[\d.,]*/g) ?? [];
    return isStrict && wanted.length + numbers.length > 0 && !wanted.some((word) => hasWord(known, word))
      && !numbers.some((number) => claim.text.includes(number));
  });
  return [...new Set(lost.map(({ said }) => said))];
}

/**
 * "Open until 6 pm" for "open from 6 pm".
 * @param {Pair} pair
 * @returns {string[]}
 */
export function turnedLimits({ claim, quote }) {
  const known = limitsIn(quote.text);
  return limitsIn(claim.text).filter(({ said, words: [time] }) => {
    const same = known.filter((limit) => time !== undefined && limit.words[0] === time);
    return sideOfTime(said) >= 0 && same.length > 0
      && same.every((limit) => sideOfTime(limit.said) >= 0 && sideOfTime(limit.said) !== sideOfTime(said));
  }).map(({ said }) => said);
}

/** @param {string} said */
const sideOfTime = (said) => SIDES.findIndex((side) => side.test(said.split(' ')[0]));

/**
 * Words with which the claim speaks of another time than the quote: "belongs" for "belonged", "opened" for "to open",
 * "is" for "was".
 * @param {Pair} pair
 * @returns {string[]} those of the quote
 */
export function otherTimes({ claim, near }) {
  const [said, known] = [claim.text, near.text].map((text) => [...fold(text).matchAll(/\p{L}+/gu)].map(String));
  const verbs = known.filter((word) => word.length >= SHORTEST && !said.includes(word) && said.some((other) =>
    !known.includes(other) && (isPastOf(word, other) || isPastOf(other, word))));
  const was = first(WAS, near.text);
  const isPast = was !== '' && first(IS, near.text) === ''
    && first(IS, claim.text) !== '' && first(WAS, claim.text) === '';
  return [...new Set([...verbs, ...(isPast ? [was] : [])])];
}

/** Verbs of English and German tell the time by their ending. @param {string} past @param {string} now */
function isPastOf(past, now) {
  const english = /^(.{3,}?)e?d$/.exec(past)?.[1];
  if (english && [english, `${english}e`, `${english}s`, `${english}es`].includes(now)) return true;
  const german = /^(.{3,}?)te[nst]?$/.exec(past)?.[1];
  return Boolean(german) && [`${german}t`, `${german}en`, `${german?.replace(/e$/, '')}en`].includes(now);
}
