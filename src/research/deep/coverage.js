// @ts-check
/**
 * What is known by now, how sure it is, and whether to search on.
 *
 * How sure an answer is follows from its sources and never from what a model feels: models say "certain" about
 * everything.
 */
import { independentOrigins } from './copies.js';
import { readableDate } from './facts.js';
import { languageOf } from './language.js';
import { decides } from './names.js';
import { frameOf } from './phrases.js';
import { missingParts } from './point-parts.js';
import { SIZES } from './shapes.js';
import { speakerOf } from './source-class.js';
import { listOf, sortRows } from './things.js';

/**
 * @typedef {import('./shapes.js').Brief} Brief
 * @typedef {import('./shapes.js').Claim} Claim
 * @typedef {import('./shapes.js').ClaimGroup} ClaimGroup
 * @typedef {import('./shapes.js').Page} Page
 * @typedef {import('./shapes.js').SlotState} SlotState
 * @typedef {import('./shapes.js').Slot} Slot
 * @typedef {import('./shapes.js').SourceClass} SourceClass
 * @typedef {'register' | 'project' | ''} Decider the place itself that decides something, see `decides`
 * @typedef {object} Support
 * @property {Page[]} all
 * @property {Page[]} usable
 * @property {number} origins
 * @property {SourceClass[]} reliable
 * @property {Decider} decider
 * @property {string} asOf the year, when all that says it stands on old pages; '' otherwise
 *
 * @typedef {SlotState} State
 */

/** One of these is enough. "maker" writes about its own product, which nobody knows better. The best first. */
const RELIABLE = /** @type {readonly SourceClass[]} */ (['authority', 'study', 'data', 'maker', 'reference']);
const INDEPENDENT = 2;
/** Two answers of these kinds are two values. Two texts may only be worded in different ways. */
const VALUES = new Set(['number', 'date', 'yes or no']);
/** The fewest calls that make a round: one that chooses, one that reads. */
const ROUND_CALLS = 2;

/**
 * @param {Brief} brief
 * @param {ClaimGroup[]} groups
 * @param {Page[]} pages
 * @param {Claim[]} claims
 * @returns {State[]} one for each slot of the brief
 */
export function coverageOf(brief, groups, pages, claims) {
  const phrases = frameOf(languageOf(brief.question));
  const claimOf = new Map(claims.map((claim) => [claim.id, claim]));
  const claimsOf = (/** @type {string[]} */ ids) => ids.flatMap((id) => claimOf.get(id) ?? []);
  const supportOf = (/** @type {string[]} */ ids, /** @type {Slot} */ slot, /** @type {string} */ about) =>
    supportFrom(claimsOf(ids), pages, slot, about, brief);
  const list = listOf(brief);
  const { rows, leftOut } = sortRows(brief, groups, claims, pages);
  // What is not counted on the list is no support for it. When nothing is left, it is what there is to say.
  const uncounted = new Set(rows.length > 0 ? leftOut.map(({ name }) => name) : []);
  /** @param {Slot} slot @returns {State} */
  const stateOf = (slot) => {
    const own = groups.filter(({ slot: id, thing = '' }) => id === slot.id && !uncounted.has(thing));
    const state = {
      slot: slot.id, key: slot.key, groups: own.map(({ id }) => id),
      claims: own.reduce((sum, group) => sum + group.claims.length, 0),
    };
    if (rows.length > 0 && slot.id === list?.things.id) {
      const each = rows.map(({ claims: ids, name }) => supportOf(ids, slot, name));
      const sure = each.filter(isSure).length;
      const many = each.filter(({ origins }) => origins >= INDEPENDENT).length;
      return {
        ...state, state: sure * 2 > rows.length ? 'filled' : 'thin', why: phrases.sure.things(rows.length, many),
        origins: Math.min(...each.map(({ origins }) => origins)),
      };
    }
    if (leftOut.length > 0 && rows.length === 0 && slot.id === list?.things.id) {
      const names = leftOut.map(({ name }) => name).join(', ');
      return { ...state, state: 'thin', why: phrases.list.noneFits(names), origins: 0 };
    }
    if (rows.length > 0 && slot.of === list?.things.id) {
      return { ...state, ...ofEachThing(slot, rows, supportOf, phrases) };
    }
    if (own.length === 0) return { ...state, state: 'empty', why: phrases.sure.nothing, origins: 0 };
    const about = `${brief.question} ${slot.ask}`;
    // A licence is no answer to "may I sell it?": what says neither yes nor no is shown, and the question stays open.
    const saying = slot.kind !== 'yes or no' ? own
      : own.filter(({ claims: ids }) => claimsOf(ids).some((claim) => saysYesOrNo(claim, about)));
    if (saying.length === 0) {
      return { ...state, state: 'thin', why: phrases.sure.noYesNo, origins: 0, undecided: true };
    }
    // Two explanations are never the same words. There all sources count together; for a number, a date or a name only
    // those that say the same. And where a register or a project decides, nothing else supports what it says.
    const alone = saying.map((group) => supportOf(group.claims, slot, about));
    const decided = alone.filter(({ decider }) => decider !== '');
    const together = decided.length === 0 && (slot.kind === 'explanation' || slot.kind === 'list');
    const best = together ? supportOf(saying.flatMap((group) => group.claims), slot, about)
      : bestSupport(decided.length > 0 ? decided : alone);
    // "Free for 14 days" is a yes that nobody may read without its limit.
    const isLimited = slot.kind === 'yes or no' && saying.every(({ claims: ids }) => claimsOf(ids)
      .every(({ value, isShortRight }) => !value || isShortRight === false));
    return {
      ...state, state: isSure(best) ? 'filled' : 'thin', origins: best.origins,
      why: reason(best, together, phrases) + (isLimited ? ` ${phrases.sure.limited}` : ''),
      ...(best.decider && { settled: true }),
    };
  };
  return brief.parts.flatMap(({ slots }) => slots).map((slot) => {
    const state = stateOf(slot);
    // What the question demands of a thing is one point of the program itself, whatever words it has.
    if (slot.condition) return state;
    const said = claims.filter(({ id }) =>
      groups.some((group) => state.groups.includes(group.id) && group.claims.includes(id)));
    return withMissingParts(state, missingParts(slot.ask, said), phrases);
  });
}

