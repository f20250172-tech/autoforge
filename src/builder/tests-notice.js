// @ts-check
/**
 * The final check `tests-notice`: do the tests notice when the code is broken?
 *
 * Whether a test is worth something cannot be read from its text. It can be measured: each source file that the models
 * wrote is replaced, in a copy of the project, by a module whose functions and classes throw. Then at least one test has
 * to fail. When all of them still pass, nobody has tested that file, whatever its tests look like.
 *
 * A feature module of the web starter exports an object `feature` and often nothing else. What it does is in the routes
 * that `feature.routes` registers, so each of them answers 500 while the service still starts (`steps/check-off.js`).
 * While a step is built, `steps/check-statements.js` has measured that already, for each test.
 *
 * The project itself is never touched. Entry files, files for the browser, foundation and scaffolded files are not
 * measured, and neither is a module that exports no function. What could not be measured (time, a module that cannot be
 * loaded on its own) is a note and no failure, and so is a file whose tests fail only when its exported values are taken
 * away too: they use the module, and it may need its functions only itself, while it is loaded.
 */
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { copyDir, removeDir, resolveInside } from '../core/fsx.js';
import { runCommand } from '../core/proc.js';
import { safeJsonParse, sha256 } from '../core/util.js';
import { isFoundationFile } from './foundation.js';
import { readProjectFile, writeProjectFile } from './generate.js';
import { isProjectFile } from './projects.js';
import { featureWithoutRoutes, isFeatureModule, moveFeatureAside } from './steps/check-off.js';
import { runNodeTests } from './test-run.js';

/**
 * @typedef {import('./generate.js').BuildEnv} BuildEnv
 * @typedef {import('../types.js').Failure} Failure
 * @typedef {import('../types.js').CheckResult} CheckResult
 */

/**
 * What was measured so far. Kept with the build environment, so that the last check of a build does not measure again
 * what has not changed.
 * @typedef {object} NoticeMemory
 * @property {Map<string, Measurement>} results by the digest of file and project
 * @property {Set<string>} untested files whose last measurement failed
 * @property {Set<string>} files that were measured at least once
 * @property {number} spentMs
 * @property {Map<string, import('./steps/check-statements.js').StatementsMeasured>} [statements] what was measured of the
 *   statement tests of a step, by the digest of the project
 */
/**
 * @typedef {{ state: 'noticed' | 'unnoticed' | 'only values' | 'not measured', reason?: string }} Measurement
 *   `only values`: the tests fail without the exported values of the module, but not without its functions
 */
/**
 * What the tests need with the real modules. Tests that need about as long as a limit reach it whatever they check.
 * @typedef {{ longestMs: number, durationMs: number }} Usual `longestMs`: for a single test; `durationMs`: for all of them
 */

export const NOTICE_CHECK = 'tests-notice';
export const NOTICE_LIMITS = Object.freeze({ files: 15, totalMs: 240_000 });
const RUN_TIMEOUT_MS = 90_000;
/** Broken code often waits for something that never comes. A single test may not take longer. */
const TEST_TIMEOUT_MS = 10_000;
/** A limit that is reached says something only when the tests usually need less than this part of it. */
const USUAL_PART = 0.5;
/** Name of the real module next to its replacement. */
const REAL = '.switched-on';

/** @typedef {[name: string, isFunction: boolean, isFeature?: boolean]} Exported `isFeature`: an object with a function `routes` */

/** @returns {NoticeMemory} */
export const newNoticeMemory = () => ({ results: new Map(), untested: new Set(), files: new Set(), spentMs: 0 });

/** The files to measure; while a step is built, only its own (`env.own`). @param {BuildEnv} env @returns {string[]} */
export function measuredFiles(env) {
  return env.plan.files.filter((file) => file.kind !== 'test' && file.kind !== 'doc' && /\.m?js$/.test(file.path)
    && !file.path.startsWith('public/') && !file.path.startsWith('test/') && !env.stack.entryFiles.includes(file.path)
    && !env.stack.scaffolded.includes(file.path) && !isFoundationFile(env, file.path) && (!env.own || env.own.has(file.path))
    && readProjectFile(env.projectDir, file.path) !== null).map((file) => file.path);
}

