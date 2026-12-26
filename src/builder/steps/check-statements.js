// @ts-check
/**
 * The check `statements`: does each statement test of the running step look at what the step does? That cannot be read
 * from its text. It is measured in two states of the finished step, in copies of the project:
 *
 * - hollow: every route of the step answers 200 with an empty object and does nothing else (`check-off.js`), and files of
 *   the server that the step changed are as they were before it;
 * - no scripts: the page scripts of the step are empty files, the server is as it was written.
 *
 * A test of requests has to fail in the hollow state. A test of a page has to fail in one of the two: a statement may be
 * about the page alone. One that passes all the same sees only what is written in the page, or nothing, and the step is
 * not kept with it. So is one for which no result can be had: what was not measured never counts as passed.
 *
 * Where the step has nothing that can be switched off, the check says nothing, and says so.
 */
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { copyDir, removeDir } from '../../core/fsx.js';
import { PAGES_CHECK } from '../browser.js';
import { readProjectFile, writeProjectFile } from '../generate.js';
import { isProjectFile } from '../projects.js';
import { runNodeTests } from '../test-run.js';
import { digestOf, rememberNoticed } from '../tests-notice.js';
import { isPageTest, topTests } from './check-gate.js';
import { countHollow, hollowRoutes, hushPages, isFeatureModule } from './check-off.js';
import { checkOf } from './check-result.js';
import { filesOfStep } from './check-target.js';

/** @typedef {import('../generate.js').BuildEnv} BuildEnv */
/** @typedef {import('./attempt.js').StepContext} StepContext */
/** @typedef {import('../../types.js').Failure} Failure */
/** @typedef {import('../../types.js').CheckResult} CheckResult */
/** @typedef {{ file: string, id: string, name: string, at: number, end: number }} StatementTest */
/** @typedef {'passed' | 'failed' | 'skipped' | 'unknown'} Outcome `failed`: also when it did not end, as it does with the step */
/**
 * @typedef {object} StatementsMeasured
 * @property {Array<{ file: string, id: string, name: string, state: 'passed' | 'unknown', why: string }>} unfit tests with which the step is not kept
 * @property {number} count tests that depend on the step
 * @property {number} without tests for which there was nothing to switch off
 * @property {boolean} moduleNoticed a test failed without what the routes of the feature module do
 * @property {string | null} noBrowserStart what the browser printed that did not start any more: then nobody is to blame
 */

export const STATEMENTS_CHECK = 'statements';
const RUN_MS = 240_000;

const oneLine = (/** @type {string} */ name) => name.replace(/\s+/g, ' ').trim();

/** @param {BuildEnv} env @returns {StatementTest[]} the statement tests of the running step */
function statementTests(env) {
  const { requestTest, pageTest } = filesOfStep(env);
  // Without a browser nothing is known about the pages, and the check of the pages says so.
  return [requestTest, env.browser === null ? undefined : pageTest].flatMap((file) => (file === undefined ? [] : topTests(readProjectFile(env.projectDir, file) ?? '')
    .flatMap(({ id, name, at, end }) => (id === null ? [] : [{ file, id, name: oneLine(name), at, end }]))));
}

/**
 * Do something with a copy of the project that is thrown away afterwards.
 * @template T @param {BuildEnv} env @param {(dir: string) => Promise<T>} work @returns {Promise<T>}
 */
async function inCopy(env, work) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'forge-statements-'));
  try {
    await copyDir(env.projectDir, dir, { filter: isProjectFile });
    return await work(dir);
  } finally {
    await removeDir(dir);
  }
}

/**
 * What each of the tests does in a folder. A test that never ends takes those behind it with it: they are run once more,
 * each in a file of its own.
 * @param {BuildEnv} env @param {string} dir @param {StatementTest[]} tests @param {StatementsMeasured} measured
 * @returns {Promise<Map<StatementTest, Outcome>>}
 */
