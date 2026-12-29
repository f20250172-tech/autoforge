// @ts-check
/**
 * Project-level verification of a from-scratch build. What happens when a check fails is in `repair.js`.
 *
 * In a project with a tested foundation the foundation's own tests run and count with the others, and its files must
 * be exactly as they were delivered. Unchanged, they are not searched for credentials and fitted answers again.
 *
 * Only what is certain fails a check. Everything that rests on a guess is in `notes`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { findPlaceholders } from '../agent/protocol.js';
import { runCommand } from '../core/proc.js';
import { trimLog } from '../llm/text.js';
import { PAGES_CHECK, PAGES_NOT_TRIED, isPathTooLong } from './browser.js';
import { checkSyntax, runNodeTests, scanSecrets, smokeServer } from './gates.js';
import { describeFitted, describeSuspicion } from './fitted.js';
import { FILLED_IN_FILE, changedFoundationFiles, isFoundationFile, restoreFoundation } from './foundation.js';
import { findSuspicions, isSubject, readProjectFile, specialCaseKey } from './generate.js';
import { HELD_BACK_CHECK, checkHeldBack } from './held-back.js';
import { listProjectFiles } from './projects.js';
import { describeTestRun } from './scratch.js';
import { STATEMENTS_CHECK, checkStatements } from './steps/check-statements.js';
import { checkOf, notChecked } from './steps/check-result.js';
import { isStatementTest, openRecord, stepChecks, storeRecord } from './steps/checks.js';
import { restoreLocks } from './steps/locks.js';
import { NOTICE_CHECK, checkTestsNotice } from './tests-notice.js';

export { checkpoint, restoreCheckpoint } from './checkpoints.js';

/**
 * @typedef {import('../types.js').VerifyResult} VerifyResult
 * @typedef {import('../types.js').CheckResult} CheckResult
 * @typedef {import('../types.js').Failure} Failure
 * @typedef {import('./generate.js').BuildEnv} BuildEnv
 */

/**
 * Every planned file must exist, hold something and contain no stand-in for missing code. Without this a file that was
 * given up after three attempts would go unnoticed. Only what is certain belongs here (syntax has its own check):
 * a rule of thumb in this place would turn working projects into unverified ones.
 * @param {BuildEnv} env
 * @returns {{ check: CheckResult, failures: Failure[] }}
 */
function checkPlannedFiles(env) {
  const started = Date.now();
  /** @type {Failure[]} */
  const failures = [];
  for (const file of env.plan.files) {
    const content = readProjectFile(env.projectDir, file.path);
    if (content === null || content.trim() === '') {
      const state = content === null ? 'does not exist' : 'is empty';
      failures.push({ check: 'files', title: `${file.path} was planned but ${state}`, detail: `Planned purpose: ${file.purpose}`, files: [file.path] });
      continue;
    }
    const gaps = findPlaceholders(content).map((hit) => `line ${hit.line} looks like a placeholder instead of real code: ${hit.text}`);
    if (gaps.length > 0) {
      failures.push({ check: 'files', title: `${file.path} is not complete: ${gaps[0]}`, detail: gaps.slice(0, 8).join('\n'), files: [file.path] });
    }
  }
  return { check: checkOf('files', started, failures), failures };
}

/**
 * @param {string} file of the foundation @param {string} how what changed it, as far as that is known
 * @param {string[]} files that have to be corrected
 * @returns {Failure}
 */
function foundationChanged(file, how, files) {
  return {
    check: 'files', title: `${file} is no longer the tested foundation code: ${how}`, files, ownFault: files[0] !== file,
    detail: `${file} came with the project template and nobody may change or delete it. It was put back, but the next run changes it `
      + 'again. A test that needs a file on disk creates it in a temporary directory (os.tmpdir()), and a program keeps its data in '
      + 'DATA_DIR. Nothing may write into the folder of the project.',
  };
}

/** For all tests of a project. One that grows in steps has the page tests of every feature. */
const TESTS_MS = 240_000;
const STEP_TESTS_MS = 480_000;

/** @param {string} file a test of a finished step @returns {Failure} */
function lockedTestChanged(file) {
  return {
    check: 'files', title: `${file} is not the test that was locked when its step was finished`, files: [file],
    detail: `${file} shows that an earlier feature works, so nobody may change or delete it, and its text could not be put back.`,
  };
}

