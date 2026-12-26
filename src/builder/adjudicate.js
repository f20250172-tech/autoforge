// @ts-check
/**
 * What happens when a test cannot be satisfied: an independent model decides whether the test or the implementation is
 * wrong, and only a test that was found at fault is written again. The way here is either a model that objects to a
 * test, or repairs that keep failing.
 *
 * The new version of a test file must still hold every test that was not named, or one wrong verdict would be enough to
 * get rid of all of them. That is checked here by name, and what was changed is noted for the report.
 */
import { ForgeError, rethrowIfControl } from '../core/errors.js';
import { dependencyContext, generateFile, isSubject, readProjectFile, writeProjectFile } from './generate.js';
import { codeOnly, scanText } from './js-text.js';
import { ADJUDICATE_SCHEMA, adjudicateMessages, testFileMessages } from './prompts.js';
import { isStatementTest } from './steps/check-gate.js';
import { stepTestMessages } from './steps/prompts.js';

/**
 * @typedef {import('../types.js').PlanFile} PlanFile
 * @typedef {import('./generate.js').BuildEnv} BuildEnv
 * @typedef {import('./generate.js').GenerateResult} GenerateResult
 */

/**
 * @typedef {object} Verdict
 * @property {'test' | 'implementation' | 'undecided'} fault `undecided`: the reviewer gave no usable answer
 * @property {string} reason
 * @property {PlanFile} test the test in question
 * @property {string[]} [tests] names of the tests that are wrong; everything else in the file has to stay
 */

/**
 * @param {BuildEnv} env
 * @param {PlanFile} file the implementation
 * @param {PlanFile[]} tests the tests it has to pass (at least one)
 * @param {{ failure: string, failingFile?: string, claim?: string, salt: string }} dispute `claim`: the objection of
 *   the model that should have repaired the implementation
 * @returns {Promise<Verdict>}
 */
export async function adjudicate(env, file, tests, dispute) {
  const claim = dispute.claim ?? '';
  const named = tests.find((t) => claim.includes(t.path) || claim.includes(t.path.split('/').at(-1) ?? t.path));
  const test = named ?? tests.find((t) => t.path === dispute.failingFile) ?? tests[0];
  try {
    const { value } = await env.llm.completeJson({
      role: 'review',
      messages: adjudicateMessages({
        spec: env.spec,
        subject: file,
        source: readProjectFile(env.projectDir, file.path) ?? '',
        test: { path: test.path, content: readProjectFile(env.projectDir, test.path) ?? '' },
        failure: dispute.failure.slice(0, 3000),
        claim,
        stack: env.stack,
      }),
      schema: ADJUDICATE_SCHEMA,
      schemaName: 'verdict',
      purpose: 'build.adjudicate',
      runId: env.runId,
      signal: env.signal,
      cacheSalt: `adjudicate#${dispute.salt}`,
      maxRepairs: 1,
    });
    const { fault, reason, tests: names = [] } = /** @type {{ fault: 'test' | 'implementation', reason: string, tests?: string[] }} */ (value);
    if (fault === 'test') env.incidents?.push({ kind: 'wrong test', file: test.path, text: reason });
    env.log('info', `${file.path}: the reviewer blames the ${fault === 'test' ? `test ${test.path}` : 'implementation'}: ${reason}`);
    const content = readProjectFile(env.projectDir, test.path) ?? '';
    const isNamed = testNames(content).some((name) => names.includes(name) || reason.includes(name));
    return { fault, reason, test, tests: isNamed ? names : disputedTests(content, dispute) };
  } catch (err) {
    rethrowIfControl(err);
    if (!(err instanceof ForgeError)) throw err;
    env.log('warn', `${file.path}: the reviewer could not decide (${err.message}); keeping the tests as they are`);
    return { fault: 'undecided', reason: '', test };
  }
}

/**
 * The tests that a verdict is about when it names none: those that the objection names, but only as far as they really
 * fail. The model that objects is the one that has to satisfy them, so its word alone is not enough.
 * @param {string} content of the test file @param {{ failure: string, claim?: string }} dispute @returns {string[]}
 */
function disputedTests(content, { failure, claim = '' }) {
  return testNames(content).filter((name) => plain(failure).includes(name) && plain(claim).includes(name));
}

/**
 * Names of the test cases in a file, as they are written: `test('…')`, `it('…')` and subtests `t.test('…')`.
 * @param {string} content @returns {string[]}
 */