async function outcomesIn(env, dir, tests, measured) {
  /** @type {Map<StatementTest, Outcome>} */
  const outcomes = new Map();
  /** @param {Map<StatementTest, string>} files where each test is */
  const run = async (files) => {
    const result = await runNodeTests(dir, [...new Set(files.values())], { signal: env.signal, timeoutMs: RUN_MS, browser: env.browser });
    measured.noBrowserStart ??= result.noBrowserStart;
    if (result.noBrowserStart !== null || result.spawnFailed) return;
    const stopped = new Set(result.overdue);
    for (const [test, file] of files) {
      const isIt = (/** @type {{ file: string, name: string }} */ one) => one.file === file && oneLine(one.name) === test.name;
      if (result.passed.some(isIt)) outcomes.set(test, 'passed');
      else if (result.failed.some(isIt)) outcomes.set(test, 'failed');
      else if (result.summary.skippedNames.some((name) => oneLine(name) === test.name)) outcomes.set(test, 'skipped');
      // They run one after the other, so the first one without a result is the one that did not end. With the step it does.
      else if (stopped.delete(file)) outcomes.set(test, 'failed');
    }
  };
  await run(new Map(tests.map((test) => [test, test.file])));
  const lost = tests.filter((test) => !outcomes.has(test));
  if (lost.length > 0 && measured.noBrowserStart === null) {
    const alone = new Map(lost.map((test, i) => [test, test.file.replace(/(\.page)?\.test\.js$/, `-alone-${i + 1}$1.test.js`)]));
    for (const [{ file, at }, name] of alone) {
      let text = readProjectFile(env.projectDir, file) ?? '';
      // From the end, so that the places of those before stay right.
      for (const other of topTests(text).reverse()) if (other.at !== at) text = `${text.slice(0, other.at)}0${text.slice(other.end + 1)}`;
      writeProjectFile(dir, name, text);
    }
    await run(alone);
  }
  for (const test of tests) if (!outcomes.has(test)) outcomes.set(test, 'unknown');
  return outcomes;
}

/**
 * Take away what the server of the step does.
 * @param {BuildEnv} env @param {string} dir the copy
 * @returns {Promise<{ count: number, putBack: boolean } | null>} `count`: what was taken away; null when the service does not start so
 */
