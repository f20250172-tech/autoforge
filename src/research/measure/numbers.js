// @ts-check
/** Numbers in a report and in its quotations: which are the same, although they are written differently? */
import { plain } from './text.js';

/**
 * @typedef {{ value: number, step: number }} Reading `step`: what the last digit counts, 0.1 for 41.4
 *
 * @typedef {object} NumberSaid
 * @property {string} name how it is shown: 10,708 -> 10708, 0,97 -> 0.97, 07 -> 7; 1.2.3 stays
 * @property {Reading[]} readings none for a version or an address; two for 1.234, which is a thousand in German
 * @property {Unit} [unit]
 *
 * @typedef {{ kind: string, sizes: number[] }} Unit `sizes`: in metres, bytes, kilograms or seconds. A kilobyte has
 *   1,000 or 1,024 bytes, depending on who writes
 */

/** @type {Array<[string, string, ...number[]]>} */
const UNITS = [
  ['length', 'mm|millimet(?:re|er)s?', 0.001], ['length', 'cm|centimet(?:re|er)s?', 0.01],
  ['length', 'm|met(?:re|er)(?:s|n)?', 1], ['length', 'km|kilomet(?:re|er)(?:s|n)?', 1000],
  ['length', 'inch(?:es)?', 0.0254], ['length', 'ft|foot|feet', 0.3048], ['length', 'miles?|meilen?', 1609.344],
  ['bytes', 'bytes?', 1], ['bytes', 'kib|kibibytes?', 1024], ['bytes', 'kb|kilobytes?', 1000, 1024],
  ['bytes', 'mib|mebibytes?', 2 ** 20], ['bytes', 'mb|megabytes?', 1e6, 2 ** 20],
  ['bytes', 'gib|gibibytes?', 2 ** 30], ['bytes', 'gb|gigabytes?', 1e9, 2 ** 30],
  ['mass', 'grams?|gramm', 0.001], ['mass', 'kg|kilogram(?:s|m)?', 1], ['mass', 'lbs?|pounds?', 0.45359237],
  ['mass', 'tonnes?|tonnen?', 1000],
  ['time', 'ms|milliseconds?', 0.001], ['time', 'seconds?|sekunden?', 1], ['time', 'minutes?|minuten?', 60],
  ['time', 'hours?|stunden?', 3600], ['time', 'days?|tagen?', 86_400],
];
const SCALES = /** @type {Array<[string, number]>} */ ([
  ['thousand|tausend', 1e3], ['million|millionen|mio', 1e6], ['billion|milliarden?|mrd', 1e9], ['trillion', 1e12],
  ['quadrillion', 1e15], ['quintillion', 1e18],
]);
const SCALE = SCALES.map(([words]) => words).join('|');
const UNIT = UNITS.map(([, words]) => words).join('|');

/** One digit behind a letter is a name: CO2, m2. */
const START = String.raw`(?<!\d)(?!(?<=\p{L})\d(?!\d|[.,]\d))`;
const DIGITS = String.raw`\d+(?:[.,'\u202f]\d+)*`;
const TAIL = String.raw`(?:(?<percent>%)| (?<scale>${SCALE})(?!\p{L}))?(?:[ -]?(?<unit>${UNIT})(?!\p{L}))?`;
const NUMBER = new RegExp(String.raw`${START}(?:(?<base>\d+)\^(?<up>-?\d+)`
  + String.raw`|(?<digits>${DIGITS})(?: × 10\^(?<ten>-?\d+))?)` + TAIL, 'gu');

const ONES = 'one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen'
  + '|seventeen|eighteen|nineteen';
const TENS = 'twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety';
const GERMAN = 'eins|zwei|drei|vier|fünf|sechs|sieben|acht|neun|zehn|elf|zwölf';
const WORDS = new RegExp(String.raw`(?<!\p{L})(?:(?<tens>${TENS})(?:[- ](?<plus>${ONES}))?`
  + String.raw`|(?<ones>${ONES}|${GERMAN}))(?!\p{L})` + TAIL, 'gu');

/**
 * @param {string} text
 * @param {{ hasWords?: boolean }} [options] `hasWords`: also "twelve"
 * @returns {NumberSaid[]} each number once
 */
export function numbersIn(text, { hasWords = false } = {}) {
  const page = plain(text);
  const found = [...page.matchAll(NUMBER)].flatMap(({ groups }) => numbersOf(/** @type {any} */ (groups)));
  if (hasWords) found.push(...[...page.matchAll(WORDS)].map(({ groups }) => wordOf(/** @type {any} */ (groups))));
  return [...new Map(found.map((number) => [`${number.name} ${number.unit?.sizes[0] ?? ''}`, number])).values()];
}

/** @typedef {{ percent?: string, scale?: string, unit?: string }} Tail */

