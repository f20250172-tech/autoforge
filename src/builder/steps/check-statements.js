// @ts-check
/**
 * The check `statements`: does each statement test of the running step check anything? That cannot be read from its
 * text. It is measured, in copies of the project:
 *
 * 1. with the routes of the step's feature module switched off (each answers 500, everything else works), and
 * 2. on the state before the step.
 *
 * A test that fails in one of them depends on the step. One that passes in both does not. There is one honest case of
 * that: a statement that was true before and still is ("the products are listed"). So it is run a third time,
 *
 * 3. against a service that answers everything with 500.
 *
 * An honest test fails there, and the person is told that the statement "was already true before this step". A test that
 * passes even there passes whatever the software does: it checks nothing, and the step is not kept with it.
 *
 * Only what passed in every state is a failure. What could not be measured is a note, and so is a page test that fails only
 * where its page does not exist: it may be about the page alone, or it may wait for a text that is always there.
 */
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { copyDir, removeDir } from '../../core/fsx.js';
import { readProjectFile, writeProjectFile } from '../generate.js';
import { isProjectFile } from '../projects.js';
import { runNodeTests } from '../test-run.js';
import { digestOf, rememberNoticed } from '../tests-notice.js';
import { isPageTest, topTests } from './check-gate.js';
import { serviceStarts, switchOffRoutes, switchOffService } from './check-off.js';
import { checkOf } from './check-result.js';
import { filesOfStep } from './check-target.js';

/** @typedef {import('../generate.js').BuildEnv} BuildEnv */
/** @typedef {import('./attempt.js').StepContext} StepContext */
/** @typedef {import('../../types.js').Failure} Failure */
/** @typedef {import('../../types.js').CheckResult} CheckResult */
/** @typedef {{ file: string, id: string, name: string }} StatementTest */
/**
 * @typedef {object} StatementsMeasured
 * @property {StatementTest[]} empty tests that passed in every state
 * @property {number} count tests that were measured
 * @property {StatementTest[]} pageOnly page tests that passed without the routes of the module and failed before the step
 * @property {boolean} moduleNoticed a test failed without the routes of the feature module
 * @property {string[]} notes
 */

export const STATEMENTS_CHECK = 'statements';
const RUN_MS = 120_000;
/** Without the server a test may wait for something that never comes. That is no pass, so it may be short. */
const TEST_MS = 10_000;

/** @param {BuildEnv} env @returns {StatementTest[]} the statement tests of the running step */
function statementTests(env) {
  const { requestTest, pageTest } = filesOfStep(env);
  return [requestTest, pageTest].flatMap((file) => (file === undefined ? [] : topTests(readProjectFile(env.projectDir, file) ?? '')
    .flatMap(({ id, name }) => (id === null ? [] : [{ file, id, name: name.replace(/\s+/g, ' ').trim() }]))));
}

/**
 * Do something with a copy of a folder that is thrown away afterwards.
 * @template T @param {string} from @param {(dir: string) => Promise<T>} work @returns {Promise<T>}
 */
async function inCopy(from, work) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'forge-statements-'));
  try {
    await copyDir(from, dir, { filter: isProjectFile });
    return await work(dir);
  } finally {
    await removeDir(dir);
  }
}

/**
 * Which of the tests pass in a folder.
 * @param {BuildEnv} env @param {string} dir @param {StatementTest[]} tests
 * @returns {Promise<{ passing: StatementTest[], failed: boolean } | null>} null when the run says nothing; `failed`: a
 *   test failed, and was not only skipped
 */
async function passingIn(env, dir, tests) {
  const files = [...new Set(tests.map(({ file }) => file))];
  const run = await runNodeTests(dir, files, { signal: env.signal, timeoutMs: RUN_MS, testTimeoutMs: TEST_MS, browser: env.browser });
  if (run.spawnFailed || run.timedOut || run.noBrowserStart !== null) return null;
  return {
    passing: tests.filter(({ file, id }) => run.passed.some((one) => one.file === file && one.name.replace(/\s+/g, ' ').trim().startsWith(`${id} `))),
    failed: run.summary.failures.length > 0,
  };
}

