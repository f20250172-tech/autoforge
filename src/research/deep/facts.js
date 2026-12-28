// @ts-check
/**
 * Numbers, dates and names in a text, in a form that can be compared: "1.2 million" is 1,200,000, "twelve" is 12, and
 * "April 24, 2024" is the same day as "2024-04-24". Weak models change exactly these when they reword a text.
 *
 * What cannot be read for certain is left out, or is given in every reading, so that no check rests on a guess.
 */

/**
 * @typedef {object} Quantity
 * @property {number} value signed, with its scale; in the base unit of the measure when the unit is known; NaN for a
 *   version such as 22.0.0
 * @property {number} step how exact it is written: 100,000 for "1.2 million"
 * @property {string} written the digits, without signs between thousands
 * @property {boolean} plain neither a scale ("million") nor a unit stands beside it
 * @property {boolean} word written as a word
 * @property {boolean} about "about 1,000"
 * @property {{ measure: string, factor: number } | null} unit null when no unit that we know stands beside it
 * @property {string} text as it stands in the text
 * @property {number} at
 * @property {number} end
 *
 * @typedef {{ year: number, month: number, day: number, text: string, at: number, end: number }} FoundDate 0: not said
 * @typedef {{ text: string, dates: FoundDate[], quantities: Quantity[] }} Facts `text` is the form that `at` and `end`
 *   count in
 * @typedef {{ word: string, key: string, initials: string }} Name `initials` of the run of capitals it stands in
 * @typedef {{ keys: Set<string>, capitals: string[], initials: string[] }} WordBook
 */

/* ───────────── dates ───────────── */

/** A capital here means that the name needs one in a text: "may" and "march" are no months. */
const MONTH_OF = new Map([
  'January Jan Januar Jänner janvier enero', 'February Feb Februar février febrero', 'March Mar März mars marzo',
  'April Apr avril abril', 'May Mai mai mayo', 'June Jun Juni juin junio', 'July Jul Juli juillet julio',
  'August Aug août agosto', 'September Sept Sep septembre septiembre', 'October Oct Oktober Okt octobre octubre',
  'November Nov novembre noviembre', 'December Dec Dezember Dez décembre diciembre',
].flatMap((names, i) => names.split(' ').map((name) => /** @type {[string, number]} */ ([name, i + 1]))));

/** @param {string} word @returns {number} 1 to 12, or 0 when it is no month */
export function monthOf(word) {
  const start = word.slice(0, 1) + word.slice(1).toLowerCase();
  return MONTH_OF.get(word) ?? MONTH_OF.get(start) ?? MONTH_OF.get(word.toLowerCase()) ?? 0;
}

const MONTH = `(${[...MONTH_OF.keys()].sort((a, b) => b.length - a.length).join('|')})(?![\\p{L}])\\.?`;
const DAY = '(\\d{1,2})(?:st|nd|rd|th|\\.)?';
/** @type {Array<{ form: RegExp, read: (m: RegExpMatchArray) => number[][] }>} what is read is [year, month, day] */
const DATE_FORMS = [
  {
    form: /(?<![\d-])(\d{4})-(\d{2})(?:-(\d{2}))?(?![\d-])/gu,
    read: (m) => [[Number(m[1]), Number(m[2]), Number(m[3] ?? 0)]],
  },
  {
    form: new RegExp(`(?<![\\p{L}\\d.,])${DAY}\\s+(?:of\\s+)?${MONTH}(?:,?\\s+(\\d{4})(?!\\d))?`, 'giu'),
    read: (m) => [[Number(m[3] ?? 0), monthOf(m[2]), Number(m[1])]],
  },
  {
    form: new RegExp(
      `(?<!\\p{L})${MONTH}\\s+(\\d{1,2})(?:st|nd|rd|th)?(?![\\d:%]|[.,]\\d)(?:,?\\s+(\\d{4})(?!\\d))?`, 'giu',
    ),
    read: (m) => [[Number(m[3] ?? 0), monthOf(m[1]), Number(m[2])]],
  },
  {
    form: new RegExp(`(?<!\\p{L})${MONTH},?\\s+(\\d{4})(?!\\d)`, 'giu'),
    read: (m) => [[Number(m[2]), monthOf(m[1]), 0]],
  },
  // With slashes some countries write the day first and others the month: both readings are given.
  {
    form: /(?<![\d./])(\d{1,2})([./])(\d{1,2})\2(\d{4})(?![\d/]|\.\d)/gu,
    read: (m) => {
      const [first, second, year] = [Number(m[1]), Number(m[3]), Number(m[4])];
      return m[2] === '/' ? [[year, second, first], [year, first, second]] : [[year, second, first]];
    },
  },
];

