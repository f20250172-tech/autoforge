// @ts-check
/**
 * The thing a claim is about, settled before the claim is checked.
 *
 * The table of a report puts a claim beside the name of a thing, so that the name belongs to what is said. It has to be
 * there when the claim is judged, and it never changes afterwards. The model names the thing, and on a page about two
 * pools it easily names the wrong one: what stands nearest to the sentence decides. Where nobody can tell, the claim
 * has no thing and stands in no row.
 */
import { isNamedIn } from './claim-fields.js';
import { hasCode, namesIn } from './facts.js';
import { contentOf, has } from './guard-words.js';
import { languageOf } from './language.js';
import { bareName, isNameOf, ownNameOf } from './names.js';
import { beforeIn, nearerName, piecesOf, wholeName } from './quote-places.js';

/**
 * @typedef {import('./sentences.js').Unit} Unit
 *
 * @typedef {object} Place where the claim comes from
 * @property {import('./shapes.js').Page} page
 * @property {string} title as it may be shown
 * @property {string} text of the claim
 * @property {Unit[]} units
 * @property {number[]} numbers of the quoted sentences, sorted
 * @property {string[]} known the things that the page names
 * @property {string | null} [lang] of the page
 */

/** "Lincolnshire", "New South Wales". Longer additions are sentences. */
const MOST_ADDED = 3;
/** So many letters at the end of a name tell the kind of a thing. */
const KIND = 4;
/** So ends the question whether a name means the same one. */
export const SAME_NAME = 'or another one of the same name?';
/** Words that have a capital letter only because a sentence begins with them. */
const NO_NAME = '(?:The|In|At|On|Near|Der|Die|Das|Im|Am|Bei)';

/**
 * The thing of a claim. On the page about Lake Vinter "The entry fee there is 7 euros" may follow on "Lake Halden lies
 * further on": another one of its kind that stands nearer takes the thing away.
 * @param {string} given by the model, '' when it gave none
 * @param {Place} place
 * @returns {string} '' when nobody can tell
 */
export function settleThing(given, place) {
  const thing = thingOf(given, place);
  if (thing === '' || isNamedIn(thing, place.text)) return thing;
  const nearer = nearerName(place.units, place.numbers, {
    isWanted: (text) => isNamedIn(thing, text), known: thing, lang: place.lang ?? null,
  });
  return nearer !== '' && isAnotherOne(nearer, thing) ? '' : thing;
}

/**
 * Whether a quotation jumps from one thing to the next. "The Northbath has a sauna. [...] A day ticket costs 9 euros."
 * gives the price of the Southbath when the sentence about that pool was left out in between. Whoever reads the
 * quotation cannot see that, so there is no such quotation.
 * @param {string} thing that the claim is taken to be about
 * @param {Pick<Place, 'units' | 'numbers' | 'known'> & { lang: string | null }} place
 */
export function jumpsToAnother(thing, { units, numbers, known, lang }) {
  if (thing === '') return false;
  const isWanted = (/** @type {string} */ text) => isNamedIn(thing, text);
  const all = [thing, ...known.filter((name) => bareName(name) !== bareName(thing) && !hasCode(thing, name))];
  const namesOne = (/** @type {Unit} */ { text }) => all.some((name) => isNamedIn(name, text));
  return piecesOf(numbers).slice(1).some((piece) => {
    const own = piece.map((n) => units[n - 1]);
    // Here everybody sees whom the piece is about.
    if (own.some((unit) => unit.kind === 'row' || namesOne(unit))) return false;
    const nearest = beforeIn(units, piece[0]).find(namesOne);
    if (nearest && !isWanted(nearest.text)) return true;
    const nearer = nearerName(units, piece, { isWanted, known: thing, lang });
    return nearer !== '' && isAnotherOne(nearer, thing);
  });
}

