// @ts-check
/**
 * Steps: software grows one feature at a time. A step is built in a working copy and moved into the project only
 * when every check is green, so a project's folder only ever holds a state that passed.
 * See docs/design/staged-builds/DECISIONS.md and INTERFACES.md.
 */
import fs from 'node:fs';
import path from 'node:path';
import { ValidationError } from '../../core/errors.js';
import { shortVerify } from '../standing.js';
import { isGreen, verifyProject } from '../verify.js';
import { environment, keyOf, runAttempt } from './attempt.js';
import { LIMITS } from './limits.js';
import { mapText, readMap } from './map.js';
import { forgetBefore, keepBefore, putBack, remember } from './promotion.js';
import { compareTrees, copyPlace, keepFailed, lastFailedDir, memoryPlace, openCopy, promote, removeCopy, replaceDir } from './workcopy.js';

/** @typedef {import('../../types.js').RunContext} RunContext */

export { LIMITS } from './limits.js';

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
 * @typedef {object} PromotionStore how the caller remembers a promotion; each call is one transaction of its database
 * @property {(record: StepRecord) => boolean} isDone whether this run has stored the step as kept already
 * @property {(step: Pick<import('../../types.js').PendingStep, 'name' | 'record' | 'opened' | 'accepted' | 'judged' | 'checked'>) => void} announce
 *   before the first file is moved; may refuse by throwing
 * @property {() => void} withdraw nothing of it is in the project any more
 * @property {(record: StepRecord) => void} settle it is in the project, committed
 *
 * @typedef {{ number: number, maxRepairRounds: number, maxReviewRounds: number, planGate?: boolean, promotion?: PromotionStore,
 *   afterFailedAttempt?: (failed: StepRecord) => Promise<'again' | 'stop'> }} StepOptions
 */

/** @param {KeptFeature[]} kept @returns {number} the highest number + 1 */
export function nextNumber(kept) {
  return kept.reduce((highest, feature) => Math.max(highest, feature.number), 0) + 1;
}

/**
 * Builds one step in working copies and moves it into the project when it is green. Never throws because a step
 * failed: it returns the record. It throws what fails a run today: control signals and a broken installation.
 * @param {RunContext} ctx @param {StepBase} base @param {StepFeature} feature @param {StepOptions} options
 * @returns {Promise<StepRecord>}
 */
export async function runStep(ctx, base, feature, options) {
  const count = feature.statements.length;
  if (count < 1 || count > LIMITS.statements) {
    throw new ValidationError(`A step has 1 to ${LIMITS.statements} statements; "${feature.title}" has ${count}.`);
  }
  const { paths } = ctx.services;
  const { project } = base;
  const { number } = options;
  const lastFailed = lastFailedDir(paths, project.slug);
  /** @type {StepRecord | undefined} */
  let record;
  for (let attempt = 1; ; attempt++) {
    const key = keyOf(number, attempt);
    const place = copyPlace(paths, ctx.runId, key.slice(0, -1));
    ctx.log('info', `${feature.id} ${feature.title}: attempt ${attempt} of at most ${LIMITS.attempts}`);
    const result = await runAttempt(ctx, base, feature, { ...options, attempt, failed: record?.why });
    const moved = result.ok ? await ctx.step(`${key}promote`, () => moveIntoProject(ctx, base, keptRecord(base, feature, number, attempt, result), result, place, options.promotion)) : null;
    if (moved && !moved.problem) {
      await ctx.step(`${key}close`, () => removeCopy(place));
      ctx.log('info', `${feature.id} ${feature.title} is kept: every check is green`);
      return { ...keptRecord(base, feature, number, attempt, result), ...(moved.commit ? { commit: moved.commit } : {}) };
    }
    // Durable, because a number that was not kept is given to the next feature: when the run is resumed later, a copy in
    // this place is the work of that one.
    await ctx.step(`${key}close`, async () => {
      await keepFailed(place.dir, lastFailed);
      await removeCopy(place);
    });
    const why = moved?.problem || result.why;
    record = recordOf(feature, number, attempt, result, {
      state: 'not kept', why, failures: moved?.problem ? [{ title: moved.problem, detail: '' }] : result.failures, lastFailedDir: lastFailed, files: { added: [], changed: [] },
    });
    ctx.log('warn', `${feature.id} ${feature.title}: attempt ${attempt} is not kept. ${whyInLog(why, record.failures ?? [])}`);
    // Somebody is working in the project: what they do next is not known, so nothing is tried again by itself.
    if (moved || !result.mayTryAgain || attempt >= LIMITS.attempts) break;
    if ((await options.afterFailedAttempt?.(record) ?? 'again') === 'stop') break;
  }
  return record;
}

/** The reason on one line for the log, with the names of what failed. @param {string} why @param {{ title: string }[]} failures */
function whyInLog(why, failures) {
  const [first] = why.split('\n');
  const names = failures.map(({ title }) => title).filter((title) => !first.includes(title));
  return first.endsWith(':') && names.length > 0 ? `${first} ${names.join('; ')}`.slice(0, 1000) : first;
}

/**
 * @param {StepFeature} feature @param {number} number @param {number} attempts @param {import('./attempt.js').Attempt} result
 * @param {Pick<StepRecord, 'state' | 'files'> & Partial<StepRecord>} end
 * @returns {StepRecord}
 */
