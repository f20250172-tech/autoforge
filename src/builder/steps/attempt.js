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
import path from 'node:path';
import { LlmInvalidOutputError, errorMessage, rethrowIfControl } from '../../core/errors.js';
import { removeDir } from '../../core/fsx.js';
import { isPlainObject, safeJsonParse, sha256 } from '../../core/util.js';
import { PAGES_NOT_TRIED } from '../browser.js';
import { isBlocking } from '../findings.js';
import { unjudgedText } from '../fitted-opinion.js';
import { restoreFoundation } from '../foundation.js';
import { readProjectFile } from '../generate.js';
import { listProjectFiles } from '../projects.js';
import { isPathError, withKeys } from '../replan.js';
import { repairProject } from '../repair.js';
import { reviewProject } from '../review.js';
import { withSalt } from '../run-cache.js';
import { WRITTEN_BY_FORGE, buildUnits, describeTestRun } from '../scratch.js';
import { runNodeTests } from '../test-run.js';
import { newNoticeMemory } from '../tests-notice.js';
import { isGreen, verifyProject } from '../verify.js';
import { isPageTest, isStatementTest, topTests } from './check-gate.js';
import { testsThatPassBefore } from './checks.js';
import { LIMITS } from './limits.js';
import { digestOf, readBytes, restoreLocks } from './locks.js';
import { mapText, readMap } from './map.js';
import { finishedFiles, plannedFiles, statementsOf, twoDigits, writeStepPlan } from './plan.js';
import { compareTrees, copyPlace, digestTree, memoryPlace, openCopy } from './workcopy.js';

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
  return (await listProjectFiles(projectDir)).filter((file) => !Object.hasOwn(foundation, file) && !WRITTEN_BY_FORGE.includes(file) && file !== 'README.md');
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
      await removeDir(place.record);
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
    try {
      return await work(own, base, feature, options, place, nothing);
    } catch (err) {
      rethrowIfControl(err);
      // The plan could not be carried out, or there is none. Everything else that is thrown here ends a run today as well.
      if (!(err instanceof LlmInvalidOutputError) && !isPathError(err)) throw err;
      ctx.log('warn', `attempt ${options.attempt} at ${feature.id} ended early: ${errorMessage(err)}`);
      return { ...nothing, why: errorMessage(err) };
    }
  });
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
  if (review.problems.length > 0 || !isGreen(review.verify)) {
    return failed('A change of the review could not be undone', [...review.problems.map((problem) => ({ title: problem, detail: '' })), ...failuresOf(review.verify)]);
  }
  if (serious.length > 0) {
    return failed('The independent review found a serious defect that was not resolved', serious.map((issue) => ({ title: `${issue.title} (${issue.file})`, detail: issue.detail })));
  }

  tell('running the tests a second time', 93);
  const decision = await ctx.step('accept', () => accept(env, nothing.opened));
  so.notes.push(...decision.notes);
  if (decision.failures.length > 0) return failed(decision.intro, decision.failures);
  if (decision.verify) so.verify = decision.verify;
  // A test that was written again since then may be one that says nothing.
  if (early.tests !== decision.tests) early = await ctx.step('before:again', async () => ({ ...await testsThatPassBefore(env), tests: digestOfTests(env) }));
  if (early.all) return failed(ALL_TRUE_BEFORE, []);

  const unjudged = unjudgedText(env);
  if (unjudged) so.notes.push(`Not reviewed completely: ${unjudged}.`);
  return done({
    ok: true, accepted: decision.accepted,
    statements: statementsOf(feature).map((statement) => ({ ...statement, test: testOf(env, statement.id), ...(early.passing.includes(statement.id) ? { alreadyTrue: true } : {}) })),
  });
}

/** For all tests of the project, with a page test for every feature; the same as in every check of a step. */
const TESTS_MS = 480_000;
const ALL_TRUE_BEFORE = 'Every test of this step already passes without the step, so the tests do not show that it does anything. A test must do what its '
  + 'statement says and fail as long as the software cannot do it';
const NO_REVIEW = (/** @type {VerifyResult} */ verify) => ({
  verify, issues: [], fixed: [], abstained: true, reason: 'the review is switched off for this build (0 review rounds)', unseen: [], problems: [], incidents: [], verdicts: 0,
});

/** @param {BuildEnv} env @returns {string} */
const digestOfTests = (env) => sha256([...env.own ?? []].filter(isStatementTest).sort().map((file) => readProjectFile(env.projectDir, file) ?? '').join('\0'));

/** The file that stands for a statement: the test on the page, when there is one. @param {BuildEnv} env @param {string} id */
function testOf(env, id) {
  const has = [...env.own ?? []].filter((file) => isStatementTest(file) && topTests(readProjectFile(env.projectDir, file) ?? '').some((test) => test.id === id));
  return has.find(isPageTest) ?? has[0] ?? null;
}

