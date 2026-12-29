// @ts-check
/**
 * Which thing of a list a statement is about.
 *
 * Asked for "programs that do X, and their licences", a weak model returns "EUPL-1.2" as the name of a program, and one
 * page calls "getzola/zola" what another one calls "Zola". So the name is decided here, from what the page is about and
 * from the names that other statements have. A statement for which nobody can tell the thing makes no row.
 */
import { words } from './agreement.js';
import {
  conditionOf, deniesAsked, endOf, isShownByDate, judge, newestDay, wantedIn, whenOf,
} from './conditions.js';
import { factsIn, hasCode } from './facts.js';
import { bareName, isNameOf, ownNameOf, packagesAskedFor } from './names.js';

/**
 * @typedef {import('./shapes.js').Brief} Brief
 * @typedef {import('./shapes.js').Claim} Claim
 * @typedef {import('./shapes.js').ClaimGroup} ClaimGroup
 * @typedef {import('./shapes.js').Page} Page
 * @typedef {import('./shapes.js').Slot} Slot
 *
 * @typedef {{ claims: string[], groups: ClaimGroup[] }} Cell what is known of one fact: `groups` that answer it, or
 *   none when only the `claims` for another point say it
 * @typedef {object} Row a thing with everything said about it
 * @property {string} name
 * @property {string[]} claims that it is one of those asked for
 * @property {Map<string, Cell>} cells by the id of the slot, only for what is known
 * @property {string[]} open ids of the slots whose condition nobody can tell for this thing
 * @property {Ended | null} ended what its own entry says of its state, where the question does not ask for that
 *
 * @typedef {{ state: import('./conditions.js').End, claims: string[] }} Ended `claims`: from the page that says it
 *
 * @typedef {object} LeftOut a thing that was found and is not counted
 * @property {string} name
 * @property {string[]} claims that show the reason
 * @property {'ended' | 'old' | 'no' | 'past' | 'planned' | 'other'} why `ended`: a source says that it has come to its
 *   end; `old`: the last change lies too far back; `no`: a source denies the condition; `past`, `planned`: it was or
 *   will be one of the things asked for; `other`: it is none of them, as far as the source says
 * @property {string} condition which demand of the question it does not fit; '' when that is not the reason
 * @property {string} date the newest day known; '' when that is not the reason
 * @property {import('./conditions.js').End | ''} state what its own entry says; '' when a statement says it
 */

/** Short names of licences, with what is added to them. "Apache Lucene" is a program. */
const LICENCE = new RegExp(String.raw`^(?:the )?(?:[AL]?GPL|MIT|Apache|BSD|0BSD|ISC|MPL|EUPL|EPL|CC0|CC|Unlicense|`
  + String.raw`WTFPL|Zlib|BSL|Artistic|PSF)(?:[- ,]*(?:v?\d[\d.]*\+?|only|or|later|version|clause|new|revised|`
  + String.raw`simplified|by|sa|nc|nd|licen[cs]ed?))*$|\blicen[cs]es?$|lizenz$`, 'iu');
const ANSWER = /^(?:yes|no|true|false|unknown|none|n\/a|ja|nein|unbekannt|keine?)\b/i;
/** "owner/name", as on a site for code. */
const WITH_OWNER = /^@?[\w.-]+\/[\w.-]+$/;

/** @param {Brief} brief @returns {{ things: Slot, facts: Slot[] } | null} null when no list is asked for */
export function listOf({ parts }) {
  const slots = parts.flatMap((part) => part.slots);
  const things = slots.find(({ kind }) => kind === 'list');
  return things ? { things, facts: slots.filter(({ of }) => of === things.id) } : null;
}

/** What the reading asks the checking call when another name stands nearer (see own-thing.js). */
const OF_NEIGHBOUR = /named just before the quote/;

/**
 * Whether a value can be the name of a thing. A date, a number, a licence or a "yes" is a fact about one.
 * @param {string} value
 */
