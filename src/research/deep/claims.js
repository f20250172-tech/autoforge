// @ts-check
/**
 * Claims: what one page says about one open point, always together with the words of the page.
 *
 * The model names the sentences and code copies the quote, because weak models invent quotes and links but point at the
 * right sentence most of the time. Nothing a page says is ever an order here: it is only text that gets quoted.
 */
import { compareClaims, sameContext } from './agreement.js';
import { canStandIn, isNamedIn, stands, valueOf } from './claim-fields.js';
import { independentOrigins } from './copies.js';
import { findSlot, slotOf } from './disagreements.js';
import { isAboutOrders, isForProgram, titleOf } from './guard-orders.js';
import { guard as realGuard, signsOf } from './guard.js';
import { languageOf } from './language.js';
import { ownNameOf } from './names.js';
import { doubtsOfThing, jumpsToAnother, nameNotThere, settleThing, withFullName } from './own-thing.js';
import { asOfOf } from './page-age.js';
import { thatAnswer, withDescription, withHeadings } from './quote-places.js';
import { readableRows } from './rows.js';
import { contextOf, quoteOf } from './sentences.js';
import { canBeName, listOf, thingsOf } from './things.js';

export { conflictsOf, readableValue } from './disagreements.js';

/**
 * @typedef {import('./shapes.js').Brief} Brief
 * @typedef {import('./shapes.js').Claim} Claim
 * @typedef {import('./shapes.js').ClaimGroup} ClaimGroup
 * @typedef {import('./shapes.js').Page} Page
 * @typedef {import('./shapes.js').Slot} Slot
 * @typedef {typeof import('./guard.js').guard} Guard
 * @typedef {import('./sentences.js').Unit} Unit
 */

const MAX_CLAIMS = 12;
/** A page with a list says several things about each entry. */
const MAX_CLAIMS_OF_LIST = 24;
const MAX_SENTENCES = 12;
/** What a reader still compares with a claim. The sentences that the model named last are left out first. */
const MAX_QUOTE = 1500;
const MAX_TEXT = 300;
const ONLY_KEYWORDS = 'a keyword only says under which word something wants to be found';
const TWO_THINGS = 'between its sentences the page goes on to another one';
const TO_A_PROGRAM = 'the sentence speaks to a program that reads the page, not to a reader';

/**
 * Turns what a model returned for one page into claims.
 *
 * The quote comes from the page by the numbers of its sentences. Then the guard compares the wording of the model with
 * the quote, and there are three ways on:
 * - Nothing hard, no sign: the claim keeps its words (`isQuote` false, `signs` empty).
 * - Only signs: the claim keeps its words, and `signs` holds a question for each kind. The call that checks the claim
 *   gets them together with `text`, `quote` and `context`, because code cannot decide them.
 * - Something hard: the wording is lost, and the quote takes its place (`isQuote` true, `text` is `quote`, `signs`
 *   empty). What the model had written stands in `replaced`. The same happens without a wording, or with an essay. When
 *   the bare quote cannot answer the point, the item is refused.
 * A sentence that speaks to a program and not to a reader is refused, unless just that was asked about.
 *
 * `support` is "not asked" in every claim that comes from here.
 * @param {object} input
 * @param {unknown} input.items as the model returned them:
 *   `{ slot, sentences, claim, value?, unit?, year?, place?, thing? }`
 * @param {Page} input.page `live`: an entry of a register, asked for in this run
 * @param {string} input.text of the page, as it is stored
 * @param {Unit[]} input.sentences `splitSentences(text)`, all of them, even when the model read only a part
 * @param {Brief} input.brief
 * @param {number} input.nextId number of the first new claim
 * @param {Guard} [input.guard] another one only in tests
 * @returns {{ claims: Claim[], refused: Array<{ why: string, item: unknown }>,
 *   replaced: Array<{ id: string, said: string, problems: string[] }> }} `why` can be shown to a reader; `problems`:
 *   what was hard, such as "number: 9 million"
 */
