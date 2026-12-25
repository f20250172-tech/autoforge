// @ts-check
/**
 * The bounded repair loop with regression control, and the independent review. A model proposes changes; whether they
 * are kept is decided by running every check again.
 *
 * Files of a tested foundation are never repaired: a failure that points into one has its cause in the project's own
 * files, and the model is told so. Lessons from earlier projects are a checklist for the reviewer, nothing more: a
 * finding that rests on one needs a quoted line like any other before it can block a project.
 */
import { ForgeError, LlmUnavailableError, rethrowIfControl } from '../core/errors.js';
import { adjudicate, objectionRejected, rewriteTest } from './adjudicate.js';
import { returnToSafePoint, takeSafePoint } from './checkpoints.js';
import { foundationNote, isFoundationFile } from './foundation.js';
import { dependencyContext, findFittedFiles, generateFile, noteIncidents, readProjectFile } from './generate.js';
import { codeOnly, scanText } from './js-text.js';
import { fileLessons, knownLessonId, reviewLessons } from './lessons.js';
import { repairMessages, reviewSchema, reviewMessages, sourceFileMessages, testFileMessages } from './prompts.js';
import { FITTED_CHECK, verifyProject } from './verify.js';

/**
 * @typedef {import('../types.js').RunContext} RunContext
 * @typedef {import('../types.js').VerifyResult} VerifyResult
 * @typedef {import('../types.js').Failure} Failure
 * @typedef {import('../types.js').ReviewIssue} ReviewIssue
 * @typedef {import('../types.js').PlanFile} PlanFile
 * @typedef {import('./generate.js').BuildEnv} BuildEnv
 * @typedef {import('./learn.js').Incident} Incident
 */

/** @param {VerifyResult} result @param {string[]} checks */
const countFailures = (result, checks) => result.failures.filter((f) => checks.includes(f.check)).length;

/** Planned test files that are missing or worthless. @param {VerifyResult} result */
const countBadTestFiles = (result) =>
  result.failures.filter((f) => (f.check === 'files' || f.ownFault) && f.files.some((p) => p.startsWith('test/'))).length;

/**
 * Whether a change made the project worse and has to be undone.
 * @param {VerifyResult} after @param {VerifyResult} before
 * @returns {boolean}
 */
export function isWorse(after, before) {
  if (after.ok) return false;
  if (before.ok) return true;
  // A test that is finally written may fail and so lower the score, and so may one whose answer is no longer written
  // into the code. That reveals a defect; it does not cause one.
  const basics = ['syntax', 'smoke'];
  const reveals = countBadTestFiles(after) < countBadTestFiles(before)
    || countFailures(after, [FITTED_CHECK]) < countFailures(before, [FITTED_CHECK]);
  if (reveals && countFailures(after, basics) <= countFailures(before, basics)) return false;
  const lasting = ['files', 'secrets', FITTED_CHECK];
  return countFailures(after, lasting) > countFailures(before, lasting) || after.score < before.score;
}

/* ─────────────────────────── repair loop ─────────────────────────── */

/** Checks that blame the named file itself. Only these allow rewriting a test: a failing test may be right. */
const FILE_CHECKS = ['files', 'syntax', 'secrets', FITTED_CHECK];

/**
 * Choose the files to rewrite for a set of failures: those most often implicated.
 * @param {BuildEnv} env @param {Failure[]} failures @param {number} max
 * @returns {PlanFile[]}
 */
export function pickRepairTargets(env, failures, max) {
  /** @type {Map<string, number>} */
  const votes = new Map();
  for (const f of failures) {
    const own = FILE_CHECKS.includes(f.check) || f.ownFault === true;
    for (const file of f.files) {
      const planned = env.plan.files.find((p) => p.path === file);
      if (!planned || isFoundationFile(env, file) || (planned.kind === 'test' && !own)) continue;
      votes.set(file, (votes.get(file) ?? 0) + (own ? 3 : 1));
    }
  }
  return [...votes.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, max)
    .map(([p]) => /** @type {PlanFile} */ (env.plan.files.find((f) => f.path === p)));
}

