// @ts-check
/**
 * The bounded repair loop with regression control. A model proposes changes; whether they are kept is decided by
 * running every check again. The independent review is in `review.js`.
 *
 * Two failures have a way of their own before anything is repaired: code that looks fitted to a test gets a second
 * opinion (`fitted-opinion.js`), and a file that no test notices gets tests (`cover.js`).
 *
 * While one step of the work is built (`env.step`), only the files of the step are rewritten, one in each round, chosen by
 * the kind of failure, and rounds are compared by the number of what fails (`steps/check-rounds.js`).
 *
 * Files of a tested foundation are never repaired: a failure that points into one has its cause in the project's own
 * files, and the model is told so.
 */
import { adjudicate, objectionRejected, rewriteKeepingTests, rewriteTest } from './adjudicate.js';
import { returnToSafePoint, takeSafePoint } from './checkpoints.js';
import { coverUntestedFiles } from './cover.js';
import { askAboutSpecialCases } from './fitted-opinion.js';
import { foundationNote, isFoundationFile } from './foundation.js';
import { dependencyContext, findFittedFiles, generateFile, isSubject, noteIncidents, readProjectFile, specialCaseKey } from './generate.js';
import { HELD_BACK_CHECK } from './held-back.js';
import { fileLessons } from './lessons.js';
import { repairMessages, sourceFileMessages, testFileMessages } from './prompts.js';
import { isStatementTest } from './steps/check-gate.js';
import { failingCount, failureKey } from './steps/check-target.js';
import { createStepRounds } from './steps/check-rounds.js';
import { stepTestMessages } from './steps/prompts.js';
import { NOTICE_CHECK } from './tests-notice.js';
import { FITTED_CHECK, isGreen, lacksBrowserStart, verifyProject } from './verify.js';

export { isBlocking, quotesRealCode } from './findings.js';

/**
 * @typedef {import('../types.js').RunContext} RunContext
 * @typedef {import('../types.js').VerifyResult} VerifyResult
 * @typedef {import('../types.js').Failure} Failure
 * @typedef {import('../types.js').PlanFile} PlanFile
 * @typedef {import('./generate.js').BuildEnv} BuildEnv
 * @typedef {import('./learn.js').Incident} Incident
 */

/** @param {VerifyResult} result @param {string[]} checks */
const countFailures = (result, checks) => result.failures.filter((f) => checks.includes(f.check)).length;

/** Planned test files that are missing or cannot be used. @param {VerifyResult} result */
const countBadTestFiles = (result) =>
  result.failures.filter((f) => (f.check === 'files' || f.ownFault) && f.files.some((p) => p.startsWith('test/'))).length;

/**
 * Whether a change made the project worse and has to be undone.
 * @param {VerifyResult} after @param {VerifyResult} before
 * @param {boolean} [byCount] for one step of the work: compare the number of what fails and not the share of all tests
 * @returns {boolean}
 */
export function isWorse(after, before, byCount = false) {
  if (isGreen(after)) return false;
  if (isGreen(before)) return true;
  // A test that is finally written may fail and so lower the score, and so may one whose answer is no longer written
  // into the code. That reveals a defect; it does not cause one.
  const basics = ['syntax', 'smoke'];
  const reveals = countBadTestFiles(after) < countBadTestFiles(before)
    || countFailures(after, [FITTED_CHECK]) < countFailures(before, [FITTED_CHECK]);
  if (reveals && countFailures(after, basics) <= countFailures(before, basics)) return false;
  // Untested files come to light once the other checks pass. That is progress, unless they were measured before.
  const wasMeasured = before.checks.some((c) => c.name === NOTICE_CHECK && !c.skipped);
  const lasting = ['files', 'secrets', FITTED_CHECK, ...(wasMeasured ? [NOTICE_CHECK] : [])];
  return countFailures(after, lasting) > countFailures(before, lasting) || (byCount ? failingCount(after) > failingCount(before) : after.score < before.score);
}

