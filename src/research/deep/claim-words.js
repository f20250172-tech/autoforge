// @ts-check
/**
 * A claim as a sentence of the report, where no sentence of the model stands.
 *
 * Claims are in the language of their page. In a report in another language such a sentence looks like a mistake, so it
 * is introduced as what it is: the words of that site, in that language. It is not translated, because nobody would
 * check the translation.
 */
import { factsIn, hasName, isNegative, namesIn, sameDate, wordsIn } from './facts.js';
import { phrasesOf } from './phrases.js';
import { sameQuantity } from './quantities.js';
import { shownQuote } from './rows.js';
import { languageOf } from './language.js';
import { hostOf } from './safe-text.js';

/**
 * @typedef {import('./shapes.js').Claim} Claim
 * @typedef {import('./shapes.js').WrittenSentence} WrittenSentence
 *
 * @typedef {object} Reader who the report is for
 * @property {string | null} lang of the report; null when it is not known, and then no language is a foreign one
 * @property {(claim: Claim) => string} siteOf the name of the site that a claim is from
 *
 * @typedef {'' | 'Against' | 'Withdrawn'} Start against the statements before it; from a paper that was withdrawn
 */

/** @type {Reader} */
const ANYBODY = { lang: null, siteOf: () => '' };

/** @param {string} question @param {import('./shapes.js').Page[]} pages @returns {Reader} */
export const readerOf = (question, pages) => ({
  lang: languageOf(question),
  siteOf: ({ page }) => hostOf(pages.find(({ id }) => id === page)?.url ?? page),
});

/** @param {Claim} claim @param {string | null} lang of the report */
export const isForeign = (claim, lang) =>
  lang !== null && Boolean(claim.lang) && claim.lang !== lang && languageOf(claim.text) !== lang;

/**
 * @param {Claim} claim
 * @param {Reader} [reader]
 * @param {Start} [start]
 * @returns {WrittenSentence} the words of a page are shown as a quotation
 */
export function claimAsSentence(claim, { lang, siteOf } = ANYBODY, start = '') {
  const { id, text, isQuote } = claim;
  const words = isQuote ? `“${shownQuote(claim)}”` : /[.!?]["”’)]*$/.test(text) ? text : `${text}.`;
  const { says, languages } = phrasesOf(lang);
  const before = isForeign(claim, lang)
    ? says[`foreign${start}`](siteOf(claim), languages[String(claim.lang)] ?? String(claim.lang), isQuote)
    : start === '' ? '' : start === 'Against' ? says.against : says.withdrawn;
  return { text: before + words, claims: [id] };
}

/**
 * Whether a sentence about the same point has all numbers, dates and names of a claim. Without a number or a date code
 * cannot tell, and then the claim stays.
 * @param {Claim} claim
 * @param {string} sentence
 * @param {string | null} lang of the sentence
 */
export function isSaidIn(claim, sentence, lang) {
  const wanted = factsIn(claim.text, { lang: claim.lang });
  const said = factsIn(sentence, { lang });
  const words = wordsIn(sentence);
  return wanted.quantities.length + wanted.dates.length > 0
    && wanted.quantities.every((one) => said.quantities.some((other) => sameQuantity(one, other)))
    && wanted.dates.every((one) => said.dates.some((other) => sameDate(one, other)))
    && namesIn(claim.text).every((name) => hasName(name, words))
    && isNegative(claim.text) === isNegative(sentence);
}