/** @param {VerifyResult} verify @returns {StepFailure[]} */
function failuresOf(verify) {
  const failures = verify.failures.map(({ check, title, detail }) => {
    const statement = /^(F\d+\.\d+)\b/.exec(title)?.[1];
    return { ...(statement ? { statement } : {}), title: statement || check === 'tests' ? title : `[${check}] ${title}`, detail: detail.slice(0, 1500) };
  });
  const silent = verify.checks.filter((check) => (!check.ok || check.skipped) && !verify.failures.some((failure) => failure.check === check.name) && check.reason !== PAGES_NOT_TRIED);
  return failures.length > 0 ? failures : silent.map((check) => ({ title: `[${check.name}] ${check.skipped ? 'could not be checked' : 'failed'}`, detail: check.reason ?? check.output.slice(0, 600) }));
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
 * The last word about the copy: only the step's own files differ from the project, and the tests pass once more.
 * @param {BuildEnv & { step: StepContext }} env @param {Digests} opened
 * @returns {Promise<{ intro: string, failures: StepFailure[], notes: string[], accepted: Digests, tests: string, verify: VerifyResult | null }>}
 */
async function accept(env, opened) {
  /** @type {string[]} */
  const notes = [];
  const result = (/** @type {string} */ intro, /** @type {StepFailure[]} */ failures, /** @type {Digests} */ accepted = {}, /** @type {VerifyResult | null} */ verify = null) =>
    ({ intro, failures, notes, accepted, tests: digestOfTests(env), verify });
  // What the software or a test wrote into the folder while it ran is not part of the step.
  const tidied = await tidy(env, opened);
  /** @type {VerifyResult | null} */
  let verify = null;
  if (tidied.length > 0) {
    notes.push(`Running the software or its tests had changed files that do not belong to this step (${tidied.slice(0, 5).join(', ')}). They were put back, and everything was checked again.`);
    verify = await verifyProject(env);
    if (!isGreen(verify)) return result('Without files that its tests had left behind, these checks failed', failuresOf(verify));
  }
  const tests = (await listProjectFiles(env.projectDir)).filter((file) => /^test\/[^/]+\.test\.js$/.test(file) || (Object.hasOwn(env.foundation ?? {}, file) && /^test\/.+\.test\.js$/.test(file)));
  const run = await runNodeTests(env.projectDir, tests, { signal: env.signal, timeoutMs: TESTS_MS, browser: env.browser });
  if (!run.ok) {
    const failures = run.summary.failures.map(({ name, file, error }) => {
      const statement = /^(F\d+\.\d+)\b/.exec(name)?.[1];
      return { ...(statement ? { statement } : {}), title: name, detail: `${file}\n${error}`.slice(0, 1500) };
    });
    return result('The tests passed once and failed the second time, so they do not always pass', failures.length > 0 ? failures : [{ title: run.problems.join('; '), detail: describeTestRun(run).slice(0, 1500) }]);
  }
  const again = await tidy(env, opened);
  if (tidied.length > 0 && again.length > 0) {
    return result('Running the software or its tests changes files of the project every time', again.slice(0, 5).map((file) => ({ title: file, detail: 'Nothing may write into the folder of the project. A test that needs a file creates it in a temporary directory.' })));
  }
  return result('', [], await digestTree(env.projectDir), verify);
}

/**
 * Put back every file that is not of this step, and remove files that nobody planned.
 * @param {BuildEnv & { step: StepContext }} env @param {Digests} opened
 * @returns {Promise<string[]>} what was put back or removed
 */
async function tidy(env, opened) {
  restoreFoundation(env);
  restoreLocks(env);
  const { added, changed, removed } = compareTrees(opened, await digestTree(env.projectDir));
  /** @type {string[]} */
  const tidied = [];
  const isOther = (/** @type {string} */ file) => !env.own?.has(file) && !Object.hasOwn(env.step.locks, file);
  for (const file of added.filter(isOther)) {
    fs.rmSync(path.join(env.projectDir, file), { force: true });
    tidied.push(file);
  }
  for (const file of [...changed, ...removed].filter(isOther)) {
    const text = readBytes(path.join(env.step.projectDir, file));
    // Otherwise a person has changed it meanwhile, and the promotion says so.
    if (!text || digestOf(text) !== opened[file]) continue;
    fs.mkdirSync(path.dirname(path.join(env.projectDir, file)), { recursive: true });
    fs.writeFileSync(path.join(env.projectDir, file), text);
    tidied.push(file);
  }
  return tidied;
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

