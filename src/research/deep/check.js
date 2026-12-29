// @ts-check
/**
 * The second look at every claim: does its quote say all of it, and is the short answer right alone?
 *
 * The guard of the code has seen each claim before. It misses what needs reading, so a fresh model call gets claim and
 * quote, the thing and the point, and the words around the quote. A claim that is covered only in part gets one repair.
 * What nobody could confirm is shown in the words of the page, or not at all. The code never turns a refusal into a
 * yes: it can only ask once more, with more of the page.
 *
 * The words of the page themselves can mislead as well: the page may call them wrong, or speak of another thing of the
 * same name. So they are looked at too, but beside the others in the same call, because calls are few.
 */
import { comparable } from '../quotes.js';
import { words } from './agreement.js';
import { callsLeft } from './budget.js';
import { isNamedIn } from './claim-fields.js';
import { bindClaims } from './claims.js';
import { askModel, lineOf, listIn } from './model.js';
import { nameNotThere } from './own-thing.js';
import { checkPrompt, shortenPrompt } from './prompts.js';
import { beforeIn } from './quote-places.js';
import { CALLED_WRONG, documentOf, doubtsAbout, pairOf, settle, slotOf, verdictFrom } from './verdict.js';

/**
 * @typedef {import('./shapes.js').Claim} Claim
 * @typedef {import('./study.js').Study} Study
 * @typedef {import('./verdict.js').Judged} Judged
 *
 * @typedef {{ claim: Claim, asked: number, isRepaired: boolean, notCovered: string[], answer: Judged['answer'] }} Case
 */

/** So many go into one call: with ten the free models judge as well as with five. */
const PAIRS = 10;
/** So many are corrected in one call: there the model writes. */
const TO_SHORTEN = 5;
/** A claim is judged once, once more when the answer made no sense, and once after its repair. */
const MOST_ASKED = 2;
/** So far around a quote the missing sentence is looked for. */
const NEARBY = 3;
const NOT_SAID = 'the quotation does not say it';

/**
 * @param {Study} study
 * @param {{ key: string, calls: number, percent: number }} options `calls`: the most for this time
 */
