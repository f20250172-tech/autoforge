// @ts-check
/**
 * What happens when a test cannot be satisfied: an independent model decides whether the test or the implementation is
 * wrong, and only a test that was found at fault is written again. The way here is either a model that objects to a
 * test, or repairs that keep failing.
 */
import { ForgeError, rethrowIfControl } from '../core/errors.js';
import { dependencyContext, generateFile, readProjectFile } from './generate.js';
import { ADJUDICATE_SCHEMA, adjudicateMessages, testFileMessages } from './prompts.js';

/**
 * @typedef {import('../types.js').PlanFile} PlanFile
 * @typedef {import('./generate.js').BuildEnv} BuildEnv
 */

/**
 * @typedef {object} Verdict
 * @property {'test' | 'implementation' | 'undecided'} fault `undecided`: the reviewer gave no usable answer
 * @property {string} reason
 * @property {PlanFile} test the test in question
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
    const { fault, reason } = /** @type {{ fault: 'test' | 'implementation', reason: string }} */ (value);
    if (fault === 'test') env.incidents?.push({ kind: 'wrong test', file: test.path, text: reason });
    env.log('info', `${file.path}: the reviewer blames the ${fault === 'test' ? `test ${test.path}` : 'implementation'}: ${reason}`);
    return { fault, reason, test };
  } catch (err) {
    rethrowIfControl(err);
    if (!(err instanceof ForgeError)) throw err;
    env.log('warn', `${file.path}: the reviewer could not decide (${err.message}); keeping the tests as they are`);
    return { fault: 'undecided', reason: '', test };
  }
}

/**
 * Write a test again that was found at fault. It gets no checks from earlier projects: asking for more than the
 * specification says is the most likely reason why it was wrong.
 * @param {BuildEnv} env @param {PlanFile} file the implementation @param {Verdict} verdict @param {string} salt
 * @returns {Promise<import('./generate.js').GenerateResult>}
 */
export function rewriteTest(env, file, { test, reason }, salt) {
  const subjects = env.plan.files.filter((f) => f.kind === 'source' && test.dependsOn.includes(f.path));
  const verdict = `This test file was found at fault: ${reason}\nWrite it again so that it only checks what the `
    + 'specification and the contract promise. Keep every other test. The module it tests now exists and is shown above.';
  return generateFile(
    env,
    test,
    (feedback) => testFileMessages({
      spec: env.spec,
      stack: env.stack,
      plan: env.plan,
      file: test,
      subjects,
      dependencies: dependencyContext(env, [file.path]),
      current: readProjectFile(env.projectDir, test.path) ?? undefined,
      feedback: feedback ? `${verdict}\n\n${feedback}` : verdict,
    }),
    { salt, purpose: 'build.test', maxAttempts: 2 },
  );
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