export function canBeName(value) {
  if (!/\p{L}/u.test(value) || ANSWER.test(value) || LICENCE.test(value) || /^https?:/i.test(value)) return false;
  const { rest, dates, quantities } = factsIn(value);
  // "25 December 2026" and "3 months" are nothing else. "Python 3" is a name with a number.
  return dates.length + quantities.length === 0 || (dates.length === 0 && /^\s*\p{L}/u.test(rest));
}

/**
 * @param {Brief} brief
 * @param {Claim[]} claims
 * @param {Page[]} pages
 * @returns {Map<string, string>} id of a claim of the list → name of its thing, one spelling for each; '' when nobody
 *   can tell
 */
export function thingsOf(brief, claims, pages) {
  const list = listOf(brief);
  if (!list) return new Map();
  const { things, facts } = list;
  const ids = new Set([things, ...facts].map(({ id }) => id));
  const own = claims.filter(({ slot, support }) => ids.has(slot) && support !== 'no');
  const pageOf = new Map(pages.map((page) => [page.id, page]));
  const named = new Map(own.map((claim) => [claim.id, nameIn(claim, things.id, pageOf.get(claim.page))]));
  // What says that something is on the list comes first: its spelling is the one that is shown.
  const names = own.toSorted((a, b) => Number(b.slot === things.id) - Number(a.slot === things.id))
    .flatMap(({ id }) => named.get(id) || []);
  for (const claim of own) if (!named.get(claim.id)) named.set(claim.id, namedBy(claim, names));
  const homes = new Map(pages.flatMap((page) =>
    (page.kind === 'package' ? [[ownNameOf(page).toLowerCase(), page.home ?? '']] : [])));
  const asked = new Set(words(`${brief.question} ${things.ask}`));
  const one = spellings(names, { asked, homes, isForPackages: packagesAskedFor(brief.question) !== '' });
  return new Map([...named].map(([id, name]) => [id, one(name)]));
}

/**
 * @param {Claim} claim
 * @param {string} list id of the slot that names the things
 * @param {Page | undefined} page
 * @returns {string} '' when the claim itself does not tell
 */
function nameIn({ slot, thing = '', value = '', text, signs, isShortRight }, list, page) {
  // "The Harbour Pool is next door. A ticket costs 9 euros": the title tells one name, the sentence before another one.
  const isInDoubt = slot !== list && isShortRight !== true && signs.some((sign) => OF_NEIGHBOUR.test(sign));
  if (isInDoubt && !hasCode(thing, text)) return '';
  // The answer is not the thing that it is about.
  const said = canBeName(thing) && (slot === list || thing !== value) ? thing : '';
  const own = page ? ownNameOf(page) : '';
  if (own === '') return said;
  // An entry of a register is about one thing. Only a statement that names another one is not.
  return said === '' || (page && isNameOf(said, page)) || !hasCode(said, text) ? own : said;
}

/** A longer answer is a sentence and stands there as one. */
const MAX_ANSWER = 60;
/** What a thing says of itself, word for word, may be longer. */
const MAX_QUOTED = 200;
/** What stands between name and answer: "The licence of Zola 0.21 is…", "The description of Zola on npm is…". */
const BEHIND_NAME = '(?: v?\\d[\\w.+-]*)?(?: (?:on|auf) [\\p{L}.]+)?';
const SAYS = new RegExp(`^${BEHIND_NAME} (?:is|are|was|were|ist|sind|war|waren) (?<answer>\\S.*?)\\.?$`, 'isu');

/**
 * The short answer in a statement about one thing, where the model gave none: "MIT" of "The licence of Zola is MIT."
 * @param {string} text one sentence
 * @param {string} kind of the slot
 * @param {string[]} names of the thing
 * @returns {string} '' when code cannot tell
 */
