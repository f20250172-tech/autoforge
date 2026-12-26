// @ts-check
/**
 * The end of an attempt: whether the working copy, exactly as it lies there, can become the project.
 */
import fs from 'node:fs';
import path from 'node:path';
import { sha256 } from '../../core/util.js';
import { PAGES_NOT_TRIED } from '../browser.js';
import { restoreFoundation } from '../foundation.js';
import { readProjectFile } from '../generate.js';
import { listProjectFiles } from '../projects.js';
import { describeTestRun } from '../scratch.js';
import { runNodeTests } from '../test-run.js';
import { isGreen, lacksBrowserStart, verifyProject } from '../verify.js';
import { isStatementTest } from './check-gate.js';
import { digestOf, readBytes, restoreLocks } from './locks.js';
import { compareTrees, digestTree } from './workcopy.js';

/**
 * @typedef {import('../../types.js').VerifyResult} VerifyResult
 * @typedef {import('../generate.js').BuildEnv} BuildEnv
 * @typedef {import('./attempt.js').StepContext} StepContext
 * @typedef {import('./attempt.js').StepFailure} StepFailure
 * @typedef {import('./workcopy.js').Digests} Digests
 */

/** For all tests of the project, with a page test for every feature; the same as in every check of a step. */
const TESTS_MS = 480_000;

/** @param {BuildEnv} env @returns {string} */
export const digestOfTests = (env) => sha256([...env.own ?? []].filter(isStatementTest).sort().map((file) => readProjectFile(env.projectDir, file) ?? '').join('\0'));

/** @param {VerifyResult} verify @returns {StepFailure[]} */
export function failuresOf(verify) {
  const failures = verify.failures.map(({ check, title, detail }) => {
    const statement = /^(F\d+\.\d+)\b/.exec(title)?.[1];
    return { ...(statement ? { statement } : {}), title: statement || check === 'tests' ? title : `[${check}] ${title}`, detail: detail.slice(0, 1500) };
  });
  const silent = verify.checks.filter((check) => (!check.ok || check.skipped) && !verify.failures.some((failure) => failure.check === check.name) && check.reason !== PAGES_NOT_TRIED);
  return failures.length > 0 ? failures : silent.map((check) => ({ title: `[${check.name}] ${check.skipped ? 'could not be checked' : 'failed'}`, detail: check.reason ?? check.output.slice(0, 600) }));
}

/** Said first when the browser that the builder had found did not start: what else failed may come from it. */
export const NO_BROWSER_START = 'The browser could not be started in the tests, so nobody knows whether the pages of this step work. That is no defect of the step';

/** How often all checks run again because running them had changed the files of the step. */
const MORE_ROUNDS = 2;

/**
 * The last word about the copy: only the step's own files differ from the project, the tests pass once more, and what is
 * accepted is exactly what the checks saw. Software that rewrites its own files while it runs would otherwise be moved
 * into the project in a state that nobody has checked.
 * @param {BuildEnv & { step: StepContext }} env @param {Digests} opened
 * @param {boolean} asWritten every file of the step is still what a model wrote, so the checks before this saw that
 * @returns {Promise<{ intro: string, failures: StepFailure[], notes: string[], accepted: Digests, tests: string, verify: VerifyResult | null,
 *   noBrowserStart: boolean }>} `noBrowserStart`: the reason is this computer, and another attempt would end like this one
 */