export function testNames(content) {
  const tokens = scanText(content);
  const code = codeOnly(content, tokens);
  return [...new Set(tokens.filter(({ type, start }) => (type === 'string' || type === 'template')
    && /(?:(?<![\w$.])(?:test|it)(?:\.\w+)?|\b\w+\.test)\s*\(\s*$/.test(code.slice(Math.max(0, start - 60), start))).map(({ value }) => plain(value)))];
}
const plain = (/** @type {string} */ name) => name.replace(/\s+/g, ' ').trim();

/**
 * Tests that the new version of a file has lost, although nobody said that they are wrong.
 * @param {string} before @param {string} after @param {{ reason: string, tests?: string[] }} why
 * @returns {string[]}
 */
export function lostTests(before, after, { reason, tests = [] }) {
  const kept = new Set(testNames(after));
  const named = tests.map((name) => plain(name).replace(/^["'`]|["'`]$/g, ''));
  return testNames(before).filter((name) => !kept.has(name) && !named.includes(name) && !(name.length > 3 && plain(reason).includes(name)));
}

/**
 * Write a test file again without losing a test on the way: a version that lacks one is refused and asked for once
 * more, then the old file stays.
 * @param {BuildEnv} env @param {PlanFile} test
 * @param {{ reason: string, tests?: string[], decidedBy: string }} why
 * @param {(complaint: string | undefined, salt: string) => Promise<GenerateResult>} write
 * @returns {Promise<GenerateResult>}
 */
export async function rewriteKeepingTests(env, test, why, write) {
  const before = readProjectFile(env.projectDir, test.path);
  if (before === null) return write(undefined, '');
  /** @type {string | undefined} */
  let complaint;
  for (const salt of ['', '-keep']) {
    const result = await write(complaint, salt);
    const after = readProjectFile(env.projectDir, test.path);
    const lost = after === null || after === before ? [] : lostTests(before, after, why);
    if (lost.length === 0) {
      if (result.ok && after !== null && after !== before) {
        const kept = new Set(testNames(after));
        env.incidents?.push({
          kind: 'test rewritten', file: test.path, text: why.reason, decidedBy: why.decidedBy,
          tests: why.tests?.length ? why.tests : testNames(before).filter((name) => !kept.has(name)),
        });
      }
      return result;
    }
    writeProjectFile(env.projectDir, test.path, before);
    complaint = `Your new version of ${test.path} was refused, because these tests are missing in it: ${lost.map((name) => JSON.stringify(name)).join(', ')}. `
      + 'Nobody said that they are wrong. Write the file again with all of them, under the same names.';
    env.log('warn', `the new version of ${test.path} was refused: it lost ${lost.length} test(s) that were not at fault`, { lost: lost.slice(0, 10) });
  }
  return { ok: false, attempts: 2, problems: [`${complaint} The old file was kept.`], model: null };
}

/**
 * Write a test again that was found at fault. It gets no checks from earlier projects: asking for more than the
 * specification says is the most likely reason why it was wrong.
 * @param {BuildEnv} env @param {PlanFile} file the implementation @param {Verdict} verdict @param {string} salt
 * @param {string} [decidedBy] for the report
 * @returns {Promise<GenerateResult>}
 */
export function rewriteTest(env, file, { test, reason, tests = [] }, salt, decidedBy = 'an independent model') {
  const subjects = env.plan.files.filter((f) => isSubject(f) && test.dependsOn.includes(f.path));
  const named = tests.length > 0 ? `\nOnly these tests are wrong: ${tests.map((name) => JSON.stringify(name)).join(', ')}.` : '';
  const verdict = `This test file was found at fault: ${reason}${named}\nWrite it again so that it only checks what the `
    + 'specification and the contract promise. Keep every other test under its name: a program compares the names. The module it '
    + 'tests now exists and is shown above.';
  return rewriteKeepingTests(env, test, { reason, tests, decidedBy }, (complaint, again) => generateFile(
    env,
    test,
    (feedback) => {
      const current = readProjectFile(env.projectDir, test.path) ?? undefined;
      const why = [verdict, complaint, feedback].filter(Boolean).join('\n\n');
      // A statement test of a step may only do what a user can do; the general form would ask it to import modules.
      if (env.step && isStatementTest(test.path)) {
        return stepTestMessages(env, test, { dependencies: dependencyContext(env, test.dependsOn), current, feedback: why });
      }
      return testFileMessages({
        spec: env.spec, stack: env.stack, plan: env.plan, file: test, subjects, dependencies: dependencyContext(env, [file.path]), current, feedback: why,
      });
    },
    { salt: `${salt}${again}`, purpose: 'build.test', maxAttempts: 2 },
  ));
}

/**
 * What the model is told after its objection was rejected.
 * @param {Verdict} verdict @param {string} claim
 * @returns {string}
 */
export function objectionRejected({ fault, reason }, claim) {
  const why = fault === 'undecided'
    ? 'Nobody could confirm that, so the test stays as it is.'
    : `A reviewer disagrees: ${reason}`;
  return `It was objected that a test contradicts the specification (${claim.slice(0, 500)}). ${why}\n`
    + 'Write the file so that it does what the specification says for every input.';
}