/** @param {string} text @returns {FoundDate[]} */
function readDates(text) {
  /** @type {FoundDate[]} */
  const found = [];
  let rest = text;
  for (const { form, read } of DATE_FORMS) {
    for (const match of rest.matchAll(form)) {
      const [at, end] = [match.index, match.index + match[0].length];
      const readings = read(match).filter(([, month, day]) => month >= 1 && month <= 12 && day <= 31);
      for (const [year, month, day] of readings) found.push({ year, month, day, text: match[0], at, end });
      if (readings.length > 0) rest = blank(rest, at, end);
    }
  }
  return found.sort((a, b) => a.at - b.at);
}

/** @param {string} text @param {number} at @param {number} end */
const blank = (text, at, end) => text.slice(0, at) + ' '.repeat(end - at) + text.slice(end);

/* ───────────── numbers ───────────── */

/** Measure, factor to its base unit, signs (capitals count), words. @type {Array<[string, number, string, string]>} */
const UNITS = [
  ['length', 0.001, 'mm', 'millimetre millimeter'], ['length', 0.01, 'cm', 'centimetre centimeter'],
  ['length', 1, 'm', 'metre meter'], ['length', 1000, 'km', 'kilometre kilometer'],
  ['length', 1609.344, 'mi', 'mile'], ['length', 0.3048, 'ft', 'foot feet'], ['length', 0.0254, '', 'inch inches'],
  ['mass', 1e-6, 'mg', 'milligram'], ['mass', 0.001, 'g', 'gram'], ['mass', 1, 'kg', 'kilogram'],
  ['mass', 1000, 't', 'tonne'],
  ['time', 0.001, 'ms', 'millisecond'], ['time', 1, 's', 'second'], ['time', 60, 'min', 'minute'],
  ['time', 3600, 'h', 'hour'], ['time', 86_400, '', 'day'], ['time', 604_800, '', 'week'],
  ['months', 1, '', 'month'], ['months', 12, '', 'year'],
  ['data', 1, 'B', 'byte'], ['data', 1000, 'kB', 'kilobyte'], ['data', 1024, 'KB KiB', 'kibibyte'],
  ['data', 1e6, 'MB', 'megabyte'], ['data', 1_048_576, 'MiB', 'mebibyte'], ['data', 1e9, 'GB', 'gigabyte'],
  ['data', 1_073_741_824, 'GiB', 'gibibyte'], ['data', 1e12, 'TB', 'terabyte'],
  ['percent', 1, '%', 'percent per␣cent prozent'], ['percentage points', 1, '', 'percentage␣point'],
  ['power', 1, 'W', 'watt'], ['power', 1000, 'kW', 'kilowatt'], ['power', 1e6, 'MW', 'megawatt'],
  ['power', 1e9, 'GW', 'gigawatt'],
  ['energy', 1, 'kWh', 'kilowatt␣hour kilowatt-hour'], ['energy', 1000, 'MWh', 'megawatt␣hour'],
  ['energy', 1e6, 'GWh', 'gigawatt␣hour'], ['energy', 1e9, 'TWh', 'terawatt␣hour'],
  ['area', 1, 'm^2', 'square␣metre square␣meter'], ['area', 10_000, 'ha', 'hectare'],
  ['area', 1e6, 'km^2', 'square␣kilometre square␣kilometer'],
  ['volume', 0.001, 'ml mL', 'millilitre milliliter'], ['volume', 1, 'l L', 'litre liter'],
  ['volume', 1000, 'm^3', 'cubic␣metre cubic␣meter'],
  ['km/h', 1, 'km/h', ''], ['mph', 1, 'mph', ''], ['m/s', 1, 'm/s', ''],
  ['celsius', 1, '°C', 'degrees␣celsius'], ['fahrenheit', 1, '°F', 'degrees␣fahrenheit'],
  ['usd', 1, '$ USD', 'dollar'], ['eur', 1, '€ EUR', 'euro'], ['gbp', 1, '£ GBP', ''], ['jpy', 1, '¥ JPY', 'yen'],
];
const UNIT_OF = new Map(UNITS.flatMap(([measure, factor, signs, words]) =>
  [...signs.split(' '), ...words.split(' ')].filter(Boolean).map((name) =>
    /** @type {[string, { measure: string, factor: number }]} */ ([name.replaceAll('␣', ' '), { measure, factor }]))));
