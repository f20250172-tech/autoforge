// @ts-check
/**
 * Project-level verification of a from-scratch build. What happens when a check fails is in `repair.js`.
 *
 * In a project with a tested foundation the foundation's own tests run and count with the others, and its files must
 * be exactly as they were delivered. Unchanged, they are not searched for credentials and fitted answers again.
 *
 * Only what is certain fails a check. Everything that rests on a guess is in `notes`.
 */
import { findPlaceholders } from '../agent/protocol.js';
import { runCommand } from '../core/proc.js';
import { trimLog } from '../llm/text.js';
import { checkSyntax, runNodeTests, scanSecrets, smokeServer } from './gates.js';
import { describeFitted, describeSuspicion } from './fitted.js';
import { FILLED_IN_FILE, changedFoundationFiles, isFoundationFile } from './foundation.js';
import { findSuspicions, readProjectFile, specialCaseKey } from './generate.js';
import { listProjectFiles } from './projects.js';
import { describeTestRun } from './scratch.js';
import { NOTICE_CHECK, checkTestsNotice } from './tests-notice.js';

export { checkpoint, restoreCheckpoint } from './checkpoints.js';

/**
 * @typedef {import('../types.js').VerifyResult} VerifyResult
 * @typedef {import('../types.js').CheckResult} CheckResult
 * @typedef {import('../types.js').Failure} Failure
 * @typedef {import('./generate.js').BuildEnv} BuildEnv
 */

/**
 * @param {string} name @param {number} started @param {Failure[]} failures @param {string} [passed] output when it passed
 * @returns {CheckResult}
 */
function checkOf(name, started, failures, passed = '') {
  const ok = failures.length === 0;
  return {
    name, ok, skipped: false, exitCode: ok ? 0 : 1, timedOut: false, durationMs: Date.now() - started,
    output: ok ? passed : failures.map((f) => f.title).join('\n').slice(0, 3000),
  };
}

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