export async function accept(env, opened, asWritten) {
  /** @type {string[]} */
  const notes = [];
  /** @type {VerifyResult | null} */
  let verify = null;
  const result = (/** @type {string} */ intro, /** @type {StepFailure[]} */ failures, /** @type {Digests} */ accepted = {}) =>
    ({ intro, failures, notes, accepted, tests: digestOfTests(env), verify, noBrowserStart: intro === NO_BROWSER_START });
  // What the software or a test wrote into the folder while it ran is not part of the step.
  const tidied = await tidy(env, opened);
  if (tidied.length > 0) {
    notes.push(`Running the software or its tests had changed files that do not belong to this step (${tidied.slice(0, 5).join(', ')}). They were put back, and everything was checked again.`);
  }
  let everything = tidied.length > 0 || !asWritten;
  for (let round = 0; ; round++) {
    const seen = await digestTree(env.projectDir);
    if (everything) {
      verify = await verifyProject(env);
      const intro = tidied.length > 0 ? 'Without files that its tests had left behind, these checks failed' : 'The software had changed its own files while it ran, and in that state these checks failed';
      if (!isGreen(verify)) return result(lacksBrowserStart(verify) ? NO_BROWSER_START : intro, failuresOf(verify));
    }
    const again = await runTestsAgain(env);
    if (again.failures.length > 0) return result(again.noBrowserStart ? NO_BROWSER_START : 'The tests passed once and failed the second time, so they do not always pass', again.failures);
    const left = await tidy(env, opened);
    if (tidied.length > 0 && left.length > 0) return result(CHANGES_FILES, left.slice(0, 5).map((file) => ({ title: file, detail: WRITE_ELSEWHERE })));
    const accepted = await digestTree(env.projectDir);
    const { added, changed, removed } = compareTrees(seen, accepted);
    const moved = [...added, ...changed, ...removed];
    if (moved.length === 0) {
      if (everything && !asWritten) notes.push('The software had changed files of this step while it ran. All checks were repeated on the files as they are now.');
      return result('', [], accepted);
    }
    if (round >= MORE_ROUNDS) return result(CHANGES_FILES, moved.slice(0, 5).map((file) => ({ title: file, detail: WRITE_ELSEWHERE })));
    [everything, asWritten] = [true, false];
  }
}

const CHANGES_FILES = 'Running the software or its tests changes files of the project every time';
const WRITE_ELSEWHERE = 'Nothing may write into the folder of the project. The software keeps its data in DATA_DIR, and a test that needs a file creates it in a temporary directory.';

/** What fails when all tests run once more. @param {BuildEnv} env @returns {Promise<{ failures: StepFailure[], noBrowserStart: boolean }>} */
async function runTestsAgain(env) {
  const tests = (await listProjectFiles(env.projectDir)).filter((file) => /^test\/[^/]+\.test\.js$/.test(file) || (Object.hasOwn(env.foundation ?? {}, file) && /^test\/.+\.test\.js$/.test(file)));
  const run = await runNodeTests(env.projectDir, tests, { signal: env.signal, timeoutMs: TESTS_MS, browser: env.browser });
  const noBrowserStart = run.noBrowserStart !== null;
  if (run.ok) return { failures: [], noBrowserStart };
  const failures = run.summary.failures.map(({ name, file, error }) => {
    const statement = /^(F\d+\.\d+)\b/.exec(name)?.[1];
    return { ...(statement ? { statement } : {}), title: name, detail: `${file}\n${error}`.slice(0, 1500) };
  });
  if (noBrowserStart) failures.unshift({ title: `the browser could not be started: ${run.noBrowserStart}`.slice(0, 400), detail: '' });
  return { failures: failures.length > 0 ? failures : [{ title: run.problems.join('; '), detail: describeTestRun(run).slice(0, 1500) }], noBrowserStart };
}

/**
 * Put back every file that is not of this step, and remove files that nobody planned.
 * @param {BuildEnv & { step: StepContext }} env @param {Digests} opened
 * @returns {Promise<string[]>} what was put back or removed
 */
async function tidy(env, opened) {
  restoreFoundation(env);
  restoreLocks(env);
  const { added, changed, removed } = compareTrees(opened, await digestTree(env.projectDir));
  /** @type {string[]} */
  const tidied = [];
  const isOther = (/** @type {string} */ file) => !env.own?.has(file) && !Object.hasOwn(env.step.locks, file);
  for (const file of added.filter(isOther)) {
    fs.rmSync(path.join(env.projectDir, file), { force: true });
    tidied.push(file);
  }
  for (const file of [...changed, ...removed].filter(isOther)) {
    const text = readBytes(path.join(env.step.projectDir, file));
    // Otherwise a person has changed it meanwhile, and the promotion says so.
    if (!text || digestOf(text) !== opened[file]) continue;
    fs.mkdirSync(path.dirname(path.join(env.projectDir, file)), { recursive: true });
    fs.writeFileSync(path.join(env.projectDir, file), text);
    tidied.push(file);
  }
  return tidied;
}