export function bindClaims({ items, page, text: pageText, sentences, brief, nextId, guard = realGuard }) {
  /** @type {ReturnType<typeof bindClaims>} */
  const result = { claims: [], refused: [], replaced: [] };
  const lang = languageOf(pageText);
  // The manual of a program often names it in the address only.
  const site = URL.canParse(page.url) ? `(${new URL(page.url).hostname})` : '';
  const ownTitle = titleOf(page, brief.question);
  const title = [ownTitle, site].filter((part, i) => part !== '' && (i === 0 || site !== `(${ownTitle})`)).join(' ');
  const seen = new Set();
  const most = listOf(brief) ? MAX_CLAIMS_OF_LIST : MAX_CLAIMS;
  const all = (Array.isArray(items) ? items : []).map((item) => ({ item, fields: readItem(item) }));
  const known = [...new Set(all.flatMap(({ fields }) => (fields
    && (givenThing(fields, findSlot(brief, fields.slot)?.slot) || fields.thing)) || []))]
    .filter((name) => canBeName(name) && isNamedIn(name, `${title}\n${pageText}`));
  for (const { item, fields } of all) {
    const refuse = (/** @type {string} */ why) => void result.refused.push({ why, item });
    const point = fields && findSlot(brief, fields.slot);
    if (!fields || !point) { refuse('it fits none of the points we looked for'); continue; }
    const isOnList = point.slot.kind === 'list';
    const named = thatAnswer(sentences, fields.sentences, point.slot);
    if (named.length === 0 && fields.sentences.length > 0) { refuse(ONLY_KEYWORDS); continue; }
    const { numbers, quote, text: asRead, heading } = shortQuote(pageText, sentences,
      isOnList && page.live ? withDescription(sentences, named) : named);
    if (quote === '') { refuse('the sentences it rests on do not exist'); continue; }
    const context = contextOf(sentences, numbers, title);
    const above = context.split('\n').slice(title === '' ? 0 : 1);
    if (!isAboutOrders(brief.question) && isForProgram(asRead, above)) { refuse(TO_A_PROGRAM); continue; }
    const isAboutThing = isOnList || point.slot.of !== undefined;
    const said = withFullName(fields.claim, {
      units: sentences, numbers, title: ownTitle, question: brief.question, isOfList: isAboutThing,
    });
    const given = givenThing(fields, point.slot);
    if (jumpsToAnother(given, { units: sentences, numbers, known, lang })) { refuse(TWO_THINGS); continue; }
    // One sentence can name three things of a list.
    const mark = [point.slot.id, given, said || quote].join('\n').toLowerCase();
    if (seen.has(mark)) { refuse('the page had said it already'); continue; }
    if (result.claims.length >= most) { refuse('the page had said enough already'); continue; }
    const isWording = /\p{L}/u.test(said) && said.length <= MAX_TEXT;
    const { ok, problems } = isWording
      ? guard(said, asRead, { context, page: `${pageText}\n${page.url}`, lang })
      : { ok: false, problems: [] };
    // "The city has 24,171 inhabitants" does not show that it is the Paris in Texas.
    const hasFullName = said !== fields.claim;
    if (!ok && (hasFullName || !canStandIn(point, asRead, lang, above.join('\n'))
      || nameNotThere(said, brief.question, `${context}\n${asRead}`))) { refuse('the page does not say it'); continue; }
    seen.add(mark);
    const id = `C${nextId + result.claims.length}`;
    if (!ok) {
      const why = problems.filter(({ hard }) => hard).map(({ kind, words: what }) => `${kind}: ${what}`);
      result.replaced.push({ id, said, problems: why });
    }
    const text = ok ? said : quote;
    const thing = isAboutThing
      ? settleThing(given, { page, title: ownTitle, text, units: sentences, numbers, known, lang }) : '';
    const value = valueOf(fields, point.slot, {
      text: ok ? said : asRead, lang: ok ? languageOf(said) ?? lang : lang, quote: asRead, quoteLang: lang,
    }, { thing, names: [thing, ownNameOf(page)], known, isQuote: !ok });
    const isIn = (/** @type {string} */ wanted) => stands(wanted, asRead, lang);
    const doubts = doubtsOfThing({
      units: sentences, numbers, title: ownTitle, thing, question: brief.question, lang,
    });
    const shown = readableRows(sentences, numbers);
    const asOf = asOfOf({
      page, heading, text: `${text} ${value.value ?? ''} ${asRead}`, question: brief.question, today: brief.today,
    });
    /** @type {Claim} */
    const claim = {
      id, slot: point.slot.id, text, ...value,
      ...(isIn(fields.year) && { year: fields.year }), ...(isIn(fields.place) && { place: fields.place }),
      page: page.id, sentences: numbers, quote, context, signs: [...(ok ? signsOf(problems) : []), ...doubts], lang,
      isQuote: !ok, support: 'not asked', ...(thing && { thing }), ...(shown && { shown }), ...(asOf && { asOf }),
    };
    result.claims.push(claim);
  }
  return result;
}

