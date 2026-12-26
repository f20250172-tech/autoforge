// @ts-check
/**
 * One attempt at a step: plan, files, all checks, repair, review, and the decision whether it can be kept. Everything
 * happens in a working copy. The whole attempt is one durable step that contains the steps of its work, so a finished
 * attempt is one row to read when the run goes on, and an unfinished one goes on where it was.
 *
 * No loop in here reads a counter from outside the durable steps: a resumed run replays the attempt and has to come to
 * the same decisions.
 */
import fs from 'node:fs';
import { LlmInvalidOutputError, NotFoundError, errorMessage, rethrowIfControl } from '../../core/errors.js';
import { removeDir } from '../../core/fsx.js';
import { withChildScope } from '../../core/proc.js';
import { isPlainObject, safeJsonParse, sha256 } from '../../core/util.js';
import { isBlocking } from '../findings.js';
import { unjudgedText } from '../fitted-opinion.js';
import { readProjectFile } from '../generate.js';
import { isWrittenByForge, listProjectFiles } from '../projects.js';
import { isPathError, withKeys } from '../replan.js';
import { repairProject } from '../repair.js';
import { reviewProject } from '../review.js';
import { withSalt } from '../run-cache.js';
import { buildUnits } from '../scratch.js';
import { newNoticeMemory } from '../tests-notice.js';
import { isGreen, lacksBrowserStart, verifyProject } from '../verify.js';
import { NO_BROWSER_START, accept, digestOfTests, failuresOf } from './accept.js';
import { isPageTest, isStatementTest, topTests } from './check-gate.js';
import { testsThatPassBefore } from './checks.js';
import { LIMITS } from './limits.js';
import { readBytes } from './locks.js';
import { mapText, readMap } from './map.js';
import { openTemp, watchOutside, writtenOutside } from './outside.js';
import { finishedFiles, plannedFiles, statementsOf, twoDigits, writeStepPlan } from './plan.js';
import { copyPlace, isLeftover, memoryPlace, openCopy, removeOldCopies } from './workcopy.js';

/**
 * @typedef {import('../../types.js').RunContext} RunContext
 * @typedef {import('../../types.js').VerifyResult} VerifyResult
 * @typedef {import('../generate.js').BuildEnv} BuildEnv
 * @typedef {import('../learn.js').Incident} Incident
 * @typedef {import('./index.js').StepBase} StepBase
 * @typedef {import('./index.js').StepFeature} StepFeature
 * @typedef {import('./index.js').StepRecord} StepRecord
 * @typedef {import('./index.js').StepOptions} StepOptions
 * @typedef {import('./workcopy.js').Digests} Digests
 * @typedef {Awaited<ReturnType<typeof reviewProject>>} Review
 * @typedef {{ statement?: string, title: string, detail: string }} StepFailure
 *
 * @typedef {object} StepContext env.step: what the checks of a step have to know
 * @property {StepFeature} feature
 * @property {number} number
 * @property {string} projectDir the real project, which is the state before the step; env.projectDir is the copy
 * @property {import('./index.js').KeptFeature[]} kept
 * @property {Record<string, string>} locks
 * @property {string | null} recordDir folder for the record (TEST_RECORD) of the last check, or null
 * @property {string} [lockStore] folder with the texts of the locked tests
 *
 * @typedef {object} Attempt what one attempt came to
 * @property {boolean} ok every check is green, nothing serious was found, and the tests passed twice
 * @property {boolean} mayTryAgain
 * @property {string} why for a person, and for the plan of the next attempt; '' when it is ok
 * @property {StepFailure[]} failures
 * @property {Digests} opened the project when it was copied
 * @property {Digests} accepted the copy when it was accepted; empty when it was not
 * @property {StepRecord['statements']} statements
 * @property {StepRecord['wrote']} wrote
 * @property {VerifyResult | null} verify
 * @property {Review | null} review
 * @property {Incident[]} incidents
 * @property {string[]} notes
 * @property {string[]} problems
 * @property {{ cleared: Record<string, string>, unjudged: Record<string, string> }} judged
 */

