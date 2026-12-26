// @ts-check
/**
 * Tests for source files that no test notices (`tests-notice.js`). The model that writes tests gets the file and is asked
 * for a test file of its own for it; existing tests are left alone. The new tests are kept only when they pass with the
 * real code and fail with the switched-off one.
 *
 * Tests that fail with the real code are not kept either: either they are wrong or the code is, and both would need a
 * person or a verdict. Their message is noted for the report, because it may name a defect.
 *
 * Cost: at most `ROUNDS_PER_FILE` rounds for a file and `MAX_ROUNDS` for a build, each with at most two requests.
 */
import fs from 'node:fs';
import { resolveInside } from '../core/fsx.js';
import { dependencyContext, generateFile, noteIncidents } from './generate.js';
import { fileLessons } from './lessons.js';
import { listProjectFiles } from './projects.js';
import { testFileMessages } from './prompts.js';
import { runNodeTests } from './test-run.js';
import { measure } from './tests-notice.js';

/**
 * @typedef {import('./generate.js').BuildEnv} BuildEnv
 * @typedef {import('../types.js').PlanFile} PlanFile
 */

const ROUNDS_PER_FILE = 2;
const MAX_ROUNDS = 12;
const MEASURE_MS = 60_000;

/** @param {PlanFile} file @returns {PlanFile} the test file to write */
function testFileFor(file) {
  const name = file.path.replace(/\.m?js$/, '').replace(/[^\w.-]+/g, '-');
  return {
    path: `test/${name}.functions.test.js`, kind: 'test', purpose: `Tests of what ${file.path} exports.`, exports: [], dependsOn: [file.path],
    approxLines: 60, covers: file.covers,
  };
}

/**
 * @param {import('../types.js').RunContext} ctx @param {BuildEnv} env the plan gets the test files that are kept
 * @param {string[]} untested project-relative files
 * @returns {Promise<{ added: number, notes: string[], incidents: import('./learn.js').Incident[] }>}
 */
export async function coverUntestedFiles(ctx, env, untested) {
  /** @type {string[]} */
  const notes = [];
  /** @type {import('./learn.js').Incident[]} */
  const incidents = [];
  let added = 0;
  let rounds = 0;
  for (const file of env.plan.files.filter((f) => untested.includes(f.path))) {
    const test = testFileFor(file);
    let why = '';
    if (rounds >= MAX_ROUNDS) why = `No tests were asked for, because a build has at most ${MAX_ROUNDS} rounds for this.`;
    for (let round = 1; round <= ROUNDS_PER_FILE && rounds < MAX_ROUNDS; round++) {
      rounds++;
      const complaint = why;
      const outcome = await ctx.step(`cover:${file.path}:${round}`, () => noteIncidents(env, (own) => writeTests(own, file, test, complaint, round)));
      incidents.push(...outcome.incidents);
      why = outcome.why;
      if (why !== '') continue;
      env.plan.files.push(test);
      env.known.add(test.path);
      env.own?.add(test.path); // it belongs to the step that is running
      added++;
      break;
    }
    if (why !== '') notes.push(`${file.path} is still without tests that notice broken code. ${why.replace(/\s+/g, ' ').slice(0, 500)}`);
  }
  return { added, notes, incidents };
}

/**
 * @param {BuildEnv} env @param {PlanFile} file @param {PlanFile} test @param {string} complaint about the round before
 * @param {number} round
 * @returns {Promise<{ why: string }>} why the tests were not kept, '' when they were
 */
async function writeTests(env, file, test, complaint, round) {
  const target = resolveInside(env.projectDir, test.path);
  const refuse = (/** @type {string} */ why) => {
    fs.rmSync(target, { force: true });
    env.log('info', `new tests for ${file.path} were not kept: ${why.split('\n')[0]}`);
    return { why };
  };
  fs.rmSync(target, { force: true }); // of a round that was interrupted
  const reason = `No existing test fails when ${file.path} is broken. Write tests that call what it exports and compare the results with `
    + `what the specification asks for. The module exists and is shown above.${complaint ? `\n\nYour previous tests were not kept. ${complaint}` : ''}`;
  const written = await generateFile(
    env,
    test,
    (feedback) => testFileMessages({
      spec: env.spec, stack: env.stack, plan: env.plan, file: test, subjects: [file], dependencies: dependencyContext(env, [file.path, ...file.dependsOn]),
      lessons: fileLessons(env, test), feedback: [reason, feedback].filter(Boolean).join('\n\n'),
    }),
    { purpose: 'build.test', salt: `cover${round}`, maxAttempts: 2 },
  );
  if (!written.ok) return refuse(`No usable test file was written: ${written.problems.join('; ')}`);
  const run = await runNodeTests(env.projectDir, [test.path], { signal: env.signal, timeoutMs: 60_000, browser: env.browser });
  if (!run.ok) {
    const failed = run.summary.failures.slice(0, 3).map((f) => `"${f.name}": ${f.error}`).join('\n');
    return refuse(`New tests failed with the real code, so either they or ${file.path} are wrong:\n${failed || run.problems.join('; ')}`);
  }
  const withNewTest = { ...env, plan: { ...env.plan, files: [...env.plan.files, test] } };
  const measured = await measure(withNewTest, file.path, await listProjectFiles(env.projectDir), MEASURE_MS, run);
  if (measured.state === 'unnoticed' || measured.state === 'only values') return refuse(`New tests passed although every function of ${file.path} was switched off, so they check nothing it does.`);
  return { why: '' };
}
