// @ts-check
/**
 * Project-level verification, the bounded repair loop with regression control, and the independent review.
 */
import path from 'node:path';
import { ForgeError, rethrowIfControl } from '../core/errors.js';
import { listFiles } from '../core/fsx.js';
import { runCommand, which } from '../core/proc.js';
import { trimLog } from '../llm/text.js';
import { checkSyntax, runNodeTests, smokeServer } from './gates.js';
import { dependencyContext, generateFile, readProjectFile } from './generate.js';
import { REVIEW_SCHEMA, repairMessages, reviewMessages } from './prompts.js';
import { describeTestRun } from './scratch.js';

/**
 * @typedef {import('../types.js').RunContext} RunContext
 * @typedef {import('../types.js').VerifyResult} VerifyResult
 * @typedef {import('../types.js').CheckResult} CheckResult
 * @typedef {import('../types.js').Failure} Failure
 * @typedef {import('../types.js').ReviewIssue} ReviewIssue
 * @typedef {import('../types.js').PlanFile} PlanFile
 * @typedef {import('./generate.js').BuildEnv} BuildEnv
 */

/* ─────────────────────────── checkpoints (git when available) ─────────────────────────── */

const GIT_ID = ['-c', 'user.name=AutoForge', '-c', 'user.email=autoforge@localhost', '-c', 'commit.gpgsign=false'];

/**
 * @param {string} projectDir
 * @param {string[]} args
 * @param {AbortSignal} [signal]
 */
async function git(projectDir, args, signal) {
  return runCommand({ cmd: 'git', args: [...GIT_ID, ...args], cwd: projectDir, timeoutMs: 60_000, signal });
}

/**
 * Commit the current project state. Returns the commit id, or null when git is unavailable.
 * @param {string} projectDir @param {string} message @param {AbortSignal} [signal]
 * @returns {Promise<string | null>}
 */
export async function checkpoint(projectDir, message, signal) {
  if (!which('git')) return null;
  const inside = await git(projectDir, ['rev-parse', '--show-toplevel'], signal);
  const top = inside.code === 0 ? path.resolve(inside.stdout.trim()) : '';
  if (top !== path.resolve(projectDir)) {
    const init = await git(projectDir, ['init', '-q', '-b', 'main'], signal);
    if (init.code !== 0) return null;
  }
  await git(projectDir, ['add', '-A'], signal);
  const commit = await git(projectDir, ['commit', '-q', '--allow-empty', '-m', message], signal);
  if (commit.code !== 0) return null;
  const head = await git(projectDir, ['rev-parse', 'HEAD'], signal);
  return head.code === 0 ? head.stdout.trim() : null;
}

/**
 * Restore the project to a checkpoint (tracked files reset, untracked files removed).
 * @param {string} projectDir @param {string | null} commit @param {AbortSignal} [signal]
 * @returns {Promise<boolean>}
 */
export async function restoreCheckpoint(projectDir, commit, signal) {
  if (!commit || !which('git')) return false;
  const reset = await git(projectDir, ['reset', '-q', '--hard', commit], signal);
  if (reset.code !== 0) return false;
  await git(projectDir, ['clean', '-fdq'], signal);
  return true;
}

/* ─────────────────────────── verification ─────────────────────────── */

/**
 * Run every check of a from-scratch project: syntax of all files, all tests, and the smoke run.
 * @param {BuildEnv} env
 * @returns {Promise<VerifyResult>}
 */
export async function verifyProject(env) {
  /** @type {CheckResult[]} */
  const checks = [];
  /** @type {Failure[]} */
  const failures = [];
  const all = await listFiles(env.projectDir, { ignore: ['node_modules', '.git', 'data'] });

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

  // 2. Tests.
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

  // 3. Smoke run.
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

  const syntaxOk = syntaxErrors.length === 0;
  // Verified means: every check actually ran and passed. A skipped check is never counted as a pass.
  const ok = checks.every((c) => c.ok && !c.skipped) && failures.length === 0;
  const score = Number(((syntaxOk ? 0.2 : 0) + testRatio * 0.5 + (smokeOk ? 0.3 : 0)).toFixed(4));
  return { ok, checks, testsPassed, testsFailed, failures, score: ok ? 1 : Math.min(score, 0.99) };
}

/* ─────────────────────────── repair loop ─────────────────────────── */

