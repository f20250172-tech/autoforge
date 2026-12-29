// @ts-check
/**
 * Questions for a judgement: "Which is the better choice?", "Should I take X?".
 *
 * No source can answer that for the person who asks, because it does not know what matters to them. A report that gives
 * the facts and stays silent about the judgement looks as if it had answered. So it says plainly that it does not.
 */
import { anyOf, first } from './guard-words.js';

/** "The best-known" and "the best time over 100 metres" ask for facts. */
const CHOICE = anyOf(`better(?! known)|should (?:i|we|one|you|a|the)|worth (?:it|the|\\w+ing)|recommend\\w*|preferable
  (?:which|what)(?=[^?]{0,60} best(?!.(?:known|selling)|\\p{L}| (?:time|result|score)))
  besser\\w*|soll(?:te|ten|en)? (?:ich|man|wir)|empfehl\\w*|lohnt
  welche[rsn]?(?=[^?]{0,60} (?:am besten|beste[nrs]?)(?!\\p{L}| (?:zeit|ergebnis)))`);
/** By these a source judges itself. */
const JUDGES = anyOf(`better|best|recommend\\w*|prefer\\w*|should (?:use|choose|take|pick|buy)|suit(?:s|ed|able)|ideal
  (?:choose|pick|use|take) \\S+(?: \\S+)? (?:if|when|for)|besser\\w*|beste[nrsm]?|empfehl\\w*|empfiehlt|geeignet\\w*`);

/** @param {string} question @returns {boolean} whether it asks for a judgement, and not for facts alone */
export const asksForChoice = (question) => first(CHOICE, question) !== '';

/** @param {string} statement @returns {boolean} whether it says what is better or what to take */
export const judges = (statement) => first(JUDGES, statement) !== '';
