// @ts-check
/**
 * What belongs to a claim beside its words: the value, the unit and the thing it is about. And whether bare words of a
 * page can answer a point at all.
 *
 * The call that checks a claim sees its words only. A model that finds two prices in one sentence easily writes one
 * into the claim and the other into the field, and the table of the report is made from the fields. So a field holds
 * only what the words of the claim say as well.
 */
import { forbids, isDenied, words } from './agreement.js';
import { factsIn, hasCode, namesIn, sameDate } from './facts.js';
import { clausesOf } from './guard-clauses.js';
import { SMALL_WORDS, contentOf, fold, has, hasWord } from './guard-words.js';
import { bareName } from './names.js';
import { compareQuantities, unitOf } from './quantities.js';
import { answerIn } from './things.js';

/**
 * @typedef {import('./facts.js').Quantity} Quantity
 * @typedef {import('./shapes.js').Slot} Slot
 *
 * @typedef {object} Place where a value has to stand
 * @property {string} text of the claim
 * @property {string | null} lang of the claim
 * @property {string} quote as it is read
 * @property {string | null} quoteLang
 */

/** Units of one family answer the same question. */
const FAMILIES = [['usd', 'eur', 'gbp', 'jpy'], ['time', 'months'], ['celsius', 'fahrenheit'],
  ['percent', 'percentage points', 'times']];
const [MONEY, TIME, WARMTH, SHARE] = FAMILIES;
/** What is measured, where a point names no unit. "Length" is not here: a course has one too. */
const DIMENSIONS = /** @type {Array<[string, string[]]>} */ ([
  ['height|width|depth|distance|altitude|elevation|diameter|breite|tiefe|entfernung|durchmesser', ['length']],
  // Of a tower, or of a fine.
  ['höhe', ['length', ...MONEY]],
  ['length|länge', ['length', 'data', ...TIME]], ['weight|gewicht', ['mass']], ['speed|geschwindigkeit', ['speed']],
  ['price|costs?|fee|fare|preis|kosten|gebühr', MONEY], ['duration|age|dauer|alter', TIME],
  ['temperature|temperatur', WARMTH], ['percentage|prozentsatz', SHARE],
]).map(([list, measures]) => ({ names: new RegExp(`(?<!\\p{L})(?:${list})(?!\\p{L})`, 'iu'), measures }));
/** "In square metres", "number of days". */
const UNIT_ASKED = new RegExp('(?<!\\p{L})(in|number of|how many|anzahl(?: der)?|zahl der|wie viele)\\s+(?:the\\s+)?'
  + '(\\p{L}+(?:\\s\\p{L}+)?)', 'giu');
/** Words that answer "is it allowed", beside those that forbid. */
const ALLOWS = /(?<!\p{L})(?:allow\w*|permit\w*|legal\w*|erlaubt\w*|gestattet\w*|zulässig\w*)(?!\p{L})/giu;
/** Words of a point that say nothing about its subject. */
const GENERAL = new Set(fold(`name names date dates year years day days month months time list whether kind type
  answer question part jahr jahre tag tage monat datum zeit liste anzahl zahl wert ob art frage`).split(/\s+/));
const ANSWER = /^\W*(?:(?<yes>yes|ja|oui|sí|true)|(?:no|nein|non|false))(?!\p{L})/iu;
/** So much of a yes or no question has to stand in a statement before its "not" is compared with the answer. */
const MOST_OF_IT = 0.75;

/** @param {string} value */
const hasAmount = (value) => factsIn(value).quantities.length > 0 || factsIn(value).dates.length > 0;

/**
 * Whether a number, a date or a name really stands in a text.
 * @param {string} value
 * @param {string} text
 * @param {string | null} lang
 */
export function stands(value, text, lang) {
  const [said, known] = [factsIn(value, { lang }), factsIn(text, { lang })];
  if (!hasAmount(value)) {
    const [all, wanted] = [words(text), words(value)];
    return wanted.length > 0 && wanted.every((word) => all.includes(word));
  }
  return said.quantities.every((quantity) => known.quantities.some((other) =>
    ['same', 'near'].includes(compareQuantities(quantity, other))))
    && said.dates.every(({ month, at }) => month === 0
      || said.dates.some((date) => date.at === at && known.dates.some((other) => sameDate(date, other))));
}

/* ───────────── what is measured ───────────── */

/** @param {string} measure @returns {string[]} */
const familyOf = (measure) => FAMILIES.find((family) => family.includes(measure)) ?? [measure];

/** @param {string} ask @returns {string[]} the measures that can answer a point; empty when it does not tell */
function measuresFor(ask) {
  const asked = [...ask.matchAll(UNIT_ASKED)].map(([, how, words]) =>
    ({ how, unit: factsIn(`1 ${words}`).quantities[0]?.unit }));
  const units = asked.flatMap(({ unit }) => unit ?? []);
  if (units.length > 0) return units.flatMap(({ measure }) => familyOf(measure));
  // "Number of visitors by age": they are counted, and nothing is measured.
  if (asked.some(({ how }) => how.toLowerCase() !== 'in')) return [];
  return DIMENSIONS.filter(({ names }) => names.test(ask)).flatMap(({ measures }) => measures);
}