/**
 * @param {BuildEnv} env @param {string[]} all files of the project
 * @returns {Promise<{ check: CheckResult, failures: Failure[], notes: string[] }>}
 */
export async function checkTestsNotice(env, all) {
  const started = Date.now();
  const memory = env.notice ??= newNoticeMemory();
  const digest = digestOf(env.projectDir, all);
  /** @type {string[]} */
  const notes = [];
  /** @type {string[]} */
  const noticed = [];
  /** @type {{ obstacle: string | null, usual: Usual } | undefined} */
  let first;
  // Those that failed before come first, so that they are not the ones for which no time is left.
  const files = measuredFiles(env).sort((a, b) => Number(memory.untested.has(b)) - Number(memory.untested.has(a)));
  for (const file of files) {
    const key = `${digest}:${file}`;
    let result = memory.results.get(key);
    if (!result) {
      const left = NOTICE_LIMITS.totalMs - memory.spentMs;
      if ((!memory.files.has(file) && memory.files.size >= NOTICE_LIMITS.files) || left < 1_000) {
        notes.push(`${file}: not measured whether its tests notice broken code, because the limit of ${NOTICE_LIMITS.files} files or ${NOTICE_LIMITS.totalMs / 60_000} minutes was reached.`);
        continue;
      }
      const from = Date.now();
      first ??= await runUnchanged(env, all, left);
      result = first.obstacle ? { state: 'not measured', reason: first.obstacle } : await measure(env, file, all, left, first.usual);
      memory.spentMs += Date.now() - from;
      if (result.state !== 'not measured' || result.reason !== '') memory.files.add(file);
      memory.results.set(key, result);
    }
    if (result.state === 'noticed') {
      memory.untested.delete(file);
      noticed.push(file);
    } else if (result.state === 'unnoticed') memory.untested.add(file);
    else if (result.state === 'only values') {
      memory.untested.delete(file);
      notes.push(`${file}: its tests use the values it exports, but none fails when its functions are switched off. That is right when only the module itself uses them.`);
    } else {
      if (result.reason === '') memory.untested.delete(file); // it exports no function any more
      else notes.push(`${file}: not measured whether its tests notice broken code: ${result.reason}.`);
    }
  }
  /** @type {Failure[]} */
  const failures = files.filter((file) => memory.untested.has(file)).map((file) => ({
    check: NOTICE_CHECK, title: `No test fails when ${file} is switched off: its functions are not really tested.`, files: [file],
    detail: `In a copy of the project every exported function and class of ${file} was replaced by one that throws, and all tests still passed.`,
  }));
  const ok = failures.length === 0;
  return {
    failures,
    notes,
    check: {
      name: NOTICE_CHECK, ok, skipped: false, exitCode: ok ? 0 : 1, timedOut: false, durationMs: Date.now() - started,
      output: ok
        ? noticed.length > 0 ? `the tests fail when one of these files is switched off: ${noticed.join(', ')}`
          : notes.length > 0 ? 'nothing certain could be measured; the reasons are in the notes' : 'no file with functions to switch off'
        : failures.map((f) => f.title).join('\n'),
    },
  };
}

/** Tests of the project itself; those of a foundation do not know its files. @param {BuildEnv} env @param {string[]} all */
const ownTests = (env, all) => all.filter((file) => /^test\/[^/]+\.test\.js$/.test(file) && !isFoundationFile(env, file));

/**
 * The tests of a feature module were seen to fail without its routes: it need not be measured again.
 * @param {BuildEnv} env @param {string[]} all files of the project @param {string} file
 */
export function rememberNoticed(env, all, file) {
  const memory = env.notice ??= newNoticeMemory();
  memory.results.set(`${digestOf(env.projectDir, all)}:${file}`, { state: 'noticed' });
}

