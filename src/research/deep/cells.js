// @ts-check
/**
 * What stands in a cell of the table: the short answer, or the whole statement.
 *
 * "For children under 14 a day ticket costs 3 euros" is right, and "3 euros" under "Day ticket" is not. So the short
 * answer stands alone only when the call that checks the statements has seen it alone and calls it right. Where nobody
 * looked, the statement stands there as soon as it has a limit that the head of the column lacks: for whom, since
 * when, until when, under which condition.
 */
import { isDenied, words } from './agreement.js';
import { isForeign } from './claim-words.js';
import { conditionOf, isShownByDate, newestDay } from './conditions.js';
import { factsIn, onlyDate, readableDate } from './facts.js';
import { GROUP, anyOf } from './guard-words.js';
import { decimalSign, languageOf } from './language.js';
import { phrasesOf } from './phrases.js';
import { sameQuantity, unitOf } from './quantities.js';
import { shownQuote } from './rows.js';
import { shorten } from './safe-text.js';

/**
 * @typedef {import('./shapes.js').Brief} Brief
 * @typedef {import('./shapes.js').Claim} Claim
 * @typedef {import('./shapes.js').Slot} Slot
 *
 * @typedef {object} Place where the answer is to stand
 * @property {Slot} slot
 * @property {Brief} brief
 * @property {string} thing of the row
 * @property {boolean} [isEntry] the statement is from the entry of a register, whose sentences a program made: they
 *   say one thing each
 */

/** The whole statement in a cell. What is longer stands in the evidence. */
const MAX_TEXT = 200;

/* ───────────── limits ───────────── */

/** Behind these it is said where, when, for whom or under what condition something holds. No list of cases: the words
 * of a language for this are few. */
const LIMIT = anyOf(`in|on|at|around|near|for|during|between|under|over|above|below|within|inside|outside|from|since
  until|till|after|before|with|without|if|when|while|unless|except|excluding|only|as|but|then|first
  im|am|an|auf|bei|beim|um|für|während|zwischen|unter|über|innerhalb|außerhalb|von|vom|ab|seit|bis|nach|vor|mit|ohne
  wenn|falls|außer|nur|als|aber|dann|zuerst|sofern|sonst`);
/** These limit without another word behind them: "sonntags". */
const LIMIT_ALONE = /(?<!\p{L})(?:mon|diens|donners|frei|sams|sonn|werk|wochen|feier)tags(?!\p{L})/iu;
/** Where a register says something: that is no limit. */
const PLACES = ['npm', 'pypi', 'github', 'gitlab'];
/** More unknown words than this beside the answer say something that the head of the column does not say. */
const MOST_NEW = 1;

/**
 * Whether a statement has a limit that the head of its column lacks, so that its answer alone would say too much.
 * @param {Claim} claim with a value
 * @param {Place} place
 */
function isLimited(claim, { slot, brief, thing, isEntry = false }) {
  const { text, value = '', unit = '', lang } = claim;
  const { ask, label = '', condition = '' } = slot;
  const answer = `${value} ${unit}`;
  const known = new Set([...words(`${ask} ${label} ${condition} ${brief.question} ${thing} ${answer}`), ...PLACES]);
  const { text: plain, quantities } = factsIn(text, { lang });
  const [said] = factsIn(answer, { lang }).quantities;
  const own = said && quantities.find((one) => sameQuantity(said, one));
  // "18 euros an hour" and "at least 18 euros" are not "18 euros".
  const rate = own && own.per !== '' && said.per === '' ? /\p{L}+$/u.exec(own.text)?.[0] ?? '' : '';
  if (words(rate).some((word) => !known.has(word))) return true;
  if (own && ((own.bound && !said.bound) || (own.about && !said.about))) return true;
  // "9" is no answer when the source says "9 cents". The sentences of a register name what they count.
  const counted = own && unit === '' && !isEntry ? /^\s?\p{L}+/u.exec(plain.slice(own.end))?.[0] ?? '' : '';
  if (words(counted).some((word) => !known.has(word))) return true;
  const isNew = (/** @type {string} */ part) => {
    const [first] = words(part);
    return first !== undefined && !known.has(first);
  };
  const [clause, ...others] = clausesFor(text, value);
  const limits = [...clause.matchAll(LIMIT)].map((match) => clause.slice(match.index + match[0].length));
  // "…, but only for members" limits what stands before it, "…, published on 2 May" is another fact.
  const later = others.filter((other) => other.search(LIMIT) === 0).map((other) => other.replace(/^\p{L}+/u, ''));
  if ([...limits, ...later].some(isNew) || LIMIT_ALONE.test(text)) return true;
  if ((clause.match(GROUP) ?? []).some((group) => words(group).some((word) => !known.has(word)))) return true;
  // Words of two languages cannot be compared, and the sentences of a register say one thing each.
  if (isEntry || isForeign(claim, languageOf(brief.question))) return false;
  return words(clause).filter((word) => !known.has(word)).length > MOST_NEW;
}

