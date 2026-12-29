// @ts-check
/**
 * Records on a page: groups of facts with the same names, one behind the other, as in a register or a list of stations.
 *
 *     Station: Kiel
 *     Status: closed
 *
 *     Station: Bonn
 *     Status: open
 *
 * Nothing in the text says where a record ends. But a name that comes again after other names belongs to the next one.
 */
import { indexAt, isUnder, unitsOf } from './units.js';

/** @typedef {import('./units.js').Unit} Unit */

const NAME = /^[^:]{0,60}:/;

/**
 * Whether no fact of a later record is shown as if it belonged to an earlier one. "Station: Kiel [...] Status: open" is
 * false when "Status: open" stands behind "Station: Bonn", unless the quotation shows something of that record too.
 * @param {Unit[]} units of the page
 * @param {Array<{ start: number, end: number }>} pieces of the quotation, in order
 * @param {string} text of the page
 * @returns {boolean}
 */
export function staysInRecord(units, pieces, text) {
  const nameOf = (/** @type {Unit} */ { kind, start }) => (
    kind === 'fact' ? NAME.exec(text.slice(start, start + 61))?.[0] ?? '' : '');
  const quoted = pieces.map((piece) => unitsOf(units, piece));
  return pieces.every((piece, i) => {
    const at = indexAt(units, piece.start);
    const fact = units[at];
    return fact?.kind !== 'fact' || quoted.slice(0, i).every((before) => {
      const first = before[before.length - 1];
      if (!first || isUnder(fact, first)) return true;
      const next = startOfNext(units.slice(units.indexOf(first), at + 1), nameOf);
      if (!next) return true;
      // The same name again, "Status: closed [...] Status: open", shows by itself that these are two records.
      if (next === fact) return first.kind !== 'fact' || nameOf(first) === nameOf(next);
      return quoted.some((all, k) => k !== i && all.some(({ start }) => start >= next.start));
    });
  });
}

/**
 * @param {Unit[]} units the first one is quoted
 * @param {(unit: Unit) => string} nameOf
 * @returns {Unit | undefined} the first fact of the next record
 */
function startOfNext(units, nameOf) {
  const seen = new Set();
  let last = '';
  return units.find((unit, i) => {
    const name = nameOf(unit);
    if (name === '') return false;
    // Two in a row, "Phone: 1" and "Phone: 2", stand in one record.
    const isNext = i > 0 && name !== last && seen.has(name);
    seen.add(name);
    last = name;
    return isNext;
  });
}
