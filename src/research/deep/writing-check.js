// @ts-check
/**
 * Whether the sentences of a report say only what the claims say.
 *
 * The model that writes sees checked claims only, and still adds a figure, a date or a name that sounds right. These
 * can be compared. A sentence that is refused costs nothing: the model may try once more, and then the claims stand
 * there in their own words. So a wrong number is always refused, and a name only when there is no other reading.
 */
import { isQuoteFrom } from '../quotes.js';
import { words } from './agreement.js';
import { claimAsSentence, isForeign, isSaidIn } from './claim-words.js';
import { conditionsOf, unlimited } from './compared.js';
import { exchangedIn } from './exchanged.js';
import {
  factsIn, hasCode, hasName, isNegative, isPartOfName, monthOf, namesIn, sameDate, wordsIn,
} from './facts.js';
import { anyOf, isAlike } from './guard-words.js';
import { languageOf } from './language.js';
import { sameQuantity } from './quantities.js';

/**
 * @typedef {import('./shapes.js').CheckedSentence} CheckedSentence
 * @typedef {import('./shapes.js').Claim} Claim
 * @typedef {import('./shapes.js').Page} Page
 * @typedef {import('./shapes.js').WrittenSentence} WrittenSentence
 *
 * @typedef {CheckedSentence & { apart?: string[], signs?: string[] }} Compared `apart`: claims that the model named and
 *   that have nothing to do with the sentence; `signs`: what code cannot decide, as questions for the last look
 */