/**
 * Choose the files to rewrite for a set of failures: the source files most often implicated.
 * @param {BuildEnv} env @param {Failure[]} failures @param {number} max
 * @returns {PlanFile[]}
 */
export function pickRepairTargets(env, failures, max) {
  /** @type {Map<string, number>} */
  const votes = new Map();
  for (const f of failures) {
    for (const file of f.files) {
      const planned = env.plan.files.find((p) => p.path === file);
      if (!planned || planned.kind === 'test') continue;
      votes.set(file, (votes.get(file) ?? 0) + (f.check === 'syntax' ? 3 : 1));
    }
  }
  return [...votes.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, max)
    .map(([p]) => /** @type {PlanFile} */ (env.plan.files.find((f) => f.path === p)));
}

/**
 * Repair until verification passes or the round budget is used. A round that makes things worse is undone.
 * @param {RunContext} ctx
 * @param {BuildEnv} env
 * @param {VerifyResult} initial
 * @param {{ maxRounds: number }} options
 * @returns {Promise<{ verify: VerifyResult, rounds: number, reverted: number }>}
 */
export async function repairProject(ctx, env, initial, options) {
  let best = initial;
  let bestCommit = await checkpoint(env.projectDir, 'before repair', env.signal);
  let reverted = 0;
  let rounds = 0;
  while (!best.ok && rounds < options.maxRounds) {
    ctx.checkpoint();
    rounds++;
    const round = rounds;
    const outcome = await ctx.step(`repair:${round}`, async () => {
      const targets = pickRepairTargets(env, best.failures, 2);
      if (targets.length === 0) return { verify: best, changed: false };
      for (const file of targets) {
        const relevant = best.failures.filter((f) => f.files.includes(file.path) || f.files.length === 0).slice(0, 5);
        const failureText = relevant.map((f) => `[${f.check}] ${f.title}\n${f.detail}`).join('\n\n').slice(0, 5000);
        const tests = env.plan.files
          .filter((p) => p.kind === 'test' && p.dependsOn.includes(file.path))
          .map((t) => ({ path: t.path, content: readProjectFile(env.projectDir, t.path) ?? '' }))
          .filter((t) => t.content !== '');
        env.log('info', `repair round ${round}: rewriting ${file.path}`);
        await generateFile(
          env,
          file,
          (feedback) =>
            repairMessages({
              spec: env.spec,
              stack: env.stack,
              plan: env.plan,
              file,
              dependencies: dependencyContext(env, file.dependsOn, { fullBudgetChars: 8000 }),
              tests,
              current: readProjectFile(env.projectDir, file.path) ?? '',
              failure: feedback ? `${failureText}\n\n${feedback}` : failureText,
            }),
          { salt: `project-repair${round}`, purpose: 'build.repair', maxAttempts: 2 },
        );
      }
      return { verify: await verifyProject(env), changed: true };
    });
    if (!outcome.changed) break;
    if (outcome.verify.score < best.score) {
      reverted++;
      env.log('warn', `repair round ${round} made things worse (${outcome.verify.score} < ${best.score}); restoring the previous state`);
      await restoreCheckpoint(env.projectDir, bestCommit, env.signal);
    } else {
      best = outcome.verify;
      bestCommit = (await checkpoint(env.projectDir, `repair round ${round}`, env.signal)) ?? bestCommit;
    }
    ctx.progress({ phase: 'repair', detail: `round ${round}: score ${best.score}` });
  }
  return { verify: best, rounds, reverted };
}

/* ─────────────────────────── independent review ─────────────────────────── */

/**
 * Ask the review role for defects and fix the serious ones, keeping a fix only if verification does not get worse.
 * A reviewer that cannot be reached or does not answer in the required form counts as "no opinion".
 * @param {RunContext} ctx
 * @param {BuildEnv} env
 * @param {VerifyResult} current
 * @param {{ maxRounds: number }} options
 * @returns {Promise<{ verify: VerifyResult, issues: ReviewIssue[], fixed: string[], abstained: boolean }>}
 */