/** A model that keeps its special case twice after being told so will not give it up in the next round. */
const MAX_FITTED_ROUNDS = 2;
/** Answers that are kept back are described without their values. What two rounds do not find, a third only guesses. */
const MAX_HELD_BACK_ROUNDS = 2;

/* ─────────────────────────── repair loop ─────────────────────────── */

/**
 * The defects that checks name for one file, without their line numbers, which move when the file is rewritten.
 * @param {VerifyResult} result @param {string} file
 * @returns {string[]} sorted
 */
export const namedLines = (result, file) => result.failures.flatMap((f) => f.lines?.[file] ?? [])
  .map((line) => line.replace(/^([^\s:]+):\d+: /, '$1: ')).sort();

/** Checks that blame the named file itself. Only these allow rewriting a test: a failing test may be right. */
const isFileCheck = (/** @type {string} */ check) => ['files', 'syntax', 'secrets', FITTED_CHECK].includes(check);

/** Files for one round when a check names them line by line. Then each request is about certain defects. */
const MAX_NAMED_TARGETS = 6;

/**
 * Choose the files to rewrite for a set of failures: those that a check names line by line, or else those most often
 * implicated.
 * @param {BuildEnv} env @param {Failure[]} failures @param {number} max of the files that are only implicated
 * @param {ReadonlySet<string>} [stuck] files that were rewritten for the lines a check names and still show the same
 *   lines: the other failures must not wait for them (a page calls an address that the server lacks). They get their
 *   turn again as soon as nothing else offers a target (`repairProject` empties the set then)
 * @returns {PlanFile[]}
 */
export function pickRepairTargets(env, failures, max, stuck = new Set()) {
  /** @type {Map<string, number>} */
  const votes = new Map();
  const isOpen = (/** @type {string} */ file) => !stuck.has(file);
  const isNamed = failures.some((f) => f.lines && f.files.some(isOpen));
  for (const f of failures) {
    if (isNamed && !f.lines) continue; // the next round has fewer failures to choose from
    if (f.check === NOTICE_CHECK) continue; // nothing is wrong with the file: its tests are missing
    const own = isFileCheck(f.check) || f.ownFault === true;
    for (const file of f.files.filter(isOpen)) {
      const planned = env.plan.files.find((p) => p.path === file);
      if (!planned || isFoundationFile(env, file) || (planned.kind === 'test' && !own)) continue;
      votes.set(file, (votes.get(file) ?? 0) + (own ? 3 : 1));
    }
  }
  return [...votes.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, isNamed ? MAX_NAMED_TARGETS : max)
    .map(([p]) => /** @type {PlanFile} */ (env.plan.files.find((f) => f.path === p)));
}

/**
 * What a model is told about the failures of a file. A list of its defects is complete, however long it is: what is cut
 * off would only come back in the next round.
 * @param {Failure[]} failures @param {string} file @param {(failure: Failure) => boolean} [concerns] which of them are about the file
 */
function describeFailures(failures, file, concerns = (f) => f.files.includes(file) || f.files.length === 0) {
  const relevant = failures.filter(concerns);
  const listed = relevant.flatMap(({ check, title, lines }) => (lines?.[file] ? [`[${check}] ${title}\n${lines[file].join('\n')}`] : []));
  const others = relevant.filter((f) => !f.lines).slice(0, 5).map((f) => `[${f.check}] ${f.title}\n${f.detail}`).join('\n\n').slice(0, 5000);
  return [...listed, others].filter(Boolean).join('\n\n');
}

/**
 * What a repair round has put right, for the lessons of this build. What still fails is seen at the end of the build.
 * @param {VerifyResult} before @param {VerifyResult} after @param {PlanFile[]} targets
 * @returns {Incident[]}
 */