/**
 * The quote for the sentences that a model named, no longer than a reader can compare.
 * @param {string} text
 * @param {Unit[]} units
 * @param {number[]} named
 */
function shortQuote(text, units, named) {
  const wanted = [...new Set(named)].filter((n) => units[n - 1]).slice(0, MAX_SENTENCES);
  let found = quoteOf(text, units, withHeadings(units, wanted));
  while (wanted.length > 1 && found.quote.length > MAX_QUOTE) {
    wanted.pop();
    found = quoteOf(text, units, withHeadings(units, wanted));
  }
  return found;
}

/** @param {unknown} item */
function readItem(item) {
  if (item === null || typeof item !== 'object') return null;
  const fields = /** @type {Record<string, unknown>} */ (item);
  const text = (/** @type {string} */ name) => {
    const value = fields[name];
    return typeof value === 'string' || typeof value === 'number' ? String(value).replace(/\s+/g, ' ').trim() : '';
  };
  const list = Array.isArray(fields.sentences) ? fields.sentences : [fields.sentences];
  return {
    slot: text('slot').toUpperCase(),
    sentences: list.map((n) => Number(String(n).replace(/[^\d-]/g, '') || Number.NaN)),
    // The model likes to add the numbers of the sentences to its text.
    claim: text('claim').replace(/\s*\[\d+(?:,\s*\d+)*\]/g, '').trim(),
    value: text('value'), unit: text('unit'), year: text('year'), place: text('place'), thing: text('thing'),
  };
}

/**
 * The thing that the model names. Some models give the name as the value, as they do for every other point.
 * @param {{ thing: string, value: string }} fields
 * @param {Slot} [slot]
 */
function givenThing({ thing, value }, slot) {
  if (slot?.kind === 'list') return thing || value;
  return slot?.of === undefined ? '' : thing;
}

/* ───────────── the same, or not ───────────── */

/** Who is quoted first when several say the same. @type {readonly import('./shapes.js').SourceClass[]} */
const BEST_FIRST = ['authority', 'study', 'data', 'maker', 'reference', 'press', 'unknown', 'community', 'shop'];

/**
 * Puts claims together that say the same about the same slot. A claim has to agree with every member of a group.
 * Withdrawn papers stay visible, but are no evidence. In a list two programs with the same licence are two statements,
 * and whatever says that a thing is on the list says the same.
 * @param {Claim[]} claims
 * @param {Page[]} pages
 * @param {Brief} brief
 * @returns {ClaimGroup[]}
 */
export function mergeClaims(claims, pages, brief) {
  /** @type {Claim[][]} */
  const groups = [];
  const things = thingsOf(brief, claims, pages);
  for (const claim of claims) {
    if (claim.support === 'no') continue;
    const { kind, ask } = slotOf(brief, claim.slot);
    const thing = things.get(claim.id);
    const group = groups.find((members) => members.every((other) =>
      other.slot === claim.slot && things.get(other.id) === thing && ((kind === 'list' && Boolean(thing))
        || (sameContext(other, claim, kind) && compareClaims(other, claim, kind, ask) === 'same'))));
    if (group) group.push(claim);
    else groups.push([claim]);
  }
  const pageOf = new Map(pages.map((page) => [page.id, page]));
  return groups.map((members, i) => {
    const thing = things.get(members[0].id);
    const sound = members.flatMap(({ page }) => pageOf.get(page) ?? [])
      .filter(({ warning }) => warning !== 'withdrawn');
    return {
      id: `G${i + 1}`, slot: members[0].slot, lead: leadOf(members, pageOf).id, claims: members.map(({ id }) => id),
      origins: independentOrigins(sound), classes: [...new Set(sound.map((page) => page.class))],
      newest: sound.flatMap(({ date }) => date ?? []).sort().at(-1) ?? null, ...(thing !== undefined && { thing }),
    };
  });
}

/** @param {Claim[]} members @param {Map<string, Page>} pageOf */
function leadOf(members, pageOf) {
  const rank = (/** @type {Claim} */ { page, support, isQuote }) => {
    const { warning, class: kind } = pageOf.get(page) ?? { warning: '', class: 'unknown' };
    return [warning === 'withdrawn', support !== 'all', isQuote, BEST_FIRST.indexOf(kind)].map(Number);
  };
  return members.toSorted((a, b) => {
    const [x, y] = [rank(a), rank(b)];
    const at = x.findIndex((value, i) => value !== y[i]);
    return at === -1 ? 0 : x[at] - y[at];
  })[0];
}