/** @param {{ base?: string, up?: string, digits: string, ten?: string } & Tail} parts @returns {NumberSaid[]} */
function numbersOf({ base, up, digits, ten, ...tail }) {
  if (base) return [numberOf(`${base}^${up}`, [{ value: Number(base) ** Number(up), step: 0 }], tail)];
  // 03.04.1999 is a date: three numbers.
  if (/^\d{1,2}\.\d{1,2}\.\d{4}$/.test(digits)) {
    return digits.split('.').map((part) => numberOf(String(Number(part)), readingsOf(part), {}));
  }
  const factor = ten ? 10 ** Number(ten) : 1;
  const readings = readingsOf(digits).map(({ value, step }) => ({ value: value * factor, step: step * factor }));
  return [numberOf(nameOf(digits) + (ten ? ` × 10^${ten}` : ''), readings, tail)];
}

/** @param {{ tens?: string, plus?: string, ones?: string } & Tail} parts @returns {NumberSaid} */
function wordOf({ tens, plus, ones, ...tail }) {
  const small = (/** @type {string} */ word) => (
    Math.max(...[ONES, GERMAN].map((words) => words.split('|').indexOf(word))) + 1);
  const value = tens ? (TENS.split('|').indexOf(tens) + 2) * 10 + (plus ? small(plus) : 0) : small(ones ?? '');
  return numberOf(String(value), [{ value, step: 1 }], tail);
}

/** @param {string} name @param {Reading[]} readings @param {Tail} tail @returns {NumberSaid} */
function numberOf(name, readings, { percent, scale, unit }) {
  const factor = SCALES.find(([words]) => new RegExp(`^(?:${words})$`).test(scale ?? ''))?.[1] ?? 1;
  const [kind, , ...sizes] = UNITS.find(([, words]) => new RegExp(`^(?:${words})$`).test(unit ?? '')) ?? [''];
  return {
    name: scale ? `${name} ${scale}` : name,
    readings: readings.flatMap(({ value, step }) => (percent
      ? [{ value, step }, { value: value / 100, step: step / 100 }]
      : [{ value: value * factor, step: step * factor }])),
    ...(kind && { unit: { kind, sizes: /** @type {number[]} */ (sizes) } }),
  };
}

/** @param {string} digits */
function nameOf(digits) {
  if (/^\d+(?:[,'\u202f]\d{3})+(?:\.\d+)?$/.test(digits)) return nameOf(digits.replace(/[,'\u202f]/g, ''));
  if (/^\d+,\d+$/.test(digits)) return digits.replace(',', '.');
  return /^\d+$/.test(digits) ? String(Number(digits)) : digits;
}

/** @param {string} digits @returns {Reading[]} */
function readingsOf(digits) {
  /** @type {Reading[]} */
  const readings = [];
  const read = (/** @type {string} */ whole, part = '') => readings.push({
    value: Number(part ? `${whole}.${part}` : whole), step: 10 ** -part.length,
  });
  const grouped = /^(\d{1,3}(?:([.,'\u202f])\d{3})(?:\2\d{3})*)(?:(?!\2)[.,](\d+))?$/.exec(digits);
  if (grouped) read(grouped[1].replace(/\D/g, ''), grouped[3]);
  const simple = /^(\d+)(?:[.,](\d+))?$/.exec(digits);
  if (simple) read(simple[1], simple[2]);
  return readings;
}

/**
 * Whether the number of the report is the one of the quotation: the same, a shorter version (22 for 22.0.0), rounded
 * to as many digits as the report has, or converted into another unit.
 * @param {NumberSaid} said
 * @param {NumberSaid} quoted
 * @returns {boolean}
 */
export function isSameNumber(said, quoted) {
  if (said.unit && quoted.unit && said.unit.kind !== quoted.unit.kind) return false;
  const hasOtherUnit = said.unit && quoted.unit && said.unit.sizes[0] !== quoted.unit.sizes[0];
  if (!hasOtherUnit && (said.name === quoted.name || isVersionOf(said.name, quoted))) return true;
  return said.readings.some((mine) => quoted.readings.some((other) => (
    (!hasOtherUnit && isRounded(mine, other.value)) || isConverted(mine, said.unit, other.value, quoted.unit))));
}

/** @param {string} name @param {NumberSaid} quoted */
const isVersionOf = (name, quoted) => (quoted.readings.length === 0 || quoted.name === `${name}.0`)
  && quoted.name.startsWith(`${name}.`);

/** @param {Reading} mine @param {number} value */
const isRounded = ({ value: said, step }, value) => Math.abs(said - value) <= 0.5 * step + 1e-9 * Math.abs(said);

/**
 * Without a unit in the report nothing was converted. Small numbers are the result of some conversion too often to
 * prove anything when the quotation names no unit.
 * @param {Reading} mine @param {Unit | undefined} unit @param {number} value @param {Unit | undefined} otherUnit
 */
function isConverted({ value: said, step }, unit, value, otherUnit) {
  if (!unit || (!otherUnit && said < 10)) return false;
  const sizes = otherUnit?.sizes ?? UNITS.filter(([kind]) => kind === unit.kind).flatMap(([, , ...all]) => all);
  return unit.sizes.some((mine) => sizes.some((size) => (
    Math.abs((value * size) / mine - said) <= Math.max(0.005 * said, 0.5 * step))));
}
