// @ts-check
/**
 * Whether the number of a claim belongs to the thing that the claim names.
 *
 * "38 different stamps, used 310 times" does not say "310 different stamps". The number is right and the thing is
 * right, and still the claim is wrong. Code can tell this in some cases: another row or column of a table, another word
 * behind the number, and another clause.
 */
import { namesIn, sameDate } from './facts.js';
import { NEXT_THING, OF_WHICH, measureOf, sentencesIn } from './guard-clauses.js';
import { oppositeOf } from './guard-opposites.js';
import { amountsOf, canBe, partsOf, sideOf } from './guard-sides.js';
import { otherCell } from './guard-table.js';
import { blankOut } from './number-words.js';
import {
  DIMENSION, IS, LATER, SMALL_WORDS, STANDS_FOR, WAS, contentOf, first, fold, has, hasWord,
} from './guard-words.js';
import { compareQuantities } from './quantities.js';

/**
 * @typedef {import('./facts.js').Facts} Facts
 * @typedef {import('./facts.js').Quantity} Quantity
 * @typedef {import('./guard-sides.js').Side} Side
 * @typedef {import('./guard-clauses.js').Clause} Clause
 */

const NEXT_DATE = /,\s|\s(?=(?:and|und|but|aber|before|bevor)\s)/;
/** "9, 5, 12, and 13 trials", "9 of 48 samples": all of them count trials and samples. */
const COUNTED_TOGETHER = /^[\s,]*(?:and|or|of|out of|to|und|oder|von|bis|-)?(?: the| a total of)?\s*$/i;

/**
 * @param {Side} claim
 * @param {Side} quote
 * @param {Clause[]} clauses of the quote
 * @returns {string} what the number belongs to and what the claim says; '' when nothing speaks against it
 */
export function otherSubject(claim, quote, clauses) {
  const matchedIn = (/** @type {Side} */ side) => amountsOf(side.facts)
    .filter((said) => quote.facts.quantities.some((known) => canBe(said, known)));
  const cell = otherCell(clauses.filter(({ text }) => text.includes('|')), claim);
  if (cell) return cell;
  const matched = matchedIn(claim);
  /** @type {number[]} */
  let years = [];
  for (const part of partsOf(claim, matched)) {
    years = yearsOf(part).length > 0 ? yearsOf(part) : years;
    // Words that stand in the quote just so, the number among them, belong to it.
    if (plain(quote.text).includes(plain(part.text))) continue;
    const { wrong, isRight } = oppositeOf(part, quote);
    if (wrong) return wrong;
    const own = matchedIn(part);
    const problem = (!isRight && (otherThing(part, quote, own) || otherClause(part, clauses, own)))
      || otherYear(years, clauses, own);
    if (problem) return problem;
  }
  return otherDate(claim, quote) || (matched.length === 0 ? otherTopic(claim, clauses) : '');
}

/** @param {string} text */
const plain = (text) => ` ${(fold(text).match(/[\p{L}\p{N}]+/gu) ?? []).join(' ')} `;

/** @param {Side} side */
const yearsOf = ({ facts }) => [...new Set(facts.dates.flatMap(({ year }) => year || []))];

/**
 * The words behind a number, which say what it counts; in "a crew of 45" the word stands before it.
 * @param {Side} side @param {Quantity} quantity
 */
function countedBy(side, { at, end }) {
  const text = blankOut(side.text, side.facts.dates);
  const [, group = ''] = /(\p{L}+) (?:of|von) $/u.exec(text.slice(Math.max(0, at - 40), at)) ?? [];
  // "401 (44.0%) are built of brick": the same again in brackets says nothing about the thing.
  const words = /^(?:\s?\([^()]{0,30}\))?([^,.;:()|\d]*)/.exec(text.slice(end, end + 200))?.[1] ?? '';
  const [own] = group ? words.split(/\s(?:and|or|but|while|und|oder|aber)\s/) : [words];
  return [...contentOf(group), ...[...contentOf(own.split(/\s+/).slice(0, 4).join(' '))].slice(0, 2)];
}

/**
 * @param {Side} quote
 * @returns {{ own: Map<Quantity, string[]>, shared: (known: Quantity) => string[] }} what each number of it counts
 */
