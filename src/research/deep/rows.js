// @ts-check
/**
 * Rows of a table for a reader: "Name: packa 1.10.0; Ratio: 2.101" instead of "packa 1.10.0 | 2.101".
 *
 * The quotation itself stays as the page has it, because programs compare it with the page. This form is only shown.
 * It is made from the sentences of the page and not from the quotation: where a link was left out, the quotation has a
 * gap, and nobody can tell from it any more which cell a word stood in.
 */
import { factsIn } from './facts.js';
import { GAP } from './sentences.js';

/**
 * @typedef {import('./sentences.js').Unit} Unit
 * @typedef {import('./facts.js').Quantity} Quantity
 */

/** `tidy` took the signs at both ends away, so that an empty cell at the start is still one. @param {string} row */
const cellsOf = (row) => row.split('|').map((cell) => cell.trim());

/** @param {import('./shapes.js').Claim} claim @returns {string} the words of the page, as they are shown */
export const shownQuote = ({ shown, quote }) => shown ?? quote;

/**
 * @param {Unit[]} units all of the page
 * @param {number[]} numbers of the sentences of a quotation, the row with the names of the columns included
 * @returns {string | undefined} undefined when none of them is a row
 */
export function readableRows(units, numbers) {
  const chosen = numbers.flatMap((n) => units[n - 1] ?? []);
  if (!chosen.some(({ kind }) => kind === 'row')) return undefined;
  /** @type {Map<number, string[]>} */
  const namesOf = new Map();
  for (const n of new Set(chosen.flatMap(({ head }) => head ?? []))) {
    const names = cellsOf(units[n - 1].text);
    const rows = chosen.filter(({ head }) => head === n).map(({ text }) => cellsOf(text));
    if (rows.every((cells) => namesColumns(names, cells))) namesOf.set(n, names);
  }
  // What the names of the columns say stands in every row below them.
  const shown = chosen.filter(({ n }) => !namesOf.has(n));
  return shown.map((unit, i) => {
    const { n, kind, text, head = 0 } = unit;
    const isNext = i > 0 && shown[i - 1].n === n - 1 && kind !== 'row' && shown[i - 1].kind !== 'row';
    const before = i === 0 ? '' : isNext ? ' ' : GAP;
    return before + (kind === 'row' ? inWords(cellsOf(text), namesOf.get(head) ?? []) : text);
  }).join('');
}

/** @param {string[]} cells @param {string[]} names of the columns; empty when they are not known */
function inWords(cells, names) {
  return cells.flatMap((cell, i) => {
    const name = (names[i] ?? '').replace(/\s*:$/, '');
    return cell === '' ? [] : name === '' ? cell : `${name}: ${cell}`;
  }).join('; ');
}

/**
 * Whether the first row of a table names the columns. Some tables have no such row, and "675 MB/s: 290 MB/s" would be
 * nonsense. A year is a name: "Exports | 2019 | 2020".
 * @param {string[]} first
 * @param {string[]} cells of a row below it
 */
function namesColumns(first, cells) {
  const amounts = (/** @type {string} */ cell) => factsIn(cell).quantities.filter(({ written, plain }) =>
    !(plain && /^(?:1[5-9]|20)\d\d$/.test(written)));
  const isAlike = (/** @type {Quantity} */ a, /** @type {Quantity} */ b) =>
    a.unit?.measure === b.unit?.measure && a.per === b.per;
  return first.length === cells.length && !first.some((cell, i) =>
    i > 0 && amounts(cell).some((one) => amounts(cells[i]).some((other) => isAlike(one, other))));
}