/** @param {Pick<BuildEnv, 'projectDir' | 'foundation'>} env @returns {Promise<string[]>} the project's own files */
async function ownFiles({ projectDir, foundation = {} }) {
  return (await listProjectFiles(projectDir)).filter((file) => !Object.hasOwn(foundation, file) && !isWrittenByForge(file));
}

/** Special cases that were judged in earlier steps. @param {string} file @returns {Attempt['judged']} */
function readJudged(file) {
  const stored = safeJsonParse(readBytes(file)?.toString('utf8') ?? '', /** @type {unknown} */ (null));
  const texts = (/** @type {unknown} */ value) => (isPlainObject(value) ? /** @type {Record<string, string>} */ (value) : {});
  return isPlainObject(stored) ? { cleared: texts(stored.cleared), unjudged: texts(stored.unjudged) } : { cleared: {}, unjudged: {} };
}

/**
 * What the builder's functions work with, for a copy of the project as it is now.
 * @param {RunContext} ctx @param {StepBase} base
 * @param {{ dir: string, record: string, feature: StepFeature, number: number }} step
 * @returns {Promise<BuildEnv & { step: StepContext }>}
 */
export async function environment(ctx, base, { dir, record, feature, number }) {
  const { project, stack, spec } = base;
  const memory = memoryPlace(ctx.services.paths, project.slug);
  const delivered = stack.scaffold({ name: project.name, slug: project.slug, spec });
  // What the project was given counts, and not what the installed starter would bring today: it may have been updated.
  /** @type {Record<string, string>} */
  const originals = {};
  for (const file of Object.keys(delivered)) {
    const text = readProjectFile(project.dir, file);
    if (text !== null) originals[file] = text;
  }
  const all = await listProjectFiles(project.dir);
  const judged = readJudged(memory.judged);
  /** @type {BuildEnv & { step: StepContext }} */
  const env = {
    llm: ctx.services.llm, runId: ctx.runId, signal: ctx.signal, projectDir: dir, stack,
    // One feature: nobody is to report the later ones as missing. The statements carry their numbers into every request.
    spec: {
      ...spec, dataModel: [], interfaces: [],
      features: [{ id: feature.id, title: feature.title, description: feature.description, acceptance: statementsOf(feature).map(({ id, text }) => `${id} ${text}`) }],
    },
    plan: { overview: '', testStrategy: '', dependencies: [], files: [] },
    foundation: Object.fromEntries(Object.entries(originals).map(([file, text]) => [file, sha256(text)])), originals,
    lessons: /** @type {BuildEnv['lessons']} */ (base.lessons ?? []),
    known: new Set(all),
    log: (level, message, data) => ctx.log(level, message, data),
    secrets: base.credentials, doubtful: base.doubtful, notice: newNoticeMemory(), browser: base.browser, ...judged,
    step: { feature, number, projectDir: project.dir, kept: base.kept, locks: base.locks, recordDir: record, lockStore: memory.locks },
  };
  env.plan.files = finishedFiles(await ownFiles({ projectDir: project.dir, foundation: env.foundation }), base.kept, project.dir);
  return env;
}

/** @param {number} number @param {number} attempt */
export const keyOf = (number, attempt) => `s${number}.${attempt}:`;

/**
 * @param {RunContext} ctx @param {StepBase} base @param {StepFeature} feature
 * @param {StepOptions & { attempt: number, failed?: string }} options `failed`: why the attempt before was not kept
 * @returns {Promise<Attempt>}
 */
