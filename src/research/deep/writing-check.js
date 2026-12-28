// @ts-check
/**
 * Whether the sentences of a report say only what the claims say.
 *
 * The model that writes sees checked claims only, and still adds a figure, a date or a name that sounds right. These
 * can be compared. A sentence that is refused costs nothing: the model may try once more, and then the claims stand
 * there in their own words. So a wrong number is always refused, and a name only when there is no other reading.
 */
import { isQuoteFrom } from '../quotes.js';
import { factsIn, hasName, isNegative, monthOf, namesIn, sameDate, sameQuantity, wordsIn } from './facts.js';

/**
 * @typedef {import('./shapes.js').CheckedSentence} CheckedSentence
 * @typedef {import('./shapes.js').Claim} Claim
 * @typedef {import('./shapes.js').Page} Page
 * @typedef {import('./shapes.js').WrittenSentence} WrittenSentence
 */

/** The model writes the numbers of its claims into the text as well: "[C1]", "(C1, C2)", "[3]". */
const MARKS = /\s*(?:\[\s*C?\d+(?:\s*,\s*C?\d+)*\s*\]|\(\s*C\d+(?:\s*,\s*C\d+)*\s*\))/gi;
const QUOTED = /["“„«]([^"“”„«»]+)["”“»]/g;
/** Fewer words in quotation marks are often a term and no quote. */
const MIN_QUOTED_WORDS = 4;
/** German writes every noun with a capital, so that a capital says nothing about names. */
const GERMAN = /\b(?:der|die|das|und|ist|nicht|ein|eine|für|von|mit|im|den|dem)\b/giu;
const ENGLISH = /\b(?:the|of|and|is|not|a|an|for|to|with|in|it|was|by)\b/gi;

/**
 * @param {WrittenSentence[]} sentences as the model returned them
 * @param {Claim[]} claims
 * @param {{ question: string, pages: Page[] }} context numbers and names of the question may be used; the title and the
 *   address of a page may be named, but its date is not what it says
 * @returns {CheckedSentence[]} without the marks that the model wrote into the text
 */
export function checkSentences(sentences, claims, { question, pages }) {
  if (!Array.isArray(sentences)) return [];
  const claimOf = new Map(claims.map((claim) => [claim.id, claim]));
  const usedAsNames = new Set(claims.flatMap(({ text, quote }) => namesIn(`${text}\n${quote}`)).map(({ key }) => key));
  return sentences.map((sentence) => {
    const said = String(sentence?.text ?? '').replace(/\s+/g, ' ').trim();
    const text = said.replace(MARKS, '');
    const named = [sentence?.claims ?? [], said.match(MARKS) ?? []].flat()
      .flatMap((id) => String(id).match(/\d+/g) ?? []);
    const own = [...new Set(named)].flatMap((n) => claimOf.get(`C${n}`) ?? []);
    const problems = [];
    if (!/\p{L}/u.test(text)) problems.push('The sentence is empty.');
    else if (own.length === 0) problems.push('The sentence names no statement from the list.');
    else {
      const source = own.flatMap(({ text: claim, quote, value = '', unit = '', year = '' }) =>
        [claim, quote, `${value} ${unit}`, year]).join('\n');
      const list = own.map(({ id }) => id).join(', ');
      const from = pages.filter(({ id }) => own.some(({ page }) => page === id));
      const about = from.map(({ url, title }) => `${title}\n${url.replace(/[./-]+/g, ' ')}`).join('\n');
      problems.push(
        ...numberProblems(text, `${source}\n${question}`, own.length).map((what) => `The ${what} is not in ${list}.`),
        ...nameProblems(text, `${source}\n${question}\n${about}`, usedAsNames)
          .map((name) => `The name ${name} is not in ${list}.`),
        ...quoteProblems(text, own),
      );
      if (isFlipped(text, own)) problems.push(`Look at "not": the sentence and ${list} say the opposite.`);
    }
    return { ok: problems.length === 0, text, claims: own.map(({ id }) => id), problems };
  });
}

/**
 * @param {string} text
 * @param {string} source
 * @param {number} claims how many the sentence names
 * @returns {string[]}
 */
function numberProblems(text, source, claims) {
  const [said, known] = [factsIn(text), factsIn(source)];
  const quantities = said.quantities.filter((quantity) =>
    // "one of them", and "two studies" where two are named, count what is there.
    !(quantity.word && quantity.plain && quantity.value <= Math.max(1, claims))
    && !known.quantities.some((other) => sameQuantity(quantity, other)));
  // The year may stand in another place than the day. It is among the numbers, which are compared as well.
  const isKnown = (/** @type {import('./facts.js').FoundDate} */ date) =>
    known.dates.some((other) => sameDate(date, other.year === 0 ? { ...other, year: date.year } : other));
  // "04/05/2024" is found twice, once for each reading. One that is known is enough.
  const dates = said.dates.filter(({ at }) => !said.dates.some((date) => date.at === at && isKnown(date)));
  return [
    ...new Set(dates.map(({ text: date }) => `date ${date}`)),
    ...quantities.filter(({ at }) => !dates.some((date) => date.at === at))
      .map((quantity) => `number ${quantity.text}`),
  ];
}

/**
 * @param {string} text
 * @param {string} source
 * @param {Set<string>} usedAsNames keys of the names in all claims
 * @returns {string[]}
 */
function nameProblems(text, source, usedAsNames) {
  if ((text.match(GERMAN) ?? []).length > (text.match(ENGLISH) ?? []).length) return [];
  const words = wordsIn(source);
  const months = factsIn(source).dates.map(({ month }) => month);
  // The first word has a capital in any case. It is a name when the sources write it with a capital elsewhere.
  const [first] = namesIn(`a ${text}`);
  const isName = first && text.startsWith(first.word) && usedAsNames.has(first.key) && monthOf(first.word) === 0;
  return [...(isName ? [first] : []), ...namesIn(text)]
    .filter((name) => !hasName(name, words) && !months.includes(monthOf(name.word))).map(({ word }) => word);
}

/** @param {string} text @param {Claim[]} own @returns {string[]} */
function quoteProblems(text, own) {
  const stands = (/** @type {string} */ piece) =>
    piece.trim() === '' || own.some(({ quote }) => isQuoteFrom(piece, quote));
  return [...text.matchAll(QUOTED)].map(([, quoted]) => quoted)
    .filter((quoted) => quoted.trim().split(/\s+/).length >= MIN_QUOTED_WORDS)
    .filter((quoted) => !quoted.split(/\[?(?:\.\.\.|…)\]?/).every(stands))
    .map((quoted) => `The words in quotation marks are not those of the source: ${quoted}`);
}

/**
 * Whether a "not" was lost or added. Several claims that differ in this say nothing.
 * @param {string} text
 * @param {Claim[]} own
 */
function isFlipped(text, own) {
  const denies = own.map((claim) => isNegative(claim.text));
  return isNegative(text)
    ? !denies.includes(true) && !own.some(({ quote }) => isNegative(quote))
    : !denies.includes(false);
}

/**
 * The text as it can be used: where a sentence was refused, its claims stand in their own words.
 * @param {CheckedSentence[]} checked
 * @param {Claim[]} claims
 * @returns {WrittenSentence[]} no claim is repeated that a good sentence has already
 */
export function replaceRefused(checked, claims) {
  const claimOf = new Map(claims.map((claim) => [claim.id, claim]));
  const used = new Set(checked.filter(({ ok }) => ok).flatMap((sentence) => sentence.claims));
  return checked.flatMap(({ ok, text, claims: ids }) => {
    if (ok) return [{ text, claims: ids }];
    const missing = ids.filter((id) => !used.has(id));
    for (const id of missing) used.add(id);
    return missing.flatMap((id) => claimOf.get(id) ?? []).map(claimAsSentence);
  });
}

/** @param {Claim} claim @returns {WrittenSentence} a quote is shown as one */
export function claimAsSentence({ id, text, isQuote }) {
  return { text: isQuote ? `“${text}”` : /[.!?]["”’)]*$/.test(text) ? text : `${text}.`, claims: [id] };
}
