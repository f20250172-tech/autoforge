// @ts-check
/**
 * How many model calls a run may still make.
 *
 * Free models have a daily limit, and a run that reads until nothing is left has no report. So the calls for checking
 * and writing are kept back from the start, and of these one for the last look at the finished sentences: without it
 * nobody would have compared them with what was found. The state is plain data: a run that was stopped counts its steps
 * and goes on.
 */
import { SIZES } from './shapes.js';

/** @typedef {import('./shapes.js').Budget} Budget */
/** @typedef {import('./shapes.js').Stage} Stage */

/** Writing leaves so many calls for the last look at what was written. */
const LAST_LOOK = 1;

/** @param {Budget['size']} size @returns {Budget} */
export const newBudget = (size) => ({ size, used: { plan: 0, read: 0, check: 0, write: 0 } });

/** @param {Budget} budget @param {Stage} stage @param {number} [calls] @returns {Budget} */
export function spend(budget, stage, calls = 1) {
  const counted = stage === 'finish' ? 'check' : stage; // for a reader the last look is a check like the others
  return { ...budget, used: { ...budget.used, [counted]: budget.used[counted] + calls } };
}

/**
 * @param {Budget['size']} size
 * @param {ReadonlyArray<{ stage: Stage, calls: number }>} steps those that are done
 * @returns {Budget}
 */
export const budgetFrom = (size, steps) =>
  steps.reduce((budget, { stage, calls }) => spend(budget, stage, calls), newBudget(size));

/** @param {Budget} budget */
export const callsUsed = ({ used }) => used.plan + used.read + used.check + used.write;

/**
 * @param {Budget} budget
 * @param {Stage} stage
 * @returns {number} what this stage may still use without taking it from a later one
 */
export function callsLeft(budget, stage) {
  const { calls, keep, write } = SIZES[budget.size];
  const { plan, read } = budget.used;
  const all = calls - callsUsed(budget);
  const reading = Math.min(all, calls - keep - plan - read);
  return Math.max(0, {
    plan: reading, read: reading, check: all - write, write: all - LAST_LOOK, finish: all,
  }[stage]);
}
