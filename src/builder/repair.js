// @ts-check
/**
 * The bounded repair loop with regression control, and the independent review. A model proposes changes; whether they
 * are kept is decided by running every check again.
 */
import { ForgeError, rethrowIfControl } from '../core/errors.js';
import { returnToSafePoint, takeSafePoint } from './checkpoints.js';
import { dependencyContext, generateFile, readProjectFile } from './generate.js';
import { REVIEW_SCHEMA, repairMessages, reviewMessages, sourceFileMessages, testFileMessages } from './prompts.js';
import { verifyProject } from './verify.js';

/**
 * @typedef {import('../types.js').RunContext} RunContext
 * @typedef {import('../types.js').VerifyResult} VerifyResult
 * @typedef {import('../types.js').Failure} Failure
 * @typedef {import('../types.js').ReviewIssue} ReviewIssue
 * @typedef {import('../types.js').PlanFile} PlanFile
 * @typedef {import('./generate.js').BuildEnv} BuildEnv
 */

/** @param {VerifyResult} result @param {string[]} checks */
const countFailures = (result, checks) => result.failures.filter((f) => checks.includes(f.check)).length;

/** Planned test files that are missing or worthless. @param {VerifyResult} result */
const countBadTestFiles = (result) => result.failures.filter((f) => f.check === 'files' && f.files.some((p) => p.startsWith('test/'))).length;

/**
 * Whether a change made the project worse and has to be undone.
 * @param {VerifyResult} after @param {VerifyResult} before
 * @returns {boolean}
 */
export function isWorse(after, before) {
  if (after.ok) return false;
  if (before.ok) return true;
  // A test that is finally written may fail and so lower the score. That reveals a defect; it does not cause one.
  const basics = ['syntax', 'smoke'];
  if (countBadTestFiles(after) < countBadTestFiles(before) && countFailures(after, basics) <= countFailures(before, basics)) return false;
  const lasting = ['files', 'secrets'];
  return countFailures(after, lasting) > countFailures(before, lasting) || after.score < before.score;
}

/* ─────────────────────────── repair loop ─────────────────────────── */

/** Checks that blame the named file itself. Only these allow rewriting a test: a failing test may be right. */
const FILE_CHECKS = ['files', 'syntax', 'secrets'];

/**
 * Choose the files to rewrite for a set of failures: those most often implicated.
 * @param {BuildEnv} env @param {Failure[]} failures @param {number} max
 * @returns {PlanFile[]}
 */
export function pickRepairTargets(env, failures, max) {
  /** @type {Map<string, number>} */
  const votes = new Map();
  for (const f of failures) {
    const own = FILE_CHECKS.includes(f.check);
    for (const file of f.files) {
      const planned = env.plan.files.find((p) => p.path === file);
      if (!planned || (planned.kind === 'test' && !own)) continue;
      votes.set(file, (votes.get(file) ?? 0) + (own ? 3 : 1));
    }
  }
  return [...votes.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, max)
    .map(([p]) => /** @type {PlanFile} */ (env.plan.files.find((f) => f.path === p)));
}

/**
 * Have a model write a file again because of `failure`.
 * @param {BuildEnv} env @param {PlanFile} file @param {string} failure
 * @param {{ salt: string, purpose: string }} options
 * @returns {Promise<import('./generate.js').GenerateResult>}
 */
