// @ts-check
/** A cause that the quote does not give: it only links two things, or it says itself that no cause is shown. */
import { CAUSE, CHANGE, LINK, first, has, withoutFalseNot } from './guard-words.js';

/**
 * @typedef {import('./guard.js').Problem} Problem
 * @typedef {import('./guard-sides.js').Side} Side
 */

const NO = '(?:not|no|never|neither|nor|cannot|\\p{L}+n[\'’]t|nicht|kein\\p{L}*|weder)';
const SHOWN = '(?:caus\\w+|pro(?:of|ve[sdn]?)|verursach\\w*|ursach\\w*|ursächlich\\w*|kausal\\w*|beweis\\w*)';
const BETWEEN = '(?:\\s+(?!(?:only|sole|single|main|einzige\\w*)(?!\\p{L}))[^\\s,;:.]+){0,5}?';
const FOUND = '(?:found|shown|proven|established|demonstrated|identified|known|clear|nachgewiesen|gezeigt|gefunden'
  + '|bewiesen|belegt|bekannt|klar)';
/** "No causal conclusion can be drawn", "it is not proven that", "a cause was not found". */
const DENIED = new RegExp(`(?<!\\p{L})(?:${NO}${BETWEEN}\\s+${SHOWN}`
  + `|${SHOWN}${BETWEEN}\\s+${NO}\\s+(?:(?:be|been|yet|sicher|eindeutig)\\s+)*${FOUND})(?!\\p{L})`, 'iu');

/**
 * @param {{ claim: Side, quote: Side, near: Side }} pair `near`: the clause of the quote that the claim is about
 * @returns {Problem[]}
 */
export function causeProblems({ claim, quote, near }) {
  const isLink = first(LINK, near.text) !== '';
  const isDenied = DENIED.test(withoutFalseNot(quote.text));
  const cause = first(CAUSE, claim.text)
    || ((isLink || isDenied) && !first(CHANGE, near.text) ? first(CHANGE, claim.text) : '');
  if (cause === '' || DENIED.test(claim.text)) return [];
  // The words "because of the design, no cause can be named" have two words for a cause and give none.
  const said = isDenied ? near.text.split(/[,;:.]\s/).filter((piece) => !DENIED.test(piece)).join(', ') : quote.text;
  if (first(CAUSE, said) || has(said, cause)) return [];
  return [{ kind: 'cause', words: cause, hard: isLink || isDenied }];
}