export function runAttempt(ctx, base, feature, options) {
  const key = keyOf(options.number, options.attempt);
  const place = copyPlace(ctx.services.paths, ctx.runId, key.slice(0, -1));
  const own = withSalt(withKeys(ctx, key), key);
  return ctx.step(`${key}stage`, async () => {
    const opened = await own.step('open', async () => {
      await removeOldCopies(ctx.services.paths, ctx.runId, (id) => endOfRun(ctx, id), ctx.services.clock.now());
      for (const old of [place.record, place.tmp, place.outside]) await removeDir(old);
      return openCopy(base.project.dir, place.dir);
    });
    /** @type {Attempt} */
    const nothing = {
      ok: false, mayTryAgain: true, why: '', failures: [], opened, accepted: {}, wrote: [], verify: null, review: null, incidents: [], notes: [], problems: [],
      statements: statementsOf(feature).map((statement) => ({ ...statement, test: null })), judged: { cleared: {}, unjudged: {} },
    };
    if (!fs.existsSync(place.dir)) {
      return { ...nothing, why: `Its working copy is gone (${place.dir}), so what had been built of it is lost.` };
    }
    const outside = (/** @type {string} */ sentence) => ({
      // Its code has shown that it reaches the person's files, so a person decides whether anything of it runs again.
      ...nothing, mayTryAgain: false, why: sentence.length > 1500 ? `${sentence.slice(0, 1460)} … (the rest is in the log)` : sentence, failures: [{ title: 'something was written outside the working copy', detail: sentence }], problems: [sentence],
    });
    const before = writtenOutside(place);
    if (before) return outside(before);
    const watch = await watchOutside(ctx, base.project, key.slice(0, -1));
    const temp = openTemp(place.tmp);
    try {
      const result = await withChildScope({ env: temp.env, onStart: watch.onStart, onEnd: watch.onEnd }, () => work(own, base, feature, options, place, nothing));
      const sentence = await watch.settle();
      return sentence ? outside(sentence) : result;
    } catch (err) {
      const sentence = await watch.settle(); // also for a run that is cancelled or paused here
      rethrowIfControl(err);
      if (sentence) return outside(sentence);
      // The plan could not be carried out, or there is none. Everything else that is thrown here ends a run today as well.
      if (!(err instanceof LlmInvalidOutputError) && !isPathError(err)) throw err;
      ctx.log('warn', `attempt ${options.attempt} at ${feature.id} ended early: ${errorMessage(err)}`);
      return { ...nothing, why: errorMessage(err) };
    } finally {
      await temp.close();
    }
  });
}

/** For `removeOldCopies`. @param {RunContext} ctx @param {string} id @returns {number | 'gone' | 'open'} */
function endOfRun(ctx, id) {
  try {
    const run = ctx.services.engine.getRun(id);
    return ['succeeded', 'failed', 'cancelled'].includes(run.status) ? run.finishedAt ?? run.updatedAt : 'open';
  } catch (err) {
    if (err instanceof NotFoundError) return 'gone';
    throw err;
  }
}

/**
 * @param {RunContext} ctx with the keys and the answers of this attempt
 * @param {StepBase} base @param {StepFeature} feature @param {StepOptions & { attempt: number, failed?: string }} options
 * @param {{ dir: string, record: string }} place @param {Attempt} nothing
 * @returns {Promise<Attempt>}
 */
