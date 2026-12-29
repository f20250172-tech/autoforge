// @ts-check
/**
 * What the call that checks a claim gets to see, and what its answer does to the claim.
 *
 * A reader sees more than the sentence of a claim: the name of the thing it stands beside, and a short answer that
 * stands alone, "6 euros" or "yes". Nothing is shown that was not judged in this form. So the call sees the same, and
 * what it says about the short answer, the time and the "yes" goes into the fields of the claim.
 */
import { limitsIn, words } from './agreement.js';
import { contradicts } from './claim-fields.js';
import { deniesAsked, wantedIn } from './conditions.js';
import { doubtsAt } from './doubts.js';
import { factsIn } from './facts.js';
import { lineOf, linesOf } from './model.js';
import { sameQuantity } from './quantities.js';
import { SAME_NAME } from './own-thing.js';
import { leftOutIn } from './quote-places.js';
import { slotsOf } from './study.js';

/**
 * @typedef {import('./shapes.js').Claim} Claim
 * @typedef {import('./shapes.js').Slot} Slot
 * @typedef {import('./study.js').Study} Study
 *
 * @typedef {{ said: 'yes' | 'no' | 'not said', limit: string, when: 'now' | 'past' | 'planned' }} Answer to the
 *   question whether the short answer is right
 * @typedef {'all' | 'part' | 'no'} Verdict
 * @typedef {object} Judged
 * @property {Verdict | null} verdict null when the model contradicts itself, or speaks of words that the claim does not
 *   have; what it read from the quotation for the short answer holds all the same
 * @property {string[]} notCovered
 * @property {string} trap why the claim misleads although it is covered; '' when it does not
 * @property {Answer | null} answer null when it was not asked or not given
 */

export const CALLED_WRONG = 'the page itself calls it wrong';
const OTHER_THING = 'it is about another thing than the one asked for';
const TRAPS = new Map([
  ['called wrong', CALLED_WRONG], ['other thing', OTHER_THING],
  ['order', 'it is written for a program that reads the page, not for a reader'],
]);
/** "Dogs are prohibited in the whole park" limits nothing. */
const WHOLE = /(?<!\p{L})(?:whole|entire|all|every|always|(?:gesamt|ganz|alle|jede)\p{L}{0,2}|immer)(?!\p{L})/giu;
/** When so much of a claim is not covered, there is nothing to repair. */
const MOSTLY = 0.7;

/** @param {Study} study @param {Claim} claim @returns {Slot | undefined} */
export const slotOf = (study, { slot }) => slotsOf(study).find(({ id }) => id === slot);

/** @param {Study} study @param {Claim} claim */
export const documentOf = ({ documents }, claim) => documents.find(({ page }) => page.id === claim.page);

/** @param {Study} study @param {Claim} claim */
export const doubtsAbout = (study, claim) => doubtsAt(documentOf(study, claim)?.units ?? [], claim.sentences);

/** @param {Study} study @param {Claim} claim @returns {import('./prompts.js').Pair} */
export function pairOf(study, claim) {
  const { context, quote, text, signs, thing = '', value = '', unit = '' } = claim;
  const { ask = '', kind = 'explanation', condition: demand = '' } = slotOf(study, claim) ?? {};
  return {
    context, quote, claim: text, signs, asked: ask, demand, kind, about: thing,
    short: [value, unit].filter(Boolean).join(' '), after: doubtsAbout(study, claim).after,
    leftOut: leftOutIn(documentOf(study, claim)?.units ?? [], claim.sentences),
  };
}

/**
 * @param {Record<string, unknown> | undefined} pair what the model says about the quotation
 * @param {Record<string, unknown> | undefined} answer to the question of this pair
 * @param {Claim} claim
 * @param {{ isTakenBack: boolean, slot?: Slot }} about `isTakenBack`: what the code found, for a model that does not
 *   say whether the claim is a trap
 * @returns {Judged | null} null when there is nothing about this claim
 */
