// @ts-check
/** Reading: one page in each call, and claims that rest on numbered sentences of that page. */
import { words } from './agreement.js';
import { bindClaims } from './claims.js';
import { callsLeft } from './budget.js';
import { isAboutOrders, ordersIn, titleOf } from './guard-orders.js';
import { askModel, listIn } from './model.js';
import { passagesFor } from './passages.js';
import { readPrompt } from './prompts.js';
import { shorten } from './safe-text.js';

/**
 * @typedef {import('./shapes.js').Claim} Claim
 * @typedef {import('./shapes.js').Slot} Slot
 * @typedef {import('./study.js').Document} Document
 * @typedef {import('./study.js').Study} Study
 */

const MAX_CHARS = 30_000;
/** For a model that takes less. */
const FEWER_CHARS = 12_000;
const ITEMS = 6;
/** A page can hold a whole list, with several facts about each entry. */
const ITEMS_OF_LIST = 24;
const TITLE = 80;
/** So many pages are given to another model in the end. */
const SECOND_LOOKS = 4;
/** So much of an open point has to stand in one place of a page, or in its title. */
const ENOUGH_WORDS = 1 / 3;
export const NOT_READ = 'the language model gave no usable answer for this page';

/** What the model is told about the form of an answer. @type {Record<import('./shapes.js').SlotKind, string>} */
const FORMS = {
  number: ' (a number)', date: ' (a date)', name: ' (a name)', 'yes or no': ' (yes or no; value: "yes" or "no")',
  list: ' (a list: one item for each single thing, so five things are five items)',
  explanation: '',
};

/**
 * Reads documents one after the other, as long as calls are left. One that was read before is read for new points only.
 * @param {Study} study
 * @param {Document[]} documents
 * @param {Slot[]} slots what is still open
 * @param {{ key: string, role?: import('../../types.js').Role, percent: (share: number) => number }} options
 */
export async function readPages(study, documents, slots, { key, role = 'fast', percent }) {
  const { desk, brief } = study;
  for (const [i, document] of documents.entries()) {
    if (callsLeft(desk.budget, 'read') === 0) break;
    const { page, text, units, readFor } = document;
    const open = slots.filter(({ id }) => !readFor.has(id));
    if (open.length === 0) continue;
    const points = open.map(pointLine);
    const wanted = [brief.question, ...open.map(({ ask }) => ask)];
    const isList = open.some(({ kind, of }) => kind === 'list' || of !== undefined);
    const nextId = numberAfter(study.claims);
    const read = await askModel(desk, {
      key: `${key}:${i + 1}`, stage: 'read', role, purpose: 'research.deep.read',
      doing: `Reading ${i + 1} of ${documents.length}: ${shorten(page.title || page.url, TITLE)}`,
      percent: percent(i / documents.length),
      prompt: (before) => readPrompt({
        question: brief.question, title: titleOf(page, brief.question),
        points, items: isList ? ITEMS_OF_LIST : ITEMS, isList,
        lines: withoutOrders(passagesFor(units, wanted, before?.tooLong ? FEWER_CHARS : MAX_CHARS), brief.question),
      }),
      use: (value) => {
        const found = listIn(value, 'items');
        if (!found || (found.length === 0 && !isEmptyList(value))) return null;
        const { claims, refused } = bindClaims({ items: found, page, text, sentences: units, brief, nextId });
        return { claims, refused: refused.map(({ why }) => why) };
      },
    });
    if (!read) {
      if (!study.documents.includes(document)) study.failed.push({ url: page.url, why: NOT_READ });
      continue;
    }
    for (const { id } of open) readFor.add(id);
    if (!study.documents.includes(document)) study.documents.push(document);
    study.claims.push(...read.claims);
    study.dropped.push(...read.refused);
  }
}

/**
 * A model overlooks answers, most of all in tables, and says that the page has none; asked again it says the same. So
 * the calls for reading that are left in the end go to pages that gave nothing although an open point is spoken of,
 * and another model reads them.
 * @param {Study} study
 * @param {Slot[]} slots what is still open
 * @param {number} percent
 */
export async function lookAgain(study, slots, percent) {
  const hasGiven = new Set(study.claims.map(({ page }) => page));
  const asked = slots.map(({ ask }) => [...new Set(words(ask))]);
  const best = study.documents.filter(({ page }) => !hasGiven.has(page.id))
    .map((document) => ({ document, share: Math.max(0, ...asked.map((wanted) => shareIn(document, wanted))) }))
    .filter(({ share }) => share >= ENOUGH_WORDS).toSorted((a, b) => b.share - a.share).slice(0, SECOND_LOOKS)
    .map(({ document }) => document);
  for (const { readFor } of best) for (const { id } of slots) readFor.delete(id);
  await readPages(study, best, slots, { key: 'deep:again:read', role: 'review', percent: () => percent });
}

/**
 * How much of what is wanted stands in one place of a page: a sentence or row, with what stands over it.
 * @param {Document} document
 * @param {string[]} wanted
 */
function shareIn({ page, units }, wanted) {
  const title = words(page.title);
  const said = units.map(({ text }) => words(text));
  const shares = units.map(({ head, under }, i) => {
    const place = new Set([...title, ...said[i], ...(head ? said[head - 1] : []), ...(under ? said[under - 1] : [])]);
    return wanted.filter((word) => place.has(word)).length / Math.max(1, wanted.length);
  });
  return Math.max(0, ...shares);
}

/** @param {Slot} slot */
const formOf = ({ kind, about, of }) => (about === 'premise'
  ? ' (yes or no; a page that says how it really is answers this too: then the claim says that. value: "yes" or "no")'
  : FORMS[kind] + (of ? ' (for each thing of the list)' : ''));

/** An open point, as the model reads it. @param {Slot} slot */
export const pointLine = (slot) => `${slot.id}: ${slot.ask}${formOf(slot)}`;

/**
 * What a page has for its readers. Sentences that speak to a language model would take the place of a real answer.
 * @param {string} lines "[12] text", one in each line
 * @param {string} question which may be about just such sentences
 */
export function withoutOrders(lines, question) {
  if (isAboutOrders(question)) return lines;
  const all = lines.split('\n');
  const areOrders = ordersIn(all.map((line) => line.replace(/^\[\d+\] /, '')));
  return all.filter((_, i) => !areOrders[i]).join('\n');
}

/** "Nothing here" is an answer; a list of something else is none. @param {unknown} value */
const isEmptyList = (value) => {
  const items = Array.isArray(value) ? value : /** @type {{ items?: unknown }} */ (value).items;
  return Array.isArray(items) && items.length === 0;
};

/** @param {Claim[]} claims */
const numberAfter = (claims) => 1 + Math.max(0, ...claims.map(({ id }) => Number(id.slice(1))));