/** What is counted by a number without a known unit: "crowns". @param {string} text @param {Quantity} quantity */
function countedIn(text, { unit, end }) {
  const next = unit ? '' : /^\s?(\p{L}{3,})/u.exec(text.slice(end))?.[1] ?? '';
  return SMALL_WORDS.has(fold(next)) ? '' : next;
}

/**
 * Whether an amount can be what is asked for: minutes are no length.
 * @param {Quantity} quantity
 * @param {string[]} measures
 * @param {string} text in which it stands
 */
function fits(quantity, measures, text) {
  if (quantity.year) return false;
  if (measures.length === 0) return true;
  if (quantity.unit) return measures.includes(quantity.unit.measure);
  // "22 piers" are no metres. There is more money than we know, and in a table the head names the unit.
  return countedIn(text, quantity) === '' || measures.includes(MONEY[0]);
}

/* ───────────── the value ───────────── */

/**
 * The value of a claim: that of the model when the words of the claim say it too, otherwise the only one that these
 * words have. In bare words of the page nothing is looked for: there the model was wrong already.
 * @param {{ value: string, unit: string }} given
 * @param {Slot} slot
 * @param {Place} place
 * @param {{ thing: string, names: string[], known: string[], isQuote: boolean }} about `names` of the thing; `known`:
 *   all things that the page names; `isQuote`: the words of the claim are those of the page
 * @returns {{ value?: string, unit?: string }} empty when nobody can tell
 */
export function valueOf({ value, unit }, slot, place, { thing, names, known, isQuote }) {
  const { kind, ask, of } = slot;
  if (kind === 'list' || (value === '' && !of)) return {};
  if (kind === 'yes or no' && ANSWER.test(value)) return contradicts(value, place.text, ask) ? {} : { value };
  const measures = kind === 'number' ? measuresFor(ask) : [];
  const { quantities, text: plain } = factsIn(place.text, { lang: place.lang });
  const amounts = quantities.filter((quantity) => fits(quantity, measures, plain));
  const isSafe = (/** @type {string} */ wanted) => canBeSaid(wanted, kind, place)
    && (kind !== 'number' || (isAmongst(wanted, amounts, place.lang)
      && belongs(wanted, place, amounts, { about: `${thing} ${ask}`, known })));
  if (value !== '' && isSafe(`${value} ${unit}`)) return { value, ...unitOfClaim(value, unit, place) };
  if (value !== '' && unit !== '' && isSafe(value)) return { value, ...unitOfClaim(value, unit, place) };
  if (isQuote && !of) return {};
  const [only, ...others] = new Set(amounts.map(({ text }) => text));
  if (kind === 'number' && only !== undefined && others.length === 0) {
    const counted = countedIn(plain, amounts[0]);
    return isSafe(only) ? { value: only, ...(counted && { unit: counted }) } : {};
  }
  const found = answerIn(place.text, kind, names);
  return found !== '' && isSafe(found) ? { value: found } : {};
}

/**
 * Whether a value has the form that is asked for and stands in the claim. A number or a date has to stand in the quote
 * as well.
 * @param {string} value
 * @param {string} kind
 * @param {Place} place
 */
function canBeSaid(value, kind, { text, lang, quote, quoteLang }) {
  const { quantities, dates } = factsIn(value);
  if (kind === 'number' && quantities.length === 0) return false;
  if (kind === 'date' && dates.length === 0 && !/(?<!\d)\d{3,4}(?!\d)/.test(value)) return false;
  // A claim in another language than its page can have its numbers in the signs of either.
  if (!stands(value, text, lang) && !stands(value, text, quoteLang)) return false;
  return !hasAmount(value) || stands(value, quote, quoteLang);
}

/** @param {string} value @param {Quantity[]} amounts @param {string | null} lang */
const isAmongst = (value, amounts, lang) => factsIn(value, { lang }).quantities.every((said) =>
  amounts.some((known) => ['same', 'near'].includes(compareQuantities(said, known))));

/**
 * Whether a number belongs to what the claim is about, when the claim has several: "the Northbath costs 6 euros, and
 * the Southbath costs 9 euros".
 * @param {string} value
 * @param {Place} place
 * @param {Quantity[]} amounts
 * @param {{ about: string, known: string[] }} subject
 */
function belongs(value, { text, lang }, amounts, { about, known }) {
  if (new Set(amounts.map((amount) => amount.value)).size < 2) return true;
  const parts = clausesOf(text, lang).filter((clause) =>
    amounts.some((amount) => stands(amount.text, clause.text, lang)));
  if (parts.length > 1) {
    const wanted = [...contentOf(about)];
    const scores = parts.map((clause) => wanted.filter((word) => hasWord(clause.words, word)).length);
    return parts.some((clause, i) => scores[i] === Math.max(...scores) && stands(value, clause.text, lang));
  }
  return new Set(known.filter((name) => isNamedIn(name, text)).map(bareName)).size < 2;
}

