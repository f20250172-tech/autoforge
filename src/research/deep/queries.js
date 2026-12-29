// @ts-check
/**
 * What is typed into the search engines.
 *
 * A model that plans searches puts a guessed answer into them, a law number that does not exist, or a year of its own.
 * Such a search only finds pages that fit the guess. So names and numbers count only when they stand somewhere already.
 */
import { words } from './agreement.js';
import { hasName, namesIn, wordsIn } from './facts.js';
import { languageOf } from './language.js';

/** @typedef {{ query: string, slots: string[] }} Query `slots`: what it looks for; empty: the whole question */

const MAX_CHARS = 200;
/** In a longer question the small words stand in the way of the others. */
const PLAIN_WORDS = 9;
const MOST_WORDS = 14;
/** A query that shares so many of its words with an earlier one finds the same pages. */
const ALIKE = 0.7;
const SMALL_WORDS = new Set(`a about an and any are as at be been by can could did do does each for from had has have
  how i if in is it its me my of on one ones or our should so some such than that the their them
  then there these they this those to was we were what when where whether which who whom whose why
  will with would you your aber alle als am an auch auf aus bei bin das dass dem den der
  des die dies diese dieser du ein eine einem einen einer es für haben hat hatte ich im in ist
  kann können man mein mit nach oder sich sie sind so und uns unser unter von vor war waren warum
  was welche welcher welches wenn wer werden wie wieso wir wird wo wurde wurden zu zum zur`.split(/\s+/));
/** What is asked about a thing, or said about anything. Few descriptions of it hold these words. */
const ABOUT_WORDS = new Set(`active actively activity advantages alternative alternatives available benchmark
  benchmarks best better between cadence change changed changelog changelogs changes commit commits compare compared
  comparison comparisons compatibility compatible count counts current currently date dates definition difference
  differences documentation download downloads effect effects evidence example examples explained explanation facts
  false fastest first frequency get gets github guide history information install installing introduction last latest
  licence licences license licensed licenses licensing list maintained maintainer maintainers maintenance make makes
  maximum metadata minimum monthly most need needed needs new newest npm number official overview performance popular
  popularity price problem problems pros cons publication published pypi readme reason reasons recent recently
  recommend recommended release released releases repo report repositories repository requirement requirements
  requires require required result results review reviews run runs self star stars statistics status still study
  studies supported supports tag tags top trend trends trial true tutorial update updated updates usage use used uses
  using version versions vs weekly work working works year years
  aktiv aktive aktuell aktuelle alternativen beste besten datum empfehlung gepflegt gibt lizenz lizenzen
  neueste stimmt unterschied vergleich version versionen veröffentlicht veröffentlichung`.split(/\s+/));
/** These say something only together with others, and descriptions often use another word for them. */
const VAGUE_WORDS = new Set(`app application code command data development easy extension fast file files framework free
  full good hosted installation library libraries lightweight line maintain modern module name names open package
  packages plugin program programs project projects search server simple small software source support system tool tools
  bibliothek bibliotheken datei dateien name namen paket pakete paketen programm programme projekt projekte werkzeug
  werkzeuge`.split(/\s+/));

/**
 * The words of a text that say what it is about, as they are written.
 * @param {string} text
 * @returns {string[]}
 */