/** @param {string} projectDir @param {string[]} files */
export function digestOf(projectDir, files) {
  return sha256(files.filter((file) => !file.endsWith('.md')).map((file) => `${file}\0${sha256(readProjectFile(projectDir, file) ?? '')}`).join('\n'));
}

/**
 * Do something with a copy of the project that is thrown away afterwards.
 * @template T @param {BuildEnv} env @param {(dir: string) => Promise<T>} work @returns {Promise<T>}
 */
async function inCopy(env, work) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'forge-notice-'));
  try {
    await copyDir(env.projectDir, dir, { filter: isProjectFile });
    return await work(dir);
  } finally {
    await removeDir(dir);
  }
}

/**
 * Run the tests in a copy with the real modules. Tests that do not even pass there prove nothing about the code.
 * @param {BuildEnv} env @param {string[]} all @param {number} left
 * @returns {Promise<{ obstacle: string | null, usual: Usual }>}
 */
async function runUnchanged(env, all, left) {
  const tests = ownTests(env, all);
  // Without tests nothing tests the files of the project, and that is what comes out.
  if (tests.length === 0) return { obstacle: null, usual: { longestMs: 0, durationMs: 0 } };
  const run = await inCopy(env, (dir) => runNodeTests(dir, tests, { signal: env.signal, timeoutMs: Math.min(RUN_TIMEOUT_MS, left), browser: env.browser }));
  return {
    obstacle: run.ok ? null : `the tests do not pass in a copy of the project (${run.problems.slice(0, 2).join('; ').slice(0, 300)})`,
    usual: { longestMs: run.longestMs, durationMs: run.durationMs },
  };
}

/**
 * Switch one file off and run the tests: first those that name the file, and only when they notice nothing all others.
 * When none fails, the exported values are taken away too, to tell unused modules from those that only use their
 * functions themselves.
 * @param {BuildEnv} env @param {string} file @param {string[]} all @param {number} left ms @param {Usual} usual
 * @returns {Promise<Measurement>} `not measured` with an empty reason when there is nothing to switch off
 */
export async function measure(env, file, all, left, usual) {
  return inCopy(env, async (dir) => {
    const exported = await exportsOf(dir, file, env.signal);
    if (!exported) return { state: 'not measured', reason: 'the module cannot be loaded on its own' };
    if (!exported.some(([, isFunction]) => isFunction)) return { state: 'not measured', reason: '' };
    const real = await setAside(dir, file);
    const end = Date.now() + left;
    const own = ownTests(env, all);
    const near = own.filter((test) => env.plan.files.some((planned) => planned.path === test && planned.dependsOn.includes(file)));
    const foundation = all.filter((test) => /^test\/.+\.test\.js$/.test(test) && isFoundationFile(env, test));
    // A test of another feature may need these routes as well. That says something only about the tests of this one.
    const isFeature = exported.some(([, , hasRoutes]) => hasRoutes);
    const groups = (isFeature ? [near.length > 0 ? near : own] : [near, own.filter((test) => !near.includes(test)), foundation])
      .filter((tests) => tests.length > 0);
    /** @returns {Promise<Measurement>} */
    const runTests = async () => {
      for (const tests of groups) {
        const time = end - Date.now();
        if (time < 1_000) return { state: 'not measured', reason: 'there was no time left' };
        const run = await runNodeTests(dir, tests, { signal: env.signal, timeoutMs: Math.min(RUN_TIMEOUT_MS, time), testTimeoutMs: TEST_TIMEOUT_MS, browser: env.browser });
        if (run.timedOut && time < RUN_TIMEOUT_MS) return { state: 'not measured', reason: 'there was no time left' };
        if (run.spawnFailed) return { state: 'not measured', reason: 'the tests could not be started' };
        if (run.noBrowserStart !== null) return { state: 'not measured', reason: 'the browser could not be started' };
        if (run.ok) continue;
        if (run.summary.failures.some((f) => !f.timedOut)) return { state: 'noticed' }; // the same tests pass with the real module
        const isUsual = run.timedOut ? usual.durationMs > RUN_TIMEOUT_MS * USUAL_PART
          : run.summary.failures.length > 0 && usual.longestMs > TEST_TIMEOUT_MS * USUAL_PART;
        return isUsual ? { state: 'not measured', reason: 'the tests need about as long as the time limit, whatever the file does' } : { state: 'noticed' };
      }
      return { state: 'unnoticed' };
    };
    switchOff(dir, file, real, exported);
    const result = await runTests();
    if (result.state !== 'unnoticed' || exported.every(([, isFunction]) => isFunction)) return result;
    switchOff(dir, file, real, exported.filter(([, isFunction]) => isFunction));
    return (await runTests()).state === 'noticed' ? { state: 'only values' } : result;
  });
}

