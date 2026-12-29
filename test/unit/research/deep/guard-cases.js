/** What the tests of the guard ask: does a claim pass, is it refused and why, and which signs does it have. */
import assert from 'node:assert/strict';
import { guard } from '../../../../src/research/deep/guard.js';

/** @typedef {import('../../../../src/research/deep/guard.js').GuardOptions} Options */

/** @param {string} claim @param {string} quote @param {Options} [options] */
export const passes = (claim, quote, options) =>
  assert.deepEqual(guard(claim, quote, options).problems.filter(({ hard }) => hard), [], claim);
/** @param {string} kind @param {string} claim @param {string} quote @param {Options} [options] */
export const refuses = (kind, claim, quote, options) => {
  const { ok, problems } = guard(claim, quote, options);
  assert.equal(ok, false, claim);
  assert.ok(problems.some((problem) => problem.hard && problem.kind === kind), `${claim}: ${JSON.stringify(problems)}`);
};
/**
 * The kinds of the signs of a claim that is not refused.
 * @param {string} claim @param {string} quote @param {Options} [options]
 */
export const signs = (claim, quote, options) => {
  passes(claim, quote, options);
  return guard(claim, quote, options).problems.map(({ kind }) => kind);
};
