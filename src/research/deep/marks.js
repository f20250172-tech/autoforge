// @ts-check
/**
 * The numbers in brackets behind a statement, each of which leads to one quotation.
 *
 * Seventeen of them behind one sentence help nobody: a reader does not know where to begin. So a statement shows its
 * best few, and in a sentence about several things each of them has its own right behind its name. All others stand in
 * the evidence.
 */
import { factsIn, withReadableDates } from './facts.js';
import { bareName } from './names.js';
import { sameQuantity } from './quantities.js';
import { safeText } from './safe-text.js';

/**
 * @typedef {import('./shapes.js').Claim} Claim
 * @typedef {import('./shapes.js').ClaimGroup} ClaimGroup
 * @typedef {import('./shapes.js').Page} Page
 * @typedef {import('./shapes.js').SourceClass} SourceClass
 * @typedef {import('./shapes.js').WrittenSentence} WrittenSentence
 *
 * @typedef {{ page: Page, quote: string, claims: Claim[] }} Evidence one quotation and what it is used for
 * @typedef {{ claim: Claim, page: Page, group: string, thing: string, isLead: boolean }} Proof
 *
 * @typedef {object} Citer
 * @property {(ids: string[], most?: number) => string} mark the best of these claims: "[1][4]"
 * @property {(sentence: WrittenSentence) => string} sentence with its marks; '' when nothing proves it
 * @property {(ids: string[]) => number[]} numbers of all these claims
 * @property {Evidence[]} evidence in the order of the numbers
 */

/** Behind one sentence. */
export const MOST_MARKS = 4;
/** Behind the name of one of several things. */
const MOST_FOR_THING = 2;

/** Whose words count most, the best first. @type {SourceClass[]} */
const BEST = ['authority', 'data', 'study', 'maker', 'reference', 'press', 'unknown', 'community', 'shop'];

/**
 * Gives every quotation a number when it is used first. Two claims with the same quotation share one.
 * @param {{ claims: Claim[], pages: Page[], groups: ClaimGroup[], lang?: string | null }} known `lang`: of the report
 * @returns {Citer}
 */
export function newCiter({ claims, pages, groups, lang = null }) {
  /** @type {Evidence[]} */
  const evidence = [];
  /** @type {Map<string, number>} */
  const numberOf = new Map();
  const proofs = new Map(claims.flatMap((claim) => {
    const page = pages.find(({ id }) => id === claim.page);
    const group = groups.find((one) => one.claims.includes(claim.id));
    return page && claim.support !== 'no'
      ? [[claim.id, {
        claim, page, group: group?.id ?? claim.id, thing: group?.thing ?? '', isLead: group?.lead === claim.id,
      }]] : [];
  }));
  const proofsOf = (/** @type {string[]} */ ids) => [...new Set(ids)].flatMap((id) => proofs.get(id) ?? []);
  const numbersOf = (/** @type {Proof[]} */ chosen) => {
    const found = chosen.map(({ claim, page }) => {
      const key = keyOf({ claim, page });
      const n = numberOf.get(key) ?? evidence.push({ page, quote: claim.quote, claims: [] });
      numberOf.set(key, n);
      if (!evidence[n - 1].claims.includes(claim)) evidence[n - 1].claims.push(claim);
      return n;
    });
    return [...new Set(found)].sort((a, b) => a - b);
  };
  const shown = (/** @type {Proof[]} */ all, /** @type {number} */ most, /** @type {string} */ text) =>
    numbersOf(bestOf(all, most, text)).map((n) => `[${n}]`).join('');
  return {
    evidence,
    numbers: (ids) => numbersOf(proofsOf(ids)),
    mark: (ids, most = MOST_MARKS) => shown(proofsOf(ids), most, ''),
    sentence: ({ text, claims: ids }) => {
      const all = proofsOf(ids);
      if (all.length === 0) return '';
      const [, body, end] = /^(.*?)([.!?]*)$/s.exec(text.trim()) ?? [text, text, ''];
      const plain = safeText(withReadableDates(body, lang));
      const { said, rest } = behindNames(plain, all, (own) => shown(own, MOST_FOR_THING, ''));
      const mark = rest.length > 0 ? ` ${shown(rest, MOST_MARKS, text)}` : '';
      return `${said}${mark}${end}`;
    },
  };
}