function solvedFailures(before, after, targets) {
  const key = (/** @type {Failure} */ { check, title }) => `${check}|${title}`;
  const left = new Set(after.failures.map(key));
  return before.failures.filter((failure) => !left.has(key(failure))).slice(0, 4).flatMap((failure) => {
    const file = targets.find((target) => failure.files.includes(target.path));
    if (!file) return [];
    return [{ kind: /** @type {const} */ ('repair'), file: file.path, text: `[${failure.check}] ${failure.title}\n${failure.detail.split('\n').slice(0, 6).join('\n')}` }];
  });
}

/** Planned tests of a file that exist; while a step is built only its own, because the others are finished. @param {BuildEnv} env @param {PlanFile} file @returns {PlanFile[]} */
function testsOf(env, file) {
  return env.plan.files.filter((p) => p.kind === 'test' && p.dependsOn.includes(file.path) && (!env.own || env.own.has(p.path))
    && readProjectFile(env.projectDir, p.path) !== null);
}

/**
 * Files that rewriting `files` can change: a test may be corrected on the way.
 * @param {BuildEnv} env @param {PlanFile[]} files @returns {string[]}
 */
export function mayChange(env, files) {
  return [...new Set(files.flatMap((f) => [f, ...(f.kind === 'test' ? [] : testsOf(env, f))]).map((f) => f.path))];
}

/**
 * Have a model write a file again because of `failure`. When the model objects to a test instead, an independent
 * reviewer decides; a test that is found at fault is corrected, otherwise the file is written without the objection.
 * @param {BuildEnv} env @param {PlanFile} file @param {string} failure
 * @param {{ salt: string, purpose: string, mayContest?: number }} options `mayContest`: how many findings of the review
 *   `failure` holds that the model may call wrong
 * @returns {Promise<import('./generate.js').GenerateResult>}
 */
export async function rewriteFile(env, file, failure, options) {
  const { spec, stack, plan } = env;
  /** @param {string} why @param {{ salt: string, mayDispute: boolean }} how */
  const write = (why, how) => {
    if (file.kind !== 'test') return ask(why, how);
    return rewriteKeepingTests(env, file, { reason: why, decidedBy: options.purpose === 'build.review-fix' ? 'the review' : 'the checks' },
      (complaint, again) => ask([why, complaint].filter(Boolean).join('\n\n'), { ...how, salt: `${how.salt}${again}` }));
  };
  /** @param {string} why @param {{ salt: string, mayDispute: boolean }} how */
  const ask = (why, how) => {
    const exists = readProjectFile(env.projectDir, file.path) !== null;
    const tests = testsOf(env, file).map((t) => ({ path: t.path, content: readProjectFile(env.projectDir, t.path) ?? '' }));
    return generateFile(
      env,
      file,
      (feedback) => {
        const reason = [foundationNote(env, why), why, feedback].filter(Boolean).join('\n\n');
        const dependencies = dependencyContext(env, file.dependsOn, { fullBudgetChars: 8000 });
        if (file.kind === 'test') {
          const subjects = plan.files.filter((p) => isSubject(p) && file.dependsOn.includes(p.path));
          const current = readProjectFile(env.projectDir, file.path) ?? undefined;
          // A statement test of a step may only do what a user can do; the general form would ask it to import modules.
          if (env.step && isStatementTest(file.path)) return stepTestMessages(env, file, { dependencies, current, feedback: reason, lessons: fileLessons(env, file) });
          return testFileMessages({ spec, stack, plan, file, subjects, dependencies, current, feedback: reason });
        }
        const context = { spec, stack, plan, file, dependencies, tests, mayDispute: how.mayDispute };
        if (!exists) return sourceFileMessages({ ...context, lessons: fileLessons(env, file), feedback: reason });
        return repairMessages({ ...context, failure: reason, current: readProjectFile(env.projectDir, file.path) ?? '' });
      },
      { purpose: options.purpose, salt: how.salt, mayDispute: how.mayDispute, mayContest: options.mayContest, maxAttempts: 2 },
    );
  };

  const tests = file.kind === 'test' ? [] : testsOf(env, file);
  const first = await write(failure, { salt: options.salt, mayDispute: tests.length > 0 });
  if (!first.dispute) return first;
  const verdict = await adjudicate(env, file, tests, { failure, claim: first.dispute, salt: `${options.salt}#${file.path}` });
  if (verdict.fault !== 'test') {
    return write(`${objectionRejected(verdict, first.dispute)}\n\n${failure}`, { salt: `${options.salt}-objection-rejected`, mayDispute: false });
  }
  // The file may have been right all along, unless the reason to write it again lies in the file itself.
  const isFitted = (await findFittedFiles(env)).some((hit) => hit.file === file.path && !Object.hasOwn(env.unjudged ?? {}, specialCaseKey(hit)));
  const corrected = await rewriteTest(env, file, verdict, `${options.salt}-adjudicated`);
  if (!corrected.ok) return corrected;
  if (!isFitted && options.purpose !== 'build.review-fix') return corrected;
  return write(
    `${failure}\n\nThe test ${verdict.test.path} was wrong and has been corrected: ${verdict.reason}`,
    { salt: `${options.salt}-after-correction`, mayDispute: false },
  );
}

