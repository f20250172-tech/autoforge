// @ts-check
/**
 * Steps: software grows one feature at a time. A step is built in a working copy and moved into the project only
 * when every check is green, so a project's folder only ever holds a state that passed.
 * See docs/design/staged-builds/DECISIONS.md and INTERFACES.md.
 */
import { ForgeError } from '../../core/errors.js';

/** @typedef {import('../../types.js').RunContext} RunContext */

/** Every number of a step, counted by code. */
export const LIMITS = Object.freeze({
  statements: 4, files: 8, newFiles: 6, changedFiles: 3, lines: 180, attempts: 2, planTries: 3, mapChars: 6000,
});

/**
 * @typedef {{ id: string, title: string, description: string, statements: string[], needs?: string[] }} StepFeature
 *   `id` such as "F3"; the ids of its statements are "F3.1", "F3.2", … in order
 *
 * @typedef {{ id: string, text: string, test: string | null, alreadyTrue?: boolean }} StatementResult
 *   `test`: the test file that stands for the statement, or null
 *
 * @typedef {object} KeptFeature what is stored about a feature that is in the project
 * @property {string} id
 * @property {number} number 3 → files named 03-…
 * @property {string} title
 * @property {string} description
 * @property {StatementResult[]} statements
 * @property {{ added: string[], changed: string[] }} files
 * @property {string[]} [open] blocking findings that a person accepted
 *
 * @typedef {object} StepBase what every step of one project shares
 * @property {{ id: string, dir: string, name: string, slug: string }} project
 * @property {import('../../types.js').Spec} spec the whole specification
 * @property {import('../stacks.js').Stack} stack
 * @property {KeptFeature[]} kept features in the project now, in order of number
 * @property {Record<string, string>} locks path → digest of every locked test
 * @property {string | null | undefined} browser as `findProjectBrowser` returned it
 * @property {unknown} lessons as `prepare` of pipeline.js made them
 * @property {string[]} credentials
 * @property {string[]} doubtful
 *
 * @typedef {object} StepRecord
 * @property {string} id
 * @property {number} number
 * @property {string} title
 * @property {string} description
 * @property {StatementResult[]} statements
 * @property {'kept' | 'not kept'} state
 * @property {number} attempts 1 or 2
 * @property {string} [why] for "not kept": plain words, at most 1500 characters
 * @property {Array<{ statement?: string, title: string, detail: string }>} [failures] first 5 of the last attempt
 * @property {{ added: string[], changed: string[] }} files
 * @property {Record<string, string>} [locks] for "kept": digests of this step's tests
 * @property {string} [commit]
 * @property {string} [lastFailedDir] where the attempt that failed can be read
 * @property {import('../../types.js').VerifyResult} [verify] of the kept state, the whole project
 * @property {unknown} [review] as `reviewProject` returns it
 * @property {unknown[]} incidents
 * @property {string[]} notes
 * @property {string[]} problems
 * @property {boolean} [pagesNotTried]
 * @property {Array<{ path: string, lines: number, model: string }>} wrote every file a model wrote in the kept state
 *
 * @typedef {{ number: number, maxRepairRounds: number, maxReviewRounds: number, planGate?: boolean,
 *   afterFailedAttempt?: (failed: StepRecord) => Promise<'again' | 'stop'> }} StepOptions
 */

/** @param {KeptFeature[]} kept @returns {number} the highest number + 1 */
export function nextNumber(kept) {
  return kept.reduce((highest, feature) => Math.max(highest, feature.number), 0) + 1;
}

/**
 * Builds one step in working copies and moves it into the project when it is green. Never throws because a step
 * failed: it returns the record.
 * @param {RunContext} _ctx @param {StepBase} _base @param {StepFeature} _feature @param {StepOptions} _options
 * @returns {Promise<StepRecord>}
 */
export async function runStep(_ctx, _base, _feature, _options) {
  throw new ForgeError('Steps are not built yet.', { code: 'E_NOT_IMPLEMENTED' });
}

/**
 * All checks on the project as it is, without changing it.
 * @param {RunContext} _ctx @param {StepBase} _base
 * @returns {Promise<import('../../types.js').VerifyResult>}
 */
export async function checkProject(_ctx, _base) {
  throw new ForgeError('Steps are not built yet.', { code: 'E_NOT_IMPLEMENTED' });
}