export function answerIn(text, kind, names) {
  if (kind === 'date') {
    const { text: plain, dates } = factsIn(text);
    return dates.length === 1 ? plain.slice(dates[0].at, dates[0].end) : '';
  }
  for (const name of names.flatMap((one) => (one === '' ? [] : [one, bareName(one)]))) {
    const at = text.toLowerCase().lastIndexOf(name.toLowerCase());
    if (at < 0) continue;
    const answer = SAYS.exec(text.slice(at + name.length))?.groups?.answer ?? '';
    if (/^"[^"]+"$/.test(answer) && answer.length <= MAX_QUOTED) return answer;
    if (answer !== '' && answer.length <= MAX_ANSWER && !/[.!?;]\s/.test(answer)) return answer;
  }
  return '';
}

/**
 * The only known thing that a statement names itself. The title of the page and the heading name one too, but on a
 * page about the Northbath "A day ticket costs 9 euros there" can be about the pool next door. Nobody checked that, so
 * a statement whose thing is known only from there stands in no row.
 * @param {Claim} claim
 * @param {string[]} names
 */
function namedBy({ text }, names) {
  const found = names.filter((name) => hasCode(name, text) || hasCode(bareName(name), text));
  // "Zola Pro" also has "Zola".
  const longest = found.filter((name) => !found.some((other) => other !== name && hasCode(name, other)));
  return new Set(longest.map(bareName)).size === 1 ? longest[0] : '';
}

/**
 * One spelling for each thing. "zola" is "getzola/zola" when there is no other one of that name, and "the Nordhuk
 * lighthouse" is "Nordhuk" when lighthouses are asked for.
 * @param {string[]} names
 * @param {{ asked: Set<string>, homes: Map<string, string>, isForPackages: boolean }} known `asked`: words of the
 *   question; `homes`: name of a package → where its register says that its code lies, '' when it does not say. Others
 *   have made copies of the same name. `isForPackages`: packages are asked for, and a person installs one by the name
 *   that the register has: "qrcode" and not "soldair/node-qrcode", because "node-qrcode" is another package
 * @returns {(name: string) => string}
 */
function spellings(names, { asked, homes, isForPackages }) {
  const plain = (/** @type {string} */ name) => {
    const all = words(name);
    const telling = all.filter((word) => !asked.has(word));
    return (telling.length > 0 ? telling : all).join(' ') || name.toLowerCase();
  };
  const withOwner = [...new Set(names.filter((name) => WITH_OWNER.test(name)).map((name) => name.toLowerCase()))];
  const keyOf = (/** @type {string} */ name) => {
    if (WITH_OWNER.test(name)) return name.toLowerCase();
    // A register has each name once: only the address that it gives makes a repository the same thing.
    const home = homes.get(name.toLowerCase());
    if (home !== undefined) return withOwner.includes(home) ? home : words(name).join(' ');
    const same = withOwner.filter((full) => bareName(full) === bareName(name) || bareName(full) === plain(name));
    return same.length === 1 ? same[0] : plain(name);
  };
  /** @type {Map<string, string>} */
  const shown = new Map();
  for (const name of names) {
    const key = keyOf(name);
    const isBest = isForPackages ? homes.has(name.toLowerCase())
      : key === name.toLowerCase() && WITH_OWNER.test(name);
    if (!shown.has(key) || isBest) shown.set(key, name);
  }
  return (name) => (name === '' ? '' : shown.get(keyOf(name)) ?? name);
}

/* ───────────── rows ───────────── */

/**
 * The things that were found: those that belong on the list, and those that do not, each with the reason.
 * @param {Brief} brief
 * @param {ClaimGroup[]} groups with their things
 * @param {Claim[]} claims
 * @param {Page[]} pages what the entry of a thing says about its own state stands there
 * @returns {{ rows: Row[], leftOut: LeftOut[] }} in the order in which they were found
 */