export async function checkClaims(study, { key, calls, percent }) {
  const { desk, brief } = study;
  const before = desk.budget.used.check;
  const isLeft = () => desk.budget.used.check - before < calls && callsLeft(desk.budget, 'check') > 0;
  const isOwnWords = (/** @type {Claim} */ claim) => claim.isQuote || isWordForWord(claim);
  // An entry of a register is about one thing and calls nothing wrong: its licence, version and day are plain facts.
  // Whether it is a job queue at all needs reading.
  for (const claim of study.claims) {
    if (claim.support === 'not asked' && isWordForWord(claim) && documentOf(study, claim)?.page.live
      && !needsReading(study, claim)) claim.support = 'all';
  }
  const all = inOrder(study);
  const isRider = (/** @type {Claim} */ claim) => isOwnWords(claim) && !decides(study, claim, all);
  /** @type {Case[]} */
  const queue = all.filter((claim) => !isRider(claim)).map(newCase);
  // Those that look taken back come first, because not all of them may find a place.
  const riders = all.filter(isRider)
    .toSorted((a, b) => Number(isTakenBack(study, b)) - Number(isTakenBack(study, a)));
  /** @type {Case[]} */
  let toShorten = [];
  const quoteIt = (/** @type {Case} */ { claim, answer }) => {
    asQuote(study, claim);
    // The answer was read from the quotation, which is the claim now.
    if (claim.support !== 'no') settle(claim, answer, { slot: slotOf(study, claim), question: brief.question });
  };
  // They have a call of their own only when nothing else was checked so far: at most one in a run.
  const isAlone = () => queue.length + toShorten.length === 0 && riders.length > 0 && desk.budget.used.check === 0;
  // Every case comes back a fixed number of times, and every pass costs a call.
  for (let n = 1; (queue.length + toShorten.length > 0 || isAlone()) && isLeft(); n++) {
    if (toShorten.length >= TO_SHORTEN || (queue.length === 0 && !isAlone())) {
      const some = toShorten.slice(0, TO_SHORTEN);
      toShorten = toShorten.slice(TO_SHORTEN);
      queue.push(...await shorten(study, some, { key: `${key}:shorten:${n}`, percent, quoteIt }));
      continue;
    }
    const some = queue.splice(0, PAIRS);
    const beside = riders.splice(0, PAIRS - some.length).map(newCase);
    const judged = await judge(study, [...some, ...beside].map(({ claim }) => claim),
      { key: `${key}:${n}`, percent, left: queue.length });
    for (const [i, one] of [...some, ...beside].entries()) {
      const { claim } = one;
      const found = judged?.[i];
      one.asked++;
      if (found) one.answer = found.answer;
      const isOwn = isOwnWords(claim);
      if (!found || (found.verdict === null && !isOwn && !found.trap)) {
        if (one.asked < MOST_ASKED && i < some.length) queue.push(one);
        else if (one.answer) quoteIt(one);
        continue;
      }
      if (found.trap) drop(study, claim, found.trap);
      // The words of the page say what they say. Only a model that was confused can find something missing.
      else if (found.verdict === 'all' || isOwn) {
        if (found.verdict === 'all') claim.support = 'all';
        settle(claim, found.answer, { slot: slotOf(study, claim), question: brief.question });
      } else if (found.verdict === 'no') drop(study, claim);
      else if (one.isRepaired) quoteIt(one);
      else {
        Object.assign(one, { notCovered: found.notCovered, isRepaired: true, asked: 0 });
        if (withMissingSentence(study, one) || withTitle(one)) queue.push(one);
        else if (desk.budget.size === 'small') quoteIt(one);
        else toShorten.push(one);
      }
    }
  }
  // No call was left to correct these.
  for (const one of [...toShorten, ...queue.filter(({ isRepaired }) => isRepaired)]) quoteIt(one);
}

/** @param {Claim} claim @returns {Case} */
const newCase = (claim) => ({ claim, asked: 0, isRepaired: false, notCovered: [], answer: null });

/** @param {string} text */
const bare = (text) => comparable(text).replace(/[.\s]+$/, '');

/** @param {Claim} claim */
const isWordForWord = ({ isQuote, text, quote }) => !isQuote && bare(text) === bare(quote);

/** @param {Study} study @param {Claim} claim */
const isTakenBack = (study, claim) => doubtsAbout(study, claim).isTakenBack;

/**
 * Whether a claim is meant to show that a thing is one of those asked for, or what is so and what is not. A register
 * does not say that: somebody has to read what it tells about the thing.
 * @param {Study} study
 * @param {Claim} claim
 */
const needsReading = (study, claim) => ['list', 'yes or no'].includes(slotOf(study, claim)?.kind ?? '');

/**
 * Whether the words of a page decide something in the report, so that they are looked at as early as the words of the
 * model: a "yes" or "no", or the first statement that puts a thing on the list.
 * @param {Study} study
 * @param {Claim} claim
 * @param {Claim[]} all in their order
 */
function decides(study, claim, all) {
  if (!needsReading(study, claim)) return false;
  const { slot, thing } = claim;
  return !thing || claim === all.find((other) =>
    other.slot === slot && other.thing?.toLowerCase() === thing.toLowerCase());
}

/**
 * What nobody looked at stands in the words of the page. When the next sentence takes these back, it is left out.
 * @param {Study} study
 */
export function quoteUnchecked(study) {
  for (const claim of study.claims.filter(({ support }) => support === 'not asked')) {
    if (isTakenBack(study, claim)) drop(study, claim, CALLED_WRONG);
    else if (isWordForWord(claim)) claim.support = 'all';
    else if (!claim.isQuote) asQuote(study, claim);
  }
}

