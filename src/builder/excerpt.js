// @ts-check
/**
 * Showing a model the place that matters. A file is shown whole when there is room for it; otherwise the lines in
 * question with their surroundings. What was left out is said, and when the place itself does not fit there is no text
 * at all: a question about code that is not shown would only get a guess.
 */

/** Characters of a whole request: about 11 000 tokens, so that with the answer it fits models with a window of 32 000. */
export const REVIEW_CHARS = 45_000;
/** The same for a short form, asked when a model refuses the first one as too long. */
export const PART_CHARS = 15_000;

/** Lines shown before and after a line in question: as many as there is room for. */
const SURROUNDINGS = [200, 100, 50, 25, 10, 4];

/** More comparisons than this are not made; then everything between the first and the last change counts as changed. */
const MAX_COMPARISONS = 4_000_000;

/**
 * @param {string} text @param {number[]} lines the lines in question, counted from 1 @param {number} room characters
 * @returns {string | null} null when they cannot be shown
 */
export function excerpt(text, lines, room) {
  if (text.length <= room) return text;
  const all = text.split('\n');
  const wanted = [...new Set(lines)].filter((n) => n >= 1 && n <= all.length).sort((a, b) => a - b);
  if (wanted.length === 0) return null;
  for (const around of SURROUNDINGS) {
    /** @type {string[]} */
    const out = [];
    let next = 1;
    const leaveOut = (/** @type {number} */ until) => {
      if (until >= next) out.push(`… [lines ${next} to ${until} of the file are not shown] …`);
    };
    for (const line of wanted) {
      const from = Math.max(next, line - around);
      const to = Math.min(all.length, line + around);
      if (to < next) continue;
      leaveOut(from - 1);
      out.push(...all.slice(from - 1, to));
      next = to + 1;
    }
    leaveOut(all.length);
    const shown = out.join('\n');
    if (shown.length <= room) return shown;
  }
  return null;
}

/**
 * The lines in which two versions of a file differ, layout aside. Where lines were only added or only removed, the
 * other version gets the lines next to that place.
 * @param {string} before @param {string} after
 * @returns {{ before: number[], after: number[] }} counted from 1
 */
export function changedLines(before, after) {
  const [a, b] = [before, after].map((text) => text.split('\n').map((line) => line.trim()));
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let [endA, endB] = [a.length, b.length];
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  /** @type {Set<number>} */
  const inA = new Set();
  /** @type {Set<number>} */
  const inB = new Set();
  const [rows, columns] = [endA - start, endB - start];
  const isSmall = rows * columns <= MAX_COMPARISONS;
  /** Length of the longest common part of what follows. @type {Uint32Array[]} */
  const common = isSmall ? Array.from({ length: rows + 1 }, () => new Uint32Array(columns + 1)) : [];
  for (let i = rows - 1; isSmall && i >= 0; i--) {
    for (let j = columns - 1; j >= 0; j--) {
      common[i][j] = a[start + i] === b[start + j] ? common[i + 1][j + 1] + 1 : Math.max(common[i + 1][j], common[i][j + 1]);
    }
  }
  for (let i = 0, j = 0; i < rows || j < columns;) {
    if (isSmall && i < rows && j < columns && a[start + i] === b[start + j]) {
      i++;
      j++;
      continue;
    }
    // Both sides of the place in both versions; lines outside the file are dropped below.
    if (j >= columns || (i < rows && (!isSmall || common[i + 1][j] >= common[i][j + 1]))) {
      inA.add(start + i + 1);
      inB.add(start + j).add(start + j + 1);
      i++;
    } else {
      inB.add(start + j + 1);
      inA.add(start + i).add(start + i + 1);
      j++;
    }
  }
  const inFile = (/** @type {Set<number>} */ lines, /** @type {number} */ last) => [...lines].filter((n) => n >= 1 && n <= last).sort((x, y) => x - y);
  return { before: inFile(inA, a.length), after: inFile(inB, b.length) };
}