export function keyWords(text) {
  const all = text.match(/[\p{L}\p{N}][\p{L}\p{N}\p{M}]*(?:[.@/_+'’:-]+[\p{L}\p{N}\p{M}]+)*[+#]*/gu) ?? [];
  return [...new Set(all)].filter((word) => !SMALL_WORDS.has(word.toLowerCase()));
}

/** So long is the part of a word that mostly stays when it is bent: "published" and "publisher". */
const STEM = 5;

/**
 * What a text is about, in a form in which two texts can be compared: the beginnings of its words, and its numbers.
 * @param {string} text
 * @returns {string[]}
 */
export const stemsOf = (text) => [...keyWords(text), ...(text.match(/\d[\d.,]*\d|\d/g) ?? [])]
  .map((word) => word.toLowerCase().slice(0, /^\d/.test(word) ? undefined : STEM));

/** The words that tell what kind of thing is meant. @param {string} text */
export const tellingWords = (text) => keyWords(text).filter((word) => weightOf(word) >= 0);

/**
 * The words that say most, for a source that only finds what has every one of them: names and words with a digit in
 * them first, then the others in the order in which they were typed, because the subject mostly comes first. Tried with
 * the search of GitHub: whole phrases of five words and more found next to nothing there. A name narrows a search more
 * than any other word, so that with one of them three words are enough, and four without. The name of a package finds
 * it alone or with one word more ("click Python"), and only other things with two ("click setup py").
 *
 * A word that no description has ("licence", "2026") is never among them: with it nothing is found.
 * @param {string} query
 * @param {{ names?: string[], isSecondTry?: boolean }} [options] `names`: of packages, as far as they are known;
 *   `isSecondTry`: the first few were too many
 * @returns {string} in the order of the query; '' when nothing is left that such a source could find
 */
export function fewWords(query, { names = [], isSecondTry = false } = {}) {
  const known = new Set(names.map((name) => name.replace(/^@/, '').toLowerCase()));
  const weightIn = (/** @type {string} */ word) => (known.has(word.toLowerCase()) ? 3 : weightOf(word));
  const all = keyWords(query.replace(WITHOUT, ' '));
  const ranked = all.map((word, at) => ({ word, at, weight: weightIn(word) })).filter(({ weight }) => weight > NEVER)
    .map((one) => ({ ...one, score: 0.8 * (1 - one.at / all.length) + one.weight }))
    .sort((a, b) => b.score - a.score || a.at - b.at);
  const telling = ranked.filter(({ score }) => score >= 0);
  const best = telling[0]?.weight ?? 0;
  const [first, second] = best > 1 ? ROOM.package : best > 0 ? ROOM.name : ROOM.words;
  // One word alone finds everything and nothing, but a name is a search of its own.
  const kept = telling.length >= ROOM.words[1] || best > 0 ? telling : ranked.slice(0, ROOM.words[1]);
  if (kept.every(({ weight }) => weight < 0)) return '';
  return kept.slice(0, isSecondTry ? second : first).sort((a, b) => a.at - b.at)
    .map(({ word }) => word).join(' ').slice(0, MAX_CHARS);
}

/** How many words are few, by the best of them; the second number: when the first found nothing. */
const ROOM = { package: [2, 1], name: [3, 2], words: [4, 2] };
/** So little says a word that few descriptions have. */
const NEVER = -1;
/** So many things of one query get a question each. */
const MOST_THINGS = 3;

/**
 * What a source is asked that only finds what has every word: no text has the names of three programs, so each thing
 * that a query names gets a question of its own.
 * @param {string} query
 * @param {{ names?: string[], homes?: Map<string, string> }} [known] `names` of things, as far as they are known;
 *   `homes`: where the code of some of them lies ("owner/name"), for a source that knows such addresses
 * @returns {string[][]} for each thing what is asked, and what is asked when that finds nothing; empty when nothing in
 *   the query can be found there
 */
export function fewQuestions(query, { names = [], homes = new Map() } = {}) {
  const found = names.filter((name, i) => patternOf(name).test(query)
    && names.findIndex((other) => other.toLowerCase() === name.toLowerCase()) === i);
  // "bull" does not stand in "bull-board", when that is a name too.
  const things = found.filter((name) => {
    const without = found.reduce((text, other) =>
      (other.length > name.length && patternOf(name).test(other) ? text.replace(patternOf(other), ' ') : text), query);
    return patternOf(name).test(without);
  });
  const triesFor = (/** @type {string} */ text, /** @type {string[]} */ own) =>
    [...new Set([false, true].map((isSecondTry) => fewWords(text, { names: own, isSecondTry })))].filter(Boolean);
  if (things.length === 0) {
    const [first, second] = triesFor(query, []);
    // "reedbed/tern stopped": no description has the last word, and the address of a project is found by itself.
    const [address = ''] = PROJECT.exec(query) ?? [];
    return [[...new Set([first, address || second])].filter(Boolean)].filter(({ length }) => length > 0);
  }
  return things.slice(0, MOST_THINGS).map((name) => {
    const own = things.reduce((text, other) =>
      text.replace(patternOf(other), other === name ? ` ${name.replace(/^@/, '')} ` : ' '), query);
    const home = homes.get(name) ?? '';
    const parts = [...home.split('/'), name.replace(/^@/, '')].map((part) => part.toLowerCase());
    // "colinhacks zod releases" asks for nothing but the project.
    const isAlone = keyWords(own).every((word) => parts.includes(word.toLowerCase()) || weightOf(word) < 0);
    return home !== '' && isAlone ? [home] : triesFor(own, [name]);
  });
}

/** A name with any sign or space where it has one: "graphile worker" is "graphile-worker". @param {string} name */
const patternOf = (name) => new RegExp(String.raw`(?<![\p{L}\p{N}])@?${(name.match(/[\p{L}\p{N}]+/gu) ?? [])
  .join('[^\\p{L}\\p{N}]?')}(?![\p{L}\p{N}])`, 'iu');

/** "owner/name", as places for code write it. */
const PROJECT = /(?<![\p{L}\p{N}/.])[a-z\d][\w-]{2,}\/[\w.-]{3,}(?![\p{L}\p{N}/])/iu;

/** "Without LaTeX" does not look for LaTeX. */
const WITHOUT = /(?<!\p{L})(?:without|ohne)\s+\S+/giu;

/** @param {string} word */
function weightOf(word) {
  const plain = word.toLowerCase();
  if (/^\d+$/.test(word)) return -2; // a year or a count stands in few descriptions
  if (ABOUT_WORDS.has(plain)) return -1;
  if (VAGUE_WORDS.has(plain)) return -0.75;
  return /\p{Lu}/u.test(word) || (/\p{L}/u.test(word) && /[\d.+#@/_]/.test(word)) ? 1 : 0;
}

/** The question as a query: it always stays one of them. @param {string} question */
export function questionQuery(question) {
  const plain = question.replace(/["“”„?¿!]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (plain.split(' ').length <= PLAIN_WORDS) return plain.slice(0, MAX_CHARS);
  return keyWords(plain).slice(0, MOST_WORDS).join(' ').slice(0, MAX_CHARS) || plain.slice(0, MAX_CHARS);
}

/**
 * Queries that can be used: without what the model made up, and none that was tried already.
 * @param {Query[]} planned in the order of their use
 * @param {{ question: string, known: string, tried: string[], today: string, most: number }} context
 *   `known`: the question, the plan and what was read
 * @returns {Query[]}
 */
export function usableQueries(planned, { question, known, tried, today, most }) {
  const isEnglish = (languageOf(question) ?? 'en') === 'en';
  const book = wordsIn(known);
  const numbers = new Set([...(known.match(/\d+/g) ?? []), today.slice(0, 4)]);
  /** @type {Query[]} */
  const kept = [];
  for (const { query: written, slots } of planned) {
    if (kept.length >= most) break;
    // In another language names look different, and German writes every noun with a capital.
    const invented = isEnglish
      ? namesIn(`a ${plain(written)}`).filter((name) => !hasName(name, book)).map(({ word }) => word) : [];
    const query = plain(written).split(' ')
      .filter((word) => (word.match(/\d+/g) ?? []).every((number) => numbers.has(number)))
      .filter((word) => !invented.some((name) => word.replace(/[^\p{L}\p{N}]+$/u, '') === name))
      .join(' ').slice(0, MAX_CHARS).trim();
    if (query === '' || keyWords(query).length < Math.min(2, keyWords(written).length)) continue;
    if ([...tried, ...kept.map((other) => other.query)].some((other) => isAlike(query, other))) continue;
    kept.push({ query, slots });
  }
  return kept;
}

/** Without signs that a search engine reads as orders. @param {string} query */
const plain = (query) => query.replace(/["“”„«»()?!]+/g, ' ').replace(/(?<=^|\s)(?:-|\w+:)(?=\S)/g, '')
  .replace(/\b(?:AND|OR|NOT)\b/g, ' ').replace(/\s+/g, ' ').trim();

/** @param {string} query @param {string} other */
function isAlike(query, other) {
  const [own, before] = [new Set(words(query)), new Set(words(other))];
  if (own.size === 0) return query.toLowerCase() === other.toLowerCase();
  // The same search for another thing is another search.
  if (namedOnlyIn(query, before).length > 0 && namedOnlyIn(other, own).length > 0) return false;
  // A short query within a long one is another search too. The same words with one more are not.
  const shared = [...own].filter((word) => before.has(word)).length;
  return shared / Math.max(own.size, before.size) >= ALIKE;
}

/**
 * Names, and words with a number, that the other query does not have.
 * @param {string} query
 * @param {Set<string>} other its words
 */
const namedOnlyIn = (query, other) => query.split(' ')
  .filter((word) => /^\p{Lu}|\d/u.test(word) && words(word).every((part) => !other.has(part)));
