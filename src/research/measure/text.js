// @ts-check
/**
 * One normal form of a text, so that a quotation can be looked for on a page.
 *
 * Strict with words, numbers and their signs. Blind to what a page and a report may show differently: markup, link
 * addresses, spaces, joined letters, the form of quotation marks and dashes. A raised digit stays a raised digit:
 * 10⁶ becomes `10^6` and never `106`.
 */

import { staysInRecord } from './records.js';
import { divide, isRestOfOther, isSentenceEnd, isUnder, isWhole, namesHeadings, unitAt } from './units.js';

const INLINE_TAGS = 'a|abbr|b|bdi|cite|code|del|dfn|em|font|i|ins|kbd|label|mark|q|s|samp|small|span|strike|strong|sub'
  + '|sup|time|tt|u|var|wbr';
const BLOCK_TAGS = 'address|article|aside|blockquote|body|br|button|caption|center|col|colgroup|dd|details|div|dl|dt'
  + '|figcaption|figure|footer|h[1-6]|head|header|hr|html|iframe|img|input|li|link|main|meta|nav|noscript|ol|p|path'
  + '|picture|pre|script|section|source|style|summary|svg|table|tbody|td|template|tfoot|th|thead|title|tr|ul|video';
/** With a sign of equality, so that "a <b and c> d" of a formula is no tag. */
const ATTRIBUTES = String.raw`(?:\s+(?:[a-z_:@][\w:.-]*\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'<>=]+)|async|defer|hidden|open`
  + String.raw`|nowrap|itemscope)){0,40}\s*\/?>`;
const INLINE_TAG = new RegExp(String.raw`<\/?(?:${INLINE_TAGS})${ATTRIBUTES}`, 'gi');
const BLOCK_TAG = new RegExp(String.raw`<\/?(?:${BLOCK_TAGS})${ATTRIBUTES}`, 'gi');

/** @type {Record<string, string>} */
const ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', shy: '', thinsp: ' ', ndash: '-', mdash: '-', minus: '-',
  hellip: '...', laquo: '"', raquo: '"', ldquo: '"', rdquo: '"', lsquo: "'", rsquo: "'", times: '×', deg: '°',
  plusmn: '±', sup2: '²', sup3: '³', frac12: '½', frac14: '¼', auml: 'ä', ouml: 'ö', uuml: 'ü', szlig: 'ß',
};

const ADDRESS = String.raw`\((?:[^()\s]|\([^()\s]{0,100}\)){0,2000}(?:\s"[^"]{0,200}")?\)`;
const LINK = new RegExp(String.raw`(!?)\[([^[\]]{0,300})\]${ADDRESS}`, 'g');
/** `label (https://...)`: this is how a link of an HTML page stands in its text. */
const PLAIN_ADDRESS = /\s?\((?:https?:\/\/|mailto:)[^\s)]{1,2000}\)/g;

/** Footnotes of a page and marks of a report: [3], [1, 2], [1-3], [a], [note 4]. An index, `list[0]`, looks alike. */
const MARK = /\[\s*(\d{1,4}(?:\s*[,;-]\s*\d{1,4})*|[a-z]|(?:note|nb) \d{1,3}|citation needed)\s*\]/gi;
const RULE_OF_TABLE = /^[ \t]*(?:\|[ \t]*)?:?-{2,}:?[ \t]*(?:\|[ \t]*:?-{2,}:?[ \t]*)*(?:\|[ \t]*)?$/gm;
const LIST_NUMBER = /^[ \t]*\(?\d{1,3}[.)][ \t]+/gm;
/** Between the thousands of a number, where a page has some kind of space. All other white space becomes " ". */
const THIN = '\u202f';
const RAISED = { '\u2070': '0', '\u00b9': '1', '\u00b2': '2', '\u00b3': '3', '\u207a': '+', '\u207b': '-' };
/** "m²", "m^2" and "m2" say the same; with a digit in front only the raised one is a power. */
const SQUARE_UNIT = /(?<![\p{L}\p{N}])((?:[munpkcd]?m|ft|in|yd|mi|s))\^([23])(?!\d)/gu;