/** The model writes the numbers of its claims into the text as well: "[C1]", "(C1, C2)", "[3]". */
const MARKS = /\s*(?:\[\s*C?\d+(?:\s*,\s*C?\d+)*\s*\]|\(\s*C\d+(?:\s*,\s*C\d+)*\s*\))/gi;
const QUOTED = /["“„«]([^"“”„«»]+)["”“»]/g;
/** Fewer words in quotation marks are often a term and no quote. */
const MIN_QUOTED_WORDS = 4;
/** German joins a name to nouns: the "sqlite3-Bibliothek" is the library "sqlite3". "Sqlite3-5" is another name. */
const NOUNS_BEHIND = /(?<=\d)(?:-\p{Lu}\p{Ll}+)+$/u;
/** A sentence with one of these speaks of all its claims, even where it has no word of them. */
const COLLECTS = anyOf(`both|all|each|every|none|neither|two|three|four|five|six|seven|eight|nine|ten|most|others?
  beide\\w*|alle\\w?|jede\\w?|keine\\w?|zwei|drei|vier|fünf|sechs|sieben|acht|neun|zehn|meisten|andere\\w?`);
/** So many claims that no sentence speaks of are put back into one text. The others stand in the evidence. */
const MOST_APART = 2;

/**
 * @param {WrittenSentence[]} sentences as the model returned them
 * @param {Claim[]} claims
 * @param {{ question: string, pages: Page[] }} context numbers and names of the question may be used; the title and the
 *   address of a page may be named, but its date is not what it says
 * @returns {Compared[]} without the marks that the model wrote into the text
 */
export function checkSentences(sentences, claims, { question, pages }) {
  if (!Array.isArray(sentences)) return [];
  const claimOf = new Map(claims.map((claim) => [claim.id, claim]));
  const usedAsNames = new Set(claims.flatMap(({ text, quote }) => namesIn(`${text}\n${quote}`)).map(({ key }) => key));
  return sentences.map((sentence) => {
    const said = String(sentence?.text ?? '').replace(/\s+/g, ' ').trim();
    const text = said.replace(MARKS, '');
    const named = [sentence?.claims ?? [], said.match(MARKS) ?? []].flat()
      .flatMap((id) => String(id).match(/\d+/g) ?? []);
    const cited = [...new Set(named)].flatMap((n) => claimOf.get(`C${n}`) ?? []);
    const apart = strangersIn(text, cited, question);
    const own = cited.filter((claim) => !apart.includes(claim));
    const problems = [];
    /** @type {string[]} */
    const signs = [];
    if (!/\p{L}/u.test(text)) problems.push('The sentence is empty.');
    else if (own.length === 0) problems.push('The sentence names no statement from the list.');
    else {
      const source = own.flatMap(({ text: claim, quote, value = '', unit = '', year = '' }) =>
        [claim, quote, `${value} ${unit}`, year]).join('\n');
      const list = own.map(({ id }) => id).join(', ');
      const from = pages.filter(({ id }) => own.some(({ page }) => page === id));
      const about = from.map(({ url, title }) => `${title}\n${url.replace(/[./-]+/g, ' ')}`).join('\n');
      problems.push(
        ...numberProblems(text, own, question).map((what) => `The ${what} is not in ${list}.`),
        ...nameProblems(text, `${source}\n${question}\n${about}`, usedAsNames)
          .map((name) => `The name ${name} is not in ${list}.`),
        ...quoteProblems(text, own),
        ...exchangedIn(text, own).map(({ thing, figure }) =>
          `“${thing}” and “${figure}” stand together here, and in none of ${list}.`),
      );
      const wide = unlimited(text, own);
      if (wide !== '') problems.push(wide);
      if (isFlipped(text, own)) {
        // "Free of charge" and "costs nothing" say the same. With the same words on both sides nothing is left to ask.
        if (isInWordsOf(text, own)) problems.push(`Look at "not": the sentence and ${list} say the opposite.`);
        else signs.push('"not": only one side has a "not". Do the statements still say the same?');
      }
    }
    return {
      ok: problems.length === 0, text, claims: own.map(({ id }) => id), problems, ...(signs.length > 0 && { signs }),
      ...(apart.length > 0 && { apart: apart.map(({ id }) => id) }),
    };
  });
}

/**
 * Claims that have nothing in common with the sentence but the thing that all of them are about. A number in brackets
 * behind a sentence says "this proves it", and these prove something else.
 * @param {string} text
 * @param {Claim[]} cited
 * @param {string} question
 * @returns {Claim[]}
 */
function strangersIn(text, cited, question) {
  if (cited.length < 2 || text.search(COLLECTS) !== -1) return [];
  const lang = languageOf(text);
  const said = words(text);
  const of = new Map(cited.map((claim) => [claim, words(`${claim.text} ${claim.value ?? ''} ${claim.unit ?? ''}`)]));
  const subject = [...words(question), ...cited.flatMap(({ thing = '' }) => words(thing)),
    ...(of.get(cited[0]) ?? []).filter((word) => cited.every((claim) => of.get(claim)?.includes(word)))];
  const common = new Map([...of].map(([claim, own]) =>
    [claim, said.filter((word) => own.some((other) => isAlike(word, other)))]));
  return cited.filter((claim) => {
    // Words of another language are never the same words.
    if ((languageOf(claim.text) ?? claim.lang) !== lang) return false;
    const mine = common.get(claim) ?? [];
    if (mine.some((word) => /\d/.test(word) || !subject.some((other) => isAlike(word, other)))) return false;
    return cited.some((other) => {
      const theirs = common.get(other) ?? [];
      return theirs.length > mine.length && mine.every((word) => theirs.includes(word));
    });
  });
}

/**
 * @param {string} text
 * @param {Claim[]} own the claims that the sentence names
 * @param {string} question
 * @returns {string[]}
 */
function numberProblems(text, own, question) {
  const said = factsIn(text, { lang: languageOf(text) ?? languageOf(question) });
  // Every text is read in its own language: "14.700" is a large number on a German page only.
  const sources = [
    factsIn(question, { lang: languageOf(question) }),
    // "At 20 °C" stands in the heading, and the sentence has to say it.
    ...own.flatMap((claim) => conditionsOf(claim).map(({ line }) => factsIn(line, { lang: claim.lang }))),
    ...own.flatMap(({ text: claim, quote, value = '', unit = '', year = '', lang }) => [
      factsIn(claim, { lang: languageOf(claim) ?? lang }), factsIn(`${quote}\n${value} ${unit}\n${year}`, { lang }),
    ]),
  ];
  const known = {
    quantities: sources.flatMap(({ quantities }) => quantities), dates: sources.flatMap(({ dates }) => dates),
    text: sources.map((source) => source.text).join('\n'),
  };
  const isGerman = (languageOf(text) ?? languageOf(question)) === 'de';
  const isNamed = (/** @type {string} */ code) =>
    hasCode(code, known.text) || (isGerman && hasCode(code.replace(NOUNS_BEHIND, ''), known.text));
  const quantities = said.quantities.filter((quantity) =>
    // "one of them", and "two studies" where two are named, count what is there.
    !(quantity.word && quantity.plain && quantity.value <= Math.max(1, own.length))
    && !known.quantities.some((other) => sameQuantity(quantity, other))
    && !isPartOfName(quantity, said, known.text));
  // The year may stand in another place than the day. It is among the numbers, which are compared as well.
  const isKnown = (/** @type {import('./facts.js').FoundDate} */ date) =>
    known.dates.some((other) => sameDate(date, other.year === 0 ? { ...other, year: date.year } : other));
  // "04/05/2024" is found twice, once for each reading. One that is known is enough.
  // A year alone is among the numbers.
  const dates = said.dates.filter(({ at, month }) =>
    month > 0 && !said.dates.some((date) => date.at === at && isKnown(date)));
  return [
    ...new Set(dates.map(({ text: date }) => `date ${date}`)),
    ...quantities.filter(({ at }) => !dates.some((date) => date.at === at))
      .map((quantity) => `number ${quantity.text}`),
    ...said.codes.filter((code) => !isNamed(code.text)).map((code) => `name ${code.text}`),
  ];
}

/**
 * @param {string} text
 * @param {string} source
 * @param {Set<string>} usedAsNames keys of the names in all claims
 * @returns {string[]}
 */
function nameProblems(text, source, usedAsNames) {
  // German writes every noun with a capital, so that a capital says nothing about names.
  if (languageOf(text) === 'de') return [];
  const words = wordsIn(source);
  const months = factsIn(source).dates.map(({ month }) => month).filter(Boolean);
  // "May" in "in May" is a date, and was looked at as one.
  const inDates = factsIn(text).dates.map((date) => date.text).join(' ');
  // The first word has a capital in any case. It is a name when the sources write it with a capital elsewhere.
  const [first] = namesIn(`a ${text}`);
  const isName = first && text.startsWith(first.word) && usedAsNames.has(first.key) && monthOf(first.word) === 0;
  return [...(isName ? [first] : []), ...namesIn(text)]
    .filter(({ word }) => !months.includes(monthOf(word)) && !(monthOf(word) > 0 && inDates.includes(word)))
    .filter((name) => !hasName(name, words)).map(({ word }) => word);
}

/** @param {string} text @param {Claim[]} own @returns {string[]} */
function quoteProblems(text, own) {
  const stands = (/** @type {string} */ piece) =>
    piece.trim() === '' || own.some(({ quote }) => isQuoteFrom(piece, quote));
  return [...text.matchAll(QUOTED)].map(([, quoted]) => quoted)
    .filter((quoted) => quoted.trim().split(/\s+/).length >= MIN_QUOTED_WORDS)
    .filter((quoted) => !quoted.split(/\[?(?:\.\.\.|…)\]?/).every(stands))
    .map((quoted) => `The words in quotation marks are not those of the source: ${quoted}`);
}

/**
 * Whether a "not" was lost or added. Several claims that differ in this say nothing.
 * @param {string} text
 * @param {Claim[]} own
 */
function isFlipped(text, own) {
  const denies = own.map((claim) => isNegative(claim.text));
  return isNegative(text)
    ? !denies.includes(true) && !own.some(({ quote }) => isNegative(quote))
    : !denies.includes(false);
}

/** @param {string} text @param {Claim[]} own @returns {boolean} whether it has no word that is not in these claims */
function isInWordsOf(text, own) {
  const known = own.flatMap((claim) => words(claim.text));
  return words(text).every((word) => known.some((other) => isAlike(word, other)));
}

/**
 * Claims that a sentence was said to rest on, and that no sentence speaks of. They are said in their own words behind
 * it, also when the sentence itself is refused: else they would stand nowhere, because no section repeats them.
 * @param {Compared[]} checked
 * @returns {Set<string>} only a few: a model that names all claims behind each sentence says nothing with that
 */
export function straysOf(checked) {
  const cited = new Set(checked.flatMap(({ claims }) => claims));
  return new Set([...new Set(checked.flatMap(({ apart = [] }) => apart))].filter((id) => !cited.has(id))
    .slice(0, MOST_APART));
}

/**
 * The text as it can be used: where a sentence was refused, its claims stand in their own words. The same goes for
 * claims that a sentence was said to rest on, and that no sentence speaks of.
 * @param {Compared[]} checked
 * @param {Claim[]} claims
 * @param {import('./claim-words.js').Reader} [reader]
 * @returns {WrittenSentence[]} no claim is repeated that a good sentence has already; one in a foreign language is
 *   left out as well when a good sentence says the same, and then it still stands in the evidence
 */
export function replaceRefused(checked, claims, reader) {
  const claimOf = new Map(claims.map((claim) => [claim.id, claim]));
  const good = checked.filter(({ ok }) => ok);
  const used = new Set(good.flatMap((sentence) => sentence.claims));
  const lang = reader?.lang ?? null;
  const isSaid = (/** @type {Claim} */ claim) => isForeign(claim, lang) && good.some((sentence) =>
    sentence.claims.some((id) => claimOf.get(id)?.slot === claim.slot) && isSaidIn(claim, sentence.text, lang));
  const strays = straysOf(checked);
  return checked.flatMap(({ ok, text, claims: ids, apart = [] }) => {
    const missing = [...(ok ? [] : ids), ...apart.filter((id) => strays.has(id))].filter((id) => !used.has(id));
    for (const id of missing) used.add(id);
    const alone = missing.flatMap((id) => claimOf.get(id) ?? []).filter((claim) => !isSaid(claim))
      .map((claim) => claimAsSentence(claim, reader));
    return ok ? [{ text, claims: ids }, ...alone] : alone;
  });
}
