// @ts-check
/**
 * What is checked in a step beyond the checks of every build: each statement has its test, the SQL of the step is right,
 * and every route was shown to work. No model is asked.
 */
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { copyDir, removeDir } from '../../core/fsx.js';
import { readProjectFile, writeProjectFile } from '../generate.js';
import { isProjectFile, listProjectFiles } from '../projects.js';
import { runNodeTests } from '../test-run.js';
import { isPageTest, isStatementTest, statementIds, statementTestProblems, topTests } from './check-gate.js';
import { checkReach } from './check-reach.js';
import { checkOf } from './check-result.js';
import { checkSql } from './check-sql.js';
import { filesOfStep } from './check-target.js';
import { isModule, underTestProblems } from './check-under-test.js';

export { STATEMENT_IMPORTS, isStatementTest, statementGate, statementIds, statementTestProblems } from './check-gate.js';
export { REACH_CHECK, emptyRecord, keepRecordsOf, openRecord, readAnswers, storeRecord } from './check-reach.js';
export { SQL_CHECK } from './check-sql.js';
export { failingCount, repairTarget } from './check-target.js';

/** @typedef {import('../generate.js').BuildEnv} BuildEnv */
/** @typedef {import('./attempt.js').StepContext} StepContext */
/** @typedef {import('../../types.js').Failure} Failure */
/** @typedef {import('../../types.js').CheckResult} CheckResult */

export const ACCEPTANCE_CHECK = 'acceptance';

/**
 * Every statement of every finished feature and of the running step has its test: one that sends requests, and one that
 * uses the page as well when the feature has a page test. And no module of the step asks whether it is being tested:
 * then its tests would show nothing.
 * @param {BuildEnv} env
 * @returns {Promise<{ check: CheckResult, failures: Failure[] }>}
 */
async function checkAcceptance(env) {
  const started = Date.now();
  const step = /** @type {StepContext} */ (env.step);
  const existing = (await listProjectFiles(env.projectDir)).filter(isStatementTest);
  const idsIn = new Map(existing.map((file) => [file, topTests(readProjectFile(env.projectDir, file) ?? '').map((test) => test.id)]));
  const planned = env.plan.files.map((file) => file.path);
  /** @type {Failure[]} */
  const failures = [];
  /** @param {string} title @param {Array<{ id: string, text: string }>} statements @param {string[]} tests files that must have them @param {boolean} isOwn */
  const compare = (title, statements, tests, isOwn) => {
    const wanted = tests.length > 0 ? tests : [undefined];
    for (const file of wanted) {
      const ids = file === undefined ? [...idsIn.values()].flat() : idsIn.get(file) ?? [];
      const missing = statements.filter(({ id }) => !ids.includes(id));
      if (missing.length === 0) continue;
      failures.push({
        check: ACCEPTANCE_CHECK, files: file === undefined ? [] : [file], ...(isOwn && file !== undefined ? { ownFault: true } : {}),
        title: `${file ?? title}: no test for ${missing.map(({ id }) => id).join(', ')}`,
        detail: `Each statement needs one top-level test whose name begins with its id, in ${file ?? 'a test file of the feature'}:\n${missing.map(({ id, text }) => `${id} ${text}`).join('\n')}`,
      });
    }
  };
  for (const feature of step.kept) {
    compare(`feature ${feature.id}`, feature.statements, feature.files.added.filter(isStatementTest), false);
  }
  let count = step.kept.reduce((sum, feature) => sum + feature.statements.length, 0);

  // Without files of its own nothing is being built: all checks run on the project as it is.
  if (env.own) {
    const { requestTest, pageTest } = filesOfStep(env);
    const tests = [requestTest, pageTest].filter((file) => file !== undefined);
    const ids = statementIds(step.feature);
    count += ids.length;
    compare(`feature ${step.feature.id}`, ids.map((id, i) => ({ id, text: step.feature.statements[i] })), tests, true);
    for (const file of tests) {
      const content = readProjectFile(env.projectDir, file);
      if (content === null) continue; // the check "files" says so, or the comparison above
      // A version that was refused stays on disk when no better one came.
      const problems = statementTestProblems(content, { path: file, feature: step.feature, ids: [] });
      if (problems.length === 0) continue;
      failures.push({
        check: ACCEPTANCE_CHECK, files: [file], ownFault: true, title: `${file} cannot stand for the statements: ${/^(?:imports|opens) /.test(problems[0]) ? 'it ' : ''}${problems[0]}`.slice(0, 400),
        detail: `${problems.map((problem) => `- ${problem}`).join('\n')}${planned.includes(file) ? '' : `\n${file} is not in the plan.`}`,
      });
    }
  }
  for (const file of [...env.own ?? []].filter(isModule).sort()) {
    const problems = underTestProblems(readProjectFile(env.projectDir, file) ?? '');
    if (problems.length > 0) failures.push({ check: ACCEPTANCE_CHECK, files: [file], ownFault: true, title: `${file}: ${problems[0]}`.slice(0, 400), detail: problems.map((problem) => `- ${problem}`).join('\n') });
  }
  return { check: checkOf(ACCEPTANCE_CHECK, started, failures, `each of the ${count} statement(s) has its test`), failures };
}

