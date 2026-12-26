// @ts-check
/**
 * The check `statements`: does each statement test of the running step look at what the step does? That cannot be read
 * from its text. First the tests run on the finished step as it is, in a copy, and are watched (`check-watch.js`): every
 * assertion and every wait that is written in them has to run. Then it is measured in states of the finished step:
 *
 * - last hollow, for a test that makes more than one request to the routes of the step: all are answered for real, and only
 *   the last one with 200 and an empty object. Otherwise what a test asserts while it prepares would hide that its last
 *   check says nothing;
 * - hollow: every route of the step answers 200 with an empty object and does nothing else (`check-off.js`), and files of
 *   the server that the step changed are as they were before it;
 * - no scripts: the page scripts of the step are empty files, the server is as it was written;
 * - no pages, for a test of a page that passes in both: the step has no links in the navigation and no widgets.
 *
 * A test of requests has to fail in the first two. A test of a page has to fail in one of the last three: a statement may be
 * about the page alone. One that passes all the same sees only what is written in the page, or nothing, and the step is
 * not kept with it. So is one for which no result can be had: what was not measured never counts as passed. How a test
 * fails there does not matter: an error in its own code while it reads an empty answer shows that it reads the answer.
 *
 * A test that does something on a page and then waits is also asked whether these waits held before: when all of them did,
 * they show nothing.
 *
 * Where the step has nothing that can be switched off, the check says nothing, and says so.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { copyDir, removeDir } from '../../core/fsx.js';
import { PAGES_CHECK } from '../browser.js';
import { readProjectFile, writeProjectFile } from '../generate.js';
import { isProjectFile } from '../projects.js';
import { placeOf, runNodeTests } from '../test-run.js';
import { digestOf, rememberNoticed } from '../tests-notice.js';
import { isPageTest, topTests } from './check-gate.js';
import { hollowRoutes, hushPages, isFeatureModule, switchedOffIn, withoutPages } from './check-off.js';
import { openRecord } from './check-reach.js';
import { checkOf } from './check-result.js';
import { filesOfStep } from './check-target.js';
import { checksThatNeverRan, readSeen, waitsAfterLastAct, watchTests } from './check-watch.js';

/** @typedef {import('../generate.js').BuildEnv} BuildEnv */
/** @typedef {import('./attempt.js').StepContext} StepContext */
/** @typedef {import('../../types.js').Failure} Failure */
/** @typedef {import('../../types.js').CheckResult} CheckResult */
/** @typedef {{ file: string, id: string, name: string, at: number, end: number }} StatementTest */
/** @typedef {import('./check-watch.js').Seen} Seen */
/** @typedef {{ seen: Seen[], called: import('../test-run.js').Place[], isWhole: boolean }} Watched `isWhole`: every test had a result in its own file */
/**
 * @typedef {object} Unfit a test with which the step is not kept
 * @property {string} file
 * @property {string} id
 * @property {string} name
 * @property {'passed' | 'unknown' | 'last request' | 'waits'} state `last request`: it passed although that one was answered with
 *   nothing; `waits`: what it waits for after its last action was there before
 * @property {string} why
 */
/** @typedef {'passed' | 'failed' | 'skipped' | 'unknown'} Outcome `failed`: also when it did not end, as it does with the step */
/**
 * @typedef {object} StatementsMeasured
 * @property {Unfit[]} unfit
 * @property {Array<{ file: string, id: string } & import('./check-structure.js').Written>} neverRan checks that are written and did not run; `id`: '' outside of the tests
 * @property {number} count tests that depend on the step
 * @property {number} without tests for which there was nothing to switch off
 * @property {boolean} moduleNoticed a test failed without what the routes of the feature module do
 * @property {string | null} noBrowserStart what the browser printed that did not start any more: then nobody is to blame
 */

export const STATEMENTS_CHECK = 'statements';
const RUN_MS = 240_000;
const NO_START = 'the service does not start when the routes of this step answer nothing';
const NO_RESULT = 'it came to no result there, neither passed nor failed';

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
 * @param {Watched} [watched] is filled when the copy has watchers
 * @returns {Promise<Map<StatementTest, Outcome>>}
 */