/**
 * The unit of a value. The claim itself says it, right behind the number: "6 miles long" is not 6 km, and "19 euros a
 * week" is not 19 euros a month. The one that the model gives counts only as another way to write the same unit, or
 * where the claim has none: in a table the head names it.
 * @param {string} value
 * @param {string} unit
 * @param {Place} place
 * @returns {{ unit?: string }}
 */
function unitOfClaim(value, unit, { text, lang, quote, quoteLang }) {
  if (unit === '') return {};
  const [said] = factsIn(`${value} ${unit}`, { lang }).quantities.slice(-1);
  const own = sameNumberIn(value, factsIn(text, { lang }).quantities, lang)
    ?? sameNumberIn(value, factsIn(quote, { lang: quoteLang }).quantities, lang);
  if (own?.unit) {
    if (said?.unit && isSameUnit(said, own)) return { unit };
    const behind = own.text.replace(own.word ? /^\S+\s*/ : /^[-\s]*[\d.,'\s]*/, '').trim();
    // "$12" has its unit in front.
    const sign = MONEY.includes(own.unit.measure) ? own.unit.measure.toUpperCase() : '';
    return behind !== '' || sign !== '' ? { unit: behind || sign } : {};
  }
  const around = `${text}\n${quote}`;
  const isMeasured = said?.unit && factsIn(around, { lang }).quantities.some((other) =>
    other.unit && isSameUnit(said, other));
  if (said?.unit) return isMeasured || has(around, unit) ? { unit } : {};
  return contentOf(unit).size === 0 || [...contentOf(unit)].some((word) => has(around, word)) ? { unit } : {};
}

/** @param {string} value @param {Quantity[]} quantities @param {string | null} lang the last of a range has the unit */
function sameNumberIn(value, quantities, lang) {
  const last = factsIn(value, { lang }).quantities.at(-1);
  return last && quantities.find(({ written }) => Number(written) === Number(last.written));
}

/** "km" and "kilometres", but not "a week" and "a month". @param {Quantity} a @param {Quantity} b */
const isSameUnit = (a, b) =>
  a.unit?.measure === b.unit?.measure && a.unit?.factor === b.unit?.factor && a.per === b.per;

/**
 * "Swimming is not allowed" with the value "yes", when it was asked whether swimming is allowed.
 * @param {string} value
 * @param {string} text
 * @param {string} ask
 */
export function contradicts(value, text, ask) {
  // In "yes, but not after dark" the "not" is about something else.
  if (/[,;:(]|(?<!\p{L})(?:but|except|aber|außer)(?!\p{L})/iu.test(text)) return false;
  // "Allowed" and "forbidden" are what is compared, so that they need not be the same word.
  const isRule = forbids(text) || text.search(ALLOWS) >= 0;
  const asked = [...contentOf(isRule ? ask.replace(ALLOWS, ' ') : ask)].filter((word) => !GENERAL.has(word));
  const said = contentOf(text);
  const shared = asked.filter((word) => hasWord(said, word)).length;
  if (asked.length === 0 || shared / asked.length < MOST_OF_IT) return false;
  return Boolean(ANSWER.exec(value)?.groups?.yes) !== (isDenied(text) === isDenied(ask));
}

/* ───────────── the thing ───────────── */

/** @param {string} name @param {string} text */
export const isNamedIn = (name, text) => name !== '' && (hasCode(name, text) || hasCode(bareName(name), text));

/* ───────────── bare words as an answer ───────────── */

/**
 * Whether the bare words of a page can answer a point, when the wording of the model was refused. They stand there as
 * evidence, so a number of any kind is not enough: "The ferry takes 45 minutes" says nothing about the length of a
 * viaduct.
 * @param {{ slot: Slot, part: import('./shapes.js').Part }} point
 * @param {string} quote
 * @param {string | null} lang
 * @param {string} around the heading above and the sentence before
 */
export function canStandIn({ slot, part }, quote, lang, around) {
  const { dates, quantities, text } = factsIn(quote, { lang });
  if (slot.kind === 'number') {
    const measures = measuresFor(slot.ask);
    if (!quantities.some((quantity) => fits(quantity, measures, text))) return false;
  }
  if (slot.kind === 'date' && dates.length === 0
    && !quantities.some(({ written, plain }) => plain && /^[12]\d{3}$/.test(written))) return false;
  if (slot.kind === 'name' && namesIn(quote).length === 0) return false;
  const asked = [...contentOf(`${slot.ask} ${part.question}`)].filter((word) => !GENERAL.has(word) && !unitOf(word));
  const said = contentOf(`${quote}\n${around}`);
  return asked.some((word) => hasWord(said, word));
}
