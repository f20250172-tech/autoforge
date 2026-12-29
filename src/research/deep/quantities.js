// @ts-check
/**
 * The amounts in a text: numbers in digits and words, with their units, and whether two of them are the same. This is
 * the half of facts.js that reads numbers; dates and names of things are taken out of the text before it comes here.
 *
 * "14,700" is fourteen thousand seven hundred on an English page and fourteen point seven on a German one, so the
 * language of the page decides. Where it is not known, the other reading is kept beside the first.
 */

import { decimalSign } from './language.js';
import { numberWords, takeOut } from './number-words.js';

/**
 * @typedef {object} Unit
 * @property {string} measure what is measured: units of one measure can be converted
 * @property {number} factor to the base unit of the measure
 *
 * @typedef {object} Quantity
 * @property {number} value signed, with its scale; in the base unit of the measure when the unit is known; NaN for a
 *   version such as 22.0.0
 * @property {number} step how exact it is written: 100,000 for "1.2 million"
 * @property {number} grain the same, when zeros at the end do not count as exact: 100 for "1,200"
 * @property {number} [turned] the value when the sign in "14,700" is read the other way; only when no language decides
 * @property {string} written the digits, with a point for the decimals and without signs between thousands
 * @property {boolean} plain neither a scale ("million") nor a unit stands beside it
 * @property {boolean} word written as a word
 * @property {boolean} year a year, alone or in a date
 * @property {boolean} named stands behind a name, as in "Python 3.1", where rounding makes another thing of it
 * @property {boolean} about "about 1,000"
 * @property {'over' | 'under' | null} bound "at least 5" is over, "up to 5" is under
 * @property {Unit | null} unit null when no unit that we know stands beside it
 * @property {string} per the second half of a rate, "" without one
 * @property {string} text as it stands in the text
 * @property {number} at
 * @property {number} end
 */

/* ───────────── units ───────────── */