function thingsIn(quote) {
  const all = amountsOf(quote.facts);
  /** @type {Map<Quantity, string[]>} */
  const things = new Map();
  // What a number counts can stand behind the next one.
  for (const [i, known] of [...all.entries()].reverse()) {
    const next = all[i + 1];
    const isJoined = next && COUNTED_TOGETHER.test(quote.text.slice(known.end, next.at));
    things.set(known, isJoined ? things.get(next) ?? [] : countedBy(quote, known));
  }
  // "912 houses, of which 401 are of brick": these are houses as well.
  const from = OF_WHICH.exec(quote.text)?.index ?? Infinity;
  const whole = things.get(all.findLast(({ end }) => end <= from) ?? all[0]) ?? [];
  return { own: things, shared: ({ at }) => (at > from ? whole : []) };
}

/**
 * The words behind the number: "310 different stamps" from "38 different stamps, 310 times".
 * @param {Side} claim @param {Side} quote @param {Quantity[]} matched
 */
function otherThing(claim, quote, matched) {
  const all = amountsOf(quote.facts);
  const things = thingsIn(quote);
  const thingOf = (/** @type {Quantity} */ known) => things.own.get(known) ?? [];
  const isNamed = (/** @type {string} */ word) => hasWord(claim.words, word);
  for (const said of matched) {
    const same = all.filter((known) => canBe(said, known));
    const own = same.map(thingOf);
    const rivals = all.filter((known) => measureOf(known) === measureOf(said) && compareQuantities(said, known) === 'no'
      && !claim.facts.quantities.some((other) => canBe(other, known)));
    const thing = countedBy(claim, said);
    const counts = (/** @type {string[]} */ there) => thing.every((word) => hasWord(there, word));
    // In "12,000 visitors in May and 15,000 in June" nothing stands behind the second number. "21 dB/m" has its
    // own unit.
    const hasThing = (/** @type {Quantity} */ known) => thingOf(known).length > 0 || (known.unit && !said.unit)
      || /^\s?\p{L}+\/\p{L}/u.test(quote.text.slice(known.end));
    const isCounted = thing.length > 0 && same.every(hasThing)
      && !same.some((known) => counts([...thingOf(known), ...things.shared(known)]));
    // "Side A carries 121 signs", from "121 on side A": the claim names what stands behind its number.
    const rival = isCounted && rivals.find((known) => counts(thingOf(known))
      && !own.flat().some((word) => isNamed(word) && !hasWord(thingOf(known), word)));
    if (rival) return `${said.text} ${thing.join(' ')}, in the quote ${rival.text}`;
    // "Three run on power and five on oil": the claim about five names the power and not the oil.
    if (quote.text.includes('|') || own.some((words) => words.length === 0 || words.some(isNamed))) continue;
    const named = rivals.find((known) => thingOf(known).some(isNamed));
    if (named) return `${said.text}: ${own.flat()[0]}, not ${thingOf(named).find(isNamed)}`;
  }
  return '';
}

/**
 * Words or names of the claim that stand only in a clause with another number of the same kind. One such word may be
 * another word for the same ("beat" for "defeated"), so a word that only the right clause has outweighs it.
 * @param {Side} claim @param {Clause[]} clauses @param {Quantity[]} matched
 */
