// @ts-check
/** Sets of characters, as far as safe-pattern.js needs them to compare the parts of a regular expression. */

/** Sorted, separate code point ranges. @typedef {Array<[number, number]>} CharSet */

const MAX_CODE = 0x10ffff;

export const ALL = /** @type {CharSet} */ ([[0, MAX_CODE]]);
export const DIGIT = /** @type {CharSet} */ ([[48, 57]]);
export const WORD = /** @type {CharSet} */ ([[48, 57], [65, 90], [95, 95], [97, 122]]);
export const SPACE = /** @type {CharSet} */ ([
  [9, 13], [32, 32], [0xa0, 0xa0], [0x1680, 0x1680], [0x2000, 0x200a], [0x2028, 0x2029], [0x202f, 0x202f],
  [0x205f, 0x205f], [0x3000, 0x3000], [0xfeff, 0xfeff],
]);
export const LINE_ENDS = /** @type {CharSet} */ ([[10, 10], [13, 13], [0x2028, 0x2029]]);

/** @param {CharSet} set */
export const isOneCharacter = (set) => set.length === 1 && set[0][0] === set[0][1];

/**
 * What `\p{…}` matches: exact for ASCII, and taken as everything beyond.
 * @param {string} property @returns {CharSet}
 */
export function propertySet(property) {
  const regex = new RegExp(`\\${property}`, 'u');
  /** @type {CharSet} */
  const ranges = [[128, MAX_CODE]];
  for (let code = 0; code < 128; code++) if (regex.test(String.fromCharCode(code))) ranges.push([code, code]);
  return normalise(ranges);
}

/** @param {CharSet} ranges @returns {CharSet} */
export function normalise(ranges) {
  /** @type {CharSet} */
  const result = [];
  for (const [low, high] of [...ranges].sort((a, b) => a[0] - b[0])) {
    const last = result.at(-1);
    if (last && low <= last[1] + 1) last[1] = Math.max(last[1], high);
    else result.push([low, high]);
  }
  return result;
}

/** @param {CharSet} set @returns {CharSet} */
export function complement(set) {
  /** @type {CharSet} */
  const result = [];
  let next = 0;
  for (const [low, high] of set) {
    if (low > next) result.push([next, low - 1]);
    next = high + 1;
  }
  if (next <= MAX_CODE) result.push([next, MAX_CODE]);
  return result;
}

/** @param {CharSet} a @param {CharSet} b */
export function overlaps(a, b) {
  for (let i = 0, j = 0; i < a.length && j < b.length;) {
    if (a[i][1] < b[j][0]) i++;
    else if (b[j][1] < a[i][0]) j++;
    else return true;
  }
  return false;
}