/** @param {string} given @param {Place} place @returns {string} */
function thingOf(given, { page, title, text, units, numbers, known }) {
  const own = ownNameOf(page);
  const all = [...new Set([given, own, ...known])].filter((name) => name !== '');
  const namedIn = (/** @type {string} */ said) => {
    const found = all.filter((name) => isNamedIn(name, said));
    // "Zola Pro" also has "Zola".
    return found.filter((name) => !found.some((other) => bareName(other) !== bareName(name) && hasCode(name, other)));
  };
  const isGiven = (/** @type {string} */ name) => given !== '' && bareName(name) === bareName(given);
  /** '' when there are several and the model names none of them. @param {string[]} names */
  const oneOf = (names) => {
    if (names.some(isGiven)) return given;
    return new Set(names.map(bareName)).size === 1 ? names[0] : '';
  };
  const inClaim = namedIn(text);
  if (inClaim.length > 0) return oneOf(inClaim);
  // An entry of a register is about one thing.
  if (own !== '') return given !== '' && isNameOf(given, page) ? given : own;
  // The page does not have this name: the model made it up, or means a thing that nobody can look up here.
  if (given !== '' && !known.some(isGiven) && !isNamedIn(given, `${title}\n${page.url}`)) return '';
  // Every piece of the quotation has to be about the same.
  const near = piecesOf(numbers).map((piece) => {
    const quoted = namedIn(piece.map((n) => units[n - 1].text).join('\n'));
    if (quoted.length > 0) return quoted;
    const before = beforeIn(units, piece[0], units.length).map((unit) => namedIn(unit.text));
    const heading = units[(units[piece[0] - 1].under ?? 0) - 1]?.text ?? '';
    return before.find((names) => names.length > 0) ?? namedIn(heading);
  }).filter((names) => names.length > 0);
  if (near.length > 0) {
    const things = near.map(oneOf);
    const [first] = things;
    return things.every((name) => name !== '' && bareName(name) === bareName(first)) && (given === '' || isGiven(first))
      ? first : '';
  }
  // The title tells it on a page about one thing. Among several of them it tells only what the model says as well.
  const above = namedIn(`${title}\n${page.url}`);
  if (above.some(isGiven)) return given;
  return given === '' && new Set(all.map(bareName)).size === 1 && above.length > 0 ? above[0] : '';
}

/**
 * What a reader has to look at before the claim is taken to be about the thing that was asked for: another name stands
 * nearer to the sentence, or the page gives the name with an addition, such as "Paris, Texas".
 * @param {Pick<Place, 'units' | 'numbers' | 'title'> & { thing: string, question: string, lang: string | null }} place
 * @returns {string[]} questions for the call that checks the claim
 */
export function doubtsOfThing({ units, numbers, title, thing, question, lang }) {
  const asked = [thing, ...namesAsked(question)].filter((name) => name !== '');
  const isWanted = (/** @type {string} */ text) => (thing === '' ? asked : [thing]).some((name) => hasCode(name, text));
  const nearer = nearerName(units, numbers, { isWanted, known: `${question}\n${title}\n${thing}`, lang });
  const [namesake] = namesakesOf(asked, { units, numbers, title, question });
  return [
    ...(nearer ? [`"${nearer}", which is named just before the quote: is the claim about it?`] : []),
    ...(namesake ? [`"${namesake.name}, ${namesake.added}": is it the one that is looked for, ${SAME_NAME}`] : []),
  ];
}

/**
 * The statement with the full name that the page gives to its subject. "Paris has 24,171 inhabitants" is true on a page
 * about "Paris, Texas", and nobody who asked for Paris can see from it that another Paris is meant. "The city has
 * 24,171 inhabitants" gets the name put before it, unless it tells of one thing of a list, which has its own name.
 * @param {string} text
 * @param {Pick<Place, 'units' | 'numbers' | 'title'> & { question: string, isOfList: boolean }} place
 * @returns {string}
 */
export function withFullName(text, place) {
  for (const { name, added } of namesakesOf(namesAsked(place.question), place).filter(({ isSure }) => isSure)) {
    // Not in "New Paris" or "the Paris Agreement".
    const alone = new RegExp(String.raw`(?<!(?!${NO_NAME} )\p{Lu}[\p{L}.-]* |[\p{L}\p{N}-])${escaped(name)}`
      + String.raw`(?![\p{L}\p{N}-]|,? \(?\p{Lu})`, 'u');
    if (alone.test(text)) return text.replace(alone, () => `${name} (${added})`);
    if (text !== '' && !place.isOfList && !isNamedIn(name, text) && !isNamedIn(added, text)) {
      return `${name} (${added}): ${text}`;
    }
  }
  return text;
}