const CURRENCY = /(\$|€|£|¥|\bUSD|\bEUR|\bGBP|\bJPY)\s?-?$/;

/** @param {number} column of UNITS */
const unitNames = (column) => UNITS.flatMap((row) => String(row[column]).split(' ')).filter(Boolean)
  .sort((a, b) => b.length - a.length).map((name) => name.replace(/[$^/]/g, '\\$&').replaceAll('␣', '\\s+')).join('|');
const UNIT_SIGN = new RegExp(`^[\\s-]?(${unitNames(2)})(?![\\p{L}\\p{N}/^])`, 'u');
const UNIT_WORD = new RegExp(`^[\\s-]?(${unitNames(3)})s?(?!\\p{L})`, 'iu');

const SCALE = /^[\s-]?(thousand|million|millionen|milliarden|milliarde|billion|trillion|mio|mrd|bn|mn)(?!\p{L})\.?/iu;
/** @type {Record<string, number>} */
const SCALE_OF = {
  thousand: 1e3, million: 1e6, millionen: 1e6, mio: 1e6, mn: 1e6, m: 1e6, billion: 1e9, milliarde: 1e9, milliarden: 1e9,
  mrd: 1e9, bn: 1e9, trillion: 1e12, k: 1e3,
};
const ABOUT = new RegExp(`(?:\\b(?:${[
  'about', 'around', 'roughly', 'approximately', 'approx\\.?', 'nearly', 'almost', 'some', 'over', 'more than',
  'less than', 'under', 'at least', 'up to', 'circa', 'ca\\.',
].join('|')})|[~≈])\\s*$`, 'i');

const SMALL = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven',
  'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
const ONES = SMALL.slice(1, 10).join('|');
const BELOW_100 = `(?:(?:${TENS.join('|')})(?:[ -](?:${ONES}))?|${SMALL.toReversed().join('|')})`;
const IN_DIGITS = "(?<![\\d.,])-?\\d+(?:[.,']\\d+)*";
const IN_WORDS = `(?<![\\p{L}\\p{N}-])${BELOW_100}(?: hundred(?: (?:and )?${BELOW_100})?)?(?!\\p{L})`;
const NUMBER = new RegExp(`${IN_DIGITS}|${IN_WORDS}`, 'giu');

/** @param {string} words "three hundred and twenty-five" */
function valueOfWords(words) {
  let value = 0;
  for (const word of words.toLowerCase().split(/[ -]/)) {
    if (word === 'hundred') value *= 100;
    else value += Math.max(SMALL.indexOf(word), 0) + (TENS.includes(word) ? (TENS.indexOf(word) + 2) * 10 : 0);
  }
  return value;
}

