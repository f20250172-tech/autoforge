// @ts-check
/** Where the sources do not agree, and what the fields of their claims tell about the reason. */
import {
  amountOf, areOtherCases, compareClaims, differentPlace, differentTime, differentUnit,
} from './agreement.js';
import { conditionOf, isShownByDate } from './conditions.js';
import { readableDate } from './facts.js';
import { languageOf } from './language.js';
import { frameOf } from './phrases.js';
import { shownQuote } from './rows.js';
import { siteOf } from './source-class.js';

/**
 * @typedef {import('./shapes.js').Brief} Brief
 * @typedef {import('./shapes.js').Claim} Claim
 * @typedef {import('./shapes.js').ClaimGroup} ClaimGroup
 * @typedef {import('./shapes.js').Conflict} Conflict
 * @typedef {import('./shapes.js').Page} Page
 * @typedef {import('./shapes.js').Slot} Slot
 */

/** Here a new page takes back an old one. Two studies, or two comments, stand side by side. */
const REPLACING = new Set(['authority', 'data', 'maker', 'reference', 'press']);

/** @param {Brief} brief @param {string} id */
export function findSlot(brief, id) {
  for (const part of brief.parts) {
    const slot = part.slots.find((candidate) => candidate.id.toUpperCase() === id);
    if (slot) return { slot, part };
  }
  return null;
}

/** @param {Brief} brief @param {string} id @returns {Slot} */
export const slotOf = (brief, id) => findSlot(brief, id.toUpperCase())?.slot
  ?? { id, kind: 'explanation', ask: '', key: false, maxAgeMonths: null };

/**
 * Where groups of one slot do not agree. What the fields explain gets its sentence here; the rest is `open`.
 * @param {ClaimGroup[]} groups
 * @param {Page[]} pages
 * @param {Claim[]} claims
 * @param {Brief} brief
 * @returns {Conflict[]} at most one of each sort for a slot, the open one first
 */
export function conflictsOf(groups, pages, claims, brief) {
  const phrases = frameOf(languageOf(brief.question));
  const claimOf = new Map(claims.map((claim) => [claim.id, claim]));
  const pageOf = new Map(pages.map((page) => [page.id, page]));
  /** @type {Voice[]} */
  const voices = groups.filter(({ classes }) => classes.length > 0).map((group) => ({
    group, lead: /** @type {Claim} */ (claimOf.get(group.lead)),
    origins: new Set(group.claims.flatMap((id) => pageOf.get(claimOf.get(id)?.page ?? '')?.origin ?? [])),
    newest: group.claims.flatMap((id) => pageOf.get(claimOf.get(id)?.page ?? '') ?? [])
      .find(({ date, warning }) => date !== null && date === group.newest && warning !== 'withdrawn') ?? null,
  }));
  // The heights of two towers do not contradict each other.
  const pointOf = (/** @type {ClaimGroup} */ { slot, thing = '' }) => `${slot} ${thing}`;
  return [...new Set(voices.map(({ group }) => pointOf(group)))].flatMap((point) => {
    const ofSlot = voices.filter(({ group }) => pointOf(group) === point);
    const { slot, thing } = ofSlot[0].group;
    const wanted = slotOf(brief, slot);
    const { kind, ask } = wanted;
    // Several answers are what a list asks for, and what is about an unknown thing contradicts nobody.
    if (kind === 'list' || thing === '') return [];
    // The last version and the last change of the code are two events. Each of them shows that somebody is at work.
    if (kind === 'date' && isShownByDate(conditionOf(wanted, brief.question))) return [];
    /** @type {Map<Conflict['likely'], Set<Voice>>} */
    const found = new Map([['open', new Set()]]);
    for (const [i, a] of ofSlot.entries()) {
      for (const b of ofSlot.slice(i + 1)) {
        if (compareClaims(a.lead, b.lead, kind, ask) !== 'different') continue;
        let likely = reasonOf(a, b, kind);
        if (likely === 'open' || likely === 'replaced') {
          if (areOtherCases(a.lead, b.lead, ask)) continue;
          if (isWithin(a, b, ofSlot)) {
            if (![...a.origins].some((origin) => b.origins.has(origin))) continue;
            likely = 'one page';
          }
        }
        found.set(likely, (found.get(likely) ?? new Set()).add(a).add(b));
      }
    }
    return [...found].filter(([, set]) => set.size > 0).map(([likely, set]) => {
      const involved = ofSlot.filter((voice) => set.has(voice));
      const sentence = explain(likely, involved, kind, phrases);
      return { slot, groups: involved.map(({ group }) => group.id), likely, sentence, ...(thing && { thing }) };
    });
  });
}