export async function reviewProject(ctx, env, current, options) {
  /** @type {ReviewIssue[]} */
  const allIssues = [];
  /** @type {string[]} */
  const fixed = [];
  let verify = current;
  let abstained = false;
  for (let round = 1; round <= options.maxRounds; round++) {
    ctx.checkpoint();
    const outcome = await ctx.step(`review:${round}`, async () => {
      /** @type {Array<{ path: string, content: string }>} */
      const files = [];
      let budget = 26_000;
      const ordered = [...env.plan.files].sort((a, b) => Number(a.kind === 'test') - Number(b.kind === 'test'));
      for (const f of ordered) {
        const content = readProjectFile(env.projectDir, f.path);
        if (content === null || content.length > budget || f.kind === 'doc') continue;
        budget -= content.length;
        files.push({ path: f.path, content });
      }
      const checksText = verify.checks.map((c) => `${c.name}: ${c.skipped ? 'skipped' : c.ok ? 'passed' : 'FAILED'}${c.ok ? '' : `\n${c.output.slice(0, 600)}`}`).join('\n');
      /** @type {{ verdict: string, issues: ReviewIssue[] }} */
      let review;
      try {
        const { value } = await ctx.services.llm.completeJson({
          role: 'review',
          messages: reviewMessages({ spec: env.spec, plan: env.plan, files, checks: checksText }),
          schema: REVIEW_SCHEMA,
          schemaName: 'review',
          purpose: 'build.review',
          runId: env.runId,
          signal: env.signal,
          cacheSalt: `review#${round}`,
          maxRepairs: 1,
        });
        review = /** @type {{ verdict: string, issues: ReviewIssue[] }} */ (value);
      } catch (err) {
        rethrowIfControl(err);
        if (!(err instanceof ForgeError)) throw err;
        env.log('warn', `the reviewer gave no usable answer (${err.message}); continuing without a review`);
        return { abstained: true, issues: /** @type {ReviewIssue[]} */ ([]), fixedFiles: /** @type {string[]} */ ([]), verify };
      }
      const serious = review.issues.filter((i) => (i.severity === 'high' || i.severity === 'medium') && env.plan.files.some((f) => f.path === i.file && f.kind !== 'test'));
      /** @type {string[]} */
      const fixedFiles = [];
      let state = verify;
      let commit = await checkpoint(env.projectDir, `before review fixes ${round}`, env.signal);
      const byFile = new Map();
      for (const issue of serious) byFile.set(issue.file, [...(byFile.get(issue.file) ?? []), issue]);
      for (const [filePath, issues] of [...byFile.entries()].slice(0, 3)) {
        const file = /** @type {PlanFile} */ (env.plan.files.find((f) => f.path === filePath));
        const findings = issues.map((/** @type {ReviewIssue} */ i) => `- (${i.severity}) ${i.title}: ${i.detail}\n  Fix: ${i.suggestion}`).join('\n');
        const tests = env.plan.files
          .filter((p) => p.kind === 'test' && p.dependsOn.includes(file.path))
          .map((t) => ({ path: t.path, content: readProjectFile(env.projectDir, t.path) ?? '' }))
          .filter((t) => t.content !== '');
        const res = await generateFile(
          env,
          file,
          (feedback) =>
            repairMessages({
              spec: env.spec,
              stack: env.stack,
              plan: env.plan,
              file,
              dependencies: dependencyContext(env, file.dependsOn, { fullBudgetChars: 8000 }),
              tests,
              current: readProjectFile(env.projectDir, file.path) ?? '',
              failure: `A code review found these defects in ${file.path}:\n${findings}${feedback ? `\n\n${feedback}` : ''}`,
            }),
          { salt: `review-fix${round}`, purpose: 'build.review-fix', maxAttempts: 2 },
        );
        const after = await verifyProject(env);
        if (!res.ok || after.score < state.score) {
          env.log('warn', `review fix for ${file.path} was not kept (it failed its checks or broke something)`);
          await restoreCheckpoint(env.projectDir, commit, env.signal);
        } else {
          state = after;
          fixedFiles.push(file.path);
          commit = (await checkpoint(env.projectDir, `review fix ${file.path}`, env.signal)) ?? commit;
        }
      }
      return { abstained: false, issues: review.issues, fixedFiles, verify: state };
    });
    abstained = abstained || outcome.abstained;
    allIssues.push(...outcome.issues);
    fixed.push(...outcome.fixedFiles);
    verify = outcome.verify;
    if (outcome.abstained || outcome.fixedFiles.length === 0) break;
  }
  return { verify, issues: allIssues, fixed, abstained };
}