/** The digits with a point for the decimals and nothing between thousands. @param {string} text */
function tidyDigits(text) {
  if (/^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(text)) return text.replaceAll(',', '');
  if (/^\d{1,3}(?:'\d{3})+(?:\.\d+)?$/.test(text)) return text.replaceAll("'", '');
  if (/^\d{1,3}(?:(?:\.\d{3}){2,}|(?:\.\d{3})+,\d+)$/.test(text)) return text.replaceAll('.', '').replace(',', '.');
  return /^\d+,\d+$/.test(text) ? text.replace(',', '.') : text;
}

/** @param {string} text without its dates @returns {Quantity[]} */
function readQuantities(text) {
  return [...text.matchAll(NUMBER)].map((match) => {
    const { index: at } = match;
    const word = !/\d/.test(match[0]);
    const before = text.slice(Math.max(0, at - 24), at);
    const currency = CURRENCY.exec(before)?.[1];
    // "LK-99" and "5-10" hold no minus; "fell to -5" does.
    const negative = match[0].startsWith('-') ? !/[\p{L}\p{N})]$/u.test(before) : /\bminus $/i.test(before);
    const written = word ? String(valueOfWords(match[0])) : tidyDigits(match[0].replace(/^-/, ''));
    let after = text.slice(at + match[0].length, at + match[0].length + 40);
    // "5m" is five metres, "$5m" five million dollars.
    const scale = SCALE.exec(after) ?? (currency ? /^[km](?![\p{L}\p{N}])/u : /^k(?![\p{L}\p{N}])/u).exec(after);
    after = after.slice(scale?.[0].length ?? 0);
    // "the 1990s" are no seconds.
    const sign = /^s\b/.test(after) ? null : UNIT_SIGN.exec(after);
    const name = sign ?? UNIT_WORD.exec(after);
    const unit = (currency && UNIT_OF.get(currency)) || (name
      && (UNIT_OF.get(name[1]) ?? UNIT_OF.get(name[1].toLowerCase().replace(/\s+/g, ' ')))) || null;
    const factor = (scale ? SCALE_OF[(scale[1] ?? scale[0]).toLowerCase()] : 1) * (unit?.factor ?? 1);
    const end = at + match[0].length + (scale?.[0].length ?? 0) + (name?.[0].length ?? 0);
    return {
      value: (negative ? -1 : 1) * Number(written) * factor,
      step: 10 ** -(written.split('.')[1]?.length ?? 0) * factor,
      written, plain: !scale && !unit, word, about: ABOUT.test(before.replace(/[$€£¥]\s?$/, '')),
      unit, text: text.slice(at, end), at, end,
    };
  });
}

/**
 * @param {string} text
 * @returns {Facts} the years of dates are among the quantities, their days and months are not
 */
export function factsIn(text) {
  const flat = plainForm(text);
  const dates = readDates(flat);
  const quantities = readQuantities(dates.reduce((rest, { at, end }) => blank(rest, at, end), flat));
  for (const [i, { year, at, end }] of dates.entries()) {
    if (year === 0 || dates[i - 1]?.at === at) continue;
    const written = String(year);
    quantities.push({
      value: year, step: 1, written, plain: true, word: false, about: false, unit: null, text: written, at, end,
    });
  }
  return { text: flat, dates, quantities: quantities.sort((a, b) => a.at - b.at) };
}

/** One form for signs that mean the same; powers stay apart from the number before them. @param {string} text */
function plainForm(text) {
  return text
    .replace(/(\d)[\u00a0\u2009\u202f](?=\d{3}(?!\d))/g, '$1')
    .replace(/(?<!\d)\d{1,3}(?: \d{3}){2,}(?![\d.,]*\d)/g, (number) => number.replaceAll(' ', ''))
    .replace(/[\u2070\u00b9\u00b2\u00b3\u2074-\u2079\u207b]+/g, (power) => `^${power.normalize('NFKC')}`)
    .normalize('NFKC')
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/[\u2018\u2019\u00b4]/g, "'")
    .replace(/\s/g, ' ');
}

