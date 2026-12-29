// @ts-check
/**
 * A page as numbered sentences, and the way back from the numbers to the words of the page.
 *
 * A model that names sentence numbers cannot misquote: code copies the text. For that every unit knows where it stands
 * in the page, and the page itself is never changed. What the model reads is a tidy form of the same place.
 *
 * Units are sentences, headings, list items, table rows and pieces of code. A table row alone says little, so it knows
 * the row that names its columns, and "Default: 5" says little without the heading above it.
 */
import { literalPieces, tidy } from './markup.js';
import { sentenceEnds } from './sentence-ends.js';

/**
 * @typedef {'text' | 'heading' | 'item' | 'row' | 'code'} UnitKind
 * @typedef {object} Unit
 * @property {number} n the number the model sees, from 1
 * @property {UnitKind} kind
 * @property {string} text in one line, without footnote marks and link addresses; never empty
 * @property {number} start place in the page
 * @property {number} end
 * @property {number} [head] number of the row that names the columns, for the rows below it
 * @property {number} [under] number of the heading above
 *
 * @typedef {{ text: string, start: number, end: number }} Line
 */

/** Longer units are cut: a claim should point to one statement and not to half a page. */
const MAX_UNIT_CHARS = 600;
const MAX_CODE_CHARS = 400;
/** A longer line is no row of a table that a person reads. */
const MAX_ROW_CHARS = 2000;
/** A shorter line is not a wrapped line of running text but a line of its own: menus, addresses, labels. */
const MIN_WRAPPED_CHARS = 45;
/** What one reading call holds. */
const MAX_READ_CHARS = 30_000;
/** Between passages of a quote, and where a link address was left out. */
export const GAP = ' [...] ';