function rewriteFile(env, file, failure, options) {
  const { spec, stack, plan } = env;
  const current = readProjectFile(env.projectDir, file.path);
  const tests = plan.files
    .filter((p) => p.kind === 'test' && p.dependsOn.includes(file.path))
    .map((t) => ({ path: t.path, content: readProjectFile(env.projectDir, t.path) ?? '' }))
    .filter((t) => t.content !== '');
  return generateFile(
    env,
    file,
    (feedback) => {
      const why = feedback ? `${failure}\n\n${feedback}` : failure;
      const dependencies = dependencyContext(env, file.dependsOn, { fullBudgetChars: 8000 });
      if (file.kind === 'test') {
        const subjects = plan.files.filter((p) => p.kind === 'source' && file.dependsOn.includes(p.path));
        return testFileMessages({ spec, stack, plan, file, subjects, dependencies, feedback: why });
      }
      if (current === null) return sourceFileMessages({ spec, stack, plan, file, dependencies, tests, feedback: why });
      return repairMessages({
        spec, stack, plan, file, dependencies, tests, failure: why,
        current: readProjectFile(env.projectDir, file.path) ?? '',
      });
    },
    { ...options, maxAttempts: 2 },
  );
}

/**
 * Repair until verification passes or the round budget is used. A round that makes things worse is undone.
 *
 * The state to go back to is stored in a step of its own, before anything is rewritten: when a round is interrupted
 * (used-up quota, pause, restart) and entered again, it starts from that state and not from half-written files.
 * @param {RunContext} ctx
 * @param {BuildEnv} env
 * @param {VerifyResult} initial
 * @param {{ maxRounds: number }} options
 * @returns {Promise<{ verify: VerifyResult, rounds: number, reverted: number, problems: string[] }>} `problems`:
 *   changes that could not be undone
 */
export async function repairProject(ctx, env, initial, options) {
  let best = initial;
  let reverted = 0;
  let rounds = 0;
  /** @type {string[]} */
  const problems = [];
  while (!best.ok && rounds < options.maxRounds && problems.length === 0) {
    const targets = pickRepairTargets(env, best.failures, 2);
    if (targets.length === 0) break;
    const round = ++rounds;
    const before = best;
    const safe = await ctx.step(`repair:${round}:checkpoint`, () =>
      takeSafePoint(env.projectDir, targets.map((f) => f.path), `before repair round ${round}`, env.signal));
    const outcome = await ctx.step(`repair:${round}:rewrite`, async () => {
      const blocked = await returnToSafePoint(env.projectDir, safe, env.signal);
      if (blocked) return { verify: before, undone: false, problem: blocked };
      for (const file of targets) {
        const relevant = before.failures.filter((f) => f.files.includes(file.path) || f.files.length === 0).slice(0, 5);
        const failureText = relevant.map((f) => `[${f.check}] ${f.title}\n${f.detail}`).join('\n\n').slice(0, 5000);
        env.log('info', `repair round ${round}: rewriting ${file.path}`);
        await rewriteFile(env, file, failureText, { salt: `project-repair${round}`, purpose: 'build.repair' });
      }
      const after = await verifyProject(env);
      if (!isWorse(after, before)) return { verify: after, undone: false, problem: null };
      env.log('warn', `repair round ${round} made things worse (${after.score} < ${before.score}); restoring the previous state`);
      return { verify: before, undone: true, problem: await returnToSafePoint(env.projectDir, safe, env.signal) };
    });
    best = outcome.verify;
    if (outcome.undone) reverted++;
    if (outcome.problem) problems.push(outcome.problem);
    ctx.progress({ phase: 'repair', detail: `round ${round}: score ${best.score}` });
  }
  return { verify: best, rounds, reverted, problems };
}

/* ─────────────────────────── independent review ─────────────────────────── */

/**
 * Ask the review role for defects and fix the serious ones, keeping a fix only if verification does not get worse.
 * A reviewer that cannot be reached or does not answer in the required form counts as "no opinion".
 * As in `repairProject`, the state before each fix is stored first, so an interrupted fix starts again from there.
 * @param {RunContext} ctx
 * @param {BuildEnv} env
 * @param {VerifyResult} current
 * @param {{ maxRounds: number }} options
 * @returns {Promise<{ verify: VerifyResult, issues: ReviewIssue[], fixed: string[], abstained: boolean, problems: string[] }>}
 */