/**
 * @typedef {object} Form
 * @property {string} text
 * @property {Map<number, string[]>} marks footnote marks, by their place in `text`, where they are left out
 * @property {number[]} blocks where a new paragraph starts
 * @property {string} written `text` with its capital letters
 * @property {string[]} raws the paragraphs as they stand on the page, one for each block
 */

/** @param {string} text @returns {string} */
export function plain(text) {
  return formOf(text).text;
}

/**
 * @param {string} text
 * @param {{ dropsListNumbers?: boolean }} [options]
 * @returns {Form}
 */
function formOf(text, { dropsListNumbers = false } = {}) {
  /** @type {Form} */
  const form = { text: '', marks: new Map(), blocks: [], written: '', raws: [] };
  for (const paragraph of String(text).replace(/<!--[^]{0,20000}?-->/g, ' ').split(/\n[^\S\n]*\n/)) {
    const cleaned = clean(dropsListNumbers ? paragraph.replace(LIST_NUMBER, '') : paragraph);
    if (cleaned === '') continue;
    if (form.written !== '') form.written += ' ';
    form.blocks.push(form.written.length);
    form.raws.push(paragraph);
    takeMarksOut(cleaned, form);
  }
  form.text = form.written.toLowerCase();
  return form;
}

/** @param {string} text a paragraph @returns {string} its normal form, with each mark as "\uE000...\uE001" */
function clean(text) {
  return withoutMarkup(text)
    .replace(/(?<=\d)(?=[\u00bc-\u00be\u2150-\u215e])/g, ' ') // 1½ is not 11/2
    .replace(/[\u2070\u00b9\u00b2\u00b3\u2074-\u207b]+/g, (signs) => `^${[...signs].map(lowered).join('')}`)
    .replace(/[\u2122\u00ae\u00a9]/g, '')
    .normalize('NFKC')
    .replace(/[\u00ad\u200b-\u200d\u2060\ufeff]/g, '')
    .replace(/\u2044/g, '/')
    .replace(/(?<![\p{L}\p{N}])[*_`]+(?=\S)|(?<=\S)[*_`]+(?![\p{L}\p{N}])/gu, '')
    .replace(/(?<![\p{L}\p{N}])\u00ab\s*([^\u00ab\u00bb]*?)\s*\u00bb/gu, '"$1"')
    .replace(/[\u201c-\u201f\u2033\u00ab\u00bb]|\\"/g, '"')
    .replace(/[\u2018-\u201b\u2032\u00b4`\u2039\u203a]/g, "'")
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/\^\{([^{}\s]{1,20})\}/g, '^$1')
    .replace(MARK, (_, names) => `\uE000${names.replace(/\s/g, '').toLowerCase()}\uE001`)
    .replace(/[[\]]/g, '') // what is left stands around the label of a link, or around a remark
    .replace(RULE_OF_TABLE, '')
    .replace(/(?<![\d.,])\d{1,3}(?:[^\S\n]\d{3})+(?!\d)/g, (number) => number.replace(/\s/g, THIN))
    .replace(/(?<=^|\s)>+(?=\s+[^\s\d]|$)/gm, '') // a quoted paragraph
    .replace(/\|/g, ' ')
    .replace(/(?<=^|\s)#{1,6}(?=\s|$)/g, '')
    .replace(/(?<=^|\s)[-+*\u2022\u2023\u25aa\u25e6\u00b7](?=\s|$)/g, (sign, at, whole) => (
      /\d\s+$/.test(whole.slice(Math.max(0, at - 5), at)) && /^\s+\d/.test(whole.slice(at + 1, at + 6)) ? sign : ''))
    .replace(/(?<=\d)\s*[x\u00d7\u2715*\u00b7]\s*(?=10\^)/gi, ' × ')
    .replace(SQUARE_UNIT, '$1$2')
    .replace(/[^\S\u202f]+/g, ' ')
    .replace(/(?<=\d) (?=[%\u2030])/g, '')
    .replace(/ (?=(?:\uE000[^\uE001]*\uE001 ?)*[,;:!?.)](?:[ \uE000]|$))/g, '')
    .replace(/\( /g, '(')
    .replace(/\u0130/g, 'I') // the only sign that gets longer as a small letter
    .trim();
}

/** @param {string} text @returns {string} without tags, entities and the addresses of links */
function withoutMarkup(text) {
  return text
    .replace(/<sup>\s*([-+\u2212]?\d{1,4})\s*<\/sup>/gi, '^$1')
    .replace(INLINE_TAG, '')
    .replace(BLOCK_TAG, ' ')
    .replace(/&(?:#(\d{1,7})|#x([\da-f]{1,6})|([a-z]{2,6}\d{0,2}));/gi, (whole, number, hex, name) => {
      if (name) return ENTITIES[name] ?? whole;
      const code = number ? Number(number) : Number.parseInt(hex, 16);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ' ';
    })
    .replace(LINK, (_, picture, label) => (picture ? ' ' : /^(?:\d{1,4}|[a-z])$/i.test(label) ? `[${label}]` : label))
    .replace(/\[([^[\]]{0,300}\p{L}[^[\]]{0,300})\]\[[^[\]]{0,100}\]/gu, '$1')
    .replace(PLAIN_ADDRESS, '');
}

/** @param {string} sign */
const lowered = (sign) => RAISED[/** @type {keyof typeof RAISED} */ (sign)] ?? sign.normalize('NFKC');

/** @param {string} text @param {Form} form gets the text at its end, and the places of the marks */
function takeMarksOut(text, form) {
  let from = 0;
  for (const found of text.matchAll(/ ?\uE000([^\uE001]*)\uE001/g)) {
    form.written += text.slice(from, found.index);
    from = found.index + found[0].length;
    form.marks.set(form.written.length, [...(form.marks.get(form.written.length) ?? []), found[1]]);
    const isAtStart = form.written === '' || form.written.endsWith(' ');
    const isInWord = /[\p{L}\p{N}]$/u.test(form.written) && /^[\p{L}\p{N}]/u.test(text.slice(from, from + 2));
    if (isAtStart && text[from] === ' ') from += 1;
    else if (isInWord) form.written += ' ';
  }
  form.written += text.slice(from);
}

/* ───────────── quotations ───────────── */

/** "...", "[...]" or "(...)": here the quotation left something out. */
const IN_BRACKETS = String.raw`\[\s*(?:\.{3,}|\u2026)\s*\]|\(\s*(?:\.{3,}|\u2026)\s*\)`;
/** The second way is for a page that has "..." itself: "`[!...]` is a class". */
const GAPS = [new RegExp(String.raw`${IN_BRACKETS}|\.{3,}|\u2026`), new RegExp(IN_BRACKETS)];
/** Shorter pieces stand on every page, so with them any sentence could be put together. */
const LEAST_WORDS = 4;
/** Only for gaps inside of sentences: who leaves out whole ones changes no sentence. */
const MOST_GAPS = 2;
/** Short pieces can stand at many places. So many are tried before a quotation counts as not found. */
const MOST_TRIES = 2000;
/** Pieces of one quotation that are further apart, in other paragraphs, have nothing to do with each other. */
const MOST_BETWEEN = 1500;
const NOT_WORDS = 'not?|never|none|nothing|nobody|neither|nor|without|cannot|hardly|barely|scarcely|rarely|seldom'
  + '|fail(?:s|ed|ing)? to|lack(?:s|ed|ing)?|unable|unlikely|instead|except|unless'
  + String.raw`|nichts?|kein\w*|nie|niemals|niemand|weder|kaum|ohne|selten|statt|außer|unmöglich`;
const NOT = new RegExp(String.raw`(?<![\p{L}-])(?:${NOT_WORDS})(?!\p{L})|n't(?!\p{L})`, 'u');
const ENDS_WITH_NOT = new RegExp(String.raw`(?:(?<![\p{L}-])(?:${NOT_WORDS})|n't) $`, 'u');

/**
 * A text in which several quotations are looked for.
 * @typedef {Form & { dropsListNumbers?: boolean, structure?: import('./units.js').Structure }} PageForm
 * @typedef {{ forms: PageForm[], raw: string }} Page
 * @typedef {{ start: number, end: number }} Piece of a quotation, by its place on the page
 */

/** @param {string} raw @returns {Page} */
export function readPage(raw) {
  /** @type {PageForm[]} */
  const forms = [formOf(raw)];
  // Whoever copies two lines of a list copies their numbers, or leaves them out.
  const options = { dropsListNumbers: true };
  if (raw.search(LIST_NUMBER) !== -1) forms.push({ ...formOf(raw, options), ...options });
  return { forms, raw };
}

/**
 * Whether the quotation stands on the page, word for word and in one piece. It may leave something out:
 *
 * - between whole units of the page as often as it likes: headings, list points, rows of a table, sentences. Such a
 *   piece may be short ("Height: 41 m") unless it is a sentence;
 * - inside of a sentence at two places, when each piece is long enough to say something and no "not" is left out.
 *
 * The pieces stand in the same order and near each other.
 * @param {string} quote
 * @param {string | Page} page
 * @returns {boolean}
 */
export function quoteIn(quote, page) {
  return isFound(quote, typeof page === 'string' ? readPage(page) : page, MOST_GAPS);
}

/**
 * The same for the words that a judge copied out of a report: nothing may be left out, but the signs of punctuation
 * around a word do not matter. A judge writes a row of a table as "Height, 41 metres".
 * @param {string} words
 * @param {string} report
 * @returns {boolean}
 */
export function wordsIn(words, report) {
  const page = { forms: readPage(report).forms.map(withoutPunctuation), raw: report };
  return isFound(words, page, 0, withoutPunctuation);
}

/** @param {Form} form @returns {Form} */
const withoutPunctuation = ({ text }) => ({
  text: text.replace(/\u202f/g, ' ').replace(/(?<=^| )["'(]+|[.,;:!?"')]+(?= |$)/g, '').replace(/ +/g, ' ').trim(),
  marks: new Map(), blocks: [0], written: '', raws: [],
});

/**
 * @param {string} quote @param {Page} page @param {number} mostGaps
 * @param {(form: Form) => Form} [change]
 */
function isFound(quote, page, mostGaps, change = (form) => form) {
  return GAPS.some((gap) => {
    const pieces = String(quote).split(gap).map((piece) => change(formOf(piece)))
      .filter(({ text }) => HAS_WORDS.test(text));
    // An example of HTML has only tags.
    if (pieces.length === 0) return HAS_WORDS.test(quote) && oneLine(page.raw).includes(oneLine(quote));
    return page.forms.some((form) => goesOn({ form, mostGaps, tries: MOST_TRIES }, pieces, [], 0));
  });
}

const HAS_WORDS = /[\p{L}\p{N}]/u;
/** "The dose is [...] 5 mg" for "The dose is < 5 mg" leaves out something, although it is no word. */
const SAYS_SOMETHING = /[\p{L}\p{N}<>=~^%\u2030\u2248\u2260\u2264\u2265\u00b1$\u20ac\u00a3]/u;
const oneLine = (/** @type {string} */ text) => text.replace(/\s+/g, ' ').trim();

/**
 * @param {{ form: PageForm, mostGaps: number, tries: number }} page
 * @param {Form[]} wanted pieces that are still to be found
 * @param {Piece[]} found with a gap between each two
 * @param {number} cuts gaps so far that begin or end inside of a sentence
 * @returns {boolean}
 */
function goesOn(page, [piece, ...rest], found, cuts) {
  const last = found.at(-1);
  if (!piece) {
    if (found.length === 1) return true;
    const pieces = found.map((one) => ({ ...one, isShort: isShort(page.form, one) }));
    const { units } = structureOf(page.form);
    return saysEnough(page.form, pieces[pieces.length - 1]) && namesHeadings(units, pieces)
      && staysInRecord(units, pieces, page.form.text);
  }
  const { text } = page.form;
  const mayHaveGap = page.mostGaps > 0 && last !== undefined && saysEnough(page.form, last);
  // The next place is further on, so what was read for this one need not be read again.
  let [readTo, hasNot] = [last?.end ?? 0, false];
  for (const at of placesOf(page.form, piece, last?.end ?? 0)) {
    if ((page.tries -= 1) < 0) return false;
    if (!last && page.mostGaps > 0 && isBehindNot(page.form, at)) continue;
    const end = at + piece.text.length;
    // The quotation shows a gap where only the address of a link or a tag stood: nothing was left out.
    if (!last || !SAYS_SOMETHING.test(text.slice(last.end, at))) {
      if (goesOn(page, rest, [...found.slice(0, -1), { start: last?.start ?? at, end }], cuts)) return true;
      continue;
    }
    if (!mayHaveGap || !isNear(page.form, last, at)) return false;
    hasNot ||= NOT.test(text.slice(Math.max(last.end, readTo - 20), at));
    readTo = at;
    const isStartCut = !isStart(page.form, at);
    const isCut = isStartCut || !isEdge(page.form, last.end);
    if (isCut && (cuts === page.mostGaps || hasNot)) continue;
    if (isStartCut && isRestOfOther(structureOf(page.form).units, text, last, at)) continue;
    if (goesOn(page, rest, [...found, { start: at, end }], cuts + Number(isCut))) return true;
  }
  return false;
}

/** @param {PageForm} form @param {Piece} piece */
const isShort = ({ text }, { start, end }) => text.slice(start, end).split(' ').length < LEAST_WORDS;

/**
 * "Height: 41 m" is short, but it says all that this point of a list says.
 * @param {PageForm} form @param {Piece} piece
 */
function saysEnough(form, piece) {
  const end = piece.end + skipped(form.text, piece.end);
  return !isShort(form, piece) || isWhole(structureOf(form).units, { start: piece.start, end });
}

/** @param {PageForm} form @param {Piece} last @param {number} at */
function isNear(form, last, at) {
  if (at - last.end <= MOST_BETWEEN || !form.blocks.some((start) => start > last.end && start <= at)) return true;
  // A heading is about all that stands below it.
  const units = structureOf(form).units;
  return isUnder(unitAt(units, at), unitAt(units, last.start));
}

/** Signs that a quotation may leave out at the end of a piece. @param {string} text @param {number} at */
const skipped = (text, at) => /^[.,;:!?"')]*/.exec(text.slice(at, at + 5))?.[0].length ?? 0;

/** @param {PageForm} form @param {number} at @returns {boolean} whether a unit or a sentence ends here */
function isEdge(form, at) {
  const end = at + skipped(form.text, at);
  return structureOf(form).ends.has(end) || isSentenceEnd(form.written, end);
}

/** @param {PageForm} form @param {number} at @returns {boolean} whether a unit or a sentence starts here */
function isStart(form, at) {
  const before = /["'(]*$/.exec(form.text.slice(Math.max(0, at - 5), at))?.[0].length ?? 0;
  const end = at - before - 1;
  return end < 0 || structureOf(form).ends.has(end) || isSentenceEnd(form.written, end);
}

/**
 * "Supported: Windows 7" is no quotation from "Not supported: Windows 7".
 * @param {PageForm} form @param {number} at
 */
const isBehindNot = (form, at) => ENDS_WITH_NOT.test(form.text.slice(Math.max(0, at - 20), at)) && !isStart(form, at);

/**
 * Only few quotations have gaps, so the units of a page are looked for when the first one asks.
 * @param {PageForm} form
 */
const structureOf = (form) => {
  form.structure ??= divide(form, (raw) => formOf(form.dropsListNumbers ? raw.replace(LIST_NUMBER, '') : raw).text);
  return form.structure;
};

/**
 * Like `indexOf` for all places, but never in the middle of a word or a number, and with the same marks.
 * @param {Form} page @param {Form} piece @param {number} from
 * @returns {Generator<number>}
 */
function* placesOf({ text, marks }, piece, from) {
  for (let at = text.indexOf(piece.text, from); at !== -1; at = text.indexOf(piece.text, at + 1)) {
    if (isCut(text, at) || isCut(text, at + piece.text.length)) continue;
    // Behind another piece of the quotation it is not cut, but goes on.
    if ((from === 0 || SAYS_SOMETHING.test(text.slice(from, at))) && isLimitCut(text, at)) continue;
    // A mark may be left out. One that is not on the page changes the text: `list[1]` is not `list[0]`.
    const isSame = [...piece.marks].every(([place, names]) => names.every((name) => (
      marks.get(at + place)?.includes(name))));
    if (isSame) yield at;
  }
}

const SCALE = 'hundred|thousand|million|billion|trillion|quadrillion|quintillion|tausend|millionen|milliarden?|mio|mrd';
/** What stands before and behind a place where a number would be cut in two. */
const CUTS = [
  [/\d[.,:'\u202f]$/, /^\d/], [/\d$/, /^[.,:'\u202f]\d/],
  [/(?:^|[ ("'=])[-\u00b1]$/, /^\d/],
  [/\d ?\/ ?$/, /^\d/], [/\d$/, /^ ?\/ ?\d/],
  [/\^[-+]?$/, /^\d/], [/[\p{L}\p{N})]$/u, /^\^/], [/\d × $/, /^10\^/], [/\d$/, /^ × 10\^/],
  [/\d$/, new RegExp(String.raw`^(?:[%\u2030]| (?:${SCALE})(?!\p{L}))`, 'u')],
];

/** @param {string} text @param {number} at @returns {boolean} whether a word or a number goes on across this place */
function isCut(text, at) {
  const before = text.slice(Math.max(0, at - 6), at);
  const after = text.slice(at, at + 16);
  if (/[\p{L}\p{N}]$/u.test(before) && /^[\p{L}\p{N}]/u.test(after)) return true;
  return CUTS.some(([one, other]) => one.test(before) && other.test(after));
}

const LIMIT = /(?:(?<![<>=-])[<>]=?|[\u2264\u2265]) ?[$\u20ac\u00a3]?$/;
const START_OF_RANGE = /(?<![\p{L}\d.,-])\d+(?:[.,]\d+)? ?- ?[$\u20ac\u00a3]?$/u;

/**
 * "5 mg" is no quotation from "< 5 mg", and "20 people" none from "10-20 people". A date after a hyphen is no range.
 * @param {string} text @param {number} at
 */
function isLimitCut(text, at) {
  const before = text.slice(Math.max(0, at - 16), at);
  const after = text.slice(at, at + 16);
  return /^[$\u20ac\u00a3]?\d/.test(after)
    && (LIMIT.test(before) || (START_OF_RANGE.test(before) && !/^\d+[-./]\d+[-./]\d/.test(after)));
}

/**
 * All sequences of so many words.
 * @param {string} text
 * @param {number} length
 * @returns {Set<string>}
 */
export function wordRuns(text, length) {
  const words = plain(text).split(' ');
  const count = Math.max(0, words.length - length + 1);
  return new Set(Array.from({ length: count }, (_, i) => words.slice(i, i + length).join(' ')));
}