/**
 * The claims that were not judged yet: one of each point after the other, the better sources first. So the pairs of one
 * call are mixed, and when calls run out no point is without a checked claim.
 * @param {Study} study
 * @returns {Claim[]}
 */
function inOrder({ claims, documents }) {
  const isGood = (/** @type {Claim} */ { page }) => {
    const found = documents.find((document) => document.page.id === page)?.page;
    return found && !found.warning && !['community', 'shop', 'unknown'].includes(found.class);
  };
  const open = claims.filter(({ support }) => support === 'not asked')
    .toSorted((a, b) => Number(isGood(b) ?? false) - Number(isGood(a) ?? false));
  const slots = [...new Set(claims.map(({ slot }) => slot))];
  const bySlot = slots.map((slot) => open.filter((claim) => claim.slot === slot));
  const longest = Math.max(0, ...bySlot.map(({ length }) => length));
  return Array.from({ length: longest }, (_, i) => bySlot.flatMap((list) => list[i] ?? [])).flat();
}

/**
 * @param {Study} study
 * @param {Claim[]} claims
 * @param {{ key: string, percent: number, left: number }} options
 * @returns {Promise<Array<Judged | null> | null>} null for a claim without a usable verdict
 */
function judge(study, claims, { key, percent, left }) {
  const { question, today } = study.brief;
  return askModel(study.desk, {
    key, stage: 'check', role: 'review', purpose: 'research.deep.check', percent, tries: 1,
    doing: `Comparing ${claims.length} statements with their quotations${left > 0 ? `, ${left} to go` : ''}`,
    prompt: () => checkPrompt(claims.map((claim) => pairOf(study, claim)), { question, today }),
    use: (value) => {
      const pairs = listIn(value, 'pairs');
      if (!pairs) return null;
      const answers = Array.isArray(value) ? [] : listIn(value, 'answers') ?? [];
      const of = (/** @type {Array<Record<string, unknown>>} */ list, /** @type {number} */ i) =>
        list.find(({ pair }) => Number(pair) === i + 1);
      const judged = claims.map((claim, i) => verdictFrom(of(pairs, i), of(answers, i), claim,
        { isTakenBack: isTakenBack(study, claim), slot: slotOf(study, claim) }));
      return judged.some((one) => one !== null) ? judged : null;
    },
  });
}

/* ───────────── repairs ───────────── */

/** @param {Study} study @param {Claim} claim @param {string} [why] */
function drop({ dropped }, claim, why = NOT_SAID) {
  claim.support = 'no';
  dropped.push(why);
}

/**
 * The missing words often stand in the heading, or in a sentence close by. With it the quote is complete, and the claim
 * is judged again. Nothing is taken from under another heading: there the page speaks of something else.
 * @param {Study} study
 * @param {Case} one
 * @returns {boolean} whether it can be judged again
 */
function withMissingSentence(study, { claim, notCovered }) {
  const { units = [] } = documentOf(study, claim) ?? {};
  const missing = missingWords(claim, notCovered);
  if (missing.length === 0) return false;
  const [first, last] = [Math.min(...claim.sentences), Math.max(...claim.sentences)];
  const { under } = units[first - 1] ?? {};
  const heading = under ? units[under - 1].text : '';
  // Under the heading of another thing no sentence helps: "Unlike the Northbath, it has no sauna."
  const isOfAnother = study.claims.some(({ thing = '' }) => thing !== '' && claim.thing && thing !== claim.thing
    && isNamedIn(thing, heading) && !isNamedIn(claim.thing, heading));
  if (isOfAnother) return false;
  const behind = units.slice(last, last + NEARBY).filter((unit) => unit.under === under && unit.kind !== 'heading');
  const near = [...beforeIn(units, first, NEARBY), ...behind].map(({ n }) => n);
  const place = [...(under ? [under] : []), ...near].find((n) => {
    const said = words(units[n - 1].text);
    return !claim.sentences.includes(n) && missing.every((word) => said.includes(word));
  });
  if (place === undefined) return false;
  const sentences = [...claim.sentences, place].sort((a, b) => a - b);
  return replaceClaim(study, claim, { claim: claim.text, sentences });
}

