// @ts-check
/**
 * Whether a number of a claim stands in the row and in the column that the claim names.
 *
 * A row is named when its whole name stands in the claim. A column is hardly ever named in its own words: the head says
 * "Decompress." and the claim "decompresses" or "decompression speed". So every word of the claim goes to the column
 * whose name it fits best, and a word that fits none says nothing. Code speaks up only when the claim names one row or
 * column and the number stands in another.
 */
import { factsIn } from './facts.js';
import { amountsOf, canBe, partsOf } from './guard-sides.js';
import { SMALL_WORDS, fitOf, fold, hasWord } from './guard-words.js';
import { unitsIn } from './quantities.js';

/**
 * @typedef {import('./facts.js').Quantity} Quantity
 * @typedef {import('./guard-sides.js').Side} Side
 * @typedef {{ text: string, amounts: Quantity[] }} Cell
 * @typedef {{ name: string, cells: Cell[] }} Row the first cell with a text is the name
 */

/** A sign at one end only stands beside an empty cell. @param {string} text */
export const cellsOf = (text) => (/^\s*\|.*\|\s*$/.test(text) ? text.trim().slice(1, -1) : text).split('|')
  .map((cell) => cell.trim());

/** @param {string} name of a row */
function patternOf(name) {
  const parts = fold(name).match(/[\p{L}\p{N}]+/gu) ?? [];
  // "[packa] 1.10.0" is "Packa 1.10.0". "json" is not "json-fast", and "Lisk 1.9" is not "Lisk 1.9.2".
  return parts.length === 0 ? null
    : new RegExp(`(?<![\\p{L}\\p{N}-])${parts.join('[^\\p{L}\\p{N}]+')}(?![\\p{L}\\p{N}-]|[.,]\\d)`, 'gu');
}

/**
 * @param {Row[]} rows
 * @param {string} said
 * @returns {{ row: Row, from: number, to: number }[]} where the rows are named; "json fast" does not name "json"
 */
function namedRows(rows, said) {
  const text = fold(said);
  const found = rows.flatMap((row) => {
    const pattern = patternOf(row.name);
    return pattern ? [...text.matchAll(pattern)].map(({ 0: { length }, index }) =>
      ({ row, from: index, to: index + length })) : [];
  });
  return found.filter((one) => !found.some((other) =>
    other.from <= one.from && other.to >= one.to && other.to - other.from > one.to - one.from));
}

/** The words of a claim or of a head, a year among them. "Max." can be any word that begins so. @param {string} text */
const wordsOf = (text) => (fold(text).match(/\p{L}+\.?|(?<!\d)\d{4}(?!\d)/gu) ?? [])
  .filter((word) => word.length > 2 && !SMALL_WORDS.has(word.replace('.', '')));

/**
 * The columns that a text names. A column that fits only a part of what another one fits is not meant: "the maximum
 * temperature" names "Max. temp." and not "Min. temp.".
 * @param {string[]} names of all columns
 * @param {string} said
 * @param {string[]} inRows words of the rows, which name no column
 * @returns {number[]}
 */
function namedColumns(names, said, inRows) {
  /** @type {Set<string>[]} */
  const fits = names.map(() => new Set());
  for (const word of new Set(wordsOf(said).map((found) => found.replace('.', '')))) {
    if (hasWord(inRows, word)) continue;
    // The first column names the rows.
    const marks = names.map((name, i) =>
      (i === 0 ? 0 : Math.max(0, ...wordsOf(name).map((known) => fitOf(word, known)))));
    const best = Math.max(...marks);
    marks.forEach((mark, i) => { if (best > 0 && mark === best) fits[i].add(word); });
  }
  return fits.flatMap((own, i) =>
    (own.size > 0 && !fits.some((other) => other.size > own.size
      && [...own].every((word) => other.has(word))) ? [i] : []));
}

/** Two values that can be the same. @param {Quantity} said @param {Cell} cell */
const isIn = (said, { amounts }) => amounts.some((known) => canBe(said, known));

/** "The other one needs 5 MB" speaks of another row, and "and needs 5 MB" of the same. */
const NEW_THING = new RegExp(String.raw`^\W*(?:(?:and|or|but|while|whereas|und|oder|aber|während|sowie)\s+)?`
  + String.raw`(?:the|an?|another|others?|der|die|das|den|eine?|ander\p{L}*)\s`, 'iu');