function otherClause(claim, clauses, matched) {
  if (clauses.length < 2) return '';
  for (const said of matched) {
    const alike = amountsOf(claim.facts).filter((other) => measureOf(other) === measureOf(said));
    // "3-1" is one score.
    const isOne = alike.every((other, i) => i === 0 || /^\s?-\s?$/.test(claim.text.slice(alike[i - 1].end, other.at)));
    if (!isOne) continue;
    const home = clauses.filter(({ facts }) =>
      alike.every((one) => facts.quantities.some((known) => canBe(one, known))));
    // In a table the thing stands in the first row, and "it" stands for a thing in another clause.
    if (home.length === 0 || home.some(({ text }) => first(STANDS_FOR, text) || text.includes('|'))) continue;
    const others = clauses.filter((clause) => !home.includes(clause));
    const rivals = others.filter(({ facts }) => amountsOf(facts).some((known) =>
      measureOf(known) === measureOf(said) && !canBe(said, known)));
    const isIn = (/** @type {Side[]} */ some, /** @type {string} */ word) =>
      some.some(({ words }) => hasWord(words, word));
    const told = [...claim.words].filter((word) => !(said.unit && first(DIMENSION, word)));
    const names = [...contentOf(namesIn(claim.text).map(({ word }) => word).join(' '))];
    // "The merger gave Bresk its size; with 853,382 people it is": the sentence names its thing at the start.
    const beside = others.filter((clause) => !rivals.includes(clause)
      && home.some(({ sentence }) => sentence === clause.sentence));
    // A name decides, and without one the number of words.
    for (const words of [names, told]) {
      const lost = words.filter((word) => !isIn([...home, ...beside], word) && isIn(rivals, word));
      const kept = words.filter((word) => isIn(home, word) && !isIn(others, word));
      if (lost.length > kept.length) return `${said.text}: ${lost[0]}`;
      if (kept.length > lost.length) break;
    }
    const other = otherName(claim, clauses, home);
    if (other) return `${said.text}: ${other}`;
  }
  return '';
}

/** "More extreme than the drought of 2005": this year is that of the other thing. */
const OTHER_YEAR = /(?<!\p{L})(?:than|als)(?!\p{L})[^.;]*$/iu;

/**
 * The year of the claim stands with another number of the same kind, and its own number has another year.
 * @param {number[]} years of this part of the claim
 * @param {Clause[]} clauses @param {Quantity[]} matched
 */
function otherYear([year, ...more], clauses, matched) {
  if (!year || more.length > 0) return '';
  const ownYears = (/** @type {Side} */ { facts, text }) =>
    facts.dates.filter(({ at }) => !OTHER_YEAR.test(text.slice(0, at))).flatMap((date) => date.year || []);
  for (const said of matched) {
    const isHome = (/** @type {Side} */ { facts }) => facts.quantities.some((known) => canBe(said, known));
    // A clause without a year has that of the clause before.
    const known = clauses.filter(isHome).flatMap((clause) =>
      clauses.slice(0, clauses.indexOf(clause) + 1).map(ownYears).findLast(({ length }) => length > 0) ?? []);
    const rival = clauses.find((clause) => !isHome(clause) && ownYears(clause).includes(year)
      && amountsOf(clause.facts).some((other) => measureOf(other) === measureOf(said) && !canBe(said, other)));
    if (known.length > 0 && !known.includes(year) && rival) return `${said.text}: ${known[0]}, not ${year}`;
  }
  return '';
}

/** These words stand for the thing of another clause. "Its" and "their" may belong to the clause itself. */
const THE_SAME = /(?<!\p{L})(?:it|they|them|he|him|she|her|this|these|er|sie|es|ihn|ihm|ihnen)(?!\p{L})/iu;
/** In "because it hit wool" the word stands for something in the clause itself. */
const SIDE_CLAUSE = /\s(?:because|since|when|if|that|which|as|weil|da|dass|wenn|als)\s/;

/**
 * "Tolmin builders opposed the tax", when the quote says something else of them, and this of the weavers of Bresk. Only
 * for clauses that begin with a name: "the owner" can be the person who was named before.
 * @param {Side} claim @param {Clause[]} clauses
 */
