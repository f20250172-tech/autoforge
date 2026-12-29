// @ts-check
/**
 * What a question for a list demands of every thing on it: "actively maintained", "free", "for Windows".
 *
 * A search finds things that fit the subject, and whether they fit the condition is seen only from a fact about each of
 * them. Code judges what is plain: a source that calls the thing ended, a "no" that the checking call confirmed, or a
 * last change that lies years back. Everything else is shown to the reader and stays on the list.
 *
 * What a source says about the state of a thing comes before every day: a project that was archived last week was also
 * changed last week. And a day shows that something goes on only when it is the day of a change, and has come.
 */
import { words } from './agreement.js';
import { factsIn, isoOf } from './facts.js';
import { IS, NOT, NOW, anyOf, first, withoutFalseNot } from './guard-words.js';

/**
 * @typedef {import('./shapes.js').Claim} Claim
 * @typedef {import('./shapes.js').Page} Page
 * @typedef {import('./shapes.js').Slot} Slot
 *
 * @typedef {'archived' | 'inactive' | 'deprecated' | 'withdrawn'} End what the entry of a thing says of its state
 * @typedef {{ claim: Claim, date: string }} Day
 * @typedef {{ verdict: 'fits' | 'open' } | { verdict: 'fails', claim: Claim, date: string, isEnded: boolean }} Verdict
 *   `open`: nobody can tell. `claim`: what shows that it fails; `date`: the newest day, '' when it is not the reason;
 *   `isEnded`: the claim says that the thing itself has ended
 */

/** Without a change for so long nobody calls a project active. The report names this limit. */
export const ACTIVE_MONTHS = 12;

/** Conditions that a date answers: something still goes on. */
const GOES_ON = /maintain|activ|aktiv|gepflegt|gewartet|weiterentwickelt|developed|alive|up[- ]to[- ]date|aktuell/iu;
/** The fact that shows it. */
const LAST_CHANGE =
  /\b(?:last|latest|newest|most recent)\b.*\b(?:change|commit|release|version|update|activity)|\bletzte|\bzuletzt/iu;
/** A statement about a change or a version. The day of a birthday, an end or a prize shows nothing. */
const IS_CHANGE = new RegExp('chang|commit|updat|releas|version|publish|upload|modifi|änder|aktualisier|veröffentlich'
  + '|erschien|überarbeit|(?<![\\p{L}\\d.])v?\\d+\\.\\d+', 'iu');
/** Words for the end of a thing. A second line only: the checking call knows more of them. */
const ENDS = anyOf(`archived|deprecated|discontinued|abandoned|inactive|unmaintained|retired|obsolete|defunct|given up
  shut(?:s|ting)? down|clos(?:ed|es|ing) down|torn down|demolished|end of life|(?:was|were|been|has|is) ended|ended
  archiviert|inaktiv|eingestellt|aufgegeben|abgekündigt|beendet|stillgelegt|abgerissen`);
const CLOSED = anyOf('closed|shut|geschlossen|schloss|dichtgemacht');
const NO = /^(?:no|nein|false|none|keine?)\b/iu;
const YES = /^(?:yes|ja|true)\b/iu;

/** What a question does not want: "without an account", "free of ads", "ad-free". */
const UNWANTED = new RegExp(`(?:${NOT.source})[^,;.?]*|(?<=free|frei) (?:of|from|von) [^,;.?]*`
  + '|\\p{L}+(?=-(?:free|frei))', 'giu');

/** Here another thought begins: "needs no database and turns notes into a website". */
const CLAUSE = /[,;:.!?()]+(?:\s|$)|(?<!\p{L})(?:and|or|but|because|und|oder|aber|sondern|weil)(?!\p{L})/iu;
/** What may stand between a "not" and the very word that it denies: "is no longer actively maintained". */
const BETWEEN = new Set(`a an any the its their in on at for of to with longer more actively currently own public real
  have had offer include contain provide support
  ein eine einen einem einer der die das den dem im in am mehr länger aktiv derzeit eigene eigenes eigenen mit für
  von`.split(/\s+/));