/** @param {BuildEnv} env @returns {Promise<StatementsMeasured>} */
async function measure(env) {
  const step = /** @type {StepContext} */ (env.step);
  const { module } = filesOfStep(env);
  const all = statementTests(env);
  /** @type {StatementsMeasured} */
  const result = { empty: [], pageOnly: [], count: all.length, moduleNoticed: false, notes: [] };
  /** @returns {StatementsMeasured} */
  const unknown = (/** @type {string} */ why) => ({ ...result, notes: [`Not measured whether every statement test depends on this step: ${why}.`] });
  if (all.length === 0) return result;

  const NO_END = 'the tests did not come to an end';
  let open = all;
  // A step without a feature module has nothing on the server: every test passes there as it does with the step.
  if (module !== undefined && readProjectFile(env.projectDir, module) !== null) {
    const without = await inCopy(env.projectDir, async (dir) => {
      switchOffRoutes(dir, module);
      return await serviceStarts(dir, env.signal) ? await passingIn(env, dir, all) : 'no start';
    });
    if (without === 'no start') return unknown(`the service does not start when the routes of ${module} are switched off`);
    if (without === null) return unknown(NO_END);
    open = without.passing;
    result.moduleNoticed = without.failed;
  }
  /** @type {Array<(dir: string) => void>} */
  const states = [
    (dir) => { for (const file of new Set(all.map((test) => test.file))) writeProjectFile(dir, file, readProjectFile(env.projectDir, file) ?? ''); },
    switchOffService,
  ];
  for (const [i, prepare] of states.entries()) {
    if (open.length === 0) break;
    const rest = open;
    const run = await inCopy(i === 0 ? step.projectDir : env.projectDir, async (dir) => {
      prepare(dir);
      return passingIn(env, dir, rest);
    });
    if (run === null) return unknown(NO_END);
    if (i === 0 && module !== undefined) result.pageOnly = rest.filter((test) => isPageTest(test.file) && !run.passing.includes(test));
    open = run.passing;
  }
  return { ...result, empty: open };
}

/**
 * @param {BuildEnv} env with `step` and `own` @param {string[]} all files of the project
 * @returns {Promise<{ check: CheckResult, failures: Failure[], notes: string[] }>}
 */
export async function checkStatements(env, all) {
  const started = Date.now();
  const digest = digestOf(env.projectDir, all);
  const memory = env.notice ? env.notice.statements ??= new Map() : new Map();
  /** @type {StatementsMeasured | undefined} */
  let measured = memory.get(digest);
  if (!measured) memory.set(digest, measured = await measure(env));
  const { empty, pageOnly, count, moduleNoticed } = measured;
  const notes = [...measured.notes, ...pageOnly.map(({ file, id, name }) => (
    `${id}: "${name}" in ${file} also passes when every route of this step answers with an error. That is right only for a statement about the page alone.`))];
  const { module } = filesOfStep(env);
  if (module !== undefined && moduleNoticed) rememberNoticed(env, all, module);
  const failures = empty.map(({ file, id, name }) => ({
    check: STATEMENTS_CHECK, files: [file], ownFault: true, title: `${id}: its test in ${file} checks nothing`,
    detail: `"${name}" passes without this step, without the routes of this step, and even when the service answers every request with an error (status 500). `
      + 'So it passes whatever the software does, and does not show that the statement is true. Do in the test what the statement says, and compare the status and '
      + 'the fields of the answer, or the text on the page, with exactly what the statement promises. An assertion under a condition, or one such as assert.ok(answer), is not enough.',
  }));
  return { check: checkOf(STATEMENTS_CHECK, started, failures, measured.notes[0] ?? `each of the ${count} statement test(s) looks at what the software does`), failures, notes };
}