function otherTopic(claim, clauses) {
  const [subject] = namesIn(`a ${claim.text}`);
  if (!subject || !claim.text.startsWith(subject.word)) return '';
  if (/^['’]/.test(claim.text.slice(subject.word.length))) return '';
  const start = [...contentOf(claim.text.split(/\s+/).slice(0, 3).join(' '))].slice(0, 2);
  const rest = [...claim.words].filter((word) => !start.includes(word));
  const isIn = (/** @type {Side} */ { words }, /** @type {string[]} */ some) =>
    some.every((word) => hasWord(words, word));
  const near = clauses.find((clause) => isIn(clause, rest));
  if (rest.length < 2 || !near || start.some((word) => hasWord(near.words, word))) return '';
  // "The tax was opposed by" turns the sentence round.
  const isPassive = (/** @type {string} */ text) => first(IS, text) !== '' || first(WAS, text) !== '';
  const isTurned = isPassive(claim.text) && !isPassive(near.text);
  if (isTurned || THE_SAME.test(near.text.split(SIDE_CLAUSE)[0])) return '';
  const startOf = (/** @type {string} */ text) => text.replace(/^(?:and|but|while|whereas|und|aber|während)\s/i, '');
  const own = /^\p{Lu}[\p{L}\p{N}-]+/u.exec(startOf(near.text))?.[0] ?? '';
  if (own === '' || SMALL_WORDS.has(fold(own)) || hasWord(claim.words, fold(own))) return '';
  const isTold = clauses.some((clause) => clause !== near && startOf(clause.text).startsWith(subject.word));
  return isTold ? `${own}, not ${subject.word}` : '';
}

/**
 * A technical name of the claim that stands only in another clause, while the clause with the number has its own.
 * @param {Side} claim @param {Clause[]} clauses @param {Clause[]} home the clauses with the number
 */
function otherName(claim, clauses, home) {
  const namesOf = (/** @type {Side} */ { text, facts }) =>
    [...facts.codes, ...technicalNames(text).map((name) => ({ text: name }))].map((name) => name.text);
  for (const name of namesOf(claim)) {
    if (home.some(({ text }) => has(text, name)) || !clauses.some(({ text }) => has(text, name))) continue;
    // "But the greatest time (69.11 s)" goes on about the thing that was named before.
    const own = home.map((clause) => clauses.slice(0, clauses.indexOf(clause) + 1).map(namesOf)
      .findLast((names) => names.length > 0) ?? []);
    const names = own.flat();
    if (names.length > 0 && !names.some((other) => has(claim.text, other))) return `${names[0]}, not ${name}`;
  }
  return '';
}

/**
 * The only date of the claim belongs to another event: most of its words stand with another date.
 * @param {Side} claim @param {Side} quote
 */
function otherDate(claim, quote) {
  const [said, ...more] = claim.facts.dates;
  if (!said || said.month === 0 || more.length > 0) return '';
  /** @type {{ words: Set<string>, dates: Facts['dates'], when: string }[]} */
  const events = [];
  for (const sentence of sentencesIn(quote.text)) {
    let before = '';
    for (const part of sentence.split(NEXT_DATE)) {
      const { facts, words } = sideOf(`${before} ${part}`, null);
      const dates = facts.dates.filter(({ month }) => month > 0);
      // "And torn down two years later" is another event as well.
      const when = dates[0]?.text ?? first(LATER, part);
      if (when === '') {
        // A sentence may name its thing before the date.
        if (events.length === 0 || before !== '' || part === sentence.split(NEXT_DATE)[0]) before += ` ${part}`;
        else words.forEach((word) => events[events.length - 1].words.add(word));
        continue;
      }
      // "It was passed on 1 May and took effect on 2 June": the thing is named only once.
      const isSameThing = /^(?:and|und) \p{Ll}/u.test(part) && !NEXT_THING.test(` ${part}`);
      const [thing] = isSameThing ? events[events.length - 1]?.words ?? [] : [];
      if (thing) words.add(thing);
      events.push({ words, dates, when });
      before = '';
    }
    // Without a date it goes on about the event before.
    if (events.length > 0) contentOf(before).forEach((word) => events[events.length - 1].words.add(word));
  }
  const count = (/** @type {{ words: Set<string> }} */ { words }) =>
    [...claim.words].filter((word) => hasWord(words, word)).length;
  const isHome = (/** @type {{ dates: Facts['dates'] }} */ { dates }) => dates.some((known) => sameDate(said, known));
  const home = events.filter(isHome);
  const rival = events.find((event) => !isHome(event) && home.every((own) => count(event) > count(own)));
  return home.length > 0 && rival ? `${said.text}, in the quote ${rival.when}` : '';
}

/** Words that are names wherever they stand: "better_queue", "Node.js", "DeepIce", "all()". @param {string} text */
export const technicalNames = (text) =>
  (text.match(/(?<![\p{L}\p{N}_])\p{L}[\p{L}\p{N}]{0,60}(?:[-_.:][\p{L}\p{N}]{1,60}){0,8}(?:\(\))?/gu) ?? [])
    .filter((word) => /_|\p{Ll}\p{Lu}|\p{L}\.\p{L}|\(\)/u.test(word) && !/^(?:\p{L}\.)+\p{L}?$/u.test(word));