/**
 * The part of a statement that has the answer, with everything before it, and the parts behind.
 * @param {string} text
 * @param {string} value
 */
function clausesFor(text, value) {
  const parts = text.split(/(?:[,;:]|\s[–—-])\s+/);
  const at = parts.findIndex((part) => part.toLowerCase().includes(value.toLowerCase()));
  return [parts.slice(0, Math.max(0, at) + 1).join(' '), ...parts.slice(Math.max(0, at) + 1)];
}

/* ───────────── the answer ───────────── */

/**
 * The answer of a statement in the form of the report, when it can stand alone.
 * @param {Claim} claim
 * @param {Place} place
 * @returns {string} '' when the statement has to stand there
 */
export function shortAnswer(claim, place) {
  const { value = '', unit = '', isShortRight, text } = claim;
  const { slot, brief } = place;
  if (value === '' || isShortRight === false) return '';
  const lang = languageOf(brief.question);
  const { list } = phrasesOf(lang);
  if (slot.kind === 'yes or no') {
    const isYes = /^(?:yes|ja|true)\b/i.test(value);
    if (!isYes && !/^(?:no|nein|false)\b/i.test(value)) return '';
    // "Shows no ads" easily becomes a "no" to "free of ads". Nobody but the checking call has compared the two.
    const isPlain = conditionOf(slot, brief.question) === '' && isYes !== isDenied(text) && !isLimited(claim, place);
    return isShortRight || isPlain ? list[isYes ? 'yes' : 'no'] : '';
  }
  if (isShortRight === undefined && isLimited(claim, place)) return '';
  if (slot.kind === 'date') {
    // Under "last change" only the day of a change may stand alone.
    const isDemand = isShownByDate(conditionOf(slot, brief.question));
    if (isDemand && !newestDay([claim], brief.today) && !isTwoDays(value)) return '';
    return dayIn(value, lang);
  }
  if (slot.kind !== 'number') return unit === '' ? value : `${value} ${unit}`;
  // "About 1.500 Meter" would be half English.
  if (isForeign(claim, lang) && /\p{L}{2}/u.test(value)) return '';
  return amountIn(claim, lang);
}

/** A date with two readings, such as "11/02/2025", is shown as it is written. @param {string} value */
const isTwoDays = (value) => factsIn(value).dates.length > 1 && onlyDate(value) === '';

/**
 * A date as the readers of the report write it. One with two readings stays as the page has it.
 * @param {string} value
 * @param {string | null} lang of the report
 */
export function dayIn(value, lang) {
  const { dates, rest } = factsIn(value);
  const day = onlyDate(value);
  // "Spring 1998" is more than its year.
  return day === '' || dates.length === 0 || /[\p{L}\p{N}]/u.test(rest) ? value : readableDate(day, lang ?? 'en');
}

/* ───────────── amounts ───────────── */

/** The words for a unit in both languages: for one and for several. Signs such as "km" are the same in both. */
const UNIT_WORDS = /** @type {Array<{ of: string, en: [string, string], de: [string, string] }>} */ ([
  ['metre', 'metres', 'Meter', 'Meter'], ['kilometre', 'kilometres', 'Kilometer', 'Kilometer'],
  ['centimetre', 'centimetres', 'Zentimeter', 'Zentimeter'], ['mile', 'miles', 'Meile', 'Meilen'],
  ['foot', 'feet', 'Fuß', 'Fuß'], ['gram', 'grams', 'Gramm', 'Gramm'],
  ['kilogram', 'kilograms', 'Kilogramm', 'Kilogramm'], ['tonne', 'tonnes', 'Tonne', 'Tonnen'],
  ['second', 'seconds', 'Sekunde', 'Sekunden'], ['minute', 'minutes', 'Minute', 'Minuten'],
  ['hour', 'hours', 'Stunde', 'Stunden'], ['day', 'days', 'Tag', 'Tage'], ['week', 'weeks', 'Woche', 'Wochen'],
  ['month', 'months', 'Monat', 'Monate'], ['year', 'years', 'Jahr', 'Jahre'],
  ['percent', 'percent', 'Prozent', 'Prozent'], ['euro', 'euros', 'Euro', 'Euro'],
  ['dollar', 'dollars', 'Dollar', 'Dollar'], ['litre', 'litres', 'Liter', 'Liter'],
  ['hectare', 'hectares', 'Hektar', 'Hektar'], ['square metre', 'square metres', 'Quadratmeter', 'Quadratmeter'],
  ['square kilometre', 'square kilometres', 'Quadratkilometer', 'Quadratkilometer'],
].map(([one, many, einer, viele]) => ({ of: one, en: [one, many], de: [einer, viele] })));
const PER = /^(.+?)\s(?:a|an|per|each|pro|je|im|in der|am)\s(\S+)$/i;