export function sortRows(brief, groups, claims, pages) {
  const list = listOf(brief);
  if (!list) return { rows: [], leftOut: [] };
  const claimOf = new Map(claims.map((claim) => [claim.id, claim]));
  const known = (/** @type {string[]} */ ids) => ids.flatMap((id) => claimOf.get(id) ?? []);
  const demands = list.facts.map((slot) => ({ slot, condition: conditionOf(slot, brief.question) }))
    .filter(({ condition }) => condition !== '');
  const asked = new Set([list.things.ask, ...demands.map(({ condition }) => condition)]
    .flatMap((text) => [...wantedIn(text)]));
  /** @type {Row[]} */
  const rows = [];
  /** @type {LeftOut[]} */
  const leftOut = [];
  for (const row of allRows(list, groups, claimOf)) {
    const { name, cells } = row;
    const own = known([...row.claims, ...[...cells.values()].flatMap((cell) => cell.claims)]);
    const ended = endedBy(name, own, claims, pages);
    const judged = demands.map(({ slot, condition }) => ({
      slot, condition, found: judge(slot, condition, known(cells.get(slot.id)?.claims ?? []), brief.today),
    }));
    const fault = faultOf({ naming: known(row.claims), ended, judged, asked, today: brief.today });
    if (fault) leftOut.push({ name, condition: '', date: '', state: '', ...fault });
    else {
      const open = judged.filter(({ found }) => found.verdict === 'open').map(({ slot }) => slot.id);
      rows.push({ ...row, open, ended, cells: withNewestDay(cells, demands, known, brief.today) });
    }
  }
  return { rows, leftOut };
}

/**
 * Why a thing is not counted. What a source says about its state comes first: a project that was archived last week
 * was changed last week as well.
 * @param {{ naming: Claim[], ended: Ended | null, asked: Set<string>, today: string,
 *   judged: Array<{ condition: string, found: import('./conditions.js').Verdict }> }} thing
 * @returns {(Pick<LeftOut, 'claims' | 'why'> & Partial<LeftOut>) | null} null when it belongs on the list
 */
function faultOf({ naming, ended, judged, asked, today }) {
  const goesOn = judged.find(({ condition }) => isShownByDate(condition))?.condition;
  if (ended && goesOn) return { why: 'ended', claims: ended.claims, state: ended.state, condition: goesOn };
  // One source that names it is enough: another one may speak of last year.
  const held = naming.map((claim) => ({ claim, when: whenOf(claim, today), isIt: isOneOfThem(claim, asked) }));
  if (!held.some(({ when, isIt }) => when === 'now' && isIt)) {
    const { claim, when } = held.find(({ isIt }) => isIt) ?? held[0];
    const isIt = isOneOfThem(claim, asked);
    return { why: isIt && when !== 'now' ? when : 'other', claims: [claim.id] };
  }
  for (const { condition, found } of judged) {
    if (found.verdict !== 'fails') continue;
    const why = found.isEnded ? 'ended' : found.date !== '' ? 'old' : 'no';
    return { why, claims: [found.claim.id], condition, date: found.date };
  }
  return null;
}

/**
 * Whether a statement names its thing as one of those asked for: as the checking call says, and where it did not look,
 * unless the statement plainly denies it.
 * @param {Claim} claim
 * @param {Set<string>} asked
 */
const isOneOfThem = ({ isShortRight, text }, asked) => isShortRight ?? !deniesAsked(text, asked);

/**
 * What the own entry of a thing says about its state: in the register, or where its code lies. The page needs a
 * statement, because the reader gets no reason without a source.
 * @param {string} name
 * @param {Claim[]} own about this thing
 * @param {Claim[]} claims
 * @param {Page[]} pages
 * @returns {Ended | null}
 */
