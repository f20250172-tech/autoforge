// @ts-check
/**
 * The memory of the repair rounds of one step: which file is next, when a test is doubted, and when it is no use to go
 * on. The rounds themselves are in `../repair.js`.
 */
import { failureKey, filesOfStep, repairOrder } from './check-target.js';

/** @typedef {import('../generate.js').BuildEnv} BuildEnv */
/** @typedef {import('../../types.js').Failure} Failure */
/**
 * @typedef {object} Choice
 * @property {string | null} target the file to write again; null when there is none
 * @property {string[]} about keys (`failureKey`) of the failures that it is written for
 * @property {string | null} doubted a test of the step that failed in the same way for too long: first it is judged
 */

/** Rounds with the same failures after which the test is doubted, and after which the loop ends. */
export const DOUBT_AFTER = 2;
export const END_AFTER = 4;

/** @param {Failure[]} failures @returns {string} */
const allOf = (failures) => [...new Set(failures.map(failureKey))].sort().join('\n');

/** @param {BuildEnv} env with `step` and `own` */
export function createStepRounds(env) {
  /** Rounds in a row after which the same things failed. */
  let unchanged = 0;
  /** Files that were written again in vain: another failure must not wait for them. @type {Set<string>} */
  const stuck = new Set();
  /** Tests that were judged since something has changed. @type {Set<string>} */
  const judged = new Set();
  return {
    isAtAnEnd: () => unchanged >= END_AFTER,

    /** @param {Failure[]} failures @returns {Choice} */
    choose(failures) {
      const order = repairOrder(env, failures);
      const { module, requestTest, pageTest } = filesOfStep(env);
      let next = order.find(({ target }) => !stuck.has(target));
      if (!next) {
        stuck.clear();
        [next] = order;
      }
      // A failure that names no file, for example a run that does not end. The state before was green, so it is the step.
      const target = next?.target ?? module ?? null;
      if (target === null) return { target, about: [], doubted: null };
      const about = next ? order.filter((one) => one.target === target).map((one) => one.failure) : failures;
      const doubted = unchanged >= DOUBT_AFTER && !target.startsWith('test/')
        ? [requestTest, pageTest].find((test) => test !== undefined && !judged.has(test) && about.some((failure) => failure.check === 'tests' && failure.files.includes(test))) : undefined;
      return { target, about: about.map(failureKey), doubted: doubted ?? null };
    },

    /** What a round has changed. @param {Failure[]} before @param {Failure[]} after @param {Choice} choice */
    note(before, after, { target, about, doubted }) {
      if (doubted) judged.add(doubted);
      if (allOf(before) === allOf(after)) unchanged++;
      else {
        unchanged = 0;
        judged.clear();
      }
      const left = new Set(after.map(failureKey));
      if (target !== null && about.every((key) => left.has(key))) stuck.add(target);
      else if (target !== null) stuck.delete(target);
    },
  };
}
