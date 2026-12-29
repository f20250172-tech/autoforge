// @ts-check
/**
 * The report of a deep research in a terminal.
 *
 * It is written in Markdown, and its evidence is a table with five columns, which no window is wide enough for. Here
 * every row becomes an entry of its own, lines end between two words, and the signs of Markdown are gone. Only the
 * forms that src/research/deep/report.js writes are known, in every language of a report.
 */
import { LANGUAGES, headingsOf } from '../research/deep/phrases.js';
import { cleanText, wrap } from './output.js';

/** @typedef {{ text: string, style?: import('./output.js').Style }} Line */

/** Longer lines are hard to read, however wide the window is. */
const MOST = 100;
/** The last part of every deep report, also of one that found nothing. */
const LAST_PART = new RegExp(`^## (?:${headingsOf('made').join('|')})$`, 'm');
/** The heads of the table with the quotations. */
const EVIDENCE = Object.values(LANGUAGES).map(({ evidence }) => evidence.columns.join('|'));
/** What stands there instead of a statement when the quotation says it all. */
const AS_QUOTED = Object.values(LANGUAGES).map(({ evidence }) => evidence.asQuoted);
/** A sign that was escaped, code, the marks around bold text, a link. In this order: the first one that fits counts. */
const MARKS = /\\([!-/:-@[-`{-~])|(`[^`]+`)|\*\*|\[((?:\\.|[^\]\\])*)\]\(([^\s()]+)\)/g;

/** @param {string} markdown @returns {boolean} whether it is a deep report, which names its sources in its evidence */
export const isDeepReport = (markdown) => LAST_PART.test(markdown);

/**
 * @param {string} text one line of the report
 * @param {(label: string, url: string) => string} [link] how a link is shown
 * @returns {string} without the signs of Markdown
 */
function plain(text, link = (label, url) => `${label} <${url}>`) {
  return text.replace(MARKS, (_all, sign, code, label, url) =>
    sign ?? code ?? (url === undefined ? '' : link(plain(label), url)));
}

/**
 * @param {string} markdown of a deep report
 * @param {number} width of the window
 * @returns {Line[]}
 */
export function reportLines(markdown, width) {
  const most = Math.min(width, MOST);
  /** @type {Line[]} */
  const lines = [];
  /** @param {string} text @param {string} [first] in front of it @param {Line['style']} [style] */
  const add = (text, first = '', style) => {
    const rest = ' '.repeat(first.length);
    wrap(text, most - first.length).forEach((part, i) => (
      lines.push({ text: `${i === 0 ? first : rest}${part}`, style })));
  };
  const source = cleanText(markdown).trim().split('\n');
  for (let i = 0; i < source.length; i++) {
    const line = source[i];
    if (line.startsWith('|')) {
      const end = source.findIndex((other, at) => at > i && !other.startsWith('|'));
      const [head, , ...rows] = source.slice(i, end === -1 ? source.length : end).map(cellsOf);
      (EVIDENCE.includes(head.join('|')) ? addEvidence : addRows)(add, head, rows);
      i += rows.length + 1;
    } else if (line.startsWith('## ')) {
      add(plain(line.slice(3)), '', 'bold');
    } else if (line.startsWith('- ')) {
      add(plain(line.slice(2)), '- ');
    } else {
      add(plain(line));
    }
  }
  return lines;
}

/** @param {string} row @returns {string[]} still with the signs of Markdown */
const cellsOf = (row) => row.split(/(?<!\\)\|/).slice(1, -1).map((cell) => cell.trim());

/** @typedef {(text: string, first?: string, style?: Line['style']) => void} Add */

/** @param {Add} add @param {string[]} _head @param {string[][]} rows */
function addEvidence(add, _head, rows) {
  const width = `[${rows.length}] `.length;
  const beside = ' '.repeat(width);
  rows.forEach(([number, said, quote, page, facts], i) => {
    if (i > 0) add('');
    /** @type {string[]} */
    const urls = [];
    const name = plain(page, (label, url) => { urls.push(url); return label; });
    // "As quoted" needs no line of its own: the quotation stands right below.
    const statement = plain(said);
    const quoted = AS_QUOTED.find((words) => statement.startsWith(words)) ?? '';
    const texts = [statement.slice(quoted.length).trim(), plain(quote)].filter(Boolean);
    texts.forEach((text, at) => add(text, at === 0 ? `[${number}] `.padStart(width) : beside));
    add(`${name}, ${plain(facts)}`, beside, 'dim');
    for (const url of urls) add(url, beside, 'dim');
  });
}

/** Of a list of things: the name of each, and below it what stands about it. @type {typeof addEvidence} */
function addRows(add, head, rows) {
  rows.forEach(([name, ...cells], i) => {
    if (i > 0) add('');
    add(plain(name), '- ');
    cells.forEach((cell, at) => add(`${plain(head[at + 1])}: ${plain(cell)}`, '  '));
  });
}