async function outcomesIn(env, dir, tests, measured, watched) {
  /** @type {Map<StatementTest, Outcome>} */
  const outcomes = new Map();
  /** @param {Map<StatementTest, string>} files where each test is */
  const run = async (files) => {
    const record = watched ? openRecord() : null;
    let result;
    try {
      result = await runNodeTests(dir, [...new Set(files.values())], {
        signal: env.signal, timeoutMs: RUN_MS, browser: env.browser, ...(record ? { env: { TEST_RECORD: record.folder } } : {}),
      });
      if (record) watched?.seen.push(...readSeen(record.take(result.pids).files.values()));
      watched?.called.push(...result.called);
    } finally {
      await record?.close();
    }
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
  if (watched) watched.isWhole = lost.length === 0;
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
  const routes = await switchedOffIn(dir, env.signal);
  if (routes !== null || changed.length === 0) return routes === null ? null : { count: routes.length + changed.length, putBack: changed.length > 0 };
  // The new module needs what was changed. Then the changed modules stay, and their routes do nothing either.
  for (const file of changed) writeProjectFile(dir, file, readProjectFile(env.projectDir, file) ?? '');
  for (const file of changed.filter(isFeatureModule)) hollowRoutes(dir, file);
  const all = await switchedOffIn(dir, env.signal);
  return all === null ? null : { count: all.length, putBack: true };
}

/**
 * The routes that the feature modules of the step register, the new one and those that it changed. The copy is left as it was.
 * @param {BuildEnv} env @param {string} dir @returns {Promise<string[]>}
 */
async function routesOfStep(env, dir) {
  const modules = filesOfStep(env).own.filter((file) => isFeatureModule(file) && readProjectFile(dir, file) !== null);
  for (const file of modules) hollowRoutes(dir, file);
  const routes = await switchedOffIn(dir, env.signal);
  for (const file of modules) writeProjectFile(dir, file, readProjectFile(env.projectDir, file) ?? '');
  return [...new Set(routes ?? [])];
}

/** @param {Seen[]} seen @param {StatementTest} test @returns {Seen[]} */
const seenIn = (seen, test) => seen.filter((one) => one.test === test.name && one.file === path.posix.basename(test.file));

/**
 * What the tests do on the finished step: whether all of their checks run, whether the answer to the last request matters,
 * and whether the waits after the last action on a page show anything.
 * @param {BuildEnv} env @param {StatementTest[]} tests @param {StatementsMeasured} result is filled
 */
async function watchFinished(env, tests, result) {
  await inCopy(env, async (dir) => {
    const routes = await routesOfStep(env, dir);
    watchTests(dir, { routes });
    /** @type {Watched} */
    const watched = { seen: [], called: [], isWhole: false };
    const outcomes = await outcomesIn(env, dir, tests, result, watched);
    if (result.noBrowserStart !== null) return;
    for (const [test, outcome] of outcomes) {
      if (outcome === 'passed') continue;
      const { file, id, name } = test;
      result.unfit.push({ file, id, name, state: 'unknown', why: `once more as it is, and ${outcome === 'failed' ? 'failed, although it had passed before' : NO_RESULT}` });
    }
    // What stands behind a check that failed did not run for that reason.
    for (const file of watched.isWhole ? new Set(tests.map((test) => test.file)) : []) {
      const own = tests.filter((test) => test.file === file);
      if (!own.every((test) => outcomes.get(test) === 'passed')) continue;
      result.neverRan.push(...checksThatNeverRan(dir, file, watched.called, watched.seen)
        .map((one) => ({ file, id: own.find(({ at, end }) => one.start > at && one.start < end)?.id ?? '', ...one })));
    }

    /** @type {Record<string, number>} */
    const empty = {};
    /** @type {NonNullable<import('./check-watch.js').Plan['before']>} */
    const before = {};
    /** @type {Map<StatementTest, NonNullable<ReturnType<typeof waitsAfterLastAct>>>} */
    const acting = new Map();
    /** @type {Set<StatementTest>} */
    const asking = new Set();
    for (const test of tests.filter((one) => outcomes.get(one) === 'passed')) {
      const seen = seenIn(watched.seen, test);
      const requests = Math.max(0, ...seen.filter((one) => one.seen === 'request').map((one) => one.n ?? 0));
      // With a single request it is the hollow state.
      if (!isPageTest(test.file) && requests > 1) {
        empty[test.name] = requests;
        asking.add(test);
      }
      const last = waitsAfterLastAct(seen);
      if (!isPageTest(test.file) || !last) continue;
      before[test.name] = { act: last.act.n ?? 0, waits: last.waits.map(({ page = 0, name = '', args = [] }) => ({ page, name, args })) };
      acting.set(test, last);
    }
    if (asking.size > 0) {
      watchTests(dir, { routes, empty });
      /** @type {Watched} */
      const again = { seen: [], called: [], isWhole: false };
      for (const [test, outcome] of await outcomesIn(env, dir, [...asking], result, again)) {
        const emptied = seenIn(again.seen, test).find((one) => one.seen === 'empty');
        // It made fewer requests this time: then nothing was measured, and nothing is said.
        if (emptied && outcome === 'passed') result.unfit.push({ file: test.file, id: test.id, name: test.name, state: 'last request', why: emptied.said ?? '' });
        else if (emptied && outcome !== 'failed') result.unfit.push({ file: test.file, id: test.id, name: test.name, state: 'unknown', why: `with an empty answer to its last request (${emptied.said}): ${NO_RESULT}` });
      }
    }
    if (acting.size > 0) {
      watchTests(dir, { routes, before });
      /** @type {Watched} */
      const again = { seen: [], called: [], isWhole: false };
      await outcomesIn(env, dir, [...acting.keys()], result, again);
      for (const [test, { act, waits }] of acting) {
        if (!seenIn(again.seen, test).some((one) => one.seen === 'before' && one.was === true)) continue;
        const named = waits.map(({ said, at }) => {
          const place = placeOf(fs.realpathSync(dir), at ?? '');
          return `${said}${place ? ` in line ${place.line} of ${place.file}` : ''}`;
        });
        result.unfit.push({ file: test.file, id: test.id, name: test.name, state: 'waits', why: `${act.said}: ${[...new Set(named)].slice(0, 5).join('; ')}` });
      }
    }
  });
}

/** @param {BuildEnv} env @returns {Promise<StatementsMeasured>} */
async function measure(env) {
  const { module, scripts } = filesOfStep(env);
  const all = statementTests(env);
  /** @type {StatementsMeasured} */
  const result = { unfit: [], neverRan: [], count: 0, without: 0, moduleNoticed: false, noBrowserStart: null };
  if (all.length === 0) return result;
  await watchFinished(env, all, result);
  // One reason is enough to write a test again.
  const tests = all.filter((test) => !result.unfit.some(({ file, id }) => file === test.file && id === test.id));
  if (tests.length === 0 || result.noBrowserStart !== null) return result;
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
  /** The tests of pages for which one more state may show that they depend on the step. */
  const leftOfPages = () => (result.noBrowserStart !== null ? [] : tests.filter((test) => isPageTest(test.file) && !depends.has(test)));
  if (leftOfPages().length > 0 && scripts.length > 0) {
    await inCopy(env, async (dir) => {
      for (const file of scripts) writeProjectFile(dir, file, '');
      note(await outcomesIn(env, dir, leftOfPages(), result), 'when the scripts of its pages are empty');
    });
  }
  // It speaks for a test that passed elsewhere. A step with nothing but fixed pages is not measured, as before.
  const inNavigation = leftOfPages().filter((test) => (passing.get(test) ?? []).length > 0);
  if (inNavigation.length > 0 && module !== undefined && readProjectFile(env.projectDir, module) !== null) {
    await inCopy(env, async (dir) => {
      withoutPages(dir, module);
      hushPages(dir);
      if (((await switchedOffIn(dir, env.signal)) ?? []).length === 0) return;
      note(await outcomesIn(env, dir, inNavigation, result), 'when the navigation has no link to its pages');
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

/** @param {StatementsMeasured['neverRan'][number]} check @returns {Failure} */
function neverRanFailure({ file, id, line, what, loop }) {
  return {
    check: STATEMENTS_CHECK, files: [file], ownFault: true, title: `${id === '' ? '' : `${id}: `}${file}:${line}: ${what} never ran`,
    detail: `${what} in line ${line} of ${file} is written in the test, but it never ran while the test passed, so it checked nothing. ${loop === null
      ? 'Something left it out, such as a break, a loop without a turn, or a default value that was not needed. Write it directly in the test, so that it always runs.'
      : `The loop in line ${loop} had nothing to go through. Make the test create what it loops over, or check the list itself first: assert.equal(list.length, 1).`}`,
  };
}

/** @param {Unfit} test @returns {Failure} */
function unfitFailure({ file, id, name, state, why }) {
  const failure = (/** @type {string} */ title, /** @type {string} */ detail) => ({ check: STATEMENTS_CHECK, files: [file], ownFault: true, title: `${id}: ${title}`, detail });
  const noSight = `its test in ${file} does not look at what this step does`;
  if (state === 'unknown') {
    return failure(`not measured whether its test in ${file} depends on this step`,
      `"${name}" was run ${why}. A test must come to its end by itself, also when the service answers something else than expected: ask once, compare the answer, and wait for nothing without an end.`);
  }
  if (state === 'last request') {
    return failure(`its test in ${file} does not look at the answer to its last request`,
      `"${name}" still passes when its last request to the routes of this step, ${why}, is answered 200 with {} and all others for real. So its last check does not look at what that request answers. `
        + 'Make the request that the statement is about the last one, and compare its status and its fields with exactly what the statement promises. The status 200 alone proves nothing, and neither does a field that is missing: '
        + 'for "is gone" compare the whole list, such as assert.deepEqual(answer.json, []). A request that only prepares something, or only shows that a route works, belongs before it.');
  }
  if (state === 'waits') {
    return failure(`its test in ${file} waits for what the page shows anyway`,
      `After its last action "${name}" waits only for what was true already before it. ${why}. The page shows this before the action, so waiting for it shows nothing: `
        + 'wait for the text that the action brings, exactly as the statement names it. For something that must go away use page.waitForTextGone(selector, text).');
  }
  return failure(noSight, `"${name}" still passes ${why}. So it does not show that the statement is true. ${isPageTest(file)
    ? 'Do on the page what the statement says, and wait for the text that appears only then: not for one that the page always has.'
    : 'In that state every route of this step answers 200 with {}. Compare the fields of the answer with exactly what the statement promises, and not only the status 200; '
      + 'after a change, ask for the data again and compare them.'} For "does not see" and "is gone", first show that the thing was there.`);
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
  const { unfit, neverRan, count, without, moduleNoticed, noBrowserStart } = measured;
  if (noBrowserStart !== null) {
    memory.delete(digest);
    const failure = { check: PAGES_CHECK, title: `the browser could not be started: ${noBrowserStart}`.slice(0, 400), files: [], detail: 'It had started in the tests before. This is no defect of the code.' };
    return { check: checkOf(STATEMENTS_CHECK, started, [failure]), failures: [failure], notes: [] };
  }
  const { module } = filesOfStep(env);
  if (module !== undefined && moduleNoticed) rememberNoticed(env, all, module);
  const failures = [...neverRan.map(neverRanFailure), ...unfit.map(unfitFailure)];
  const nothing = without > 0 ? `${without} statement test(s) not measured in this way: the step has nothing that could be switched off for them` : '';
  const passed = [count > 0 || without === 0 ? `each of the ${count} statement test(s) looks at what the step does` : '', nothing].filter(Boolean).join('; ');
  return { check: checkOf(STATEMENTS_CHECK, started, failures, passed), failures, notes: nothing ? [`${nothing}.`] : [] };
}
