// @ts-check
/**
 * What the model that writes leaves out although a reader needs it most: the statements that speak against the rest.
 * Models leave out what does not fit into their text.
 */
import { comparable } from '../quotes.js';
import { claimAsSentence, isForeign } from './claim-words.js';
import { isNegative } from './facts.js';
import { phrasesOf } from './phrases.js';
import { stemsOf } from './queries.js';

/**
 * @typedef {import('./shapes.js').Claim} Claim
 * @typedef {import('./shapes.js').ClaimGroup} ClaimGroup
 * @typedef {import('./shapes.js').Conflict} Conflict
 * @typedef {import('./shapes.js').Page} Page
 * @typedef {import('./shapes.js').WrittenSentence} WrittenSentence
 */

/** For one point. Four times "another source says" is a list, and "Where sources disagree" has it already. */
const MOST = 2;

/**
 * @param {WrittenSentence[]} written
 * @param {object} known
 * @param {Claim[]} known.leads what the writer was given
 * @param {ClaimGroup[]} known.groups
 * @param {Conflict[]} known.conflicts
 * @param {Claim[]} known.claims all of them
 * @param {Page[]} known.pages
 * @param {import('./claim-words.js').Reader} known.reader
 * @returns {WrittenSentence[]} with the claims that no sentence uses, each behind the last sentence about its point
 */
export function putBack(written, { leads, groups, conflicts, claims, pages, reader }) {
  const used = new Set(written.flatMap(({ claims: ids }) => ids));
  const groupOf = (/** @type {Claim} */ { id }) => groups.find(({ lead }) => lead === id);
  /** Where the statements of these groups come from. A copy of a page is no other source. */
  const originsOf = (/** @type {Array<ClaimGroup | undefined>} */ some) => new Set(some
    .flatMap((group) => group?.claims ?? []).flatMap((id) => claims.find((claim) => claim.id === id)?.page ?? [])
    .map((id) => pages.find((page) => page.id === id)?.origin ?? id));
  const result = [...written];
  const slots = new Set(leads.filter(({ id }) => used.has(id)).map((claim) => groupOf(claim)?.slot));
  for (const slot of slots) {
    const own = leads.filter((claim) => groupOf(claim)?.slot === slot);
    const others = own.filter(({ id }) => used.has(id));
    const isDisputed = (/** @type {Claim} */ claim) => conflicts.some((conflict) =>
      conflict.groups.includes(groupOf(claim)?.id ?? '')
        && others.some((other) => conflict.groups.includes(groupOf(other)?.id ?? '')));
    const isAgainst = (/** @type {Claim} */ claim) => isDisputed(claim)
      || (isNegative(claim.text) && !others.some(({ text }) => isNegative(text)));
    const missing = own.filter((claim) => !used.has(claim.id) && isAgainst(claim))
      .toSorted((a, b) => Number(isDisputed(b)) - Number(isDisputed(a))).slice(0, MOST);
    const ids = new Set(others.map(({ id }) => id));
    let at = result.findLastIndex((sentence) => sentence.claims.some((id) => ids.has(id)));
    const known = originsOf(others.map(groupOf));
    /** @type {string[]} */
    const begun = [];
    const isSame = (/** @type {Claim} */ claim) =>
      [...originsOf([groupOf(claim)])].every((origin) => known.has(origin));
    // Behind "another source says", "the same page" would be read as the page of that other source, and behind a
    // sentence with five sources as any of them. Then the site is named.
    const isRightBefore = (/** @type {Claim} */ claim) =>
      [...originsOf(result[at].claims.map((id) => groups.find(({ claims: all }) => all.includes(id))))]
        .every((origin) => originsOf([groupOf(claim)]).has(origin));
    for (const claim of missing.toSorted((a, b) => Number(isSame(b)) - Number(isSame(a)))) {
      const kind = !isSame(claim) ? (begun.includes('against') ? 'another' : 'against')
        : !isRightBefore(claim) ? 'thatPage' : begun.length > 0 ? '' : 'samePage';
      result.splice(++at, 0, withStart(claim, kind, reader));
      begun.push(kind);
    }
  }
  return result;
}

/**
 * @param {Claim} claim
 * @param {'' | 'samePage' | 'thatPage' | 'another' | 'against'} kind
 * @param {import('./claim-words.js').Reader} reader
 * @returns {WrittenSentence}
 */
function withStart(claim, kind, reader) {
  if (kind === 'against') return claimAsSentence(claim, reader, 'Against');
  const sentence = claimAsSentence(claim, reader);
  // In a foreign language the name of the site stands before it already.
  if (kind === '' || isForeign(claim, reader.lang)) return sentence;
  const { says } = phrasesOf(reader.lang);
  const before = kind === 'thatPage' ? says.thatPage(reader.siteOf(claim)) : says[kind];
  return { ...sentence, text: before + sentence.text };
}

/**
 * A sentence rests on every claim that says the same, not only on the one that the model was shown.
 * @param {WrittenSentence[]} sentences
 * @param {ClaimGroup[]} groups
 * @returns {WrittenSentence[]} each of them once
 */
export const withAllClaims = (sentences, groups) => firstOfEach(sentences).map(({ text, claims }) =>
  ({ text, claims: [...new Set(claims.flatMap((id) => groups.find(({ lead }) => lead === id)?.claims ?? [id]))] }));

/** @template {{ text: string }} T @param {T[]} list @returns {T[]} without those whose text came before */
export const firstOfEach = (list) => list.filter(({ text }, i) =>
  list.findIndex((other) => comparable(other.text) === comparable(text)) === i);

/**
 * Whether another statement says all of this one already, in other words. A number, a name or a "not" of its own makes
 * it a statement of its own.
 * @param {{ text: string }} claim
 * @param {Array<{ text: string }>} told
 */
export function isRepeat({ text }, told) {
  const own = stemsOf(text);
  return own.length > 0 && told.some(({ text: other }) => isNegative(other) === isNegative(text)
    && own.every((stem) => stemsOf(other).includes(stem)));
}
