// @ts-check
/**
 * The independent review and what follows from its findings. How a finding ends is described in `findings.js`; here are
 * the rounds: ask the reviewer, have each file with findings fixed, let objections be judged, and ask whether the fix
 * removed the defect.
 *
 * Requests for one file in one round, besides the ordinary rewriting of a file: at most 2 verdicts for each contested
 * finding (6 in a build), one more version of the file after an objection was turned down, and one question whether the
 * defects are gone.
 *
 * Lessons from earlier projects are a checklist for the reviewer, nothing more: a finding that rests on one needs a
 * quoted line like any other before it can block a project.
 */
import { ForgeError, LlmUnavailableError, rethrowIfControl } from '../core/errors.js';
import { returnToSafePoint, takeSafePoint } from './checkpoints.js';
import {
  MAX_VERDICTS_PER_BUILD, ReviewerAwayError, addFindings, askWhetherResolved, canBlock, codeDigest, isBlocking, judgeFinding, quotesRealCode,
} from './findings.js';
import { describeSuspicion } from './fitted.js';
import { findSuspicions, noteIncidents, readProjectFile } from './generate.js';
import { knownLessonId, reviewLessons } from './lessons.js';
import { OBJECTION_RULES, reviewMessages, reviewSchema } from './prompts.js';
import { isWorse, mayChange, rewriteFile } from './repair.js';
import { verifyProject } from './verify.js';

/**
 * @typedef {import('../types.js').RunContext} RunContext
 * @typedef {import('../types.js').VerifyResult} VerifyResult
 * @typedef {import('../types.js').ReviewIssue} ReviewIssue
 * @typedef {import('../types.js').PlanFile} PlanFile
 * @typedef {import('./generate.js').BuildEnv} BuildEnv
 * @typedef {import('./learn.js').Incident} Incident
 */

/** How findings ended, in the order of the findings. @typedef {{ end: NonNullable<ReviewIssue['end']>, why: string, verdicts: number, judgedCode?: string }} End */
/**
 * @typedef {object} FixOutcome
 * @property {VerifyResult} verify
 * @property {boolean} kept whether a new version of the file was kept
 * @property {string | null} problem a change that could not be undone
 * @property {End[]} ends
 * @property {number} [waitUntil] nothing was decided, because the reviewing model may only answer later (epoch ms)
 */

/**
 * Ask the review role for defects and deal with them, keeping a fix only if verification does not get worse.
 * A reviewer that cannot be reached or does not answer in the required form counts as "no opinion", and a finding that
 * quotes no code of the file it names is a remark (`confirmed: false`): it is passed on but blocks nothing.
 * As in `repairProject`, the state before each fix is stored first, so an interrupted fix starts again from there.
 * @param {RunContext} ctx
 * @param {BuildEnv} env
 * @param {VerifyResult} current
 * @param {{ maxRounds: number }} options
 * @returns {Promise<{ verify: VerifyResult, issues: ReviewIssue[], fixed: string[], abstained: boolean, problems: string[],
 *   incidents: Incident[], verdicts: number }>} `verdicts`: how many independent verdicts were asked for
 */