/**
 * What only the title of the page says cannot be quoted. The call is asked once more, with the title named: "Paris" in
 * "Paris, Texas" is another one than the one that was asked for.
 * @param {Case} one
 */
function withTitle({ claim, notCovered }) {
  const [title] = claim.context.split('\n');
  const said = words(title);
  const missing = missingWords(claim, notCovered);
  if (missing.length === 0 || !missing.every((word) => said.includes(word) && !/\d/.test(word))) return false;
  claim.signs = [...claim.signs,
    `the page title "${title}": is the claim covered when the title is read with the quote?`];
  return true;
}

/** @param {Claim} claim @param {string[]} notCovered */
const missingWords = ({ quote }, notCovered) =>
  [...new Set(notCovered.flatMap(words))].filter((word) => !words(quote).includes(word));

/**
 * @param {Study} study
 * @param {Case[]} cases
 * @param {{ key: string, percent: number, quoteIt: (one: Case) => void }} options `quoteIt`: for those without one
 * @returns {Promise<Case[]>} those with a new wording, which has to be judged again
 */
async function shorten(study, cases, { key, percent, quoteIt }) {
  const texts = await askModel(study.desk, {
    key, stage: 'check', role: 'review', purpose: 'research.deep.shorten', percent, tries: 1,
    doing: `Correcting statements that say more than their quotations: ${cases.length}`,
    prompt: () => shortenPrompt(cases.map(({ claim: { context, quote, text }, notCovered }) =>
      ({ context, quote, claim: text, notCovered }))),
    use: (value) => {
      const pairs = listIn(value, 'pairs');
      return pairs && cases.map((_, i) => lineOf(pairs.find(({ pair }) => Number(pair) === i + 1)?.claim));
    },
  });
  return cases.filter((one, i) => {
    const { claim } = one;
    const text = texts?.[i] ?? '';
    const isNew = text !== '' && text !== claim.text;
    if (isNew && replaceClaim(study, claim, { claim: text, sentences: claim.sentences })) return true;
    quoteIt(one);
    return false;
  });
}

/**
 * The claim in the words of the page, or dropped when these say nothing about the point.
 * @param {Study} study
 * @param {Claim} claim
 */
function asQuote(study, claim) {
  const { text, quote, context, isQuote } = claim;
  if ((!isQuote && nameNotThere(text, study.brief.question, `${context}\n${quote}`))
    || !replaceClaim(study, claim, { claim: '', sentences: claim.sentences })) drop(study, claim);
}

const FIELDS = /** @type {const} */ (
  ['value', 'unit', 'year', 'place', 'thing', 'shown', 'asOf', 'isShortRight', 'when']);

/**
 * Binds the claim to its page anew, with another wording or other sentences, so that it passes the guard again.
 * @param {Study} study
 * @param {Claim} claim is changed
 * @param {{ claim: string, sentences: number[] }} change
 * @returns {boolean} false when the wording did not pass the guard, or when the quote does not answer the point
 */
function replaceClaim(study, claim, change) {
  const document = documentOf(study, claim);
  if (!document) return false;
  const { slot, value, unit, year, place, thing } = claim;
  const { claims: [bound] } = bindClaims({
    items: [{ slot, value, unit, year, place, thing, ...change }], page: document.page, text: document.text,
    sentences: document.units, brief: study.brief, nextId: Number(claim.id.slice(1)),
  });
  if (!bound || (bound.isQuote && change.claim !== '')) return false;
  for (const name of FIELDS) delete claim[name];
  Object.assign(claim, bound);
  return true;
}