function recordOf({ id, title, description }, number, attempts, result, end) {
  const { statements, incidents, notes, problems, wrote, verify, review } = result;
  return {
    id, number, title, description, statements, attempts, incidents, notes, problems, wrote,
    ...(verify ? { verify } : {}), ...(review ? { review } : {}), ...(verify && !verify.ok && isGreen(verify) ? { pagesNotTried: true } : {}), ...end,
  };
}

/**
 * The record of an accepted attempt. It follows from the attempt alone, so it is known before anything is moved.
 * @param {StepBase} base @param {StepFeature} feature @param {number} number @param {number} attempts @param {import('./attempt.js').Attempt} result
 * @returns {StepRecord}
 */
function keptRecord(base, feature, number, attempts, result) {
  const { opened, accepted } = result;
  const { added, changed } = compareTrees(opened, accepted);
  const isOwn = (/** @type {string} */ file) => !Object.hasOwn(base.locks, file);
  const back = changed.filter((file) => !isOwn(file));
  const notes = back.length === 0 ? result.notes
    : [...result.notes, `${back.join(', ')} had been changed by hand. Tests of finished steps are locked, so the locked version was put back.`];
  return recordOf(feature, number, attempts, { ...result, notes }, {
    state: 'kept', files: { added: added.filter(isOwn), changed: changed.filter(isOwn) },
    locks: Object.fromEntries(added.filter((file) => file.startsWith('test/') && isOwn(file)).map((file) => [file, accepted[file]])),
  });
}

/**
 * The step `…:promote`. It can run twice, and it can be interrupted anywhere: see `promotion.js`. A cancel does not
 * reach into it, because what has begun here is over in a moment and must not stay half done.
 * @param {RunContext} ctx @param {StepBase} base @param {StepRecord} record
 * @param {import('./attempt.js').Attempt} result @param {{ dir: string, record: string }} place @param {PromotionStore} [store]
 * @returns {Promise<{ problem: string, commit: string | null }>}
 */
async function moveIntoProject(ctx, base, record, { opened, accepted, judged }, place, store) {
  const { paths } = ctx.services;
  const { project } = base;
  if (store?.isDone(record)) return { problem: '', commit: null }; // interrupted after that, and nothing is left to do
  await keepBefore(paths, project, { opened, accepted });
  const { verify, ...stored } = record; // all of it is large, and whoever settles the step later needs only the result
  store?.announce({ name: path.basename(place.dir), record: stored, opened, accepted, judged, ...(verify ? { checked: shortVerify(verify) } : {}) });
  const undo = async () => {
    await putBack(paths, project, { opened, accepted });
    store?.withdraw();
    await forgetBefore(paths, project.slug);
  };
  /** @type {import('./workcopy.js').Promotion} */
  let moved;
  try {
    moved = await promote({ projectDir: project.dir, copyDir: place.dir, opened, accepted, message: `${record.id} ${record.title}` });
    if (!moved.problem) await remember(paths, project, { record: place.record, locks: record.locks ?? {}, judged });
  } catch (err) {
    await undo(); // a file could not be written: the run fails with that, and a retry moves the step in again
    throw err;
  }
  if (moved.problem) {
    await undo();
    return { problem: moved.problem, commit: null };
  }
  store?.settle({ ...record, ...(moved.commit ? { commit: moved.commit } : {}) });
  await forgetBefore(paths, project.slug);
  return { problem: '', commit: moved.commit };
}

/**
 * The checks and the map look at the project as it is; they stand in the place of its last feature.
 * @param {StepBase} base
 */
function lastOf(base) {
  const last = base.kept.at(-1);
  const feature = { id: last?.id ?? 'F0', title: last?.title ?? '', description: last?.description ?? '', statements: last?.statements.map(({ text }) => text) ?? [] };
  return { feature, number: last?.number ?? 0 };
}

/**
 * What the project has (modules, tables, routes with the fields of their answers, pages), as the text a model is
 * shown, so that a person's wish is understood against what really exists. Read in a copy; the project is untouched.
 * @param {RunContext} ctx @param {StepBase} base @returns {Promise<string>} at most `LIMITS.mapChars` characters
 */
export async function describeProject(ctx, base) {
  const { paths } = ctx.services;
  const place = copyPlace(paths, ctx.runId, 'describe');
  const memory = memoryPlace(paths, base.project.slug);
  try {
    await openCopy(base.project.dir, place.dir);
    const env = await environment(ctx, base, { ...place, ...lastOf(base) });
    const found = await readMap(env, { kept: base.kept, recordDir: fs.existsSync(memory.record) ? memory.record : null });
    return mapText(found, LIMITS.mapChars);
  } finally {
    await removeCopy(place);
  }
}

/**
 * All checks on the project as it is, without changing it: they run in a copy, in which the locked tests are put back.
 * No model is asked. This is no durable step by itself: the caller wraps it in one of its own (`check:<n>`).
 * @param {RunContext} ctx @param {StepBase} base
 * @returns {Promise<import('../../types.js').VerifyResult>}
 */
export async function checkProject(ctx, base) {
  const { paths } = ctx.services;
  const place = copyPlace(paths, ctx.runId, 'check');
  const { feature, number } = lastOf(base);
  try {
    await openCopy(base.project.dir, place.dir);
    const env = await environment(ctx, base, { ...place, feature, number });
    const verify = await verifyProject(env);
    // Now it is known again what every route answers: the next step is planned with it.
    if (isGreen(verify)) await replaceDir(place.record, memoryPlace(paths, base.project.slug).record);
    return verify;
  } finally {
    await removeCopy(place);
  }
}