/** @param {string} file @param {string[]} tests of the running step @returns {Failure} */
function testOverwritten(file, tests) {
  return {
    check: 'files', title: `running the tests changed ${file}, a test of a finished step`, files: tests, ownFault: tests.length > 0,
    detail: `${file} was put back, but the next run changes it again. Nothing may write into the folder of the project: a test that needs `
      + 'a file on disk creates it in a temporary directory (os.tmpdir()).',
  };
}

/** Running tests one by one costs time and no model, but there is an end to it. */
const SINGLE_RUNS_MS = 120_000;

/**
 * Which of the project's own tests change the foundation. Each one runs alone, with the foundation put back before it.
 * @param {BuildEnv} env @param {string[]} tests
 * @returns {Promise<string[]>} all of them when none does it alone
 */
async function testsThatChangeFoundation(env, tests) {
  const own = tests.filter((file) => !isFoundationFile(env, file));
  if (own.length < 2) return own;
  /** @type {string[]} */
  const found = [];
  const end = Date.now() + SINGLE_RUNS_MS;
  for (const file of own) {
    const left = end - Date.now();
    if (left < 1_000) break;
    restoreFoundation(env);
    await runNodeTests(env.projectDir, [file], { signal: env.signal, timeoutMs: Math.min(60_000, left), browser: env.browser });
    if (changedFoundationFiles(env).length > 0) found.push(file);
  }
  return found.length > 0 ? found : own;
}

/**
 * A test of the foundation that examines the files of the project says what is wrong in lines of the form
 * `public/page.html:12: …`. Then it is known which files have to be corrected.
 * @param {BuildEnv} env @param {import('./test-run.js').TapFailure} failure
 * @returns {Record<string, string[]> | null} null when it names no planned file that way
 */
function linesByFile(env, { file, error, message = error }) {
  if (!isFoundationFile(env, file)) return null;
  /** @type {Record<string, string[]>} */
  const found = {};
  for (const line of message.split('\n').map((text) => text.trim())) {
    const name = /^([^\s:]+):\d+: /.exec(line)?.[1];
    if (name && env.plan.files.some((planned) => planned.path === name)) (found[name] ??= []).push(line);
  }
  return Object.keys(found).length > 0 ? found : null;
}

/** Name of the check that finds answers written into the code for the inputs of the tests. */
export const FITTED_CHECK = 'no answers fitted to tests';

/**
 * @param {BuildEnv} env @param {string[]} all files of the project
 * @returns {Promise<{ check: CheckResult, failures: Failure[], notes: string[] }>}
 */
async function checkFitted(env, all) {
  const started = Date.now();
  const hits = await findSuspicions(env, all);
  const cleared = env.cleared ?? {};
  const unjudged = env.unjudged ?? {};
  const isCleared = (/** @type {typeof hits[number]} */ hit) => Object.hasOwn(cleared, specialCaseKey(hit));
  const isUnjudged = (/** @type {typeof hits[number]} */ hit) => Object.hasOwn(unjudged, specialCaseKey(hit));
  // Until a second opinion was asked for, a strong case fails the check: that is what makes the build ask.
  const failures = hits.filter((hit) => hit.strong && !isCleared(hit) && !isUnjudged(hit)).map((hit) => ({
    check: FITTED_CHECK, title: `${hit.file}, ${describeFitted(hit)}`, files: [hit.file],
    detail: `${hit.file}:${hit.line} ${describeFitted(hit)}. If ${hit.test} expects something that the specification does not support, the test is wrong, not the code.`,
  }));
  const notes = hits.filter((hit) => !hit.strong || isCleared(hit) || isUnjudged(hit)).slice(0, 10).map((hit) => (isCleared(hit)
    ? `${describeSuspicion(hit)}. An independent model holds that this is right (${cleared[specialCaseKey(hit)]}).`
    : isUnjudged(hit) ? `${describeSuspicion(hit)}. Nobody could judge whether that is right (${unjudged[specialCaseKey(hit)]}), so read it yourself.`
    : `${describeSuspicion(hit)}. That can be a rule of the subject or a special case for the test, so the reviewer was asked about it.`));
  return { check: checkOf(FITTED_CHECK, started, failures), failures: failures.slice(0, 20), notes };
}

/**
 * Look for hard-coded credentials in everything that belongs to the project.
 * @param {string} projectDir @param {string[]} files
 * @param {string[]} [known] credentials from the request: they are findings wherever they appear
 * @param {string[]} [doubtful] other generated-looking values of the request: they are a note
 * @returns {{ check: CheckResult, failures: Failure[], notes: string[] }} the credentials appear only in masked form;
 *   `notes`: values that only look like a credential
 */