/**
 * @typedef {{ group: ClaimGroup, lead: Claim, newest: Page | null, origins: Set<string> }} Voice `newest`: the page
 *   with the newest date
 */

/**
 * @param {Voice} a
 * @param {Voice} b
 * @param {import('./shapes.js').SlotKind} kind
 * @returns {Conflict['likely']}
 */
function reasonOf(a, b, kind) {
  if (differentUnit(a.lead, b.lead)) return 'other unit';
  if (differentTime(a.lead, b.lead, kind)) return 'other time';
  if (differentPlace(a.lead, b.lead)) return 'other place';
  // A page that gives a rule and its exception, or two settings, does not contradict itself.
  if (new Set([...a.origins, ...b.origins]).size === 1) return 'one page';
  return a.newest && b.newest && replaces(a.newest, b.newest) ? 'replaced' : 'open';
}

/**
 * Whether one of two answers lies between those that the other page gives itself: a washing machine of 44 dB in one
 * programme and 49 dB in another one is not contradicted by a page that says 46 dB.
 * @param {Voice} a
 * @param {Voice} b
 * @param {Voice[]} all of the same point
 */
function isWithin(a, b, all) {
  const isBetween = (/** @type {Voice} */ one, /** @type {Voice} */ other) => {
    const cases = all.filter(({ origins }) => [...other.origins].some((origin) => origins.has(origin)))
      .map(({ lead }) => amountOf(lead));
    const amount = amountOf(one.lead);
    return cases.length > 1 && Math.min(...cases) <= amount && amount <= Math.max(...cases);
  };
  return !differentUnit(a.lead, b.lead) && (isBetween(a, b) || isBetween(b, a));
}

/**
 * Whether one of two pages takes back the other: the same sort of source, or the same site, and plainly newer.
 * @param {Page} a
 * @param {Page} b
 */
function replaces(a, b) {
  const site = (/** @type {Page} */ { url }) => (URL.canParse(url) ? siteOf(new URL(url).hostname) : url);
  const alike = REPLACING.has(a.class) && REPLACING.has(b.class) && (a.class === b.class || site(a) === site(b));
  return alike && isNewer(String(a.date), String(b.date)) !== isNewer(String(b.date), String(a.date));
}

/** As far as both dates are known: April 2024 is not newer than 2024. @param {string} a @param {string} b */
function isNewer(a, b) {
  const length = Math.min(a.length, b.length);
  return a.slice(0, length) > b.slice(0, length);
}

/**
 * @param {Conflict['likely']} likely
 * @param {Voice[]} voices
 * @param {import('./shapes.js').SlotKind} kind
 * @param {import('./phrases.js').Phrases} phrases
 */
function explain(likely, voices, kind, { disagree, lang }) {
  const what = kind === 'number' ? disagree.numbers : disagree.answers;
  const list = (/** @type {Voice[]} */ some, /** @type {(voice: Voice) => string} */ note) =>
    some.map((voice) => `${readableValue(voice.lead)}${note(voice)}`).join(', ');
  if (likely === 'other unit') return disagree.units(list(voices, () => ''));
  if (likely === 'other time') {
    const inOrder = voices.toSorted((a, b) => String(a.lead.year).localeCompare(String(b.lead.year)));
    const years = list(inOrder, ({ lead }) => ` (${lead.year ?? disagree.noYear})`);
    return disagree.times(what, years);
  }
  if (likely === 'other place') {
    const places = list(voices, ({ lead }) => ` (${lead.place ?? disagree.noPlace})`);
    return disagree.places(what, places);
  }
  if (likely === 'one page') return disagree.onePage(list(voices, () => ''));
  if (likely === 'open') return '';
  const day = (/** @type {Voice} */ { newest }) => readableDate(String(newest?.date), lang);
  const [first, ...older] = voices.toSorted((a, b) =>
    (isNewer(String(a.newest?.date), String(b.newest?.date)) ? -1 : 1));
  return disagree.replaced(day(first), readableValue(first.lead),
    older.map((voice) => `${readableValue(voice.lead)} (${day(voice)})`));
}

/** @param {Claim} claim */
export function readableValue(claim) {
  const { value, unit, text, isQuote } = claim;
  if (!value) return `“${isQuote ? shownQuote(claim) : text}”`;
  return unit === '%' ? `${value}%` : [value, unit].filter(Boolean).join(' ');
}