export async function reviewProject(ctx, env, current, options) {
  /** @type {ReviewIssue[]} */
  const allIssues = [];
  /** @type {string[]} */
  const fixed = [];
  /** @type {string[]} */
  const problems = [];
  let verify = current;
  let abstained = false;
  for (let round = 1; round <= options.maxRounds && problems.length === 0; round++) {
    const checked = verify;
    const review = await ctx.step(`review:${round}:findings`, () => askReviewer(ctx, env, checked, round));
    abstained = abstained || review.abstained;
    allIssues.push(...review.issues);

    /** @type {Map<string, ReviewIssue[]>} */
    const byFile = new Map();
    for (const issue of review.issues) {
      const canFix = issue.severity !== 'low' && env.plan.files.some((f) => f.path === issue.file && f.kind !== 'test');
      if (canFix) byFile.set(issue.file, [...(byFile.get(issue.file) ?? []), issue]);
    }
    let fixes = 0;
    for (const [filePath, issues] of [...byFile.entries()].slice(0, 3)) {
      const file = /** @type {PlanFile} */ (env.plan.files.find((f) => f.path === filePath));
      const before = verify;
      const safe = await ctx.step(`review:${round}:${filePath}:checkpoint`, () =>
        takeSafePoint(env.projectDir, [filePath], `before the review fix of ${filePath}`, env.signal));
      const outcome = await ctx.step(`review:${round}:${filePath}:fix`, async () => {
        const blocked = await returnToSafePoint(env.projectDir, safe, env.signal);
        if (blocked) return { verify: before, kept: false, problem: blocked };
        const findings = issues.map((i) => `- (${i.severity}) ${i.title}: ${i.detail}\n  Fix: ${i.suggestion}`).join('\n');
        const res = await rewriteFile(
          env, file, `A code review found these defects in ${filePath}:\n${findings}`,
          { salt: `review-fix${round}`, purpose: 'build.review-fix' },
        );
        const after = res.ok ? await verifyProject(env) : null;
        if (after && !isWorse(after, before)) return { verify: after, kept: true, problem: null };
        env.log('warn', `review fix for ${filePath} was not kept (it failed its checks or broke something)`);
        return { verify: before, kept: false, problem: await returnToSafePoint(env.projectDir, safe, env.signal) };
      });
      verify = outcome.verify;
      if (outcome.problem) {
        problems.push(outcome.problem);
        break;
      }
      if (outcome.kept) {
        fixed.push(filePath);
        fixes++;
      }
    }
    if (review.abstained || fixes === 0) break;
  }
  return { verify, issues: allIssues, fixed, abstained, problems };
}

/**
 * @param {RunContext} ctx @param {BuildEnv} env @param {VerifyResult} verify @param {number} round
 * @returns {Promise<{ abstained: boolean, issues: ReviewIssue[] }>}
 */
async function askReviewer(ctx, env, verify, round) {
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
  const checks = verify.checks
    .map((c) => `${c.name}: ${c.skipped ? 'skipped' : c.ok ? 'passed' : 'FAILED'}${c.ok ? '' : `\n${c.output.slice(0, 600)}`}`)
    .join('\n');
  try {
    const { value } = await env.llm.completeJson({
      role: 'review',
      messages: reviewMessages({ spec: env.spec, plan: env.plan, files, checks }),
      schema: REVIEW_SCHEMA,
      schemaName: 'review',
      purpose: 'build.review',
      runId: env.runId,
      signal: env.signal,
      cacheSalt: `review#${round}`,
      maxRepairs: 1,
    });
    return { abstained: false, issues: /** @type {{ issues: ReviewIssue[] }} */ (value).issues };
  } catch (err) {
    rethrowIfControl(err);
    if (!(err instanceof ForgeError)) throw err;
    env.log('warn', `the reviewer gave no usable answer (${err.message}); continuing without a review`);
    return { abstained: true, issues: [] };
  }
}
