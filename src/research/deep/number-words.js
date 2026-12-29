// @ts-check
/**
 * Numbers that are written as words, in English and German: "twenty-seven", "a third", "doubled", "Dreieinhalbfache".
 * Weak models turn these into digits and back, so both have to be the same number.
 */

/**
 * @typedef {object} WordNumber
 * @property {number} at
 * @property {number} end
 * @property {number} value
 * @property {'%' | 'x'} [unit] a share as percent, or a multiple; without it the unit stands behind the word
 * @property {boolean} [isNth] "the nineteenth century", which is no span of 19 centuries
 */

const SMALL = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven',
  'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
const ONES = SMALL.slice(1, 10).join('|');
const BELOW_100 = `(?:(?:${TENS.join('|')})(?:[ -](?:${ONES}))?|${SMALL.toReversed().join('|')})`;
const COUNTS = new RegExp(`(?<![\\p{L}\\p{N}-])(?:(?:${BELOW_100}|an?(?= hundred| dozen))(?: hundred(?: (?:and )?`
  + `${BELOW_100})?)?(?: dozen)?|an?(?= (?:thousand|million|billion)(?!\\p{L})))(?: and a half)?(?!\\p{L})`, 'giu');

/** "The third option" is no share, and neither is "a third party" or "the first half". */
const SHARES = new RegExp(`(?<![\\p{L}\\p{N}-])(?:(${ONES})[ -](third|quarter|fifth|tenth)s?|an? (third|quarter|fifth|`
  + 'tenth)(?=\\s(?:of|more|less|fewer|higher|lower|larger|smaller|faster|slower|in|from|since|to|and|or|for|on|'
  + 'compared|when|while)(?!\\p{L})|\\s?(?:[.,;:)|]|$))'
  + '|(?<!(?:first|second|other|latter|upper|lower|top|bottom|and a) )half)(?![\\p{L}-])', 'giu');
const HALF_A = /(?<![\p{L}-])half an?(?= \p{L})/giu;
const MULTIPLES = new RegExp('(?<![\\p{L}-])(?:(twice|doubl(?:ed|es|ing)|double(?= (?:the|that|its|what)(?!\\p{L})))|'
  + `(tripl(?:ed?|es|ing))|(quadrupl(?:ed?|es|ing))|(${ONES}|ten)-?fold)(?![\\p{L}-])`, 'giu');
/** @type {Record<string, number>} */
const PART_OF = { third: 3, quarter: 4, fifth: 5, tenth: 10 };

const KLEIN = ['null', 'ein', 'zwei', 'drei', 'vier', 'fünf', 'sechs', 'sieben', 'acht', 'neun', 'zehn', 'elf', 'zwölf',
  'dreizehn', 'vierzehn', 'fünfzehn', 'sechzehn', 'siebzehn', 'achtzehn', 'neunzehn'];
/** "The nineteenth century" is "the 19th century". Other ordinals count nothing: "the second bridge". */
const CENTURY =
  /(?<![\p{L}\p{N}-])(\p{L}{3,20}(?:-first|-second)?)(?=[ -](?:century|centuries|jahrhunderts?)(?!\p{L}))/giu;
const NTH = ['', 'first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth',
  'eleventh', 'twelfth', 'thirteenth', 'fourteenth', 'fifteenth', 'sixteenth', 'seventeenth', 'eighteenth',
  'nineteenth', 'twentieth', 'twenty-first', 'twenty-second'];
const TE = ['', 'ers', 'zwei', 'drit', 'vier', 'fünf', 'sechs', 'sieb', 'ach'];
const ZEHNER = ['zwanzig', 'dreißig', 'vierzig', 'fünfzig', 'sechzig', 'siebzig', 'achtzig', 'neunzig'];
const GERMAN =
  /(?<![\p{L}\p{N}])(?:(?:(ein(?:e[mnrs]?)?|zwei|drei) )?(drittel|viertel)|\p{L}{3,45})(?![\p{L}\p{N}])/giu;

/**
 * @param {string} text
 * @param {Array<{ at: number, end: number }>} spans in their order, none over another
 * @returns {string} the text with spaces in their place, so that all other places stay
 */
export function blankOut(text, spans) {
  const pieces = [];
  let last = 0;
  for (const { at, end } of spans) {
    pieces.push(text.slice(last, at), ' '.repeat(end - at));
    last = end;
  }
  return pieces.join('') + text.slice(last);
}

/**
 * Takes out of a text what `read` understands, so that later forms do not see it again.
 * @param {string} text
 * @param {RegExp} form
 * @param {(match: RegExpExecArray) => boolean} read
 * @returns {string} as long as the text
 */
export function takeOut(text, form, read) {
  const spans = [];
  for (const match of text.matchAll(form)) {
    if (read(match)) spans.push({ at: match.index, end: match.index + match[0].length });
  }
  return blankOut(text, spans);
}