const FENCE = /^\s{0,3}(`{3,}|~{3,})/;
const HEADING = /^\s{0,3}#{1,6}\s+\S/;
const UNDERLINE = /^(?:={3,}|-{3,})$/;
const ITEM = /^\s*(?:[-*+•‣–]|\d{1,3}[.)])\s+\S/;
const LINE_OF_TABLE = /^\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)*\|?$|^(?:[*_-]\s*){3,}$|^={3,}$/;
/** Better places to cut a long unit come first. */
const CUTS = ['; ', '；', ', ', '，', '、', ' '];

/**
 * @param {string} page the text of a page, as it is stored
 * @returns {Unit[]} in the order of the page, numbered from 1; empty for a page without a letter or digit
 */
export function splitSentences(page) {
  /** @type {Unit[]} */
  const units = [];
  let under = 0;
  // Gives its number, or 0 when nothing readable stands there.
  /** @type {(kind: UnitKind, start: number, end: number, head?: number) => number} */
  const add = (kind, start, end, head = 0) => {
    const piece = page.slice(start, end);
    const from = start + piece.length - piece.trimStart().length;
    const text = kind === 'code' ? piece.trim().replace(/\s*\n\s*/g, ' ⏎ ') : tidy(piece);
    if (!/[\p{L}\p{N}]/u.test(text)) return 0;
    units.push({
      n: units.length + 1, kind, text, start: from, end: from + piece.trim().length, ...(head && { head }),
      ...(under && { under }),
    });
    if (kind === 'heading') under = units.length;
    return units.length;
  };

  const lines = linesOf(page);
  const lastComment = page.lastIndexOf('-->');
  for (let i = 0; i < lines.length;) {
    const { text, start, end } = lines[i];
    const fence = FENCE.exec(text)?.[1];
    if (fence) {
      let last = i + 1;
      while (last < lines.length && !lines[last].text.trim().startsWith(fence)) last++;
      for (const [from, to] of codePieces(lines.slice(i + 1, last))) add('code', from, to);
      i = last + 1;
    } else if (text.trim() === '' || isRule(text)) {
      i++;
    } else if (/^\s*<!--/.test(text) && start < lastComment) {
      // A visitor of the page does not see a comment. It may be long, and it may hold orders for machines.
      const behind = page.indexOf('-->', start) + 3;
      while (lines[i].end < behind) i++;
      lines[i] = { text: page.slice(behind, lines[i].end), start: behind, end: lines[i].end };
    } else if (isHeading(text) || isUnderlined(lines, i)) {
      add('heading', start, end);
      i++;
    } else if (isRow(lines, i)) {
      let head = 0;
      for (; i < lines.length && (isRow(lines, i) || isRule(lines[i].text)); i++) {
        const n = isRule(lines[i].text) ? 0 : add('row', lines[i].start, lines[i].end, head);
        head ||= n;
      }
    } else {
      const kind = ITEM.test(text) ? 'item' : 'text';
      let next = i + 1;
      while (next < lines.length && goesOn(lines, next)) next++;
      for (const [from, to] of piecesOf(page.slice(start, lines[next - 1].end), start)) add(kind, from, to);
      i = next;
    }
  }
  return units;
}

/** @param {string} page @returns {Line[]} */
function linesOf(page) {
  let start = 0;
  return page.split('\n').map((text) => {
    const line = { text, start, end: start + text.length };
    start = line.end + 1;
    return line;
  });
}

/** @param {string} text */
const isHeading = (text) => text.length <= MAX_UNIT_CHARS && HEADING.test(text);

/**
 * A heading with a line of signs below it. The same line below a list item, or as the end of a head of data that began
 * with one, only divides.
 * @param {Line[]} lines
 * @param {number} i the first line of a paragraph
 */
const isUnderlined = (lines, i) => lines[i].text.length <= MAX_UNIT_CHARS && !ITEM.test(lines[i].text)
  && UNDERLINE.test(lines[i + 1]?.text.trim() ?? '') && !(i > 0 && isRule(lines[i - 1].text));

/** A line that only divides, such as "---" or the second row of a table. @param {string} text */
const isRule = (text) => text.length < 1000 && LINE_OF_TABLE.test(text.trim());

/** Whether a line has cells, and a line beside it as well. @param {Line[]} lines @param {number} i */
function isRow(lines, i) {
  const hasCells = (/** @type {string} */ text) => text.length <= MAX_ROW_CHARS && !FENCE.test(text)
     && (text.includes(' | ') || /^\|.*\|$/.test(text.trim()));
  return hasCells(lines[i].text)
    && (/^\s*\|/.test(lines[i].text) || [lines[i - 1], lines[i + 1]].some((line) => line && hasCells(line.text)));
}

/** Whether a line goes on with the paragraph or list item above it. @param {Line[]} lines @param {number} i */
function goesOn(lines, i) {
  const { text } = lines[i];
  return text.trim() !== '' && !isRule(text) && !isHeading(text) && !FENCE.test(text) && !ITEM.test(text)
    && !isRow(lines, i);
}

/**
 * Code is cut at empty lines, and where a piece gets too long.
 * @param {Line[]} lines
 * @returns {Array<[number, number]>}
 */
function codePieces(lines) {
  /** @type {Array<[number, number]>} */
  const pieces = [];
  let isOpen = false;
  for (const { text, start, end } of lines) {
    const last = pieces.at(-1);
    if (text.trim() === '') isOpen = false;
    else if (isOpen && last && end - last[0] <= MAX_CODE_CHARS) last[1] = end;
    else {
      pieces.push([start, end]);
      isOpen = true;
    }
  }
  return pieces;
}

/**
 * The sentences of a paragraph, as places in the page.
 * @param {string} text
 * @param {number} start where it stands
 * @returns {Array<[number, number]>}
 */
function piecesOf(text, start) {
  const cuts = [...sentenceEnds(text), ...lineEnds(text), text.length].sort((a, b) => a - b);
  /** @type {Array<[number, number]>} */
  const pieces = [];
  let from = 0;
  for (const cut of cuts) {
    while (cut - from > MAX_UNIT_CHARS) {
      const part = text.slice(from, from + MAX_UNIT_CHARS);
      const sign = CUTS.find((one) => part.includes(one));
      const length = sign ? part.lastIndexOf(sign) + sign.length : MAX_UNIT_CHARS;
      pieces.push([start + from, start + from + length]);
      from += length;
    }
    if (cut > from) pieces.push([start + from, start + cut]);
    from = cut;
  }
  return pieces;
}

/** Line breaks that end something, and do not only wrap a line. @param {string} text */
function lineEnds(text) {
  const ends = [];
  for (let at = text.indexOf('\n'), from = 0; at !== -1; from = at + 1, at = text.indexOf('\n', from)) {
    const line = tidy(text.slice(from, at)); // an address does not make a line long
    const goes = /^\s*[:\p{Ll}]/u.test(text.slice(at, at + 200));
    if (!goes && (line.length < MIN_WRAPPED_CHARS || /[.!?:;]$/.test(line))) ends.push(at);
  }
  return ends;
}

/**
 * What the model reads: one unit in each line, as "[12] text".
 * @param {Unit[]} units
 * @param {{ from?: number, maxChars?: number }} [options] `from`: number of the first unit
 * @returns {{ text: string, next: number | null }} `next`: the number to go on with when the page did not fit
 */
export function numbered(units, { from = 1, maxChars = MAX_READ_CHARS } = {}) {
  const lines = [];
  let size = 0;
  for (const { n, text } of units.slice(from - 1)) {
    const line = `[${n}] ${text}`;
    if (lines.length > 0 && size + line.length + 1 > maxChars) return { text: lines.join('\n'), next: n };
    lines.push(line);
    size += line.length + 1;
  }
  return { text: lines.join('\n'), next: null };
}

/**
 * From numbers back to the page. A table row brings the row with the names of the columns along.
 *
 * `quote` is the evidence: between its gap signs stands only what `isQuoteFrom` finds in the page. `text` is the same
 * as the model read it, for the guard; a link address or a footnote mark is missing there without a sign.
 * @param {string} page
 * @param {Unit[]} units all of the page
 * @param {number[]} numbers as the model gave them
 * @returns {{ quote: string, text: string, heading: string, numbers: number[], unknown: number[] }} `quote` is empty
 *   when nothing there can be quoted; `heading` stands above the first unit; `unknown`: numbers the page does not have
 */
export function quoteOf(page, units, numbers) {
  const known = numbers.flatMap((n) => units[n - 1] ?? []);
  const wanted = [...new Set(known.flatMap(({ n, head }) => (head ? [head, n] : [n])))].sort((a, b) => a - b);
  /** @type {Array<{ kind: UnitKind, start: number, end: number }>} */
  const passages = [];
  let text = '';
  for (const n of wanted) {
    const unit = units[n - 1];
    const last = passages.at(-1);
    const isNext = wanted.includes(n - 1);
    text += `${text === '' ? '' : !isNext ? GAP : unit.kind === 'row' ? '\n' : ' '}${unit.text}`;
    // Neighbours are one passage, but not over an image or a line, and each row stands for itself.
    if (last && isNext && last.kind === unit.kind && unit.kind !== 'row' && !page.slice(last.end, unit.start).trim()) {
      last.end = unit.end;
    } else passages.push({ kind: unit.kind, start: unit.start, end: unit.end });
  }
  const pieces = passages.flatMap(({ kind, start, end }) =>
    literalPieces(page.slice(start, end), page.slice(Math.max(0, start - 20), end + 20), kind === 'code'));
  const under = wanted.length > 0 ? units[wanted[0] - 1].under : 0;
  return {
    quote: pieces.join(GAP), text, heading: under ? units[under - 1].text.replace(/^#+ /, '') : '', numbers: wanted,
    unknown: [...new Set(numbers.filter((n) => !units[n - 1]))],
  };
}

/**
 * What a reader needs beside a quote to know which thing, year or group it is about: the title, the heading above and
 * the sentence before; for a table row the sentence before the table. It is for the guard and the checking call, and it
 * is never shown as part of the quote.
 * @param {Unit[]} units
 * @param {number[]} numbers
 * @param {string} [title] of the page
 * @returns {string} one line for each; empty when there is nothing
 */
export function contextOf(units, numbers, title = '') {
  const named = numbers.flatMap((n) => units[n - 1] ?? []);
  const first = units[Math.min(...named.map(({ n, head }) => head ?? n)) - 1];
  if (!first) return title;
  const before = units[first.n - 2];
  const heading = first.under ? units[first.under - 1].text.replace(/^#+ /, '') : '';
  const sentence = before && before.under === first.under && before.kind !== 'code' ? before.text : '';
  return [title, heading, sentence].filter(Boolean).join('\n');
}
