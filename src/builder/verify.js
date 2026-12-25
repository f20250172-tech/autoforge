// @ts-check
/**
 * Project-level verification of a from-scratch build. What happens when a check fails is in `repair.js`.
 */
import { runCommand } from '../core/proc.js';
import { trimLog } from '../llm/text.js';
import { checkSyntax, runNodeTests, scanSecrets, smokeServer } from './gates.js';
import { gateFile, readProjectFile } from './generate.js';
import { listProjectFiles } from './projects.js';
import { describeTestRun } from './scratch.js';

export { checkpoint, restoreCheckpoint } from './checkpoints.js';

/**
 * @typedef {import('../types.js').VerifyResult} VerifyResult
 * @typedef {import('../types.js').CheckResult} CheckResult
 * @typedef {import('../types.js').Failure} Failure
 * @typedef {import('./generate.js').BuildEnv} BuildEnv
 */

/**
 * Every planned file must exist and pass the gates it had to pass when it was written. Without this a file that was
 * given up after three attempts (never written, a stub, a test without assertions) would go unnoticed.
 * @param {BuildEnv} env
 * @param {string[]} all files of the project
 * @param {Set<string>} syntaxErrors files that are already reported by the syntax check
 * @returns {Promise<{ check: CheckResult, failures: Failure[] }>}
 */
async function checkPlannedFiles(env, all, syntaxErrors) {
  const started = Date.now();
  const gateEnv = { ...env, known: new Set([...(env.known ?? []), ...all]) };
  /** @type {Failure[]} */
  const failures = [];
  for (const file of env.plan.files) {
    const content = readProjectFile(env.projectDir, file.path);
    if (content === null) {
      failures.push({ check: 'files', title: `${file.path} was planned but does not exist`, detail: `Planned purpose: ${file.purpose}`, files: [file.path] });
      continue;
    }
    const problems = await gateFile(gateEnv, file, content, { syntaxOk: !syntaxErrors.has(file.path) });
    if (problems.length > 0) {
      failures.push({ check: 'files', title: `${file.path} is not acceptable: ${problems[0].split('\n')[0]}`, detail: problems.slice(0, 8).join('\n'), files: [file.path] });
    }
  }
  return {
    check: {
      name: 'files', ok: failures.length === 0, skipped: false, exitCode: failures.length === 0 ? 0 : 1, timedOut: false,
      durationMs: Date.now() - started, output: failures.map((f) => f.title).join('\n').slice(0, 3000),
    },
    failures,
  };
}

/**
 * Look for hard-coded credentials in everything that belongs to the project.
 * @param {string} projectDir @param {string[]} files
 * @returns {{ check: CheckResult, failures: Failure[] }} the credentials appear only in masked form
 */
export function checkSecrets(projectDir, files) {
  const started = Date.now();
  const failures = scanSecrets(projectDir, files).map((hit) => ({
    check: 'secrets',
    title: `hard-coded credential (${hit.kind}) in ${hit.file}, line ${hit.line}: ${hit.preview}`,
    detail: `${hit.file}:${hit.line} contains ${hit.preview}. Read such values from an environment variable (process.env), and use obvious placeholders in tests.`,
    files: [hit.file],
  }));
  return {
    check: {
      name: 'secrets', ok: failures.length === 0, skipped: false, exitCode: failures.length === 0 ? 0 : 1, timedOut: false,
      durationMs: Date.now() - started, output: failures.map((f) => f.title).join('\n').slice(0, 3000),
    },
    failures: failures.slice(0, 20),
  };
}

/**
 * Run every check of a from-scratch project: all planned files are there and acceptable, syntax of all files, all
 * tests, the smoke run, and no hard-coded credentials.
 * @param {BuildEnv} env
 * @returns {Promise<VerifyResult>}
 */
export async function verifyProject(env) {
  /** @type {CheckResult[]} */
  const checks = [];
  /** @type {Failure[]} */
  const failures = [];
  const all = await listProjectFiles(env.projectDir);

  // 1. Syntax of everything we can check.
  const started = Date.now();
  /** @type {string[]} */
  const syntaxErrors = [];
  /** @type {Set<string>} */
  const unreadable = new Set();
  for (const rel of all) {
    if (!/\.(js|mjs|json|html|css)$/.test(rel) || rel === 'package-lock.json') continue;
    const res = await checkSyntax(env.projectDir, rel, { signal: env.signal });
    if (!res.ok) {
      unreadable.add(rel);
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
  const planned = await checkPlannedFiles(env, all, unreadable);
  checks.push(planned.check);
  failures.push(...planned.failures);

  // 3. Tests.
  const testFiles = all.filter((f) => /^test\/[^/]+\.test\.js$/.test(f));
  let testsPassed = null;
  let testsFailed = null;
  let testRatio = 0;
  if (testFiles.length === 0) {
    checks.push({ name: 'tests', ok: false, skipped: true, exitCode: null, timedOut: false, durationMs: 0, output: '', reason: 'the project has no test files' });
  } else {
    const run = await runNodeTests(env.projectDir, testFiles, { signal: env.signal, timeoutMs: 240_000 });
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
      if (run.summary.failures.length === 0) failures.push({ check: 'tests', title: run.problems.join('; '), detail: run.output.slice(-2000), files: [] });
    }
  }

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

  // 5. Nothing that must not be passed on.
  const secrets = checkSecrets(env.projectDir, all);
  checks.push(secrets.check);
  failures.push(...secrets.failures);

  const syntaxOk = syntaxErrors.length === 0;
  // Verified means: every check actually ran and passed. A skipped check is never counted as a pass.
  const ok = checks.every((c) => c.ok && !c.skipped) && failures.length === 0;
  const score = Number(((syntaxOk ? 0.2 : 0) + testRatio * 0.5 + (smokeOk ? 0.3 : 0)).toFixed(4));
  return { ok, checks, testsPassed, testsFailed, failures, score: ok ? 1 : Math.min(score, 0.99) };
}