export function checkSecrets(projectDir, files, known = [], doubtful = []) {
  const started = Date.now();
  const hits = scanSecrets(projectDir, files, { known, doubtful });
  const describe = (/** @type {typeof hits[number]} */ hit) => `(${hit.kind}) in ${hit.file}, line ${hit.line}: ${hit.preview}`;
  const failures = hits.filter((hit) => hit.certain).map((hit) => ({
    check: 'secrets',
    title: `hard-coded credential ${describe(hit)}${hit.fromRequest ? ' (a value from your request; put it into the settings file by hand)' : ''}`,
    detail: `${hit.file}:${hit.line} contains ${hit.preview}. Read such values from an environment variable (process.env). A template such as `
      + '.env.example shows the name and an empty value. A made-up value for a test is put together while the test runs.',
    files: [hit.file],
  }));
  const notes = hits.filter((hit) => !hit.certain).slice(0, 10)
    .map((hit) => `A value looks like a credential ${describe(hit)}. If it is a real one, take it out before you pass the project on.`);
  return { check: checkOf('secrets', started, failures, notes.join('\n').slice(0, 3000)), failures: failures.slice(0, 20), notes };
}

/**
 * What can keep the application from starting when one step of the work is checked: everything else worked before it.
 * @param {BuildEnv} env
 * @returns {string[] | null} the modules for the server that the step wrote; null when the whole project is built
 */