async function makeHollow(env, dir) {
  const step = /** @type {StepContext} */ (env.step);
  const { own, module } = filesOfStep(env);
  const changed = own.filter((file) => file !== module && /\.m?js$/.test(file) && !/^(?:public|test)\//.test(file) && readProjectFile(step.projectDir, file) !== null);
  if (module !== undefined && readProjectFile(dir, module) !== null) hollowRoutes(dir, module);
  hushPages(dir);
  for (const file of changed) writeProjectFile(dir, file, readProjectFile(step.projectDir, file) ?? '');
  const routes = await countHollow(dir, env.signal);
  if (routes !== null || changed.length === 0) return routes === null ? null : { count: routes + changed.length, putBack: changed.length > 0 };
  // The new module needs what was changed. Then the changed modules stay, and their routes do nothing either.
  for (const file of changed) writeProjectFile(dir, file, readProjectFile(env.projectDir, file) ?? '');
  for (const file of changed.filter(isFeatureModule)) hollowRoutes(dir, file);
  const all = await countHollow(dir, env.signal);
  return all === null ? null : { count: all, putBack: true };
}

const NO_START = 'the service does not start when the routes of this step answer nothing';
const NO_RESULT = 'it came to no result there, neither passed nor failed';

/** @param {BuildEnv} env @returns {Promise<StatementsMeasured>} */
async function measure(env) {
  const { module, scripts } = filesOfStep(env);
  const tests = statementTests(env);
  /** @type {StatementsMeasured} */
  const result = { unfit: [], count: 0, without: 0, moduleNoticed: false, noBrowserStart: null };
  if (tests.length === 0) return result;
  /** The states in which a test passed or came to no result, in words. @type {Map<StatementTest, Array<{ state: 'passed' | 'unknown', where: string, why: string }>>} */
  const passing = new Map(tests.map((test) => [test, []]));
  const depends = new Set();
  /** @param {Map<StatementTest, Outcome>} outcomes @param {string} where */
  const note = (outcomes, where) => {
    for (const [test, outcome] of outcomes) {
      if (outcome === 'failed') depends.add(test);
      else if (outcome === 'passed') passing.get(test)?.push({ state: 'passed', where, why: '' });
      else passing.get(test)?.push({ state: 'unknown', where, why: NO_RESULT });
    }
  };

  const HOLLOW = "when the feature's server does nothing";
  await inCopy(env, async (dir) => {
    const hollow = await makeHollow(env, dir);
    if (hollow === null) {
      for (const test of tests) passing.get(test)?.push({ state: 'unknown', where: HOLLOW, why: NO_START });
    } else if (hollow.count > 0) {
      note(await outcomesIn(env, dir, tests, result), HOLLOW);
      result.moduleNoticed = module !== undefined && !hollow.putBack && depends.size > 0;
    }
  });
  const left = tests.filter((test) => isPageTest(test.file) && !depends.has(test));
  if (left.length > 0 && result.noBrowserStart === null && scripts.length > 0) {
    await inCopy(env, async (dir) => {
      for (const file of scripts) writeProjectFile(dir, file, '');
      note(await outcomesIn(env, dir, left, result), 'when the scripts of its pages are empty');
    });
  }
  for (const [test, states] of passing) {
    const { file, id, name } = test;
    if (depends.has(test)) result.count++;
    else if (states.length === 0) result.without++;
    else {
      const unknown = states.find(({ state }) => state === 'unknown');
      result.unfit.push({ file, id, name, state: unknown ? 'unknown' : 'passed', why: unknown ? `${unknown.where}: ${unknown.why}` : states.map(({ where }) => where).join(', and also ') });
    }
  }
  return result;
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
  const { unfit, count, without, moduleNoticed, noBrowserStart } = measured;
  if (noBrowserStart !== null) {
    memory.delete(digest);
    const failure = { check: PAGES_CHECK, title: `the browser could not be started: ${noBrowserStart}`.slice(0, 400), files: [], detail: 'It had started in the tests before. This is no defect of the code.' };
    return { check: checkOf(STATEMENTS_CHECK, started, [failure]), failures: [failure], notes: [] };
  }
  const { module } = filesOfStep(env);
  if (module !== undefined && moduleNoticed) rememberNoticed(env, all, module);
  const failures = unfit.map(({ file, id, name, state, why }) => (state === 'unknown' ? {
    check: STATEMENTS_CHECK, files: [file], ownFault: true, title: `${id}: not measured whether its test in ${file} depends on this step`,
    detail: `"${name}" was run ${why}. A test must come to its end by itself, also when the service answers something else than expected: ask once, compare the answer, and wait for nothing without an end.`,
  } : {
    check: STATEMENTS_CHECK, files: [file], ownFault: true, title: `${id}: its test in ${file} does not look at what this step does`,
    detail: `"${name}" still passes ${why}. So it does not show that the statement is true. ${isPageTest(file)
      ? 'Do on the page what the statement says, and wait for the text that appears only then: not for one that the page always has.'
      : 'In that state every route of this step answers 200 with {}. Compare the fields of the answer with exactly what the statement promises, and not only the status 200; '
        + 'after a change, ask for the data again and compare them.'} For "does not see" and "is gone", first show that the thing was there.`,
  }));
  const nothing = without > 0 ? `${without} statement test(s) not measured in this way: the step has nothing that could be switched off for them` : '';
  const passed = [count > 0 || without === 0 ? `each of the ${count} statement test(s) looks at what the step does` : '', nothing].filter(Boolean).join('; ');
  return { check: checkOf(STATEMENTS_CHECK, started, failures, passed), failures, notes: nothing ? [`${nothing}.`] : [] };
}