export async function reviewProject(ctx, env, current, options) {
  /** Every finding once, however many rounds it was reported in. @type {ReviewIssue[]} */
  const issues = [];
  /** @type {Set<string>} */
  const fixed = new Set();
  /** @type {string[]} */
  const problems = [];
  /** @type {Incident[]} */
  const incidents = [];
  let verify = current;
  let abstained = false;
  let verdicts = 0;
  /** Whether there is code that the reviewer has not seen. */
  let isNew = true;
  for (let round = 1; round <= options.maxRounds && problems.length === 0; round++) {
    if (isNew) {
      const checked = verify;
      let review = await ctx.step(`review:${round}:findings`, () => askReviewer(ctx, env, checked, round));
      if (review.retryAt) {
        // A free quota is often used up just here. Waiting once is better than a project that nobody has looked at;
        // waiting for ever would keep the project from a person whose reviewing model is gone.
        await ctx.sleepUntil(`review:${round}`, review.retryAt);
        review = await ctx.step(`review:${round}:findings:again`, () => askReviewer(ctx, env, checked, round));
      }
      abstained = abstained || (review.abstained && round === 1);
      addFindings(issues, review.issues, review.digests ?? {}); // absent in a step that an earlier version of AutoForge has finished
      isNew = false;
    }

    /** @type {Map<string, ReviewIssue[]>} */
    const byFile = new Map();
    for (const issue of issues) {
      const planned = env.plan.files.find((f) => f.path === issue.file);
      if (!planned || issue.severity === 'low' || issue.end === 'resolved' || issue.end === 'dismissed') continue;
      // A test is only written again for a finding that would otherwise keep the project from being verified, and
      // nothing is tried twice for a finding that blocks nothing.
      if (!isBlocking(issue) && (planned.kind === 'test' || issue.why)) continue;
      byFile.set(issue.file, [...(byFile.get(issue.file) ?? []), issue]);
    }
    // Files with a finding that blocks come first, and all of them get their chance.
    const order = [...byFile.entries()].sort(([, a], [, b]) => Number(b.some(isBlocking)) - Number(a.some(isBlocking)));
    for (const [filePath, found] of order.filter(([, list], index) => index < 3 || list.some(isBlocking))) {
      const file = /** @type {PlanFile} */ (env.plan.files.find((f) => f.path === filePath));
      const before = verify;
      const safe = await ctx.step(`review:${round}:${filePath}:checkpoint`, () =>
        takeSafePoint(env.projectDir, mayChange(env, [file]), `before the review fix of ${filePath}`, env.signal));
      const fix = (/** @type {boolean} */ mayWait) => noteIncidents({ ...env, mayWait }, async (own) => {
        const blocked = await returnToSafePoint(env.projectDir, safe, env.signal);
        if (blocked) return { verify: before, kept: false, problem: blocked, ends: [] };
        try {
          return await fixFile(own, file, found, { round, before, safe, allowed: MAX_VERDICTS_PER_BUILD - verdicts });
        } catch (err) {
          if (!(err instanceof ReviewerAwayError)) throw err;
          return { verify: before, kept: false, problem: await returnToSafePoint(env.projectDir, safe, env.signal), ends: [], waitUntil: err.retryAt };
        }
      });
      let outcome = await ctx.step(`review:${round}:${filePath}:fix`, () => fix(true));
      if (outcome.waitUntil && !outcome.problem) {
        // Everything that was answered so far is in the cache of the run, so only the open question is asked again.
        await ctx.sleepUntil(`review:${round}:${filePath}`, outcome.waitUntil);
        outcome = await ctx.step(`review:${round}:${filePath}:fix:again`, () => fix(false));
      }
      incidents.push(...(outcome.incidents ?? []).filter((i) => outcome.kept || i.kind !== 'test rewritten'));
      verify = outcome.verify;
      found.forEach((issue, i) => {
        const end = outcome.ends?.[i]; // absent like `digests`
        if (!end) return;
        verdicts += end.verdicts;
        Object.assign(issue, { end: end.end, why: end.why, resolved: end.end === 'resolved', verdicts: (issue.verdicts ?? 0) + end.verdicts });
        if (end.judgedCode !== undefined) issue.judgedCode = end.judgedCode;
      });
      if (outcome.problem) {
        problems.push(outcome.problem);
        break;
      }
      if (outcome.kept) {
        isNew = true;
        if (outcome.ends?.some((end) => end.end === 'resolved')) fixed.add(filePath);
      }
    }
    if (abstained || (!isNew && !issues.some(isBlocking))) break;
  }
  return { verify, issues, fixed: [...fixed], abstained, problems, incidents, verdicts };
}

/**
 * Have the findings of one file fixed, contested or judged.
 * @param {BuildEnv} env @param {PlanFile} file @param {ReviewIssue[]} issues
 * @param {{ round: number, before: VerifyResult, safe: import('./checkpoints.js').SafePoint, allowed: number }} state `allowed`: verdicts
 * @returns {Promise<FixOutcome>}
 */
