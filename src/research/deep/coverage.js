// @ts-check
/**
 * What is known by now, how sure it is, and whether to search on.
 *
 * How sure an answer is follows from its sources and never from what a model feels: models say "certain" about
 * everything.
 */
import { independentOrigins } from './copies.js';
import { readableDate } from './facts.js';
import { SIZES } from './shapes.js';

/**
 * @typedef {import('./shapes.js').Brief} Brief
 * @typedef {import('./shapes.js').Claim} Claim
 * @typedef {import('./shapes.js').ClaimGroup} ClaimGroup
 * @typedef {import('./shapes.js').Page} Page
 * @typedef {import('./shapes.js').SlotState} SlotState
 * @typedef {import('./shapes.js').SourceClass} SourceClass
 */

/** One of these is enough. "maker" writes about its own product, which nobody knows better. The best first. */
const RELIABLE = /** @type {readonly SourceClass[]} */ (['authority', 'study', 'data', 'maker', 'reference']);
const INDEPENDENT = 2;
/** The fewest calls that make a round: one that chooses, one that reads. */
const ROUND_CALLS = 2;

/** @type {Record<SourceClass, string>} */
const CLASS_WORDS = {
  authority: 'an official source', study: 'a study', data: 'a public register or data set',
  maker: 'the maker or operator', reference: 'a reference work', press: 'a news report',
  community: 'a comment or a forum post', shop: 'a shop', unknown: 'a website that we know nothing more about',
};
const NUMBERS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];

/**
 * @param {Brief} brief
 * @param {ClaimGroup[]} groups
 * @param {Page[]} pages
 * @param {Claim[]} claims
 * @returns {SlotState[]} one for each slot of the brief
 */
export function coverageOf(brief, groups, pages, claims) {
  const pageOfClaim = new Map(claims.map(({ id, page }) => [id, pages.find((candidate) => candidate.id === page)]));
  const pagesOf = (/** @type {ClaimGroup} */ group) => group.claims.flatMap((id) => pageOfClaim.get(id) ?? []);
  return brief.parts.flatMap(({ slots }) => slots).map((slot) => {
    const own = groups.filter((group) => group.slot === slot.id);
    // Two explanations are never the same words, and every item of a list is another answer. There all sources count
    // together; for a number, a date or a name only those that say the same.
    const together = slot.kind === 'explanation' || slot.kind === 'list';
    const candidates = (together ? [own.flatMap(pagesOf)] : own.map(pagesOf)).map((all) => {
      const usable = all.filter(({ warning, date }) =>
        warning !== 'withdrawn' && isRecent(date, slot.maxAgeMonths, brief.today));
      const reliable = RELIABLE.filter((kind) => usable.some((page) => page.class === kind));
      return { all, usable, origins: independentOrigins(usable), reliable };
    });
    const [best] = candidates.toSorted((a, b) =>
      Math.sign(b.reliable.length) - Math.sign(a.reliable.length) || b.origins - a.origins);
    const filled = best !== undefined && (best.reliable.length > 0 || best.origins >= INDEPENDENT);
    return {
      slot: slot.id, state: own.length === 0 ? 'empty' : filled ? 'filled' : 'thin',
      why: own.length === 0 ? 'Nothing was found.' : reason(best, together),
      groups: own.map(({ id }) => id), key: slot.key,
      claims: own.reduce((sum, group) => sum + group.claims.length, 0), origins: best?.origins ?? 0,
    };
  });
}

/**
 * @param {string | null} date
 * @param {number | null} maxAgeMonths
 * @param {string} today
 */
function isRecent(date, maxAgeMonths, today) {
  if (maxAgeMonths === null) return true;
  if (date === null || date > today) return false; // a day to come is a mistake of the page
  const [year, month = null] = date.split('-').map(Number);
  const [thisYear, thisMonth] = today.split('-').map(Number);
  return (thisYear - year) * 12 + (month === null ? 0 : thisMonth - month) <= maxAgeMonths;
}

/**
 * How sure this is and why, for a reader. "As far as we can tell": a copy that was reworded looks like a second source.
 * @param {{ all: Page[], usable: Page[], origins: number, reliable: SourceClass[] }} found
 * @param {boolean} together they are about the same point, but not of one voice
 */
function reason({ all, usable, origins, reliable }, together) {
  const inWords = (/** @type {number} */ n) => NUMBERS[n] ?? String(n);
  const agree = together ? 'answer this' : 'say the same';
  const sources = `s far as we can tell, ${inWords(origins)} independent sources ${agree}`;
  const best = reliable.slice(0, 2).map((kind) => CLASS_WORDS[kind]).join(' and ');
  if (best && origins >= INDEPENDENT) {
    return `${together ? 'A' : 'Well supported: a'}${sources}, among them ${best}.`;
  }
  if (best) return `Supported by ${best}. No second independent source was found.`;
  if (origins >= INDEPENDENT) {
    return `A${sources}. None of them is an official source, a study or the maker.`;
  }
  if (usable.length === 1) return `Not certain: only one source says it, ${CLASS_WORDS[usable[0].class]}.`;
  if (usable.length > 1) {
    const one = CLASS_WORDS[usable[0].class];
    return `Not certain: ${inWords(usable.length)} pages say it, but they go back to one source, ${one}.`;
  }
  const sound = all.filter(({ warning }) => warning !== 'withdrawn');
  if (sound.length === 0) return 'Not certain: the source that says it was withdrawn.';
  const newest = sound.flatMap(({ date }) => date ?? []).sort().at(-1);
  if (!newest) return 'Not certain: this needs a recent source, and what was found has no date.';
  return `Not certain: this needs a recent source, and the newest one found is from ${readableDate(newest)}.`;
}

/**
 * Whether another round of searching is worth it. The first search is written before anything is known about the
 * subject, so there is a second one, unless every point has independent sources.
 * @param {object} now
 * @param {keyof typeof SIZES} now.size
 * @param {number} now.round the round that is done, from 1
 * @param {SlotState[]} now.coverage
 * @param {SlotState[] | null} now.before after the round before; null after the first
 * @param {number} now.used model calls so far
 * @returns {'search' | 'write'}
 */
export function nextStep({ size, round, coverage, before, used }) {
  const { rounds, calls, keep } = SIZES[size];
  if (round >= rounds || calls - keep - used < ROUND_CALLS) return 'write';
  if (before === null) {
    const settled = coverage.every(({ state, origins }) => state === 'filled' && origins >= INDEPENDENT);
    return settled && coverage.length > 0 ? 'write' : 'search';
  }
  const open = coverage.filter(({ key, state }) => key && state !== 'filled');
  const gained = open.some((now) => {
    const then = before.find(({ slot }) => slot === now.slot);
    return !then || then.state !== now.state || then.claims < now.claims || then.origins < now.origins;
  });
  return gained ? 'search' : 'write';
}