/** Measure, factor to its base unit, signs (capitals count), words. @type {Array<[string, number, string, string]>} */
const UNITS = [
  ['length', 0.001, 'mm', 'millimetre millimeter'], ['length', 0.01, 'cm', 'centimetre centimeter zentimeter'],
  ['length', 1, 'm', 'metre meter'], ['length', 1000, 'km', 'kilometre kilometer'],
  ['length', 1609.344, 'mi', 'mile meile'], ['length', 0.3048, 'ft', 'foot feet'],
  ['length', 0.0254, 'in(?=\\))', 'inch inches zoll'],
  ['mass', 1e-6, 'mg', 'milligram milligramm'], ['mass', 0.001, 'g', 'gram gramm'],
  ['mass', 1, 'kg', 'kilogram kilogramm kilo'], ['mass', 1000, 't', 'tonne ton'],
  ['time', 1e-9, 'ns', 'nanosecond'], ['time', 1e-6, 'μs us', 'microsecond mikrosekunde'],
  ['time', 0.001, 'ms', 'millisecond millisekunde'], ['time', 1, 's sec', 'second sekunde'],
  ['time', 60, 'min', 'minute'], ['time', 3600, 'h hr hrs', 'hour stunde'], ['time', 86_400, '', 'day tage'],
  ['time', 604_800, '', 'week woche'],
  ['months', 1, '', 'month monat'], ['months', 12, 'yr yrs', 'year jahr'],
  ['months', 1200, '', 'century centuries jahrhundert'],
  ['data', 1, 'B', 'byte'], ['data', 1000, 'kB kb', 'kilobyte'], ['data', 1024, 'KB KiB', 'kibibyte'],
  ['data', 1e6, 'MB mb', 'megabyte'], ['data', 1_048_576, 'MiB', 'mebibyte'], ['data', 1e9, 'GB gb', 'gigabyte'],
  ['data', 1_073_741_824, 'GiB', 'gibibyte'], ['data', 1e12, 'TB tb', 'terabyte'],
  ['percent', 1, '%', 'percent per␣cent pct prozent'], ['percent', 0.1, '‰', 'promille per␣mille'],
  ['percentage points', 1, 'pp', 'percentage␣point prozentpunkt'],
  ['times', 1, 'x(?!\\s?\\d) ×(?!\\s?\\d)', 'times fold mal fach fache fachen faches'],
  ['power', 1, 'W', 'watt'], ['power', 1000, 'kW', 'kilowatt'], ['power', 1e6, 'MW', 'megawatt'],
  ['power', 1e9, 'GW', 'gigawatt'],
  ['energy', 0.001, 'Wh', 'watt␣hour'], ['energy', 1, 'kWh kwh', 'kilowatt␣hour kilowatt-hour kilowattstunde'],
  ['energy', 1000, 'MWh', 'megawatt␣hour megawattstunde'], ['energy', 1e6, 'GWh', 'gigawatt␣hour gigawattstunde'],
  ['energy', 1e9, 'TWh', 'terawatt␣hour terawattstunde'],
  ['area', 1, 'm^2 m2', 'square␣metre square␣meter quadratmeter'], ['area', 10_000, 'ha', 'hectare hektar'],
  ['area', 1e6, 'km^2 km2', 'square␣kilometre square␣kilometer quadratkilometer'],
  ['volume', 0.001, 'ml mL', 'millilitre milliliter'], ['volume', 1, 'l L', 'litre liter'],
  ['volume', 1000, 'm^3 m3', 'cubic␣metre cubic␣meter kubikmeter'],
  ['volume', 1e12, 'km^3 km3', 'cubic␣kilometre cubic␣kilometer kubikkilometer'],
  ['speed', 1, 'km/h kph',
    'kilometres␣per␣hour kilometers␣per␣hour kilometer␣pro␣stunde stundenkilometer'],
  ['speed', 1.609344, 'mph', 'miles␣per␣hour meilen␣pro␣stunde'],
  ['speed', 3.6, 'm/s', ''], ['frequency', 1, 'Hz', 'hertz'], ['voltage', 1000, 'kV', 'kilovolt'],
  ['voltage', 1, 'V', 'volt'],
  ['celsius', 1, '°C °␣C', 'degrees␣celsius grad␣celsius'],
  ['fahrenheit', 1, '°F °␣F', 'degrees␣fahrenheit'],
  ['usd', 1, '$ USD', 'dollar us␣dollar'], ['eur', 1, '€ EUR', 'euro'], ['gbp', 1, '£ GBP', ''],
  ['jpy', 1, '¥ JPY', 'yen'],
];
/** @type {Map<string, Unit>} */
const UNIT_OF = new Map(UNITS.flatMap(([measure, factor, signs, words]) =>
  [...signs.split(' '), ...words.split(' ')].filter(Boolean).map((name) =>
    /** @type {[string, Unit]} */ ([name.replaceAll('␣', ' ').replace(/\(.*/, ''), { measure, factor }]))));
const CURRENCY = /(\$|€|£|¥|\bUSD|\bEUR|\bGBP|\bJPY)\s?-?$/;

/** @param {number} column of UNITS */
const unitNames = (column) => UNITS.flatMap((row) => String(row[column]).split(' ')).filter(Boolean)
  .sort((a, b) => b.length - a.length).map((name) => name.replace(/[$^/]/g, '\\$&').replaceAll('␣', '\\s')).join('|');
const UNIT_SIGN = new RegExp(`^[\\s-]?(${unitNames(2)})(?![\\p{L}\\p{N}^])`, 'u');
const UNIT_WORD = new RegExp(`^[\\s-]?(${unitNames(3)})(?:s|en|e|n)?(?!\\p{L})`, 'iu');
/** "Four Pro Bowl selections" is no rate: only the small word is one. */
const PER = new RegExp('^\\s?(?:/\\s?|(?:[pP]er|pro|je)\\s'
  + '|an?\\s(?=(?:second|minute|hour|day|week|month|year)(?!\\p{L})))'
  + '(?:the\\s)?(\\p{L}{1,15})', 'u');

/** @param {string} word also with an ending: "metres", "Tonnen" @returns {Unit | undefined} */
export const unitOf = (word) => UNIT_OF.get(word) ?? UNIT_OF.get(word.toLowerCase())
  ?? UNIT_OF.get(word.toLowerCase().replace(/(?:s|en|e|n)$/, '')) ?? UNIT_OF.get(word.toLowerCase().replace(/n$/, ''));

/**
 * The known units in a phrase, as signs to compare: "cars a day" is not "cars a year".
 * @param {string} phrase
 * @returns {Unit[]}
 */
export const unitsIn = (phrase) => phrase.split(/[\s/-]+/).flatMap((word) => unitOf(word) ?? []);

/* ───────────── numbers ───────────── */

const SCALE = new RegExp('^[\\s-]?(thousand|tausend|tsd|millions?|millionen|milliarden?|billions?|billionen|trillions?'
  + '|mio|mrd|bn|mn)(?!\\p{L})\\.?', 'iu');
/** "10M downloads" are millions, "5m" are metres, and "$5m" are millions again. */
const SCALE_LETTER = /^[kKM](?![\p{L}\p{N}])/u;
const SCALE_LETTER_OF_MONEY = /^[kmb](?![\p{L}\p{N}])/iu;
/** @type {Record<string, number>} */
const SCALE_OF = {
  thousand: 1e3, tausend: 1e3, tsd: 1e3, k: 1e3, million: 1e6, millionen: 1e6, mio: 1e6, mn: 1e6, m: 1e6,
  billion: 1e9, milliarde: 1e9, milliarden: 1e9, mrd: 1e9, bn: 1e9, b: 1e9, billionen: 1e12, trillion: 1e12,
};

const NOT_BEFORE = '(?<!\\p{L}|(?<!\\p{L})no |(?<!\\p{L})not )';
const before = (/** @type {string[]} */ words, /** @type {string} */ signs) =>
  new RegExp(`(?:${NOT_BEFORE}(?:${words.join('|')})|[${signs}])\\s*[$€£¥]?\\s?-?$`, 'iu');
const ABOUT = before(['about', 'around', 'roughly', 'approximately', 'approx\\.?', 'nearly', 'almost', 'some', 'circa',
  'ca\\.?', 'close to', 'something like', 'etwa', 'rund', 'ungefähr', 'fast', 'knapp', 'environ'], '~≈');
const OVER = before(['over', '(?:more|greater|longer|higher|larger) than', 'above', 'at least', 'exceed\\p{L}*',
  'upwards of', 'minimum of', '(?:mehr|länger|größer|höher) als', 'mindestens', 'über'], '>≥');
const UNDER = before(['under', '(?:less|fewer|shorter|lower|smaller) than', 'below', 'at most', 'up to', 'maximum of',
  '(?:weniger|kürzer|kleiner) als', 'höchstens', 'unter', 'bis zu', 'maximal'], '<≤');
/** "No fewer than 40" is at least 40, and "nicht mehr als 40" is at most 40. */
const TURNED = new RegExp('(?<!\\p{L})(?:(?:no|not) (?:(more|greater|longer|higher|larger)|less|fewer|shorter|lower'
  + '|smaller) than|nicht (?:(mehr|länger|größer|höher)|weniger|kürzer|kleiner) als)\\s*[$€£¥]?\\s?$', 'iu');
const NAMED = /(?:[\p{L},;:)] \p{Lu}[\p{L}.]*|(?<!\p{L})(?:version|release|v)) ?$/u;