/** Whoever asks "was it closed in 2019?" asks about the past, and "will it open?" about what is planned. */
const ABOUT_PAST = /(?<!\p{L})(?:was|were|did|had|been|war|waren|wurden?|worden|hatten?)(?!\p{L})/iu;
const ABOUT_PLANS = /(?<!\p{L})(?:will|shall|going to|planned|wird|werden|soll|sollen|geplant)(?!\p{L})/iu;

/**
 * Whether a statement answers a question for yes or no. One that held once, or that is only planned, is no answer to
 * what holds today.
 * @param {Claim} claim
 * @param {string} about the question and the point
 */
const saysYesOrNo = ({ value = '', when }, about) => /^(?:yes|no)$/i.test(value)
  && (when !== 'past' || ABOUT_PAST.test(about)) && (when !== 'planned' || ABOUT_PLANS.test(about));

/**
 * One statement about the licence does not answer "licence and downloads".
 * @param {State} state
 * @param {string[]} parts of the point about which nothing was found
 * @param {import('./phrases.js').Phrases} phrases
 * @returns {State}
 */
function withMissingParts(state, parts, { and, sure }) {
  if (parts.length === 0) return state;
  const { settled: _, ...rest } = state;
  const named = parts.map((part) => `“${part}”`).join(` ${and} `);
  const lacks = { parts, isSure: state.state === 'filled' };
  return { ...rest, state: 'thin', why: `${state.why} ${sure.parts(named)}`, lacks };
}

/**
 * A fact that is asked for each thing of a list: how sure it is where it is known, and for which things it is not.
 * @param {Slot} slot
 * @param {import('./things.js').Row[]} rows
 * @param {(ids: string[], slot: Slot, about: string) => Support} supportOf
 * @param {import('./phrases.js').Phrases} phrases
 * @returns {Pick<SlotState, 'state' | 'why' | 'origins' | 'settled' | 'without'>}
 */
function ofEachThing(slot, rows, supportOf, { sure }) {
  const without = rows.filter(({ cells }) => !cells.has(slot.id)).map(({ name }) => name);
  const known = rows.flatMap(({ cells, name }) => ({ cell: cells.get(slot.id), name }))
    .flatMap(({ cell, name }) => (cell ? [{ cell, name }] : []));
  // Six euros here and eight there are two answers, and neither of them has two sources.
  const each = known.map(({ cell, name }) => bestSupport(
    (cell.groups.length > 0 ? cell.groups : [cell]).map(({ claims }) => supportOf(claims, slot, name))));
  if (each.length === 0) return { state: 'empty', why: sure.nothing, origins: 0, without };
  const deciders = [...new Set(each.map(({ decider }) => decider))].toSorted();
  const many = each.filter(({ origins }) => origins >= INDEPENDENT).length;
  const isOwnWord = many === 0 && each.every(({ reliable }) => reliable.length > 0
    && reliable.every((kind) => kind === 'maker'));
  const from = !deciders.includes('') ? sure.itself[deciders.join('')]
    : isOwnWord ? sure.eachMaker : sure.each(each.length, many);
  const differing = VALUES.has(slot.kind) ? known.filter(({ cell }) => cell.groups.length > 1).length : 0;
  const more = differing > 0 ? ` ${sure.differ(differing)}` : '';
  return {
    state: each.every(isSure) ? 'filled' : 'thin', without,
    why: `${sure.foundFor(each.length, rows.length)} ${from}${more}`,
    origins: Math.min(...each.map(({ origins }) => origins)), ...(!deciders.includes('') && { settled: true }),
  };
}