/**
 * An amount as the readers of the report write it: "1,500 metres" of an English page is "1.500 Meter" for a German,
 * who would take the first for one and a half.
 * @param {Claim} claim
 * @param {string | null} lang of the report
 */
export function amountIn({ value = '', unit = '', lang: from, text }, lang) {
  const [sign, own] = [decimalSign(lang), decimalSign(from)];
  let amount = value;
  if (sign !== null && own !== null && sign !== own) {
    // The statement can be in the language of the report already, and then it was checked in this form.
    const written = languageOf(text) === lang ? sameAmount(value, text, { from, lang }) : '';
    amount = written || value.replace(/\d+(?:[.,']\d+)*/g, (number) => inForm(number, from, sign));
  }
  const said = lang === from ? unit : unitIn(unit, lang, /^1(?!\d|[.,]\d)/.test(amount));
  return unit === '%' ? `${amount}%` : [amount, said].filter(Boolean).join(' ');
}

/** The number of a value as the statement writes it. @param {string} value @param {string} text
 * @param {{ from: string | null, lang: string | null }} languages */
function sameAmount(value, text, { from, lang }) {
  const [said, ...others] = factsIn(value, { lang: from }).quantities;
  const known = said && others.length === 0
    && factsIn(text, { lang }).quantities.find((one) => sameQuantity(said, one));
  return known ? /\d+(?:[.,']\d+)*/.exec(known.text)?.[0] ?? '' : '';
}

/**
 * @param {string} number digits with signs
 * @param {string | null} from
 * @param {',' | '.'} sign before the decimals in the language of the report
 */
function inForm(number, from, sign) {
  const [read, ...others] = factsIn(number, { lang: from }).quantities;
  // "3.10.2" is a version and no amount.
  if (!read || others.length > 0 || Number.isNaN(read.value)) return number;
  const [whole, decimals = ''] = read.written.split('.');
  const digits = whole.length === number.split(/[.,']/)[0].length ? whole
    : whole.replace(/\B(?=(?:\d{3})+$)/g, sign === ',' ? '.' : ',');
  return digits + (decimals && sign + decimals);
}

/** @param {string} unit @param {string | null} lang @param {boolean} isOne @returns {string} */
function unitIn(unit, lang, isOne) {
  if (lang !== 'en' && lang !== 'de') return unit;
  const [, what = unit, rate = ''] = PER.exec(unit) ?? [];
  const word = (/** @type {string} */ name, /** @type {boolean} */ one) => {
    const known = unitOf(name);
    const same = known && name.length > 2 && UNIT_WORDS.find(({ of }) => {
      const other = unitOf(of);
      return other?.measure === known.measure && other.factor === known.factor;
    });
    return same ? same[lang][one ? 0 : 1] : '';
  };
  const [counted, time] = [word(what, isOne) || what, rate && word(rate, true)];
  return rate === '' ? counted : time ? `${counted} ${lang === 'de' ? 'pro' : 'per'} ${time}` : unit;
}

/* ───────────── the statement ───────────── */

/**
 * The statement, short enough for a table. The name of the site stands in the evidence. Here only the change of the
 * language needs a word.
 * @param {Claim} claim
 * @param {string | null} lang of the report
 */
export function statementIn(claim, lang) {
  const { says, languages } = phrasesOf(lang);
  const text = shorten(claim.isQuote ? shownQuote(claim) : claim.text, MAX_TEXT);
  return (isForeign(claim, lang) ? says.foreignInList(languages[String(claim.lang)] ?? String(claim.lang)) : '')
    + (claim.isQuote ? `“${text}”` : text) + yearOf(claim, lang);
}

/**
 * Behind what an old page says: "18 euros (as of 2011)".
 * @param {Claim} claim
 * @param {string | null} lang of the report
 */
export const yearOf = ({ asOf }, lang) => (asOf ? phrasesOf(lang).asOf(asOf, false) : '');