export function verdictFrom(pair, answer, { text }, { isTakenBack, slot }) {
  const given = answerFrom(answer);
  if (typeof pair?.covered !== 'boolean') return given && { verdict: null, notCovered: [], trap: '', answer: given };
  const said = lineOf(pair.trap);
  const found = TRAPS.get(said) ?? (said !== 'none' && isTakenBack ? CALLED_WRONG : '');
  // That a thing is none of those asked for is an answer: the list says so beside its name.
  const isOther = found === OTHER_THING && slot?.kind === 'list';
  const judged = {
    trap: isOther ? '' : found, answer: isOther ? { ...given ?? NOW, said: /** @type {const} */ ('no') } : given,
  };
  if (judged.trap) return { ...judged, verdict: 'no', notCovered: [] };
  const own = words(text);
  // "2,310" alone is another word than "2,310 metres". And "npm package that parses TOML" is what was looked for, of
  // which the claim has two words: nothing is said about the claim then.
  const notCovered = linesOf(pair.notCovered).filter((part) => {
    const all = words(part);
    return text.toLowerCase().includes(part.toLowerCase())
      || all.filter((word) => own.includes(word)).length > all.length / 2;
  });
  if (pair.covered === (notCovered.length > 0)) return { ...judged, verdict: null, notCovered: [] };
  if (pair.covered) return { ...judged, verdict: 'all', notCovered };
  const missing = new Set(notCovered.flatMap(words));
  const share = own.filter((word) => missing.has(word)).length / own.length;
  return { ...judged, verdict: share >= MOSTLY ? 'no' : 'part', notCovered };
}

/** @type {Answer} */
const NOW = { said: 'yes', limit: '', when: 'now' };

/** @param {Record<string, unknown> | undefined} answer @returns {Answer | null} */
function answerFrom(answer) {
  const [said, when] = [lineOf(answer?.answer).toLowerCase(), lineOf(answer?.when).toLowerCase()];
  if (said !== 'yes' && said !== 'no' && said !== 'not said') return null;
  return { said, limit: lineOf(answer?.limit), when: when === 'past' || when === 'planned' ? when : 'now' };
}

/**
 * Puts the answer into the fields of a claim. A "yes" or "no" is that of the call, which has read the quotation for it:
 * "shows ads" easily becomes a "yes" to "free of ads" on the way through the first model.
 * @param {Claim} claim is changed
 * @param {Answer | null} answer
 * @param {{ slot?: Slot, question: string }} asked
 */
export function settle(claim, answer, { slot, question }) {
  delete claim.isShortRight;
  delete claim.when;
  if (!answer || !slot) return;
  const { said, when } = answer;
  // The day of an event lies in the past, and that takes nothing back.
  if (slot.kind !== 'date' || when === 'planned') claim.when = when;
  if (slot.kind === 'list') {
    claim.isShortRight = said === 'yes' && !deniesAsked(claim.text, wantedIn(`${question} ${slot.ask}`));
    return;
  }
  if (slot.kind === 'yes or no') {
    // Weak models say yes to "is it allowed" when it is forbidden. Then nobody knows, and the sentence itself is shown.
    const isClear = said !== 'not said' && !contradicts(said, claim.text, slot.ask);
    if (isClear) claim.value = said;
    else delete claim.value;
    delete claim.unit;
    claim.isShortRight = isClear && when === 'now' && !isLimited(claim, answer, slot, question);
    return;
  }
  if (!claim.value) return;
  claim.isShortRight = said === 'yes' && (slot.kind === 'date' || when === 'now')
    && !isLimited(claim, answer, slot, question);
}

/**
 * Whether the short answer alone says more than the claim: "3 euros" for children only, "6 euros" at the least. The
 * limit counts that the call names, and as a second line one that code finds by the small words before it.
 * @param {Claim} claim
 * @param {Answer} answer
 * @param {Slot} slot
 * @param {string} question
 */
function isLimited(claim, { limit }, { ask, condition = '', kind }, question) {
  const { text, value = '', unit = '', thing = '', lang, signs } = claim;
  // "24,171 inhabitants" stands alone in a cell, and there nobody sees that another Paris has them.
  if (signs.some((sign) => sign.endsWith(SAME_NAME))) return true;
  const short = kind === 'yes or no' ? '' : `${value} ${unit}`;
  const known = new Set(words(`${question} ${ask} ${condition} ${thing} ${short}`));
  const isNew = (/** @type {string[]} */ all) => all.some((word) => !known.has(word));
  if (isNew(words(limit.replace(WHOLE, ' ')))) return true;
  if (limitsIn(text).some((one) => one.isStrict && isNew(one.words))) return true;
  const [said] = factsIn(short, { lang }).quantities;
  const { quantities, text: plain } = factsIn(text, { lang });
  const own = said && quantities.find((one) => sameQuantity(said, one));
  if (!own) return false;
  // "From 6 euros", "ab 6 Euro", but not "from 6 to 9 euros".
  const isLowest = /(?<!\p{L})(?:from|ab)\s[$€£]?$/iu.test(plain.slice(0, own.at))
    && !/^\s?(?:to|bis|[-–])/i.test(plain.slice(own.end));
  return isLowest || Boolean((own.bound && !said.bound) || (own.about && !said.about));
}