/**
 * @param {Side[]} table its rows, the head first
 * @param {Side} claim
 * @returns {string} where the number stands and what the claim says; '' when nothing speaks against it
 */
export function otherCell(table, claim) {
  const [head, ...body] = table.map(({ text }) => cellsOf(text));
  if (!head) return '';
  // Several quotes from one table have its head each time.
  const rows = body.filter((cells) => cells.join('|') !== head.join('|')).map((cells) => ({
    name: cells.find(Boolean) ?? '', cells: cells.map((text) => ({ text, amounts: amountsOf(factsIn(text)) })),
  }));
  const names = namedRows(rows, claim.text);
  // "1.10.0" in "Packa 1.10.0" is a part of the name, and "100" in "select 100 rows" stands in the head.
  const said = amountsOf(claim.facts).filter((quantity) =>
    !names.some(({ from, to }) => from <= quantity.at && quantity.end <= to)
    && rows.some((row) => valuesOf(row).some((cell) => isIn(quantity, cell))));
  const inRows = rows.flatMap(({ name }) => wordsOf(name));
  /** @type {Row[]} */
  let before = [];
  for (const { text, facts } of partsOf(claim, said, names)) {
    const own = [...new Set(namedRows(rows, text).map(({ row }) => row))];
    const named = own.length > 0 || NEW_THING.test(text) ? own : before;
    before = named;
    const numbers = said.filter((quantity) => facts.quantities.some(({ text: same }) => same === quantity.text));
    const problem = otherRow(rows, named, numbers, text) || otherColumn(head, rows, named, numbers, text, inRows);
    if (problem) return problem;
  }
  return '';
}

/** The cells with values. @param {Row} row */
const valuesOf = ({ name, cells }) => cells.slice(cells.findIndex(({ text }) => text === name) + 1);

/** @param {Row[]} rows @param {Row[]} named @param {Quantity[]} said @param {string} text of the claim */
function otherRow(rows, named, said, text) {
  if (rows.length < 2 || named.length === 0) return '';
  for (const quantity of said) {
    const home = rows.filter((row) => valuesOf(row).some((cell) => isIn(quantity, cell)));
    if (home.length === 0 || home.some((row) => named.includes(row))) continue;
    // "The Lisk writes at 410 MB/s" means the row "Lisk 1.9.2".
    const others = named.flatMap(({ name }) => wordsOf(name));
    const isMeant = home.some(({ name }) =>
      wordsOf(name).some((word) => !hasWord(others, word) && hasWord(wordsOf(text), word)));
    if (!isMeant) return `${quantity.text}: ${home[0].name}, not ${named[0].name}`;
  }
  return '';
}

/**
 * 1,275 are tonnes and no passengers. With a named row, the number has to stand in this row.
 * @param {string[]} head @param {Row[]} rows @param {Row[]} named @param {Quantity[]} said
 * @param {string} text of the claim @param {string[]} inRows
 */
function otherColumn(head, rows, named, said, text, inRows) {
  // With a cell more or less nobody knows which column is meant.
  const whole = rows.filter(({ cells }) => cells.length === head.length);
  const homesOf = (/** @type {Quantity} */ quantity) => {
    const columnsIn = (/** @type {Row[]} */ some) => head.flatMap((_, i) =>
      (i > 0 && some.some(({ cells }) => isIn(quantity, cells[i])) ? [i] : []));
    const inNamed = columnsIn(whole.filter((row) => named.includes(row)));
    return inNamed.length > 0 ? inNamed : columnsIn(whole);
  };
  const found = said.map((quantity) => ({ quantity, homes: homesOf(quantity) }))
    .filter(({ homes }) => homes.length > 0);
  const columns = namedColumns(head, text, inRows);
  for (const { quantity, homes } of found) {
    // A column whose number the claim has as well is no rival.
    const rival = columns.find((i) => !found.some((other) => other.quantity !== quantity && other.homes.includes(i)));
    if (rival === undefined || homes.some((i) => columns.includes(i))) continue;
    // "Latency (ms)" is named by "105 ms", as long as the other column does not have this unit too.
    const hasUnit = (/** @type {number} */ i) => unitsIn(head[i].replace(/[()[\]]/g, ' '))
      .some(({ measure }) => measure === quantity.unit?.measure);
    if (hasUnit(rival) || !homes.some(hasUnit)) return `${quantity.text}: ${head[homes[0]]}, not ${head[rival]}`;
  }
  return '';
}