/** @param {Pick<Proof, 'claim' | 'page'>} proof */
const keyOf = ({ claim, page }) => `${page.id}\n${claim.quote}`;

/**
 * One for each statement first, then further independent sources.
 * @param {Proof[]} all
 * @param {number} most
 * @param {string} text the sentence: what proves one of its numbers always stays
 * @returns {Proof[]}
 */
function bestOf(all, most, text) {
  const amounts = factsIn(text).quantities;
  const hasAmount = (/** @type {Proof} */ { claim }) => amounts.length > 0 && factsIn(claim.quote).quantities
    .some((one) => amounts.some((other) => sameQuantity(one, other)));
  /** @type {Proof[][]} */
  const statements = [...new Set(all.map(({ group }) => group))]
    .map((id) => all.filter(({ group }) => group === id).toSorted(betterFirst));
  /** @type {Proof[]} */
  const chosen = statements.flatMap((own) => own.find(hasAmount) ?? []);
  const isNew = (/** @type {Proof} */ proof) => !chosen.some((other) => keyOf(other) === keyOf(proof));
  for (const own of statements) if (chosen.length < most && !own.some((one) => !isNew(one))) chosen.push(own[0]);
  for (const own of statements) {
    for (const proof of own) {
      const isCopy = own.some((other) => other !== proof && !isNew(other) && other.page.origin === proof.page.origin);
      if (chosen.length < most && isNew(proof) && !isCopy) chosen.push(proof);
    }
  }
  return all.filter((proof) => chosen.includes(proof));
}

/** The words of the lead are the ones that a reader sees. @param {Proof} a @param {Proof} b */
const betterFirst = (a, b) => Number(b.isLead) - Number(a.isLead)
  || Number(b.claim.support === 'all') - Number(a.claim.support === 'all')
  || BEST.indexOf(a.page.class) - BEST.indexOf(b.page.class)
  || (b.page.date ?? '').localeCompare(a.page.date ?? '');

/**
 * In a sentence about several things, the marks of each one behind its name.
 * @param {string} said the sentence, as it is shown
 * @param {Proof[]} all
 * @param {(own: Proof[]) => string} markOf
 * @returns {{ said: string, rest: Proof[] }} `rest`: what belongs to no name in the sentence
 */
function behindNames(said, all, markOf) {
  const things = [...new Set(all.map(({ thing }) => thing).filter(Boolean))];
  if (things.length < 2) return { said, rest: all };
  const places = things.flatMap((thing) => {
    const end = endOfName(said, thing);
    return end === -1 ? [] : [{ thing, end }];
  }).toSorted((a, b) => a.end - b.end);
  // "zola" and "getzola/zola" are two things, and one word of the sentence cannot be both.
  if (places.length < 2 || new Set(places.map(({ end }) => end)).size < places.length) return { said, rest: all };
  let text = '';
  let from = 0;
  for (const { thing, end } of places) {
    text += `${said.slice(from, end)} ${markOf(all.filter((proof) => proof.thing === thing))}`;
    from = end;
  }
  const rest = all.filter(({ thing }) => !places.some((place) => place.thing === thing));
  return { said: text + said.slice(from), rest };
}

/** @param {string} said @param {string} thing @returns {number} behind its first mention; -1 without one */
function endOfName(said, thing) {
  for (const name of [thing, thing.split('/').at(-1) ?? thing, bareName(thing)]) {
    const written = safeText(name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const found = new RegExp(`(?<![\\p{L}\\p{N}])${written}(?![\\p{L}\\p{N}])[”"')\`]*`, 'iu').exec(said);
    if (found) return found.index + found[0].length;
  }
  return -1;
}