function endedBy(name, own, claims, pages) {
  const read = pages.filter((page) => own.some((claim) => claim.page === page.id) && isNameOf(name, page));
  // The repository may have been read for something else, but its register calls it the home of this package.
  const homes = read.flatMap(({ home }) => home || []);
  const others = pages.filter((page) => !read.includes(page) && page.kind === 'repository'
    && homes.includes(page.title.split(/\s/)[0].toLowerCase()));
  for (const page of [...read, ...others]) {
    const state = endOf(page);
    const from = claims.filter(({ page: id, support }) => id === page.id && support !== 'no');
    if (state === '' || from.length === 0) continue;
    return { state, claims: [(own.find((one) => from.includes(one)) ?? from[0]).id] };
  }
  return null;
}

/**
 * "Actively maintained" is shown by the newest day alone: the day of the last version and that of the last change to
 * the code are two events and no two answers.
 * @param {Row['cells']} cells
 * @param {Array<{ slot: Slot, condition: string }>} demands
 * @param {(ids: string[]) => Claim[]} known
 * @param {string} today
 * @returns {Row['cells']}
 */
function withNewestDay(cells, demands, known, today) {
  const byDate = new Set(demands.filter(({ slot, condition }) => slot.kind === 'date' && isShownByDate(condition))
    .map(({ slot }) => slot.id));
  return new Map([...cells].map(([id, cell]) => {
    const newest = byDate.has(id) ? newestDay(known(cell.claims), today)?.claim.id : undefined;
    const groups = cell.groups.filter(({ claims }) => newest !== undefined && claims.includes(newest));
    return [id, groups.length > 0 ? { groups, claims: groups.flatMap(({ claims }) => claims) } : cell];
  }));
}

/**
 * @param {{ things: Slot, facts: Slot[] }} list
 * @param {ClaimGroup[]} groups
 * @param {Map<string, Claim>} claimOf
 * @returns {Array<Pick<Row, 'name' | 'claims' | 'cells'>>} of everything that a source names for the list
 */
function allRows(list, groups, claimOf) {
  const own = groups.filter(({ thing, classes }) => thing && classes.length > 0);
  const names = [...new Set(own.filter(({ slot }) => slot === list.things.id).map(({ thing }) => String(thing)))];
  return names.map((name) => {
    const about = own.filter(({ thing }) => thing === name);
    const ids = about.flatMap((group) => [group.lead, ...group.claims.filter((id) => id !== group.lead)]);
    /** @type {Row['cells']} */
    const cells = new Map();
    for (const fact of list.facts) {
      const answers = about.filter(({ slot }) => slot === fact.id);
      // Models put two facts into one statement. What it says must not stand beside "not found".
      const aside = answers.length > 0 ? []
        : ids.filter((id) => speaksOf(fact, list.things, claimOf.get(id)?.text ?? ''));
      if (answers.length > 0) cells.set(fact.id, { groups: answers, claims: answers.flatMap((group) => group.claims) });
      else if (aside.length > 0) cells.set(fact.id, { groups: [], claims: aside.slice(0, 1) });
    }
    const naming = about.filter(({ slot }) => slot === list.things.id);
    const claimsOfName = naming.flatMap(({ lead, claims: all }) => [lead, ...all.filter((id) => id !== lead)]);
    return { name, cells, claims: claimsOfName };
  });
}

/**
 * Whether a statement for another point answers a fact as well, by its words.
 * @param {Slot} fact
 * @param {Slot} things the words of this one say what kind of thing it is
 * @param {string} text
 */
function speaksOf({ ask, label = '', kind }, things, text) {
  const { dates, quantities } = factsIn(text);
  if ((kind === 'date' && dates.length === 0) || (kind === 'number' && quantities.length === 0)) return false;
  const stem = (/** @type {string} */ word) => word.slice(0, 5);
  const said = new Set(words(text).map(stem));
  const common = new Set(words(things.ask).map(stem));
  const telling = (/** @type {string} */ from) =>
    [...new Set(words(from).map(stem))].filter((word) => !common.has(word));
  const [short, long] = [telling(label), telling(ask)];
  return (short.length > 0 && short.every((word) => said.has(word)))
    || (long.length > 0 && long.filter((word) => said.has(word)).length * 2 > long.length);
}