async function fixFile(env, file, issues, { round, before, safe, allowed }) {
  const old = safe.files[file.path] ?? '';
  /** @type {End[]} */
  const ends = issues.map((issue) => ({ end: issue.end === 'upheld' ? 'upheld' : 'open', why: issue.end === 'upheld' ? issue.why ?? '' : '', verdicts: 0 }));
  /** @param {number[]} numbers indexes of the findings to fix @param {boolean} mayContest */
  const askForFix = (numbers, mayContest) => {
    const list = numbers.map((n, i) => {
      const issue = issues[n];
      const upheld = ends[n].end === 'upheld' ? `\n   An independent judge has confirmed this: ${ends[n].why}` : issue.why ? `\n   It was tried before: ${issue.why}` : '';
      return `${i + 1}. (${issue.severity}) ${issue.title}: ${issue.detail}${upheld}\n   Fix: ${issue.suggestion}${stillAllowed(env, issue)}`;
    }).join('\n');
    return rewriteFile(env, file, `A code review reported these defects in ${file.path}:\n${list}${mayContest ? `\n\n${OBJECTION_RULES}` : ''}`, {
      salt: `review-fix${round}${mayContest ? '' : '-confirmed'}`, purpose: 'build.review-fix', mayContest: mayContest ? numbers.length : undefined,
    });
  };
  const isUnchanged = () => codeDigest(file.path, old) === codeDigest(file.path, readProjectFile(env.projectDir, file.path));
  const undo = async () => ({ verify: before, kept: false, problem: await returnToSafePoint(env.projectDir, safe, env.signal), ends });

  let open = issues.map((_issue, i) => i);
  let result = await askForFix(open, true);
  // The same code again says the same as an objection: the engineer sees nothing to correct.
  const contested = result.objections?.map(({ number, claim }) => ({ n: number - 1, claim }))
    ?? (result.ok && isUnchanged() ? open.map((n) => ({ n, claim: '' })) : []);
  if (contested.length > 0) {
    let left = allowed;
    for (const { n, claim } of contested) {
      const issue = issues[n];
      if (!canBlock(issue)) {
        ends[n].why = claim ? `contested by the model that should fix it: ${claim}` : 'the model that should fix it changed nothing';
        continue;
      }
      if (ends[n].end === 'upheld') continue; // it was judged already
      const verdict = await judgeFinding(env, issue, old, {
        claim, allowed: left, salt: `${file.path}#${round}#${issue.title}`,
        tests: env.plan.files.filter((f) => f.kind === 'test' && f.dependsOn.includes(file.path)).slice(0, 2)
          .map((f) => ({ path: f.path, content: readProjectFile(env.projectDir, f.path) ?? '' })),
      });
      left -= verdict.calls;
      ends[n] = { end: verdict.end, why: verdict.why, verdicts: verdict.calls, ...(verdict.end === 'dismissed' ? { judgedCode: codeDigest(file.path, old) } : {}) };
    }
    const settled = new Set(contested.map(({ n }) => n).filter((n) => ends[n].end !== 'upheld'));
    open = open.filter((n) => !settled.has(n));
    if (open.length === 0) return undo();
    result = await askForFix(open, false);
  }

  const isChanged = result.ok && !isUnchanged();
  const after = isChanged ? await verifyProject(env) : null;
  if (!after || isWorse(after, before)) {
    env.log('warn', `review fix for ${file.path} was not kept (it failed its checks or broke something)`);
    const why = after ? `a fix made a check fail and was undone (${after.failures.slice(0, 2).map((f) => f.title).join('; ').slice(0, 200)})`
      : result.ok ? 'the code was not changed' : 'no usable fix was written';
    for (const n of open) ends[n].why = [ends[n].why, why].filter(Boolean).join('; ');
    return undo();
  }
  const answers = await askWhetherResolved(env, {
    file: file.path, issues: open.map((n) => issues[n]), before: old, after: readProjectFile(env.projectDir, file.path) ?? '', salt: `${file.path}#${round}`,
  });
  for (const [i, n] of open.entries()) {
    const answer = answers?.[i];
    if (answer?.resolved) ends[n] = { ...ends[n], end: 'resolved', why: answer.reason };
    else {
      const why = answer ? `the code was changed, but the defect is still there: ${answer.reason}` : 'the code was changed, but nobody could confirm that the defect is gone';
      ends[n].why = [ends[n].why, why].filter(Boolean).join('; ');
    }
  }
  // A change that removes none of the defects it was made for is only a risk.
  if (answers && !answers.some((answer) => answer.resolved)) return undo();
  return { verify: after, kept: true, problem: null, ends };
}

/** Whom the fix must not hurt, when the finding rests on a lesson. @param {BuildEnv} env @param {ReviewIssue} issue */
function stillAllowed(env, issue) {
  const lesson = env.lessons?.find((match) => match.lesson.id === issue.lesson)?.lesson;
  return lesson ? `\n   The fix must not be too strict: ${lesson.counterCase}` : '';
}

/**
 * @param {RunContext} ctx @param {BuildEnv} env @param {VerifyResult} verify @param {number} round
 * @returns {Promise<{ abstained: boolean, issues: ReviewIssue[], digests: Record<string, string>, retryAt?: number }>}
 *   `digests`: of the files that the findings are about; `retryAt`: when a model that cannot be reached now may answer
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
  const suspicions = (await findSuspicions(env)).map(describeSuspicion);
  const checks = verify.checks
    .map((c) => `${c.name}: ${c.skipped ? `not run${c.reason ? ` (${c.reason})` : ''}` : c.ok ? 'passed' : 'FAILED'}${c.ok ? '' : `\n${c.output.slice(0, 600)}`}`)
    .join('\n');
  try {
    const { value } = await env.llm.completeJson({
      role: 'review',
      messages: reviewMessages({ spec: env.spec, plan: env.plan, files, checks, stack: env.stack, lessons: checklist, suspicions }),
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
    const digests = Object.fromEntries(issues.map(({ file }) => [file, codeDigest(file, readProjectFile(env.projectDir, file))]));
    return { abstained: false, issues, digests };
  } catch (err) {
    rethrowIfControl(err);
    if (!(err instanceof ForgeError)) throw err;
    if (err instanceof LlmUnavailableError) {
      env.log('warn', `the reviewer cannot be reached (${err.message})`);
      return { abstained: true, issues: [], digests: {}, retryAt: err.retryAt };
    }
    env.log('warn', `the reviewer gave no usable answer (${err.message}); continuing without a review`);
    return { abstained: true, issues: [], digests: {} };
  }
}
