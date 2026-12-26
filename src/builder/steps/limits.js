// @ts-check
/**
 * Every number of a step, counted by code. In a file of its own, so that the parts of the step engine can read the
 * numbers without loading each other.
 */
export const LIMITS = Object.freeze({
  statements: 4, files: 8, newFiles: 7, changedFiles: 3, lines: 180, attempts: 2, planTries: 3, mapChars: 6000,
});