async function work(ctx, base, feature, options, place, nothing) {
  const { number } = options;
  const tell = (/** @type {string} */ detail, /** @type {number} */ percent) => ctx.progress({ phase: 'step', percent, detail: `${feature.id} ${feature.title}: ${detail}` });
  const env = await environment(ctx, base, { ...place, feature, number });
  fs.mkdirSync(place.record, { recursive: true });

  tell('looking at what exists', 12);
  const memory = memoryPlace(ctx.services.paths, base.project.slug);
  const { map, text } = await ctx.step('map', async () => {
    const found = await readMap(env, { kept: base.kept, recordDir: fs.existsSync(memory.record) ? memory.record : null });
    return { map: { routes: found.routes }, text: mapText(found, LIMITS.mapChars) };
  });

  tell('planning', 14);
  const existing = env.plan.files.map((file) => file.path);
  const facts = {
    number: twoDigits(number), feature, existing, foundation: env.foundation ?? {}, locks: base.locks, routes: map.routes,
    required: base.stack.requiredFiles.filter((file) => !existing.includes(file.path)),
  };
  const plan = await ctx.step('plan', () => writeStepPlan(ctx, facts, { spec: base.spec, stack: base.stack, kept: base.kept, map: text, failed: options.failed }));
  if (options.planGate) {
    const body = [plan.overview, '', ...plan.files.map((file) => `- \`${file.path}\` (new): ${file.purpose}`), ...plan.changes.map((change) => `- \`${change.path}\` (changed): ${change.what}`)].join('\n');
    const answer = /** @type {{ approved?: boolean, comment?: string }} */ (await ctx.human('gate:plan', { kind: 'approval', title: `Approve the plan for "${feature.title}"?`, body }));
    if (answer.approved !== true) {
      const comment = answer.comment?.trim() ?? '';
      return { ...nothing, mayTryAgain: comment !== '', why: comment ? `A person did not approve the plan: ${comment}` : 'A person did not approve the plan.' };
    }
  }

  const files = plannedFiles(plan, facts, base.project.dir);
  const mine = files.map((file) => file.path);
  const unfit = mine.filter(isLeftover);
  if (unfit.length > 0) return { ...nothing, why: `The plan has files with names that are never part of a project (${unfit.join(', ')}). Give them other names.` };
  env.own = new Set(mine);
  env.known = new Set([...env.known, ...mine]);
  env.plan = { overview: plan.overview, testStrategy: '', dependencies: [], files: [...env.plan.files.filter((file) => !mine.includes(file.path)), ...files] };
  // Whoever is shown the rules of the stack sees what exists as well: every request for a file, a repair or a review.
  env.stack = { ...base.stack, conventions: text ? `${base.stack.conventions}\n\nWHAT EXISTS in this project already (finished; use exactly these names)\n${text}` : base.stack.conventions };

  const generation = await buildUnits(ctx, env);
  /** @type {Attempt} */
  const so = { ...nothing, incidents: [...generation.incidents] };
  const done = (/** @type {Partial<Attempt>} */ more) => ({
    ...so, ...more, judged: { cleared: env.cleared ?? {}, unjudged: env.unjudged ?? {} }, wrote: writtenFiles(ctx, env),
  });
  const failed = (/** @type {string} */ intro, /** @type {StepFailure[]} */ failures, /** @type {Partial<Attempt>} */ more = {}) => done({
    ...more, ok: false, failures: failures.slice(0, 5), why: whyText(intro, failures),
  });

  tell('running its tests on the state before the step', 77);
  let early = await ctx.step('before', async () => ({ ...await testsThatPassBefore(env), tests: digestOfTests(env) }));
  if (early.all) return failed(ALL_TRUE_BEFORE, []);

  tell('running every check', 78);
  const first = await ctx.step('verify:initial', () => verifyProject(env));
  ctx.log('info', `${feature.id}: ${isGreen(first) ? 'all checks pass' : `${first.failures.length} failure(s)`}`);
  const repaired = isGreen(first) ? { verify: first, rounds: 0, reverted: 0, problems: [], incidents: [], notes: [] }
    : await repairProject(ctx, env, first, { maxRounds: options.maxRepairRounds });
  so.verify = repaired.verify;
  so.incidents.push(...repaired.incidents);
  so.notes = [...repaired.notes];
  so.problems = [...repaired.problems];
  /** Another plan starts no browser, and costs a whole set of requests. @param {VerifyResult} verify */
  const withoutBrowser = (verify) => failed(NO_BROWSER_START, failuresOf(verify), { mayTryAgain: false });
  if (repaired.problems.length === 0 && lacksBrowserStart(repaired.verify)) return withoutBrowser(repaired.verify);
  if (!isGreen(repaired.verify) || repaired.problems.length > 0) {
    const rounds = `after ${repaired.rounds} repair round${repaired.rounds === 1 ? '' : 's'}`;
    return failed(`These checks still failed ${rounds}`, [...repaired.problems.map((problem) => ({ title: problem, detail: '' })), ...failuresOf(repaired.verify)]);
  }

  tell('independent review', 88);
  const review = options.maxReviewRounds > 0 ? await reviewProject(ctx, env, repaired.verify, { maxRounds: options.maxReviewRounds }) : NO_REVIEW(repaired.verify);
  so.review = review;
  so.verify = review.verify;
  so.incidents.push(...review.incidents);
  so.problems.push(...review.problems);
  const serious = review.issues.filter(isBlocking);
  if (review.problems.length === 0 && lacksBrowserStart(review.verify)) return withoutBrowser(review.verify);
  if (review.problems.length > 0 || !isGreen(review.verify)) {
    return failed('A change of the review could not be undone', [...review.problems.map((problem) => ({ title: problem, detail: '' })), ...failuresOf(review.verify)]);
  }
  if (serious.length > 0) {
    return failed('The independent review found a serious defect that was not resolved', serious.map((issue) => ({ title: `${issue.title} (${issue.file})`, detail: issue.detail })));
  }

  tell('running the tests a second time', 93);
  const decision = await ctx.step('accept', () => accept(env, nothing.opened, writtenFiles(ctx, env).length === env.own?.size));
  so.notes.push(...decision.notes);
  if (decision.failures.length > 0) return failed(decision.intro, decision.failures, decision.noBrowserStart ? { mayTryAgain: false } : {});
  if (decision.verify) so.verify = decision.verify;
  // A test that was written again since then may be one that says nothing.
  if (early.tests !== decision.tests) early = await ctx.step('before:again', async () => ({ ...await testsThatPassBefore(env), tests: digestOfTests(env) }));
  if (early.all) return failed(ALL_TRUE_BEFORE, []);

  so.notes.push(...so.verify?.told ?? []);
  const unjudged = unjudgedText(env);
  if (unjudged) so.notes.push(`Not reviewed completely: ${unjudged}.`);
  return done({
    ok: true, accepted: decision.accepted,
    statements: statementsOf(feature).map((statement) => ({ ...statement, test: testOf(env, statement.id), ...(early.passing.includes(statement.id) ? { alreadyTrue: true } : {}) })),
  });
}