/** What may follow the denied word. "No date library needed" denies a library, and says nothing against dates. */
const BEHIND = new Set(`any anymore yet there here now today since from as by dort hier heute jetzt seit aus
  whatsoever`.split(/\s+/));
/** "No pool has a larger sauna than the Northbath" says no of all others. */
const COMPARES = anyOf('than|as|like|other|another|except|als|wie|ander\\p{L}*|außer');
/** A German sentence with its "nicht" at the end denies that there is something: "gibt es dort nicht". */
const EXISTS = anyOf('gibt|gab|hat|haben|besitzt|bietet|führt|ist|sind|verfügt');

/**
 * The condition that a fact of a list shows, in the words of the question.
 * @param {Slot} slot
 * @param {string} question
 * @returns {string} '' when it is a fact like any other
 */
export function conditionOf({ condition = '', kind, ask, label = '' }, question) {
  if (condition !== '' || kind !== 'date' || !LAST_CHANGE.test(`${ask}\n${label}`)) return condition;
  // A plan that does not mark it asks for the day all the same.
  return /(?:\p{L}+ly )?(?:maintained|developed|active)|(?:aktiv |noch )?(?:gepflegt|gewartet|weiterentwickelt)/iu
    .exec(question)?.[0] ?? '';
}

/** Whether a date shows the condition, so that the report names the limit. @param {string} condition */
export const isShownByDate = (condition) => GOES_ON.test(condition);

/* ───────────── what a source says about the state ───────────── */

/** @type {Array<[End, RegExp]>} */
const STATES = [
  ['archived', /\barchived\b/i], ['inactive', /\binactive\b/i], ['deprecated', /\bdeprecated\b/i],
  ['withdrawn', /\b(?:withdrawn|yanked|removed)\b/i],
];
/** The entry of one version: "npmjs.com/package/name/v/1.2.3", "pypi.org/project/name/1.2.3". */
const OF_VERSION = /\/v\/[^/]+\/?$|\/project\/[^/]+\/[^/]+\/?$/i;

/**
 * What the entry of a project or a package says about its own state. Without a version in the address such an entry
 * speaks of the newest one, and when that one is not to be used any more, the thing is not either. A warning about ONE
 * old version says nothing about the thing.
 * @param {Pick<Page, 'kind' | 'url' | 'warning'>} page
 * @returns {End | ''}
 */
export function endOf({ kind, url, warning }) {
  if (kind !== 'repository' && kind !== 'package') return '';
  // The reason of the makers can speak of other things: 'deprecated on npm: "the old one was archived"'.
  const said = warning.replace(/"[^"]*"/g, ' ');
  const [state = ''] = STATES.find(([, word]) => word.test(said)) ?? [];
  return (state === 'deprecated' || state === 'withdrawn') && OF_VERSION.test(url) ? '' : state;
}

/**
 * The same with the place where it says so, for a question that is about just that: "why was X given up".
 * @param {{ page: Page, units: import('./sentences.js').Unit[] }} document
 * @returns {{ state: End, text: string, sentences: number[] } | null} `text`: as the entry says it; null when it says
 *   nothing of the kind
 */