/** @param {string} file @returns {Failure} */
function foundationChanged(file) {
  return {
    check: 'files', title: `${file} is no longer the tested foundation code`, files: [file],
    detail: 'This file came with the project template and nobody may change it. Something changed or deleted it, probably a test that writes into the project folder.',
  };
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
  const isCleared = (/** @type {typeof hits[number]} */ hit) => Object.hasOwn(cleared, specialCaseKey(hit));
  const failures = hits.filter((hit) => hit.strong && !isCleared(hit)).map((hit) => ({
    check: FITTED_CHECK, title: `${hit.file}, ${describeFitted(hit)}`, files: [hit.file],
    detail: `${hit.file}:${hit.line} ${describeFitted(hit)}. If ${hit.test} expects something that the specification does not support, the test is wrong, not the code.`,
  }));
  const notes = hits.filter((hit) => !hit.strong || isCleared(hit)).slice(0, 10).map((hit) => (isCleared(hit)
    ? `${describeSuspicion(hit)}. An independent model holds that this is right (${cleared[specialCaseKey(hit)]}).`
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
 * Run every check of a from-scratch project: syntax of all files, all planned files are there and complete, all tests,
 * no answers fitted to the tests, the smoke run, and no hard-coded credentials. When all of that holds, and the stack has
 * tests of its own, it is measured whether the tests notice broken code.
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
  checks.push(planned.check);
  failures.push(...planned.failures);
  const changedBefore = changedFoundationFiles(env);

  // 3. Tests, and no code that only recognises what they ask.
  const testFiles = all.filter((f) => /^test\/[^/]+\.test\.js$/.test(f) || (isFoundationFile(env, f) && /^test\/.+\.test\.js$/.test(f)));
  let testsPassed = null;
  let testsFailed = null;
  let testRatio = 0;
  if (testFiles.length === 0) {
    checks.push({ name: 'tests', ok: false, skipped: true, exitCode: null, timedOut: false, durationMs: 0, output: '', reason: 'the project has no test files' });
  } else {
    const run = await runNodeTests(env.projectDir, testFiles, { signal: env.signal, timeoutMs: 240_000 });
    notes.push(...run.notes);
    testsPassed = run.summary.pass;
    testsFailed = run.summary.fail + run.summary.cancelled;
    testRatio = run.summary.tests > 0 ? run.summary.pass / run.summary.tests : 0;
    if (!run.ok && run.summary.tests > 0 && testRatio === 1) testRatio = 0.9; // guard violations without failing tests
    checks.push({
      name: 'tests',
      ok: run.ok,
      skipped: false,
      exitCode: run.exitCode,
      timedOut: run.timedOut,
      durationMs: run.durationMs,
      output: run.ok ? `${run.summary.pass} passed` : describeTestRun(run).slice(0, 4000),
    });
    if (!run.ok) {
      for (const f of run.summary.failures) {
        const planned = env.plan.files.find((p) => p.path === f.file);
        const implicated = planned ? planned.dependsOn.filter((d) => env.plan.files.some((p) => p.path === d && p.kind === 'source')) : [];
        failures.push({ check: 'tests', title: f.name, detail: `${f.file}${f.line ? `:${f.line}` : ''}\n${f.error}`, files: [...implicated, ...(f.file ? [f.file] : [])] });
      }
      for (const { file, problem } of run.atFault.slice(0, 10)) {
        const files = env.plan.files.some((p) => p.path === file) ? [file] : [];
        failures.push({ check: 'tests', title: `${file}: ${problem}`, detail: 'Every test must run.', files, ownFault: files.length > 0 });
      }
      if (run.summary.failures.length === 0 && run.atFault.length === 0) {
        failures.push({ check: 'tests', title: run.problems.join('; '), detail: run.output.slice(-2000), files: [] });
      }
    }
  }
  const fitted = await checkFitted(env, all);
  checks.push(fitted.check);
  failures.push(...fitted.failures);
  notes.push(...fitted.notes);

  // 4. Smoke run.
  let smokeOk = true;
  if (env.stack.run) {
    const t0 = Date.now();
    const smoke = await smokeServer(env.projectDir, { ...env.stack.run, cmd: process.execPath, args: env.stack.run.args, probes: env.stack.probes, signal: env.signal });
    smokeOk = smoke.ok;
    checks.push({ name: 'smoke', ok: smoke.ok, skipped: false, exitCode: smoke.ok ? 0 : 1, timedOut: false, durationMs: Date.now() - t0, output: smoke.ok ? 'server started and answered every probe' : `${smoke.detail}\n${smoke.output}`.slice(0, 3000) });
    if (!smoke.ok) failures.push({ check: 'smoke', title: `the application does not start or answer: ${smoke.detail}`, detail: smoke.output, files: env.stack.requiredFiles.map((f) => f.path).filter((p) => /\.js$/.test(p)) });
  } else if (env.stack.cliSmoke) {
    const res = await runCommand({ cmd: process.execPath, args: env.stack.cliSmoke.args, cwd: env.projectDir, timeoutMs: 20_000, signal: env.signal });
    smokeOk = res.code === 0 && res.output.toLowerCase().includes(env.stack.cliSmoke.expectText);
    checks.push({ name: 'smoke', ok: smokeOk, skipped: false, exitCode: res.code, timedOut: res.timedOut, durationMs: res.durationMs, output: smokeOk ? 'the command runs and prints its usage' : trimLog(res.output, 2000) });
    if (!smokeOk) failures.push({ check: 'smoke', title: `"node ${env.stack.cliSmoke.args.join(' ')}" must exit 0 and print its usage`, detail: trimLog(res.output, 2000), files: env.stack.requiredFiles.map((f) => f.path) });
  }

  // 5. The foundation is untouched, also after the tests and the application have run.
  const changed = [...new Set([...changedBefore, ...changedFoundationFiles(env)])].map(foundationChanged);
  if (changed.length > 0) Object.assign(planned.check, checkOf('files', started, [...planned.failures, ...changed]));
  failures.push(...changed);

  // 6. Nothing that must not be passed on.
  const unread = changed.flatMap((failure) => failure.files);
  const secrets = checkSecrets(
    env.projectDir, all.filter((f) => !isFoundationFile(env, f) || f === FILLED_IN_FILE || unread.includes(f)),
    env.secrets, env.doubtful,
  );
  checks.push(secrets.check);
  failures.push(...secrets.failures);
  notes.push(...secrets.notes);

  // 7. The tests notice broken code. A static site has only the tests that came with it.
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

  const syntaxOk = syntaxErrors.length === 0;
  // Verified means: every check actually ran and passed. A skipped check is never counted as a pass.
  const ok = checks.every((c) => c.ok && !c.skipped) && failures.length === 0;
  const score = Number(((syntaxOk ? 0.2 : 0) + testRatio * 0.5 + (smokeOk ? 0.3 : 0)).toFixed(4));
  return { ok, checks, testsPassed, testsFailed, failures, score: ok ? 1 : Math.min(score, 0.99), notes };
}