/**
 * What stands behind one statement.
 * @param {Claim[]} claims that say it
 * @param {Page[]} pages
 * @param {Slot} slot
 * @param {string} about the names that count as the thing itself
 * @param {Brief} brief
 * @returns {Support}
 */
function supportFrom(claims, pages, { ask, maxAgeMonths }, about, { today, question }) {
  const found = claims.flatMap(({ page: id, asOf = '', quote }) => {
    const entry = pages.find((candidate) => candidate.id === id);
    const page = entry && { ...entry, class: speakerOf(entry.class, quote) };
    // What a page says of the season 2011 is not newer because the page was looked at today.
    return page ? [{ page: isOld(asOf, today, question) ? { ...page, date: asOf } : page, asOf }] : [];
  });
  const all = found.map(({ page }) => page);
  const years = found.map(({ asOf }) => asOf).toSorted();
  const usable = all.filter(({ warning, date }) => warning !== 'withdrawn' && isRecent(date, maxAgeMonths, today));
  const reliable = RELIABLE.filter((kind) => usable.some((page) => page.class === kind));
  /** @type {Decider[]} */
  const deciders = usable.map((page) => decides(page, ask, about)).filter(Boolean);
  return {
    all, usable, origins: independentOrigins(usable), reliable, decider: deciders.sort().at(-1) ?? '',
    asOf: years.length > 0 && years.every((year) => isOld(year, today, question)) ? String(years.at(-1)) : '',
  };
}

/** So many years ago a page is no witness for today any more. */
const OLD_YEARS = 2;

/**
 * @param {string} year of a page, or ''
 * @param {string} today
 * @param {string} question who asks for that year wants no other
 */
const isOld = (year, today, question) => year !== '' && Number(today.slice(0, 4)) - Number(year) >= OLD_YEARS
  && !question.includes(year);

/** @param {Support[]} each of several statements, one or more @returns {Support} */
const bestSupport = (each) => each.toSorted((a, b) =>
  Number(a.asOf !== '') - Number(b.asOf !== '')
    || Math.sign(b.reliable.length) - Math.sign(a.reliable.length) || b.origins - a.origins)[0];

/** @param {Support} support */
const isSure = ({ reliable, origins, decider, asOf }) =>
  asOf === '' && (decider !== '' || reliable.length > 0 || origins >= INDEPENDENT);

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
 * @param {Support} found
 * @param {boolean} together they are about the same point, but not of one voice
 * @param {import('./phrases.js').Phrases} phrases
 */
function reason({ all, usable, origins, reliable, decider, asOf }, together, phrases) {
  const { and, aSource, lang, numbers, sure } = phrases;
  // What else speaks for it matters less than that it may be out of date.
  if (asOf !== '') return sure.asOf(asOf);
  const inWords = (/** @type {number} */ n) => numbers[n] ?? String(n);
  const best = reliable.slice(0, 2).map((kind) => aSource[kind]);
  if (decider !== '' && origins < INDEPENDENT) return sure.itself[decider];
  if (best.length > 0) {
    if (origins < INDEPENDENT && reliable.every((kind) => kind === 'maker')) return sure.maker;
    return origins >= INDEPENDENT ? sure.well(inWords(origins), best.join(` ${and} `), together) : sure.once(best);
  }
  if (origins >= INDEPENDENT) return sure.several(inWords(origins), together);
  if (usable.length === 1) return sure.one(aSource[usable[0].class]);
  if (usable.length > 1) return sure.copies(inWords(usable.length), aSource[usable[0].class]);
  const sound = all.filter(({ warning }) => warning !== 'withdrawn');
  if (sound.length === 0) return sure.withdrawn;
  const newest = sound.flatMap(({ date }) => date ?? []).sort().at(-1);
  return newest ? sure.old(readableDate(newest, lang)) : sure.undated;
}

/**
 * Whether another round of searching is worth it. The first search is written before anything is known about the
 * subject, so there is a second one, unless every point has independent sources or comes from the place that decides
 * it.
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
  if (before === null) return coverage.length > 0 && !coverage.some(isOpen) ? 'write' : 'search';
  const open = coverage.filter(({ key, state, without = [] }) => key && (state !== 'filled' || without.length > 0));
  const gained = open.some((now) => {
    const then = before.find(({ slot }) => slot === now.slot);
    return !then || then.state !== now.state || then.claims < now.claims || then.origins < now.origins;
  });
  return gained ? 'search' : 'write';
}

/**
 * Whether more sources would help: nothing sure is known, or only one source says it that does not decide it.
 * @param {SlotState} state
 */
export const isOpen = ({ state, origins, settled = false, without = [] }) =>
  state !== 'filled' || without.length > 0 || (!settled && origins < INDEPENDENT);