export function ownStateIn({ page, units }) {
  const state = endOf(page);
  if (state === '') return null;
  const bare = (/** @type {string} */ text) => text.replace(/[\s."]+$/, '');
  const sentences = units.filter(({ text }) => text.length > 1 && page.warning.includes(bare(text))).map(({ n }) => n);
  return { state, text: page.warning, sentences };
}

/**
 * Whether a statement says that a thing has come to its end, or will. "Version 3 was discontinued" says it of a
 * version only.
 * @param {string} text
 * @param {RegExp[]} [ends]
 */
const saysEnd = (text, ends = [ENDS]) => !/version|release/iu.test(text) && withoutFalseNot(text).split(CLAUSE)
  .some((clause) => ends.some((words) => first(words, clause) !== '') && first(NOT, clause) === '');

/* ───────────── whether it fits ───────────── */

/**
 * What the statements about one fact of one thing tell about the condition.
 * @param {Slot} slot
 * @param {string} condition
 * @param {Claim[]} claims about this fact of this thing, from all sources
 * @param {string} today
 * @returns {Verdict}
 */
export function judge({ kind }, condition, claims, today) {
  const asked = wantedIn(condition);
  const denied = claims.find(({ isShortRight, text }) => isShortRight === undefined && deniesAsked(text, asked));
  const ended = isShownByDate(condition) ? claims.find(({ text }) => saysEnd(text)) ?? denied : undefined;
  if (ended) return { verdict: 'fails', claim: ended, date: '', isEnded: true };
  if (kind === 'yes or no') return judgeAnswers(claims, denied);
  if (kind !== 'date' || !isShownByDate(condition)) return { verdict: 'open' };
  const newest = newestDay(claims, today);
  if (!newest) return { verdict: 'open' };
  return monthsBetween(newest.date, today) > ACTIVE_MONTHS ? { verdict: 'fails', ...newest, isEnded: false }
    : { verdict: 'fits' };
}

/**
 * The model that reads easily takes "shows no ads" for a "no" to "free of ads". So only an answer that the checking
 * call confirmed decides, and without it nothing but a plain denial in the words of the statement.
 * @param {Claim[]} claims
 * @param {Claim | undefined} denied
 * @returns {Verdict}
 */
function judgeAnswers(claims, denied) {
  const settled = claims.filter(({ isShortRight, when }) =>
    isShortRight === true && when !== 'past' && when !== 'planned');
  const says = (/** @type {RegExp} */ word) => settled.find(({ value = '' }) => word.test(value));
  // Two sources that do not agree decide nothing.
  if (says(YES)) return { verdict: says(NO) ? 'open' : 'fits' };
  const no = says(NO) ?? denied;
  if (no) return { verdict: 'fails', claim: no, date: '', isEnded: false };
  return { verdict: 'open' };
}

/**
 * The newest day on which something was changed, as far as these statements say it for certain, and the statement with
 * it. What has not come yet, a date with two readings and the day of anything else show nothing.
 * @param {Claim[]} claims
 * @param {string} today
 * @returns {Day | null}
 */
export function newestDay(claims, today) {
  const days = claims.filter(showsChange).flatMap((claim) => factsIn(claim.value || claim.text, { lang: claim.lang })
    .dates.filter(({ year }) => year > 0).filter(({ at }, _, all) => new Set(all.filter((one) => one.at === at)
      .map(isoOf)).size === 1).map((date) => ({ claim, date: isoOf(date) })));
  return days.filter(({ date }) => !isAfter(date, today))
    .toSorted((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))[0] ?? null;
}

/**
 * Whether the day of a statement is that of a change, as the checking call or its own words say. The words are English
 * and German, so that in another language the day counts.
 * @param {Claim} claim
 */
const showsChange = ({ isShortRight, when, text, lang }) => isShortRight !== false && when !== 'planned'
  && (isShortRight === true || IS_CHANGE.test(text) || !/^(?:en|de)/.test(lang ?? 'en'));

/** Whether a day, a month or a year has not begun yet. @param {string} date @param {string} today both ISO */
export const isAfter = (date, today) => date > today.slice(0, date.length);

/**
 * The months between two days, one that has only begun counted as a whole one: a day more than a year is over the limit
 * of twelve. Of the first one only what is known counts: "2024" may be its last month.
 * @param {string} date ISO date, or year, or year and month
 * @param {string} today
 */
export function monthsBetween(date, today) {
  const [year, month = null, day = null] = date.split('-').map(Number);
  const [thisYear, thisMonth, thisDay] = today.split('-').map(Number);
  return (thisYear - year) * 12 + (month === null ? 0 : thisMonth - month) + (day !== null && thisDay > day ? 1 : 0);
}

/**
 * The words for what a question wants to be there. What it does not want is left out: a program "without an account" or
 * "free of ads" is just the one of which a source says "no account" and "no ads".
 * @param {string} text the question, or a condition in it
 * @returns {Set<string>}
 */
export const wantedIn = (text) => new Set(words(text.replace(UNWANTED, ' ')));

/**
 * Whether a statement plainly denies what is asked for: "The Harbour Pool has no sauna", where pools with a sauna are
 * wanted. The "not" has to stand directly at the word. "Never loses a job" is praise for a job queue, and "no other
 * pool has a larger sauna" is praise as well: what is not plain is left to the call that checks the statement.
 * @param {string} text
 * @param {Set<string>} asked the words of the question, as `wantedIn` gives them
 */
export function deniesAsked(text, asked) {
  return withoutFalseNot(text).split(CLAUSE).some((clause) => {
    const word = first(NOT, clause);
    if (word === '' || first(COMPARES, clause) !== '') return false;
    const at = clause.search(NOT);
    // "No-frills" is a word of its own.
    const behind = clause.slice(at + word.length);
    if (/^-\p{L}/u.test(behind)) return false;
    const said = behind.toLowerCase().split(/\s+/).filter(Boolean);
    const i = said.findIndex((one) => !BETWEEN.has(one));
    // German puts it last: "Eine Sauna gibt es dort nicht."
    if (i < 0) return first(EXISTS, clause) !== '' && words(clause.slice(0, at)).some((one) => asked.has(one));
    const [next, after = ''] = said.slice(i);
    const isAll = after === '' || BETWEEN.has(after) || BEHIND.has(after) || words(after).some((one) => asked.has(one));
    return isAll && words(next).some((one) => asked.has(one));
  });
}

/* ───────────── whether it holds today ───────────── */

/** Up to when something lasts: "until 2015" is over, "until 2031" is not. */
const UNTIL = /(?<!\p{L})(?:until|till|through|bis)(?: zum| zur| ins| the| end of| ende)*\s+$/iu;
/** "Formerly known as Plink" and "(formerly Plink)" tell an old name: the thing itself is still there. */
const NO_MORE = anyOf(`(?<!(?:is|are|was|were|be|been) )used to (?:have|be|run|own|offer|host)|no longer|nicht mehr
  (?<!\\()(?:formerly|früher|ehemals|einst)(?! (?:known|called|named|bekannt|genannt|als)(?!\\p{L}))`);
const COMES = anyOf(`will|plans?|planned|opens?|opening|is to|are to|to be built|wird|werden|soll|sollen|plant|planen
  geplant\\p{L}*|eröffnet|öffnet|entsteht`);
/** The same without a day, as long as nothing else is said: "has a sauna and plans to build another one". */
const PLANS = anyOf('plans? to|planned|plan(?:t|en) (?:ein\\p{L}*|den|die|das|für)|geplant');
const HAS = anyOf('(?:has|have|hat|haben|offers?|bietet|bieten)(?! (?:plans?|pläne)(?!\\p{L}))');
const SINCE = anyOf('since|again|seit|wieder');
/** The description "Calendar for planned outages" says what a program is for, and not that somebody plans it. */
const QUOTED = /"[^"]*"|[“„][^“”]*[“”]/gu;

/**
 * Whether what a statement says of its thing holds today. "The Northbath had a sauna until 2023" names a pool with a
 * sauna that nobody finds there any more.
 * @param {Claim} claim
 * @param {string} today
 * @returns {'now' | 'past' | 'planned'} the answer of the checking call; without it only what is plain
 */
export function whenOf({ when, text, lang }, today) {
  if (when !== undefined) return when === 'past' || when === 'planned' ? when : 'now';
  if (first(SINCE, text) !== '' || first(NOW, text) !== '') return 'now';
  const { text: plain, dates } = factsIn(text, { lang });
  const known = dates.filter(({ year }) => year > 0);
  const ends = known.filter(({ at }) => UNTIL.test(plain.slice(0, at)));
  if (ends.length > 0) return ends.every((date) => !isAfter(isoOf(date), today)) ? 'past' : 'now';
  if (first(NO_MORE, text) !== '') return 'past';
  const isLater = known.length > 0 && known.every((date) => isAfter(isoOf(date), today));
  const comes = first(isLater ? COMES : PLANS, text.replace(QUOTED, '""')) !== '';
  if (comes && (isLater || first(HAS, text) === '')) return 'planned';
  // "Was closed in 2023" is over, "was opened in 1950 and closed in winter" is not.
  return known.length > 0 && !isLater && first(IS, text) === '' && saysEnd(text, [ENDS, CLOSED]) ? 'past' : 'now';
}