/**
 * A name of the question that a statement has, and neither its quotation nor what stands above it. The statement is
 * wrong then, and its quotation is no better: "A day ticket costs 9 euros", from the lines about the Southbath, reads
 * like the price of the pool that was asked for. Every noun of a German question looks like a name, and "Gästebeitrag"
 * for "Kurtaxe" is no other thing, so this holds for the other languages only.
 * @param {string} said the statement of the model
 * @param {string} question
 * @param {string} page the quotation with title and headings
 * @returns {string}
 */
export function nameNotThere(said, question, page) {
  if (languageOf(question)?.startsWith('de')) return '';
  return namesAsked(question).find((name) => isNamedIn(name, said) && !isNamedIn(name, page)) ?? '';
}

/**
 * Whether two names are those of two things of one kind: "Lake Vinter" and "Lake Halden", "Northbath" and "Southbath".
 * The owner of a lake, or the town it lies in, is no other lake.
 * @param {string} name @param {string} other
 */
function isAnotherOne(name, other) {
  const [a, b] = [contentOf(name), contentOf(other)];
  const isAlike = (/** @type {string} */ word) => [...b].some((one) => one.slice(-KIND) === word.slice(-KIND));
  return [...a].some((word) => word.length >= KIND && isAlike(word));
}

/**
 * The names of a question, each with all its words. The first word has its capital letter from the place it stands at,
 * so "Is Obsidian free?" asks for "Obsidian", and only a name of its own for "Orm Tower" in "Orm Tower: how high?".
 * @param {string} question
 */
const namesAsked = (question) => {
  const [start] = question.trim().split(' ', 1);
  return [...new Set(namesIn(question).map(({ word }) => wholeName(word, question)).flatMap((name) =>
    (name.startsWith(`${start} `) ? [name, name.slice(start.length + 1)] : [name])))];
};

/**
 * @param {string[]} asked
 * @param {Pick<Place, 'units' | 'numbers' | 'title'> & { question: string }} place
 */
function namesakesOf(asked, { units, numbers, title, question }) {
  const heading = units[(units[numbers[0] - 1]?.under ?? 0) - 1]?.text.replace(/^#+ /, '') ?? '';
  const places = [title, heading, ...numbers.map((n) => units[n - 1].text)];
  // "Redis, Memcached" is a page about two things: it also says what Memcached does.
  const isThing = (/** @type {string} */ added) =>
    units.some(({ text }) => `${text.replace(/^#+ /, '')} `.startsWith(`${added} `));
  return asked.flatMap((name) => places.flatMap((text) => namesakeIn(name, text, question)).slice(0, 1))
    .filter(({ added }) => !isThing(added));
}

/** @param {string} text */
const escaped = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * A name with what is added to tell it from others of the same name: "Paris, Texas", "Paris (Texas)". "SQLite,
 * PostgreSQL, MySQL" is written in the same way and names three things, so more than one comma leaves it open.
 * @param {string} name
 * @param {string} text
 * @param {string} question which may have the addition itself
 * @returns {Array<{ name: string, added: string, isSure: boolean }>}
 */
function namesakeIn(name, text, question) {
  const form = new RegExp(String.raw`(?<![\p{L}\p{N}])${escaped(name)}(?:, | \()(\p{Lu}[\p{L}. -]*?)`
    + String.raw`(?=\)|[,:;]| [-–—|/] |[.!?]?$)`, 'u');
  const found = form.exec(text);
  const added = found?.[1] ?? '';
  const all = [...contentOf(added)];
  if (!found || all.length > MOST_ADDED || all.every((word) => has(question, word))) return [];
  if (found[0].includes('(')) return [{ name, added, isSure: true }];
  // "BrookDB" and "Vue and Angular compared" are no places.
  if (/\p{Ll}\p{Lu}| \p{Ll}+(?: |$)/u.test(added)) return [];
  return [{ name, added, isSure: !/^,? \p{Lu}/u.test(text.slice(found.index + found[0].length)) }];
}