function serverSources({ own }) {
  return own ? [...own].filter((file) => /\.m?js$/.test(file) && !/^(?:public|test)\//.test(file)) : null;
}

/**
 * Whether there is nothing to repair: no failure, and every check passed, except that the pages may not have been
 * opened for want of a browser. Such a project is not verified (`verify.ok` is false), but no model can change that.
 * @param {VerifyResult} verify
 * @returns {boolean}
 */
export function isGreen({ ok, checks, failures }) {
  return ok || (failures.length === 0 && checks.length > 0 && checks.every((check) => (check.ok && !check.skipped)
    || (check.name === PAGES_CHECK && check.skipped && check.reason === PAGES_NOT_TRIED)));
}

/**
 * Whether the browser that the builder had found did not start in the tests, twice. No model can change that, so nothing
 * is repaired. No test can bring this about: it is a failure of a check of its own.
 * @param {VerifyResult} verify
 * @returns {boolean}
 */
export const lacksBrowserStart = ({ failures }) => failures.some((failure) => failure.check === PAGES_CHECK);

/**
 * The addresses the smoke check asks. A project that grows in steps has no main page before its first feature is
 * kept, and the step that brings it must bring the stack's required files. Until they exist the service is only
 * asked whether it runs; a bare foundation would otherwise fail its own check for a page that nobody has written.
 * @param {BuildEnv} env
 */
function probesFor(env) {
  const { stack, step, projectDir } = env;
  const all = stack.probes ?? [];
  if (!step || stack.requiredFiles.every((file) => fs.existsSync(path.join(projectDir, file.path)))) return all;
  return all.filter((probe) => probe.path === stack.run?.healthPath);
}

/**
 * Run every check of a from-scratch project: syntax of all files, all planned files are there and complete, all tests,
 * no answers fitted to the tests, the smoke run, and no hard-coded credentials. When all of that holds, and the stack has
 * tests of its own, it is measured whether the tests notice broken code. Without a browser (`env.browser` is null) the
 * tests of the pages are skipped, and a check of its own says so. A browser that the builder found and that does not start
 * in the tests is a failure of that check, and none of the code (`lacksBrowserStart`).
 *
 * While a step is built (`env.step`), the tests of the finished steps are put back first like the foundation, and the
 * checks of a step are made as well (`steps/checks.js`). At last it is measured whether each statement test of the step
 * depends on what the software does (`steps/check-statements.js`).
 * @param {BuildEnv} env
 * @returns {Promise<VerifyResult>}
 */
export async function verifyProject(env) {
  /** @type {CheckResult[]} */
  const checks = [];
  /** @type {Failure[]} */
  const failures = [];
  /** @type {string[]} */
  const notes = [];
  /** @type {string[]} */
  let told = [];
  // Damage of an earlier run does not count: what counts is whether a run of this check does it again.
  const { restored, lost } = restoreFoundation(env);
  if (restored.length > 0) env.log('info', `put back the tested foundation code: ${restored.join(', ')}`);
  const changed = lost.map((file) => foundationChanged(file, 'something changed or deleted it, probably a test that writes into the project folder', [file]));
  /** Tests of finished steps that are not what was locked, and cannot be put back. */
  const locks = env.step ? restoreLocks(env) : { restored: [], lost: [] };
  if (locks.restored.length > 0) env.log('info', `put back tests of finished steps: ${locks.restored.join(', ')}`);
  const all = await listProjectFiles(env.projectDir);

  // 1. Syntax of everything we can check.
  const started = Date.now();
  /** @type {string[]} */
  const syntaxErrors = [];
  for (const rel of all) {
    if (!/\.(js|mjs|json|html|css)$/.test(rel) || rel === 'package-lock.json') continue;
    const res = await checkSyntax(env.projectDir, rel, { signal: env.signal });
    if (!res.ok) {
      syntaxErrors.push(`${rel}: ${res.detail.split('\n').slice(0, 6).join('\n')}`);
      failures.push({ check: 'syntax', title: `syntax error in ${rel}`, detail: res.detail, files: [rel] });
    }
  }
  checks.push({
    name: 'syntax',
    ok: syntaxErrors.length === 0,
    skipped: false,
    exitCode: syntaxErrors.length === 0 ? 0 : 1,
    timedOut: false,
    durationMs: Date.now() - started,
    output: syntaxErrors.join('\n\n').slice(0, 3000),
  });

  // 2. The plan is complete and nothing unacceptable was left behind.
  const planned = checkPlannedFiles(env);
  planned.failures.push(...locks.lost.map(lockedTestChanged));
  if (locks.lost.length > 0) planned.check = checkOf('files', started, planned.failures);
  checks.push(planned.check);
  failures.push(...planned.failures);
  /** What a run has just changed. @param {(files: string[]) => string} how @param {() => Promise<string[]>} toRepair files to correct */
  const noteChanges = async (how, toRepair) => {
    const files = changedFoundationFiles(env).filter((file) => !lost.includes(file));
    if (files.length === 0) return;
    const targets = await toRepair();
    changed.push(...files.map((file) => foundationChanged(file, how(targets), targets)));
    restoreFoundation(env);
  };

  // 3. Tests, and no code that only recognises what they ask.
  const testFiles = all.filter((f) => /^test\/[^/]+\.test\.js$/.test(f) || (isFoundationFile(env, f) && /^test\/.+\.test\.js$/.test(f)));
  let testsPassed = null;
  let testsFailed = null;
  let testRatio = 0;
  /** What the tests saw the service answer. @type {ReturnType<ReturnType<typeof openRecord>['take']> | undefined} */
  let recorded;
  if (testFiles.length === 0) {
    checks.push({ name: 'tests', ok: false, skipped: true, exitCode: null, timedOut: false, durationMs: 0, output: '', reason: 'the project has no test files' });
  } else {
    const record = env.step?.recordDir ? openRecord() : null;
    /** @type {import('./test-run.js').TestRun} */
    let run;
    try {
      run = await runNodeTests(env.projectDir, testFiles, {
        signal: env.signal, timeoutMs: env.step ? STEP_TESTS_MS : TESTS_MS, browser: env.browser,
        ...(env.step ? { mustAssert: testFiles.filter(isStatementTest) } : {}),
        ...(record ? { env: { TEST_RECORD: record.folder } } : {}),
      });
      recorded = record?.take(run.pids);
    } finally {
      await record?.close();
    }
    notes.push(...run.notes, ...run.told);
    told = run.told;
    testsPassed = run.summary.pass;
    testsFailed = run.summary.fail + run.summary.cancelled;
    // Tests that need a browser say nothing about the code where there is none.
    const counted = run.summary.tests - run.pagesNotTried;
    testRatio = counted > 0 ? run.summary.pass / counted : 0;
    if (run.ok && run.summary.pass === 0) Object.assign(run, { ok: false, problems: ['no test passed: all of them need a browser'] });
    if (!run.ok && run.summary.tests > 0 && testRatio === 1) testRatio = 0.9; // guard violations without failing tests
    checks.push({
      name: 'tests',
      ok: run.ok,
      skipped: false,
      exitCode: run.exitCode,
      timedOut: run.timedOut,
      durationMs: run.durationMs,
      output: run.ok ? `${run.summary.pass} passed${run.pagesNotTried > 0 ? `, ${run.pagesNotTried} skipped because they need a browser` : ''}` : describeTestRun(run).slice(0, 4000),
    });
    if (!run.ok) {
      for (const f of run.summary.failures) {
        const named = linesByFile(env, f);
        if (named) {
          failures.push({ check: 'tests', title: f.name, detail: `${f.file}\n${f.error}`, files: Object.keys(named), ownFault: true, lines: named });
          continue;
        }
        const planned = env.plan.files.find((p) => p.path === f.file);
        const implicated = planned ? planned.dependsOn.filter((d) => env.plan.files.some((p) => p.path === d && isSubject(p))) : [];
        const detail = `${f.file}${f.line ? `:${f.line}` : ''}\n${f.error}`;
        // A test that did not end is the first to look at, but code that never answers can be the reason as well.
        if (f.timedOut && planned) failures.push({ check: 'tests', title: f.name, detail, files: [planned.path, ...implicated], ownFault: true });
        else failures.push({ check: 'tests', title: f.name, detail, files: [...implicated, ...(f.file ? [f.file] : [])] });
      }
      for (const { file, problem, advice } of run.atFault.slice(0, 10)) {
        const files = env.plan.files.some((p) => p.path === file) ? [file] : [];
        failures.push({ check: 'tests', title: `${file}: ${problem}`, detail: advice ?? 'Every test must run.', files, ownFault: files.length > 0 });
      }
      if (run.replaced.length > 0) {
        failures.push({
          check: 'tests', title: 'the code under test changes node:assert, with which the tests compare', files: [],
          detail: `${run.replaced.join('\n')}. The service runs in the process of the tests, so it must leave node:assert alone: take that out of the module.`,
        });
      }
      if (run.noBrowserStart !== null) {
        const said = `the browser could not be started: ${run.noBrowserStart}`;
        // First, because other tests may have failed for the same reason.
        failures.unshift({
          check: PAGES_CHECK, title: said.slice(0, 400), files: [],
          detail: (isPathTooLong(run.noBrowserStart)
            ? `${env.browser} is installed. This is no defect of the code: only the place of the temporary files keeps the browser from starting in the tests. ${run.noBrowserStart}`
            : `${env.browser} started when the builder looked for a browser, and did not start in the tests, two times in a row. This is no defect of the code. `
              + `Look at that program and at the free memory and disk space of this computer, then try again. It printed: ${run.noBrowserStart}`).slice(0, 2000),
        });
        checks.push(checkOf(PAGES_CHECK, started, failures.slice(0, 1)));
      } else if (run.summary.failures.length + run.atFault.length + run.replaced.length === 0) {
        failures.push({ check: 'tests', title: run.problems.join('; '), detail: run.output.slice(-2000), files: [] });
      }
    }
    await noteChanges((tests) => `running the tests changed it (${tests.slice(0, 5).join(', ')})`, () => testsThatChangeFoundation(env, testFiles));
  }
  const overwritten = env.step ? restoreLocks(env).restored : [];
  changed.push(...overwritten.map((file) => testOverwritten(file, [...env.own ?? []].filter((own) => own.startsWith('test/')))));
  const fitted = await checkFitted(env, all);
  checks.push(fitted.check);
  failures.push(...fitted.failures);
  notes.push(...fitted.notes);

  // 4. Smoke run.
  let smokeOk = true;
  if (env.stack.run) {
    const t0 = Date.now();
    const smoke = await smokeServer(env.projectDir, { ...env.stack.run, cmd: process.execPath, args: env.stack.run.args, probes: probesFor(env), signal: env.signal });
    smokeOk = smoke.ok;
    checks.push({ name: 'smoke', ok: smoke.ok, skipped: false, exitCode: smoke.ok ? 0 : 1, timedOut: false, durationMs: Date.now() - t0, output: smoke.ok ? 'server started and answered every probe' : `${smoke.detail}\n${smoke.output}`.slice(0, 3000) });
    if (!smoke.ok) failures.push({ check: 'smoke', title: `the application does not start or answer: ${smoke.detail}`, detail: smoke.output, files: serverSources(env) ?? env.stack.requiredFiles.map((f) => f.path).filter((p) => /\.js$/.test(p)) });
  } else if (env.stack.cliSmoke) {
    const res = await runCommand({ cmd: process.execPath, args: env.stack.cliSmoke.args, cwd: env.projectDir, timeoutMs: 20_000, signal: env.signal });
    smokeOk = res.code === 0 && res.output.toLowerCase().includes(env.stack.cliSmoke.expectText);
    checks.push({ name: 'smoke', ok: smokeOk, skipped: false, exitCode: res.code, timedOut: res.timedOut, durationMs: res.durationMs, output: smokeOk ? 'the command runs and prints its usage' : trimLog(res.output, 2000) });
    if (!smokeOk) failures.push({ check: 'smoke', title: `"node ${env.stack.cliSmoke.args.join(' ')}" must exit 0 and print its usage`, detail: trimLog(res.output, 2000), files: serverSources(env) ?? env.stack.requiredFiles.map((f) => f.path) });
  }

  // 5. The foundation is untouched, also after the tests and the application have run.
  await noteChanges(() => 'starting the application changed it', async () =>
    env.plan.files.filter((f) => f.kind === 'source' && !f.path.startsWith('public/')).map((f) => f.path));
  if (changed.length > 0) Object.assign(planned.check, checkOf('files', started, [...planned.failures, ...changed]));
  failures.push(...changed);

  // 6. Nothing that must not be passed on.
  const secrets = checkSecrets(
    env.projectDir, all.filter((f) => !isFoundationFile(env, f) || f === FILLED_IN_FILE || lost.includes(f)),
    env.secrets, env.doubtful,
  );
  checks.push(secrets.check);
  failures.push(...secrets.failures);
  notes.push(...secrets.notes);

  // 7. What a step has to show besides.
  if (env.step) {
    const step = await stepChecks(env, { testsPassed: checks.some((check) => check.name === 'tests' && check.ok), answers: recorded?.answers });
    checks.push(...step.checks);
    failures.push(...step.failures);
    notes.push(...step.notes);
  }

  // 8. Each statement test of the step depends on what the software does.
  if (env.step && env.own) {
    if (failures.length === 0 && checks.every((c) => c.ok && !c.skipped)) {
      const statements = await checkStatements(env, all);
      checks.push(statements.check);
      failures.push(...statements.failures);
      notes.push(...statements.notes);
    } else {
      checks.push(notChecked(STATEMENTS_CHECK, 'it is measured once every other check passes'));
    }
  }

  // 9. The tests notice broken code. A static site has only the tests that came with it.
  if (env.stack.needsTests) {
    if (failures.length === 0 && checks.every((c) => c.ok && !c.skipped)) {
      const notice = await checkTestsNotice(env, all);
      checks.push(notice.check);
      failures.push(...notice.failures);
      notes.push(...notice.notes);
    } else {
      checks.push({ name: NOTICE_CHECK, ok: false, skipped: true, exitCode: null, timedOut: false, durationMs: 0, output: '', reason: 'it is measured once every other check passes' });
    }
  }

  // 10. A kit: the answers of its source that are not in the project.
  if (env.stack.heldBack) {
    if (failures.length === 0 && checks.every((c) => c.ok && !c.skipped)) {
      const heldBack = await checkHeldBack(env);
      checks.push(heldBack.check);
      failures.push(...heldBack.failures);
    } else {
      checks.push(notChecked(HELD_BACK_CHECK, 'it is measured once every other check passes'));
    }
  }

  // 11. Pages that nobody could open. This is no failure of the project, and never a pass.
  if (env.browser === null) {
    checks.push({ name: PAGES_CHECK, ok: false, skipped: true, exitCode: null, timedOut: false, durationMs: 0, output: '', reason: PAGES_NOT_TRIED });
  }

  // A later step reads it as well. Last of all, because code of the project has run until now.
  if (env.step?.recordDir) storeRecord(env.step.recordDir, recorded?.files ?? new Map());

  const syntaxOk = syntaxErrors.length === 0;
  // Verified means: every check actually ran and passed. A skipped check is never counted as a pass.
  const ok = checks.every((c) => c.ok && !c.skipped) && failures.length === 0;
  const score = Number(((syntaxOk ? 0.2 : 0) + testRatio * 0.5 + (smokeOk ? 0.3 : 0)).toFixed(4));
  return { ok, checks, testsPassed, testsFailed, failures, score: ok ? 1 : Math.min(score, 0.99), notes, ...(told.length > 0 ? { told } : {}) };
}