/**
 * The checks of a step: acceptance, sql and reach.
 * @param {BuildEnv} env with `step`
 * @param {{ testsPassed?: boolean, answers?: import('./check-reach.js').Answer[] }} [run] whether every test of the run
 *   that filled the record passed, and what it held then
 * @returns {Promise<{ checks: CheckResult[], failures: Failure[], notes: string[] }>}
 */
export async function stepChecks(env, { testsPassed = true, answers } = {}) {
  const reach = await checkReach(env, { testsPassed, answers });
  const results = [await checkAcceptance(env), await checkSql(env), reach];
  return { checks: results.map((result) => result.check), failures: results.flatMap((result) => result.failures), notes: reach.notes };
}

const BEFORE_MS = 180_000;

/**
 * Runs the statement tests of the step on the state before the step. A test that passes there does not show that the
 * step has done anything.
 * @param {BuildEnv} env with `step` and `own`
 * @returns {Promise<{ passing: string[], all: boolean, notTried: string[] }>} `passing`: ids of the statements whose
 *   tests all pass; `all`: whether these are all statements; `notTried`: those with a test that needs a browser where
 *   there is none, so nobody knows
 */
export async function testsThatPassBefore(env) {
  const step = /** @type {StepContext} */ (env.step);
  const { requestTest, pageTest } = filesOfStep(env);
  const tests = [requestTest, pageTest].flatMap((file) => {
    const content = file === undefined ? null : readProjectFile(env.projectDir, file);
    return file === undefined || content === null ? [] : [{ file, content }];
  });
  const ids = statementIds(step.feature);
  if (tests.length === 0) return { passing: [], all: false, notTried: [] };
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'forge-before-'));
  try {
    await copyDir(step.projectDir, dir, { filter: isProjectFile });
    for (const { file, content } of tests) writeProjectFile(dir, file, content);
    const { summary } = await runNodeTests(dir, tests.map(({ file }) => file), { signal: env.signal, timeoutMs: BEFORE_MS, browser: env.browser });
    const plain = (/** @type {string} */ name) => name.replace(/\s+/g, ' ').trim();
    const begins = (/** @type {string} */ id) => (/** @type {string} */ name) => plain(name).startsWith(`${id} `);
    const wanted = (/** @type {string} */ id) => tests.flatMap(({ content }) => topTests(content)).filter((test) => test.id === id).length;
    const passing = ids.filter((id) => wanted(id) > 0 && summary.passed.filter(begins(id)).length === wanted(id));
    const notTried = env.browser === null && tests.some(({ file }) => isPageTest(file))
      ? ids.filter((id) => summary.skippedNames.some(begins(id))) : [];
    return { passing, all: passing.length === ids.length, notTried };
  } finally {
    await removeDir(dir);
  }
}