/** Between two numbers that share the unit of the second. "30-40" has nothing there, because the sign goes with 40. */
const JOINT = /^(?:|\s?(?:to|and|or|bis|und|oder|-|,(?: and| or)?)\s?)$/i;
const DECADE = /(?<!\p{L})(?:the|her|his|their|my|mid|early|late|die|den|der)[ -]$/iu;
const IN_DIGITS = new RegExp(String.raw`(?<![\d.,^]|\^-?\d{1,3}-|(?<!\p{L})[ckm]?m)`
  + String.raw`-?(?:\d{1,3}(?: \d{3})+(?![\d.]|,\d{3})(?:,\d+)?|\d+(?:[.,']\d+)*)`, 'gu');

/** Whether a unit or a word such as "million" follows a number. @param {string} after what stands behind it */
export const isMeasured = (after) => !/^s(?!\p{L})/u.test(after)
  && (SCALE.test(after) || UNIT_SIGN.test(after) || UNIT_WORD.test(after));

/**
 * The digits with a point for the decimals and nothing between thousands.
 * @param {string} text
 * @param {string | null} lang
 * @returns {{ written: string, turned?: number }}
 */
function readDigits(text, lang) {
  const digits = text.replaceAll(' ', '');
  const either = /^([1-9]\d{0,2})([.,])(\d{3})$/.exec(digits);
  if (either && !text.includes(' ')) {
    const [, whole, sign, last] = either;
    const [thousands, decimals] = [`${whole}${last}`, `${whole}.${last}`];
    const decimal = decimalSign(lang);
    if (decimal) return { written: sign === decimal ? decimals : thousands };
    const [written, other] = sign === ',' ? [thousands, decimals] : [decimals, thousands];
    return { written, turned: Number(other) };
  }
  if (/^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(digits)) return { written: digits.replaceAll(',', '') };
  if (/^\d{1,3}(?:'\d{3})+(?:\.\d+)?$/.test(digits)) return { written: digits.replaceAll("'", '') };
  if (/^\d{1,3}(?:(?:\.\d{3}){2,}|(?:\.\d{3})+,\d+)$/.test(digits)) {
    return { written: digits.replaceAll('.', '').replace(',', '.') };
  }
  return { written: /^\d+,\d+$/.test(digits) ? digits.replace(',', '.') : digits };
}

/**
 * @param {string} text without its dates and without names such as "QX-99"
 * @param {string | null} lang
 * @returns {Quantity[]}
 */
export function readQuantities(text, lang) {
  /** @type {Quantity[]} */
  const quantities = [];
  const digits = takeOut(text, IN_DIGITS, ({ 0: found, index: at }) => {
    const { written, turned } = readDigits(found.replace(/^-/, ''), lang);
    const zeros = /^[1-9]\d*?(0*)$/.exec(written)?.[1].length ?? 0;
    const step = 10 ** -(written.split('.')[1]?.length ?? 0);
    quantities.push(readAround(text, lang, {
      at, end: at + found.length, value: Number(written), written, step, grain: step * 10 ** zeros, turned,
    }));
    return true;
  });
  const words = numberWords(digits, lang, (end) => isMeasured(text.slice(end, end + 40)));
  for (const { at, end, value, unit, isNth } of words) {
    const written = String(unit === '%' ? Math.round(value) : value);
    const step = Number.isInteger(value) || unit === '%' ? 1 : 0.1;
    quantities.push(readAround(text, lang, {
      at, end, value, written, step, grain: unit === '%' ? 10 : step, unit: unit ? unitOf(unit) : undefined, word: true,
      isNth,
    }));
  }
  quantities.sort((a, b) => a.at - b.at);
  shareUnits(quantities, text);
  shareLimits(quantities, text);
  return quantities;
}

/**
 * @typedef {Pick<Quantity, 'at' | 'end' | 'value' | 'written' | 'step' | 'grain' | 'turned'>
 *   & { unit?: Unit, word?: boolean, isNth?: boolean }} Read a number without what stands around it
 */

/**
 * @param {string} text
 * @param {string | null} lang
 * @param {Read} number
 * @returns {Quantity}
 */
function readAround(text, lang, number) {
  const { at, end: numberEnd, value, written, step, grain, turned, unit: own, word = false, isNth = false } = number;
  const ahead = text.slice(Math.max(0, at - 32), at);
  const currency = CURRENCY.exec(ahead)?.[1];
  // "QX-99" and "5-10" hold no minus; "fell to -5" does.
  const negative = text[at] === '-' ? !/[\p{L}\p{N})]$/u.test(ahead) : /(?<!\p{L})minus $/iu.test(ahead);
  let end = numberEnd;
  const next = (/** @type {RegExp | null} */ form) => {
    const match = form?.exec(text.slice(end, end + 48)) ?? null;
    end += match?.[0].length ?? 0;
    return match;
  };
  const letter = word ? null : currency ? SCALE_LETTER_OF_MONEY : SCALE_LETTER;
  const scale = own ? null : next(SCALE) ?? next(letter);
  // "The 1990s" and "in her 30s" are no seconds.
  const isDecade = text[end] === 's' && /0$/.test(written) && (/^\d{4}$/.test(written) || DECADE.test(ahead));
  const name = own || isDecade || isNth ? null : next(UNIT_SIGN) ?? next(UNIT_WORD);
  const unit = own ?? unitOf(currency ?? name?.[1].replace(/\s/g, ' ') ?? '') ?? null;
  const rate = next(PER)?.[1] ?? '';
  const per = unitOf(rate);
  const factor = (scale ? scaleOf(scale[1] ?? scale[0], lang) : 1) * (unit?.factor ?? 1);
  return {
    value: (negative ? -1 : 1) * value * factor, step: step * factor, grain: grain * factor,
    ...(turned !== undefined && { turned: (negative ? -1 : 1) * turned * factor }),
    written, plain: !scale && !unit, word, year: false, named: !scale && !unit && NAMED.test(ahead),
    about: ABOUT.test(ahead), bound: boundOf(ahead), unit,
    per: per ? `${per.measure} ${per.factor}` : rate.toLowerCase(), text: text.slice(at, end), at, end,
  };
}

/**
 * A year is the same only when all its digits are.
 * @param {{ year: number, at: number, end: number }} date
 * @returns {Quantity}
 */
export function yearAsQuantity({ year, at, end }) {
  const written = String(year);
  return {
    value: year, step: 1, grain: 1, written, plain: true, word: false, year: true, named: false, about: false,
    bound: null, unit: null, per: '', text: written, at, end,
  };
}

/** @param {string} word @param {string | null} lang */
function scaleOf(word, lang) {
  const name = word.toLowerCase();
  if (name === 'billion' && lang?.startsWith('de')) return 1e12;
  return SCALE_OF[name] ?? SCALE_OF[name.replace(/s$/, '')];
}

/** @param {string} ahead @returns {Quantity['bound']} */
function boundOf(ahead) {
  const turned = TURNED.exec(ahead);
  if (turned) return turned[1] || turned[2] ? 'under' : 'over';
  return OVER.test(ahead) ? 'over' : UNDER.test(ahead) ? 'under' : null;
}

/** "1 to 4.5 kWh": the unit stands only once. @param {Quantity[]} quantities @param {string} text */
function shareUnits(quantities, text) {
  for (let i = quantities.length - 2; i >= 0; i--) {
    const [first, second] = [quantities[i], quantities[i + 1]];
    if (first.unit || !second.unit || !JOINT.test(text.slice(first.end, second.at))) continue;
    const { factor } = second.unit;
    Object.assign(first, {
      unit: second.unit, per: second.per, plain: false, named: false,
      value: first.value * factor, step: first.step * factor, grain: first.grain * factor,
    });
  }
}

/**
 * "More than 12 mi (19 km)": the same length again, with the same limit.
 * @param {Quantity[]} quantities @param {string} text
 */
function shareLimits(quantities, text) {
  quantities.forEach((second, i) => {
    const first = quantities[i - 1];
    if (!first?.unit || first.unit.measure !== second.unit?.measure || second.bound || second.about
      || !/^ ?\($/.test(text.slice(first.end, second.at))) return;
    if (Math.abs(first.value - second.value) > 0.1 * Math.abs(first.value)) return;
    Object.assign(second, { bound: first.bound, about: first.about });
  });
}

/* ───────────── the same, or not ───────────── */

/**
 * Whether a number that was said is the one that is known. It may be rounded as far as it is written ("1.2 million" for
 * 1,203,456), and a little further after "about"; with "over" or "under" it has to be on the right side. It may never
 * be finer than what is known.
 * @param {Quantity} said
 * @param {Quantity} known
 * @returns {'same' | 'near' | 'unit' | 'no'} `near`: they can be the same, but a reader has to look: rounded without a
 *   unit, read the other way ("14,700" as 14.7), or with another sign; `unit`: the number is the same and what it
 *   counts is not
 */
export function compareQuantities(said, known) {
  if (Number.isNaN(said.value) || Number.isNaN(known.value)) {
    const isPart = said.plain && known.written.startsWith(`${said.written}.`); // "22" for "22.0.0"
    return said.written === known.written || isPart ? 'same' : 'no';
  }
  const isOther = said.unit !== null && known.unit !== null && said.unit.measure !== known.unit.measure;
  // A unit that only one side names cannot be converted: then the numbers are compared as they stand.
  const convert = said.unit && known.unit && !isOther ? () => 1 : (/** @type {Quantity} */ q) => q.unit?.factor ?? 1;
  const verdict = compareValues(said, known, convert(said), convert(known));
  if (verdict === 'no') {
    // "48 seconds" for "48 minutes" is a slip in the unit.
    const isSlip = said.unit && known.unit && !isOther && said.unit.factor !== known.unit.factor;
    return isSlip && said.written === known.written ? 'unit' : 'no';
  }
  return isOther || (said.per !== '' && known.per !== '' && said.per !== known.per) ? 'unit' : verdict;
}

/** Whether two numbers are plainly the same. @param {Quantity} said @param {Quantity} known */
export const sameQuantity = (said, known) => compareQuantities(said, known) === 'same';

/**
 * @param {Quantity} said
 * @param {Quantity} known
 * @param {number} saidFactor what the values are divided by
 * @param {number} knownFactor
 * @returns {'same' | 'near' | 'no'}
 */
function compareValues(said, known, saidFactor, knownFactor) {
  const [a, b] = [said.value / saidFactor, known.value / knownFactor];
  const bothPlain = said.plain && known.plain;
  if (a * b < 0) {
    if (said.unit?.measure === 'celsius' || said.unit?.measure === 'fahrenheit') return 'no';
    return compareValues(turnSign(said), turnSign(known), saidFactor, knownFactor) === 'no' ? 'no' : 'near';
  }
  const isNear = (/** @type {number} */ off, /** @type {number} */ share) => Math.abs(a - b) <= off * (1 + 1e-9)
    && Math.abs(a - b) <= share * Math.abs(b);
  if (isNear(Infinity, 1e-9)) {
    // Python 3.1 is not 3.10.
    return !bothPlain || said.written === known.written ? 'same' : said.named || known.named ? 'no' : 'near';
  }
  if (isMixedUp(said, known)) return 'same';
  for (const [x, y] of [[said.turned, b], [a, known.turned]]) {
    if (x === undefined || y === undefined || Math.abs(x - y) > 1e-9 * Math.abs(y)) continue;
    return said.text.replace(/\D/g, '') === known.text.replace(/\D/g, '') ? 'same' : 'near';
  }
  if (said.year || known.year) return 'no';
  const [step, grain] = [said.step / saidFactor, said.grain / saidFactor];
  if (said.about && isNear(Math.max(step, grain) / 2, 0.1)) return 'same';
  const isInside = said.bound === 'over' ? b > a : said.bound === 'under' && b < a;
  if (isInside && (isNear(grain, 0.25) || isNear(Infinity, 0.1))) return 'same';
  const digits = said.written.replace(/^0\.?0*|\./g, '');
  const isRounded = (digits.length >= 2 && isNear(step / 2, 1))
    || (digits.replace(/0+$/, '').length >= 2 && isNear(grain / 2, 0.02));
  if (!isRounded || (bothPlain && (said.named || known.named))) return 'no';
  return bothPlain ? 'near' : 'same';
}

/** @param {Quantity} quantity @returns {Quantity} without its minus */
const turnSign = (quantity) => ({ ...quantity, value: Math.abs(quantity.value) });

/** Many write KB for 1000 bytes, for 1024 bytes and for KiB. @param {Quantity} said @param {Quantity} known */
const isMixedUp = (said, known) => said.unit?.measure === 'data' && known.unit?.measure === 'data'
  && said.written === known.written && Math.abs(Math.log(said.unit.factor / known.unit.factor)) < 0.1;