/**
 * @param {string} text
 * @param {string | null} lang German words are looked for unless the text is known to be in another language
 * @param {(end: number) => boolean} isCounted whether a unit or a word such as "million" stands behind this place
 * @returns {WordNumber[]} without a "one" that counts nothing: "one of them", "ein Tunnel"
 */
export function numberWords(text, lang, isCounted) {
  /** @type {WordNumber[]} */
  const found = [];
  let rest = text;
  const look = (/** @type {RegExp} */ form, /** @type {(match: string[], end: number) => object | null} */ read) => {
    rest = takeOut(rest, form, (match) => {
      const [at, end] = [match.index, match.index + match[0].length];
      const number = read(match, end);
      if (number) found.push(/** @type {WordNumber} */ ({ at, end, ...number }));
      return number !== null;
    });
  };
  look(CENTURY, ([, nth]) => {
    const value = centuryOf(nth.toLowerCase());
    return value > 0 ? { value, isNth: true } : null;
  });
  look(HALF_A, (_, end) => (isCounted(end) ? { value: 0.5 } : null));
  look(SHARES, ([, count = '', part, single]) => ({
    value: Math.max(1, SMALL.indexOf(count.toLowerCase())) * 100 / (PART_OF[(part ?? single ?? '').toLowerCase()] ?? 2),
    unit: '%',
  }));
  look(MULTIPLES, ([, two, three, four, fold = '']) =>
    ({ value: (two && 2) || (three && 3) || (four && 4) || SMALL.indexOf(fold.toLowerCase()), unit: 'x' }));
  look(COUNTS, ([words], end) => {
    const value = valueOf(words);
    return value === 1 && !isCounted(end) ? null : { value };
  });
  if (lang === null || lang.startsWith('de')) look(GERMAN, (match, end) => germanNumber(match, isCounted(end)));
  return found;
}

/** @param {string} nth "nineteenth", "neunzehnten" @returns {number} NaN or -1 when it is no number */
function centuryOf(nth) {
  if (NTH.includes(nth)) return NTH.indexOf(nth);
  const [, stem = ''] = /^(.+?)s?te[nrs]?$/.exec(nth) ?? [];
  return Math.max(TE.indexOf(stem), TE.indexOf(`${stem}s`), germanValue(stem) || -1);
}

/** @param {string} words "three hundred and twenty-five" */
function valueOf(words) {
  let value = 0;
  for (const word of words.toLowerCase().replace(' and a half', '').split(/[ -]/)) {
    if (word === 'hundred' || word === 'dozen') value = (value || 1) * (word === 'dozen' ? 12 : 100);
    else value += Math.max(SMALL.indexOf(word), 0) + (TENS.includes(word) ? (TENS.indexOf(word) + 2) * 10 : 0);
  }
  return (/^an?$/i.test(words) ? 1 : value) + (/ and a half$/i.test(words) ? 0.5 : 0);
}

/**
 * @param {string[]} match of GERMAN
 * @param {boolean} counted
 * @returns {{ value: number, unit?: string } | null}
 */
function germanNumber([whole, count, part], counted) {
  const word = whole.toLowerCase();
  if (part) {
    const share = 100 / (part.toLowerCase() === 'drittel' ? 3 : 4);
    return count ? { value: Math.max(1, KLEIN.indexOf(count.toLowerCase())) * share, unit: '%' } : null;
  }
  if (word === 'hälfte') return { value: 50, unit: '%' };
  if (/^(?:doppelte?[nrs]?|verdoppel(?:t|te|ten))$/.test(word)) return { value: 2, unit: 'x' };
  if (word === 'anderthalb') return { value: 1.5 };
  // "Ein" is mostly an article. Before a unit or "Million" it counts.
  if (/^ein(?:e[mnrs]?)?$/.test(word)) return counted ? { value: 1 } : null;
  if (/^halbe[mnrs]?$/.test(word)) return counted ? { value: 0.5 } : null;
  const [, stem, half, times] = /^(.+?)(einhalb)?(mal|fache?[nrs]?)?$/.exec(word) ?? ['', ''];
  const value = germanValue(stem) + (half ? 0.5 : 0);
  return value > 1 ? { value, ...(times && { unit: 'x' }) } : null;
}

/** @param {string} word "siebenundzwanzig", "dreihundert" @returns {number} NaN when it is no number */
function germanValue(word) {
  for (const [mark, factor] of /** @type {const} */ ([['tausend', 1000], ['hundert', 100]])) {
    const at = word.indexOf(mark);
    if (at === -1) continue;
    const after = word.slice(at + mark.length).replace(/^und/, '');
    return (at === 0 ? 1 : germanValue(word.slice(0, at))) * factor + (after === '' ? 0 : germanValue(after));
  }
  if (ZEHNER.includes(word)) return (ZEHNER.indexOf(word) + 2) * 10;
  const [ones, tens, ...more] = word.split('und');
  if (!KLEIN.includes(ones) || more.length > 0 || (tens !== undefined && !ZEHNER.includes(tens))) return Number.NaN;
  return KLEIN.indexOf(ones) + (tens === undefined ? 0 : (ZEHNER.indexOf(tens) + 2) * 10);
}