/**
 * Whether a number that was said is the one that is known. It may be rounded as far as it is written ("1.2 million" for
 * 1,203,456), and by 5 percent after a word such as "about". A number without a unit has to be the same as written,
 * because it can be a version: Python 3.1 is not 3.10.
 * @param {Quantity} said
 * @param {Quantity} known
 * @returns {boolean}
 */
export function sameQuantity(said, known) {
  if (said.unit && known.unit && said.unit.measure !== known.unit.measure) return false;
  if (said.written === known.written && Number.isNaN(said.value)) return true;
  if (Number.isNaN(known.value)) return said.plain && known.written.startsWith(`${said.written}.`);
  if (Number.isNaN(said.value)) return false;
  // A unit that only one side names cannot be converted: then the numbers are compared as they stand.
  const convert = (/** @type {Quantity} */ q) => (said.unit && known.unit ? 1 : 1 / (q.unit?.factor ?? 1));
  const [a, b, step] = [said.value * convert(said), known.value * convert(known), said.step * convert(said)];
  // "1.200" is 1,200 in one country and 1.2 in another.
  const isTurned = (/** @type {Quantity} */ q, /** @type {number} */ value, /** @type {number} */ other) =>
    /^\d{1,3}\.\d{3}$/.test(q.written) && Math.abs(value * 1000 - other) <= 1e-9 * Math.abs(other);
  if (isTurned(said, a, b) || isTurned(known, b, a)) return true;
  const difference = Math.abs(a - b);
  if (difference <= 1e-9 * Math.abs(b)) return !(said.plain && known.plain) || said.written === known.written;
  if (said.about && difference <= 0.05 * Math.abs(b)) return true;
  const exactEnough = said.written.replace(/^0\.?0*|\./g, '').length >= 2;
  return !(said.plain && known.plain) && exactEnough && difference <= (step / 2) * (1 + 1e-9);
}

/**
 * @param {FoundDate} said
 * @param {FoundDate} known
 * @returns {boolean} true when everything that was said is known: "April 2024" agrees with 24 April 2024
 */
export function sameDate(said, known) {
  return said.month === known.month && (said.day === 0 || said.day === known.day)
    && (said.year === 0 || said.year === known.year);
}

/**
 * The known units in a phrase, as signs to compare: "cars a day" is not "cars a year".
 * @param {string} phrase
 * @returns {Array<{ measure: string, factor: number }>}
 */
export function unitsIn(phrase) {
  return phrase.split(/[\s/-]+/).flatMap((word) =>
    UNIT_OF.get(word) ?? UNIT_OF.get(word.toLowerCase()) ?? UNIT_OF.get(word.toLowerCase().replace(/s$/, '')) ?? []);
}

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October',
  'November', 'December'];