const ALL_TRUE_BEFORE = 'Every test of this step already passes without the step, so the tests do not show that it does anything. A test must do what its '
  + 'statement says and fail as long as the software cannot do it';
const NO_REVIEW = (/** @type {VerifyResult} */ verify) => ({
  verify, issues: [], fixed: [], abstained: true, reason: 'the review is switched off for this build (0 review rounds)', unseen: [], problems: [], incidents: [], verdicts: 0,
});

/** The file that stands for a statement: the test on the page, when there is one. @param {BuildEnv} env @param {string} id */
function testOf(env, id) {
  const has = [...env.own ?? []].filter((file) => isStatementTest(file) && topTests(readProjectFile(env.projectDir, file) ?? '').some((test) => test.id === id));
  return has.find(isPageTest) ?? has[0] ?? null;
}

/** @param {string} intro @param {StepFailure[]} failures @returns {string} at most 1500 characters */
function whyText(intro, failures) {
  const said = failures.slice(0, 5).map(({ title, detail }) => {
    // The first line of a failed test only names the file.
    const lines = detail.split('\n').map((line) => line.trim()).filter((line) => line !== '' && !/^(?:at |test\/\S+$|test\/\S+:\d+$)/.test(line));
    return `- ${title.slice(0, 200)}${lines.length > 0 ? `: ${lines.slice(0, 3).join(' ').slice(0, 260)}` : ''}`;
  });
  return (said.length > 0 ? `${intro}:\n${said.join('\n')}` : `${intro}.`).slice(0, 1500);
}

/**
 * Which model wrote the version of each file that is there now. Every step that has files written stores the digest of
 * each version, so a version that was undone or put back is told apart from the one that stayed.
 * @param {RunContext} ctx @param {BuildEnv} env
 * @returns {StepRecord['wrote']}
 */
function writtenFiles(ctx, env) {
  /** @type {import('../generate.js').Wrote[]} */
  const versions = ctx.services.engine.listSteps(ctx.runId).filter((step) => step.status === 'done')
    .flatMap(({ result }) => (isPlainObject(result) && Array.isArray(result.wrote) ? /** @type {any[]} */ (result.wrote) : []));
  return [...env.own ?? []].sort().flatMap((file) => {
    const text = readProjectFile(env.projectDir, file);
    const version = text === null ? undefined : versions.findLast((one) => one.path === file && one.digest === sha256(text));
    return text === null || !version ? [] : [{ path: file, lines: text.split('\n').length, model: version.model }];
  });
}