/** Planned tests of a file that exist. @param {BuildEnv} env @param {PlanFile} file @returns {PlanFile[]} */
function testsOf(env, file) {
  return env.plan.files.filter((p) => p.kind === 'test' && p.dependsOn.includes(file.path) && readProjectFile(env.projectDir, p.path) !== null);
}

/**
 * Files that rewriting `files` can change: a test may be corrected on the way.
 * @param {BuildEnv} env @param {PlanFile[]} files @returns {string[]}
 */
function mayChange(env, files) {
  return [...new Set(files.flatMap((f) => [f, ...(f.kind === 'test' ? [] : testsOf(env, f))]).map((f) => f.path))];
}

/**
 * Have a model write a file again because of `failure`. When the model objects to a test instead, an independent
 * reviewer decides; a test that is found at fault is corrected, otherwise the file is written without the objection.
 * @param {BuildEnv} env @param {PlanFile} file @param {string} failure
 * @param {{ salt: string, purpose: string }} options
 * @returns {Promise<import('./generate.js').GenerateResult>}
 */
async function rewriteFile(env, file, failure, options) {
  const { spec, stack, plan } = env;
  /** @param {string} why @param {{ salt: string, mayDispute: boolean }} how */
  const write = (why, how) => {
    const exists = readProjectFile(env.projectDir, file.path) !== null;
    const tests = testsOf(env, file).map((t) => ({ path: t.path, content: readProjectFile(env.projectDir, t.path) ?? '' }));
    return generateFile(
      env,
      file,
      (feedback) => {
        const reason = [foundationNote(env, why), why, feedback].filter(Boolean).join('\n\n');
        const dependencies = dependencyContext(env, file.dependsOn, { fullBudgetChars: 8000 });
        if (file.kind === 'test') {
          const subjects = plan.files.filter((p) => p.kind === 'source' && file.dependsOn.includes(p.path));
          const current = readProjectFile(env.projectDir, file.path) ?? undefined;
          return testFileMessages({ spec, stack, plan, file, subjects, dependencies, current, feedback: reason });
        }
        const context = { spec, stack, plan, file, dependencies, tests, mayDispute: how.mayDispute };
        if (!exists) return sourceFileMessages({ ...context, lessons: fileLessons(env, file), feedback: reason });
        return repairMessages({ ...context, failure: reason, current: readProjectFile(env.projectDir, file.path) ?? '' });
      },
      { purpose: options.purpose, salt: how.salt, mayDispute: how.mayDispute, maxAttempts: 2 },
    );
  };

  const tests = file.kind === 'test' ? [] : testsOf(env, file);
  const first = await write(failure, { salt: options.salt, mayDispute: tests.length > 0 });
  if (!first.dispute) return first;
  const verdict = await adjudicate(env, file, tests, { failure, claim: first.dispute, salt: `${options.salt}#${file.path}` });
  if (verdict.fault !== 'test') {
    return write(`${objectionRejected(verdict, first.dispute)}\n\n${failure}`, { salt: `${options.salt}-objection-rejected`, mayDispute: false });
  }
  const corrected = await rewriteTest(env, file, verdict, `${options.salt}-adjudicated`);
  if (!corrected.ok) return corrected;
  // The file may have been right all along, unless the reason to write it again lies in the file itself.
  const stillFitted = (await findFittedFiles(env)).some((hit) => hit.file === file.path);
  if (!stillFitted && options.purpose !== 'build.review-fix') return corrected;
  return write(
    `${failure}\n\nThe test ${verdict.test.path} was wrong and has been corrected: ${verdict.reason}`,
    { salt: `${options.salt}-after-correction`, mayDispute: false },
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
 * @returns {Promise<{ verify: VerifyResult, rounds: number, reverted: number, problems: string[], incidents: Incident[] }>}
 *   `problems`: changes that could not be undone; `incidents`: wrong tests and the like that came to light
 */
export async function repairProject(ctx, env, initial, options) {
  let best = initial;
  let reverted = 0;
  let rounds = 0;
  /** @type {string[]} */
  const problems = [];
  /** @type {Incident[]} */
  const incidents = [];
  /** What earlier rounds tried in vain, so that no round repeats the request of the one before. */
  let history = '';
  while (!best.ok && rounds < options.maxRounds && problems.length === 0) {
    const targets = pickRepairTargets(env, best.failures, 2);
    if (targets.length === 0) break;
    const round = ++rounds;
    const before = best;
    const safe = await ctx.step(`repair:${round}:checkpoint`, () =>
      takeSafePoint(env.projectDir, mayChange(env, targets), `before repair round ${round}`, env.signal));
    const outcome = await ctx.step(`repair:${round}:rewrite`, () => noteIncidents(env, async (own) => {
      const blocked = await returnToSafePoint(env.projectDir, safe, env.signal);
      if (blocked) return { verify: before, undone: false, problem: blocked, worse: '' };
      for (const file of targets) {
        const relevant = before.failures.filter((f) => f.files.includes(file.path) || f.files.length === 0).slice(0, 5);
        const failureText = `${history}${relevant.map((f) => `[${f.check}] ${f.title}\n${f.detail}`).join('\n\n').slice(0, 5000)}`;
        env.log('info', `repair round ${round}: rewriting ${file.path}`);
        await rewriteFile(own, file, failureText, { salt: `project-repair${round}`, purpose: 'build.repair' });
      }
      const after = await verifyProject(env);
      if (!isWorse(after, before)) return { verify: after, undone: false, problem: null, worse: '' };
      env.log('warn', `repair round ${round} made things worse (${after.score} < ${before.score}); restoring the previous state`);
      const worse = after.failures.slice(0, 3).map((f) => f.title).join('; ').slice(0, 600);
      return { verify: before, undone: true, problem: await returnToSafePoint(env.projectDir, safe, env.signal), worse };
    }));
    incidents.push(...(outcome.incidents ?? []));
    best = outcome.verify;
    if (outcome.undone) reverted++;
    history = outcome.undone
      ? `Repair round ${round} was undone, because it made things worse: ${outcome.worse}\nFind another way.\n\n`
      : `Repair round ${round} did not solve this completely.\n\n`;
    if (outcome.problem) problems.push(outcome.problem);
    ctx.progress({ phase: 'repair', detail: `round ${round}: score ${best.score}` });
  }
  return { verify: best, rounds, reverted, problems, incidents };
}

/* ─────────────────────────── independent review ─────────────────────────── */

/** Shorter quotes occur in every file and prove nothing. */
const MIN_QUOTE_CHARS = 8;

/**
 * Whether the reviewer talks about code that is really there. Weak models report defects of files they never saw.
 * @param {ReviewIssue} issue @param {string | undefined} content of the file as the reviewer saw it
 * @returns {boolean}
 */
export function quotesRealCode(issue, content) {
  if (content === undefined) return false;
  const flat = (/** @type {string} */ text) => text.replace(/\s+/g, '');
  const code = flat(content);
  const inText = [...`${issue.title}\n${issue.detail}`.matchAll(/`([^`\n]{12,400})`/g)].map((m) => m[1]);
  return [issue.quote ?? '', ...inText].some((quote) => {
    // Parts may be left out with "..."; every part that is quoted has to be there.
    const parts = quote.replace(/^\s*```\w*|```\s*$/g, '').split(/\.{3}|…/).map(flat).filter((part) => part !== '');
    const longest = Math.max(0, ...parts.map((part) => part.length));
    return longest >= MIN_QUOTE_CHARS && /[^\w.-]/.test(parts.join(' ').trim()) && parts.every((part) => code.includes(part));
  });
}

/**
 * Whether two versions of a file differ in more than layout and, in JavaScript, comments.
 * @param {string} file @param {string | null} a @param {string | null} b
 */
function differsInCode(file, a, b) {
  const essence = (/** @type {string | null} */ text) => {
    if (text === null || !/\.(?:js|mjs|cjs)$/.test(file)) return text?.replace(/\s+/g, '');
    const strings = scanText(text).filter((t) => t.type !== 'comment').map((t) => t.value);
    return JSON.stringify([codeOnly(text).replace(/\s+/g, ''), strings]);
  };
  return essence(a) !== essence(b);
}

/**
 * Ask the review role for defects and fix the serious ones, keeping a fix only if verification does not get worse.
 * A reviewer that cannot be reached or does not answer in the required form counts as "no opinion", and a finding that
 * quotes no code of the file it names is a remark (`confirmed: false`): it is passed on but blocks nothing.
 * As in `repairProject`, the state before each fix is stored first, so an interrupted fix starts again from there.
 * @param {RunContext} ctx
 * @param {BuildEnv} env
 * @param {VerifyResult} current
 * @param {{ maxRounds: number }} options
 * @returns {Promise<{ verify: VerifyResult, issues: ReviewIssue[], fixed: string[], abstained: boolean, problems: string[],
 *   incidents: Incident[] }>}
 */
export async function reviewProject(ctx, env, current, options) {
  /** @type {ReviewIssue[]} */
  const allIssues = [];
  /** @type {string[]} */
  const fixed = [];
  /** @type {string[]} */
  const problems = [];
  /** @type {Incident[]} */
  const incidents = [];
  let verify = current;
  let abstained = false;
  for (let round = 1; round <= options.maxRounds && problems.length === 0; round++) {
    const checked = verify;
    let review = await ctx.step(`review:${round}:findings`, () => askReviewer(ctx, env, checked, round));
    if (review.retryAt) {
      // A free quota is often used up just here. Waiting once is better than a project that nobody has looked at;
      // waiting for ever would keep the project from a person whose reviewing model is gone.
      await ctx.sleepUntil(`review:${round}`, review.retryAt);
      review = await ctx.step(`review:${round}:findings:again`, () => askReviewer(ctx, env, checked, round));
    }
    abstained = abstained || review.abstained;
    const found = review.issues.map((issue) => ({ ...issue, resolved: false }));
    allIssues.push(...found);

    /** @type {Map<string, ReviewIssue[]>} */
    const byFile = new Map();
    for (const issue of found) {
      const planned = env.plan.files.find((f) => f.path === issue.file);
      // A test is only written again for a finding that would otherwise keep the project from being verified.
      const canFix = planned && issue.severity !== 'low' && (planned.kind !== 'test' || isBlocking(issue));
      if (canFix) byFile.set(issue.file, [...(byFile.get(issue.file) ?? []), issue]);
    }
    let fixes = 0;
    // Files with a finding that blocks come first, and all of them get their chance.
    const order = [...byFile.entries()].sort(([, a], [, b]) => Number(b.some(isBlocking)) - Number(a.some(isBlocking)));
    for (const [filePath, issues] of order.filter(([, list], index) => index < 3 || list.some(isBlocking))) {
      const file = /** @type {PlanFile} */ (env.plan.files.find((f) => f.path === filePath));
      const before = verify;
      const safe = await ctx.step(`review:${round}:${filePath}:checkpoint`, () =>
        takeSafePoint(env.projectDir, mayChange(env, [file]), `before the review fix of ${filePath}`, env.signal));
      const outcome = await ctx.step(`review:${round}:${filePath}:fix`, () => noteIncidents(env, async (own) => {
        const blocked = await returnToSafePoint(env.projectDir, safe, env.signal);
        if (blocked) return { verify: before, kept: false, problem: blocked };
        const findings = issues.map((i) => `- (${i.severity}) ${i.title}: ${i.detail}\n  Fix: ${i.suggestion}${stillAllowed(env, i)}`).join('\n');
        const res = await rewriteFile(
          own, file, `A code review found these defects in ${filePath}:\n${findings}`,
          { salt: `review-fix${round}`, purpose: 'build.review-fix' },
        );
        // The same code again is no fix, however well it passes.
        const changed = res.ok && differsInCode(filePath, safe.files[filePath] ?? null, readProjectFile(env.projectDir, filePath));
        const after = changed ? await verifyProject(env) : null;
        if (after && !isWorse(after, before)) return { verify: after, kept: true, problem: null };
        env.log('warn', `review fix for ${filePath} was not kept (it failed its checks or broke something)`);
        return { verify: before, kept: false, problem: await returnToSafePoint(env.projectDir, safe, env.signal) };
      }));
      incidents.push(...(outcome.incidents ?? []));
      verify = outcome.verify;
      if (outcome.problem) {
        problems.push(outcome.problem);
        break;
      }
      if (outcome.kept) {
        fixed.push(filePath);
        for (const issue of issues) issue.resolved = true;
        fixes++;
      }
    }
    if (review.abstained || fixes === 0) break;
  }
  return { verify, issues: allIssues, fixed, abstained, problems, incidents };
}

/** Whom the fix must not hurt, when the finding rests on a lesson. @param {BuildEnv} env @param {ReviewIssue} issue */
function stillAllowed(env, issue) {
  const lesson = env.lessons?.find((match) => match.lesson.id === issue.lesson)?.lesson;
  return lesson ? `\n  The fix must not be too strict: ${lesson.counterCase}` : '';
}

/**
 * A serious finding about code that is really there keeps a project from being verified until it is resolved.
 * @param {ReviewIssue} issue
 */
export function isBlocking(issue) {
  return issue.severity === 'high' && issue.confirmed === true && issue.resolved !== true;
}

/**
 * @param {RunContext} ctx @param {BuildEnv} env @param {VerifyResult} verify @param {number} round
 * @returns {Promise<{ abstained: boolean, issues: ReviewIssue[], retryAt?: number }>} `retryAt`: when a model that
 *   cannot be reached now may answer
 */
async function askReviewer(ctx, env, verify, round) {
  /** @type {Array<{ path: string, content: string }>} */
  const files = [];
  const lessons = env.lessons ?? [];
  const checklist = reviewLessons(env);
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
      messages: reviewMessages({ spec: env.spec, plan: env.plan, files, checks, stack: env.stack, lessons: checklist }),
      schema: reviewSchema(checklist !== ''),
      schemaName: 'review',
      purpose: 'build.review',
      runId: env.runId,
      signal: env.signal,
      cacheSalt: `review#${round}`,
      maxRepairs: 1,
    });
    const issues = /** @type {{ issues: ReviewIssue[] }} */ (value).issues.map(({ lesson: named, ...issue }) => {
      const file = issue.file.replace(/\\/g, '/').replace(/^\.\//, '');
      const lesson = knownLessonId(named, lessons);
      return { ...issue, file, ...(lesson ? { lesson } : {}), confirmed: quotesRealCode(issue, files.find((f) => f.path === file)?.content) };
    });
    return { abstained: false, issues };
  } catch (err) {
    rethrowIfControl(err);
    if (!(err instanceof ForgeError)) throw err;
    if (err instanceof LlmUnavailableError) {
      env.log('warn', `the reviewer cannot be reached (${err.message})`);
      return { abstained: true, issues: [], retryAt: err.retryAt };
    }
    env.log('warn', `the reviewer gave no usable answer (${err.message}); continuing without a review`);
    return { abstained: true, issues: [] };
  }
}