/**
 * A test of the running step keeps failing whatever is written: an independent reviewer decides whether the test or the
 * file is wrong, and a wrong test is corrected.
 * @param {BuildEnv} env @param {PlanFile} file @param {string} testFile @param {string} failure @param {number} round
 * @returns {Promise<{ settled: boolean, note: string }>} `settled`: the test was corrected, so the file waits for the
 *   next check
 */
async function judgeTest(env, file, testFile, failure, round) {
  const test = env.plan.files.find((planned) => planned.path === testFile);
  if (!test) return { settled: false, note: '' };
  const salt = `project-repair${round}-doubt`;
  const verdict = await adjudicate(env, file, [test], { failure, failingFile: testFile, salt: `${salt}#${file.path}` });
  if (verdict.fault === 'test') {
    const corrected = await rewriteTest(env, file, verdict, salt);
    if (corrected.ok) return { settled: true, note: '' };
  }
  return { settled: false, note: verdict.fault === 'implementation' ? `An independent reviewer has compared the test with the specification and holds that the test is right: ${verdict.reason}\n\n` : '' };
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
 * @returns {Promise<{ verify: VerifyResult, rounds: number, reverted: number, problems: string[], incidents: Incident[], notes: string[] }>}
 *   `problems`: changes that could not be undone; `incidents`: wrong tests and the like that came to light; `notes`:
 *   why files are still without tests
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
  /** @type {Set<string>} */
  const stuck = new Set();
  /** Rounds in which nothing but a special case for a test was left to repair. */
  let fittedRounds = 0;
  let heldBackRounds = 0;
  /** Set once tests for untested files were asked for. @type {string[] | null} */
  let notes = null;
  const step = env.step ? createStepRounds(env) : null;
  const has = (/** @type {string} */ check) => best.failures.some((f) => f.check === check);
  for (;;) {
    if (has(FITTED_CHECK) && await askAboutSpecialCases(ctx, env)) {
      best = await ctx.step(`fitted:verify:${env.opinions?.calls}`, () => verifyProject(env));
    }
    if (isGreen(best) || problems.length > 0) break;
    if (lacksBrowserStart(best)) break; // not a defect of any file, and what else failed may come from it
    if (best.failures.every((f) => f.check === NOTICE_CHECK)) {
      if (options.maxRounds === 0 || notes) break;
      const covered = await coverUntestedFiles(ctx, env, best.failures.flatMap((f) => f.files));
      notes = covered.notes;
      incidents.push(...covered.incidents);
      if (covered.added === 0) break;
      best = await ctx.step('cover:verify', () => verifyProject(env));
      continue;
    }
    if (rounds >= options.maxRounds) break;
    if (best.failures.every((f) => f.check === FITTED_CHECK) && ++fittedRounds > MAX_FITTED_ROUNDS) break;
    if (best.failures.every((f) => f.check === HELD_BACK_CHECK) && ++heldBackRounds > MAX_HELD_BACK_ROUNDS) break;
    if (step?.isAtAnEnd()) break;
    // Kept with the run: the choice reads files, and these are others when the loop is repeated after a pause.
    const choice = step ? await ctx.step(`repair:${rounds + 1}:target`, async () => step.choose(best.failures)) : null;
    let targets = choice ? env.plan.files.filter((file) => file.path === choice.target) : pickRepairTargets(env, best.failures, 2, stuck);
    if (!step && targets.length === 0 && stuck.size > 0) {
      // Nothing else is failing: the rounds that are left belong to the files that were set aside.
      stuck.clear();
      targets = pickRepairTargets(env, best.failures, 2, stuck);
    }
    if (targets.length === 0) break;
    const round = ++rounds;
    const before = best;
    const safe = await ctx.step(`repair:${round}:checkpoint`, () =>
      takeSafePoint(env.projectDir, mayChange(env, targets), `before repair round ${round}`, env.signal));
    const outcome = await ctx.step(`repair:${round}:rewrite`, () => noteIncidents(env, async (own) => {
      const blocked = await returnToSafePoint(env.projectDir, safe, env.signal);
      if (blocked) return { verify: before, undone: false, problem: blocked, worse: '' };
      for (const file of targets) {
        const about = describeFailures(before.failures, file.path, choice ? (f) => choice.about.includes(failureKey(f)) : undefined);
        let failureText = `${history}${about}`;
        if (choice?.doubted) {
          const verdict = await judgeTest(own, file, choice.doubted, about, round);
          if (verdict.settled) continue;
          failureText = `${verdict.note}${failureText}`;
        }
        env.log('info', `repair round ${round}: rewriting ${file.path}`);
        await rewriteFile(own, file, failureText, { salt: `project-repair${round}`, purpose: 'build.repair' });
      }
      const after = await verifyProject(env);
      if (!isWorse(after, before, step !== null)) return { verify: after, undone: false, problem: null, worse: '' };
      env.log('warn', `repair round ${round} made things worse (${step ? `${failingCount(before)} failed before, now ${failingCount(after)}` : `${after.score} < ${before.score}`}); restoring the previous state`);
      const worse = after.failures.slice(0, 3).map((f) => f.title).join('; ').slice(0, 600);
      return { verify: before, undone: true, problem: await returnToSafePoint(env.projectDir, safe, env.signal), worse };
    }));
    incidents.push(...(outcome.incidents ?? []).filter((i) => !outcome.undone || i.kind !== 'test rewritten'));
    if (!outcome.undone && !outcome.problem) incidents.push(...solvedFailures(before, outcome.verify, targets));
    // A file whose named lines are the same after its rewrite waits while another failure offers a target (see
    // pickRepairTargets). Not after a round that was undone: then the lines are the same only because the old state
    // came back, and the rewrite itself may have been right.
    for (const { path: file } of outcome.undone ? [] : targets) {
      const was = namedLines(before, file);
      if (was.length > 0 && was.join('\n') === namedLines(outcome.verify, file).join('\n')) stuck.add(file);
    }
    if (choice) step?.note(before.failures, outcome.verify.failures, choice);
    best = outcome.verify;
    if (outcome.undone) reverted++;
    history = outcome.undone
      ? `Repair round ${round} was undone, because it made things worse: ${outcome.worse}\nFind another way.\n\n`
      : `Repair round ${round} did not solve this completely.\n\n`;
    if (outcome.problem) problems.push(outcome.problem);
    ctx.progress({ phase: 'repair', detail: step ? `round ${round}: ${failingCount(best)} failed` : `round ${round}: score ${best.score}` });
  }
  return { verify: best, rounds, reverted, problems, incidents, notes: notes ?? [] };
}
