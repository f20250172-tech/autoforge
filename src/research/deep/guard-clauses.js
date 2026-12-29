// @ts-check
/**
 * A quote in clauses: which words of it speak about one thing. Most checks of the guard look only at the clause that a
 * claim is about, because the clause beside it may say "not", "may" or another number of another thing.
 */
import { sameDate } from './facts.js';
import { amountsOf, canBe, sideOf } from './guard-sides.js';
import { contentOf, fold, hasWord } from './guard-words.js';
import { sentenceEnds } from './sentence-ends.js';

/**
 * @typedef {import('./facts.js').Quantity} Quantity
 * @typedef {import('./guard-sides.js').Side} Side
 * @typedef {Side & { sentence: string }} Clause with the whole sentence it stands in
 */

/** Lines and the parts of a quote between the gaps. */
const NEXT_PART = /\n|\s?\[\.\.\.\]\s?/;
/** What something is compared with has numbers and years of its own, and shares the other words. */
const COMPARED = '(?:compared (?:with|to)|up from|down from|versus|verglichen mit|im Vergleich zu)';
/** Before these another statement begins. A comma alone parts too much. */
const NEXT_CLAUSE = new RegExp([
  String.raw`(?<=;)\s+`,
  String.raw`,\s+(?=(?:and|but|while|whereas|although|though|however|which|yet|für|und|aber|während|wobei|obwohl`
    + String.raw`|sondern|it|they|he|she|there)(?!\p{L}))`,
  String.raw`\s(?=(?:while|whereas|but|although|während|aber|jedoch)\s)|:\s+(?=however)`,
  String.raw`,?\s(?=${COMPARED}\s)`,
].join('|'), 'iu');
const STARTS_COMPARED = new RegExp(`^${COMPARED}\\s`, 'i');
/** Here a new thing may begin; it does when both sides have a number of the same kind. */
export const NEXT_THING = /\s(?:and|und)\s(?=(?:the|an?|its|this|these|der|die|das|eine?|it|they)\s|\p{Lu})/u;
/** "In adults it was 8% and in children 14%": the same thing in another group or place. */
const NEXT_GROUP = /(?:,|,?\s(?:and|und|but|aber))\s(?=(?:in|for|among|at|bei|für|im|am)\s)/u;
const GROUP_AT_START = /^(?:in|for|among|at|bei|für|im|am)\s(?:the\s|de[rmn]\s)?(\p{L}+)/iu;
/** "401 (44%) are of brick, 330 (36%) are of wood, and 181 stand empty": each entry begins with its number. */
const NEXT_ENTRY = /,\s+(?:(?:and|und|of which|of whom|davon|darunter)\s+)?(?=\d)/u;
/** Then the numbers of the list count what the number before counts. */
export const OF_WHICH = /(?<!\p{L})(?:of (?:which|whom|these|those|them)|davon|darunter)(?!\p{L})/iu;

/** @param {Quantity} quantity */
export const measureOf = ({ unit }) => unit?.measure;

/** @param {string} text @returns {string[]} */
export function sentencesIn(text) {
  const ends = [0, ...sentenceEnds(text), text.length];
  return ends.slice(1).map((end, i) => text.slice(ends[i], end).trim()).filter(Boolean);
}

/** A table row stays whole. @param {string} quote @param {string | null} lang @returns {Clause[]} */
export const clausesOf = (quote, lang) => quote.split(NEXT_PART)
  .flatMap((part) => (part.includes('|') ? [part] : sentencesIn(part)))
  .flatMap((sentence) => {
    const clauses = sentence.includes('|') ? [sideOf(sentence, lang)]
      : sentence.split(NEXT_CLAUSE).map((clause) => clause.trim()).filter(Boolean).flatMap((one) => partsOf(one, lang));
    return clauses.map((clause, i) => ({
      ...(i > 0 && STARTS_COMPARED.test(clause.text) ? withWords(clause, clauses[i - 1].words) : clause), sentence,
    }));
  });

/** @param {string} clause @param {string | null} lang @returns {Side[]} one for each thing with a number of its own */
function partsOf(clause, lang) {
  const entries = entriesOf(clause, lang);
  if (entries.length > 0) return entries;
  const things = partsWithNumbers(clause.split(NEXT_THING), lang);
  if (things.length > 1) return things;
  const [one, ...groups] = partsWithNumbers(clause.split(NEXT_GROUP), lang);
  if (groups.length === 0) return [sideOf(clause, lang)];
  const group = fold(GROUP_AT_START.exec(one.text)?.[1] ?? '');
  const shared = [...one.words].filter((word) => word !== group);
  return [one, ...groups.map((other) => withWords(other, shared))];
}

/** @param {Side} side @param {Iterable<string>} more @returns {Side} */
const withWords = (side, more) => ({ ...side, words: new Set([...side.words, ...more]) });

/**
 * @param {string} clause
 * @param {string | null} lang
 * @returns {Side[]} what stands before the list, and the entries with the words that hold for all; none without a list
 */
function entriesOf(clause, lang) {
  const [intro, ...entries] = clause.split(NEXT_ENTRY).map((part) => sideOf(part, lang));
  const isList = entries.length > 1
    && entries.every(({ facts, words }) => amountsOf(facts)[0]?.at === 0 && words.size > 0);
  if (!isList) return [];
  const [first] = amountsOf(intro.facts);
  const shared = OF_WHICH.test(clause) || !first ? intro.words : contentOf(intro.facts.rest.slice(0, first.at));
  return [intro, ...entries.map((entry) => withWords(entry, shared))];
}

/**
 * @param {string[]} parts
 * @param {string | null} lang
 * @returns {Side[]} one or none when they do not all have a number of the kind that the first has
 */
function partsWithNumbers(parts, lang) {
  const sides = parts.map((part) => sideOf(part, lang));
  const [kinds, ...others] = sides.map(({ facts }) => amountsOf(facts).map(measureOf).filter(Boolean));
  return others.every((other) => other.some((kind) => kinds.includes(kind))) ? sides : [];
}

/**
 * The clause the claim is about: it shares the most words, and a shared number or date weighs more than a word.
 * @param {Clause[]} clauses
 * @param {Side} claim
 * @returns {Clause | null}
 */
export function nearestClause(clauses, claim) {
  let [nearest, most] = [/** @type {Clause | null} */ (null), 0];
  for (const clause of clauses) {
    const score = [...claim.words].filter((word) => hasWord(clause.words, word)).length
      + 3 * amountsOf(claim.facts).filter((said) => clause.facts.quantities.some((known) => canBe(said, known))).length
      + 3 * claim.facts.dates.filter((said) => clause.facts.dates.some((known) => sameDate(said, known))).length;
    if (score > most) [nearest, most] = [clause, score];
  }
  return nearest;
}