/** @param {string} dir @param {string} file @param {AbortSignal} signal @returns {Promise<Exported[] | null>} */
async function exportsOf(dir, file, signal) {
  const script = `import(${JSON.stringify(`./${file}`)}).then((m) => { console.log('@@EXPORTS@@' + JSON.stringify(Object.keys(m).map((name) => name === 'feature' && typeof m.feature?.routes === 'function' && typeof m.feature === 'object' ? [name, true, true] : [name, typeof m[name] === 'function']))); process.exit(0); }, () => process.exit(1));`;
  const res = await runCommand({
    // The last argument is what a module finds in `process.argv[1]` when it asks whether it was started directly.
    cmd: process.execPath, args: ['--disable-warning=ExperimentalWarning', '--input-type=module', '-e', script, 'measure.js'], cwd: dir, timeoutMs: 10_000, signal,
  });
  const match = /@@EXPORTS@@(.*)/.exec(res.stdout);
  return res.code === 0 && match ? safeJsonParse(match[1], null) : null;
}

/**
 * Rename the real module; it stays where it is, so that its own imports still work. A feature module goes out of the
 * folder from which the service loads all of them.
 * @param {string} dir @param {string} file
 * @returns {Promise<string>} how the file that takes its place imports the real one
 */
async function setAside(dir, file) {
  if (isFeatureModule(file)) return moveFeatureAside(dir, file);
  const { name, ext } = path.posix.parse(file);
  const real = `.${name}${REAL}${ext}`;
  const target = resolveInside(dir, file);
  await fsp.rename(target, path.join(path.dirname(target), real));
  return `./${real}`;
}

/**
 * Put a module in the place of a file whose functions and classes throw. The other names in `exported` are passed on
 * from the real one.
 * @param {string} dir @param {string} file @param {string} real as `setAside` returned it @param {Exported[]} exported
 */
function switchOff(dir, file, real, exported) {
  const quoted = (/** @type {string} */ exportName) => (/^[A-Za-z_$][\w$]*$/.test(exportName) ? exportName : JSON.stringify(exportName));
  const functions = exported.filter(([, isFunction, isFeature]) => isFunction && !isFeature).map(([exportName]) => exportName);
  const hasFeature = exported.some(([, , isFeature]) => isFeature);
  const values = exported.filter(([, isFunction]) => !isFunction).map(([exportName]) => quoted(exportName));
  writeProjectFile(dir, file, [
    `import ${JSON.stringify(real)};`,
    // Declarations, because they exist from the start: modules that import each other may need them early.
    ...functions.map((exportName, i) => `function off${i}() { throw new Error(${JSON.stringify(`${exportName}: switched off for a check`)}); }`),
    ...(hasFeature && isFeatureModule(file) ? featureWithoutRoutes(real, { needsRoutes: true }) : hasFeature ? [
      `import { feature as switchedOn } from ${JSON.stringify(real)};`,
      "export const feature = { ...switchedOn, routes() { throw new Error('feature.routes: switched off for a check'); } };",
    ] : []),
    `export { ${functions.map((exportName, i) => `off${i} as ${quoted(exportName)}`).join(', ')} };`,
    ...(values.length > 0 ? [`export { ${values.join(', ')} } from ${JSON.stringify(real)};`] : []),
    '',
  ].join('\n'));
}