/** An ISO date as a person writes it. @param {string} date "2024-04-24", "2024-04" or "2024" */
export function readableDate(date) {
  const [, year, month, day] = /^(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?/.exec(date) ?? [];
  if (!year) return date;
  return [day && String(Number(day)), month && MONTH_NAMES[Number(month) - 1], year].filter(Boolean).join(' ');
}

/* ───────────── "not", and names ───────────── */

/** "Not only" denies nothing, and "no. 5" is a number. */
const NEGATIVE = new RegExp(`\\b(?:not(?!\\s+only)|no(?!\\.\\s*\\d)|${[
  'never', 'none', 'nobody', 'nothing', 'neither', 'nor', 'without', 'cannot', 'nicht', 'kein\\w*', 'niemals', 'ohne',
  'pas', 'jamais',
].join('|')})\\b|n['’]t\\b`, 'iu');

/** Whether a text denies something. @param {string} text */
export const isNegative = (text) => NEGATIVE.test(text);

const WORD = /[\p{L}\p{N}\p{M}]+(?:['’.][\p{L}\p{N}\p{M}]+)*/gu;
/** Before the first word of a sentence. After "J." or "Dr." a name goes on. */
const SENTENCE_START = /(?:^|[\p{L}\p{N}]{3}[.!?:]["'”’)]*\s+)["'“„«(]*$/u;

/** @param {string} word */
const keyOf = (word) => word.replace(/['’]s$/i, '').normalize('NFKD').replace(/[^\p{L}\p{N}]/gu, '').toLowerCase();

/**
 * @param {string} text
 * @returns {Array<{ word: string, key: string, starts: boolean, capital: boolean, run: number }>}
 */
function readWords(text) {
  const words = [];
  let run = 0;
  let [last, lastWasCapital] = [0, false];
  for (const match of text.matchAll(WORD)) {
    const word = match[0].replace(/['’]s$/i, '');
    const unit = /\d[\s-]?$/.test(text.slice(Math.max(0, match.index - 2), match.index)) && UNIT_OF.has(word);
    const capital = /\p{Lu}/u.test(word) && !unit;
    const between = text.slice(last, match.index);
    const joins = /^(?:of|and|for|the|de|der|und|für)$/.test(word);
    if (!(lastWasCapital && /^[\s-]*$/.test(between) && (capital || joins))) run++;
    const starts = SENTENCE_START.test(text.slice(Math.max(0, match.index - 12), match.index));
    words.push({ word, key: keyOf(word), starts, capital, run });
    [last, lastWasCapital] = [match.index + match[0].length, capital || (lastWasCapital && joins)];
  }
  return words;
}

/**
 * The first letters of every run of capitals: "fda" for "Food and Drug Administration".
 * @param {ReturnType<typeof readWords>} words
 */
function initialsOf(words) {
  /** @type {Map<number, string>} */
  const runs = new Map();
  for (const { capital, run, key } of words) if (capital) runs.set(run, (runs.get(run) ?? '') + key.slice(0, 1));
  return runs;
}

/**
 * Words with a capital that are not the first of a sentence. The first word has a capital whether it is a name or not.
 * @param {string} text
 * @returns {Name[]}
 */
export function namesIn(text) {
  const words = readWords(text);
  const initials = initialsOf(words);
  return words.filter(({ word, capital, starts }) => capital && !starts && word.length > 1)
    .map(({ word, key, run }) => ({ word, key, initials: initials.get(run) ?? '' }));
}

/** @param {string} text @returns {WordBook} every word of a text, for `hasName` */
export function wordsIn(text) {
  const words = readWords(text);
  return {
    keys: new Set(words.map(({ key }) => key)), capitals: words.filter(({ capital }) => capital).map(({ key }) => key),
    initials: [...initialsOf(words).values()].filter((run) => run.length > 1),
  };
}

/** "Swedish", "Japanese", "Norwegian": the form of a name that says where something is from. */
const ORIGIN = /(?:ish|ese|ian)$/;

/**
 * Whether a text has a name: as it is, as a related form (Italian, Italy), or shortened to its first letters.
 * @param {Pick<Name, 'word' | 'key' | 'initials'>} name
 * @param {WordBook} words
 */
export function hasName({ word, key, initials }, words) {
  if (words.keys.has(key)) return true;
  if (/^\p{Lu}{2,6}$/u.test(word) && words.initials.some((run) => run.includes(key))) return true;
  if (initials.length > 1 && words.keys.has(initials)) return true;
  const isFrom = (/** @type {string} */ other) =>
    (ORIGIN.test(key) || ORIGIN.test(other)) && key.slice(0, 3) === other.slice(0, 3);
  if (words.capitals.some(isFrom)) return true;
  return [...words.keys].some((other) => {
    const [short, long] = key.length < other.length ? [key, other] : [other, key];
    return short.length >= 5 && long.startsWith(short.slice(0, -1));
  });
}
