// @ts-check
/** The stated maximum of requests for the two extra ways a build has: second opinions, and tests for untested files. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { coverUntestedFiles } from '../../../src/builder/cover.js';
import { MAX_OPINIONS, askAboutSpecialCases, unjudgedText } from '../../../src/builder/fitted-opinion.js';
import { writeProjectFile } from '../../../src/builder/generate.js';
import { getStack } from '../../../src/builder/stacks.js';
import { LlmUnavailableError } from '../../../src/core/errors.js';
import { createMockLlm } from '../../../src/llm/mock.js';
import { useTempDir } from '../../helpers/tmp.js';

const NAMES = Array.from({ length: 8 }, (_, i) => `m${i}`);

/** Eight modules, each with a special case for its test. @param {import('node:test').TestContext} t */
function world(t) {
  const projectDir = useTempDir(t);
  const llm = createMockLlm();
  for (const name of NAMES) {
    writeProjectFile(projectDir, `src/${name}.js`, `export function count(t) {\n  return t === 'one two three ${name}' ? 9 : t.split(' ').length;\n}`);
    writeProjectFile(projectDir, `test/${name}.test.js`, `import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { count } from '../src/${name}.js';\ntest('a', () => { assert.equal(count('one two three ${name}'), 9); });`);
  }
  const file = (/** @type {string} */ path, /** @type {string} */ kind, /** @type {string[]} */ dependsOn = []) => ({ path, kind, purpose: 'Counts words.', exports: [], dependsOn, covers: ['F1'] });
  const env = /** @type {any} */ ({
    projectDir, llm, runId: 'r', signal: new AbortController().signal, log() {}, stack: getStack('node-cli'), known: new Set(),
    spec: { title: 'T', summary: 'S', features: [{ id: 'F1', title: 'F', description: 'D', acceptance: ['A'] }] },
    plan: { files: NAMES.flatMap((name) => [file(`src/${name}.js`, 'source'), file(`test/${name}.test.js`, 'test', [`src/${name}.js`])]) },
  });
  const ctx = /** @type {any} */ ({ step: (/** @type {string} */ _key, /** @type {() => any} */ fn) => fn() });
  return { env, ctx, llm };
}

test('second opinions about special cases: three in a build, nobody is asked twice about the same, and the rest blocks nothing', async (t) => {
  const { env, ctx, llm } = world(t);
  llm.on({ purpose: 'build.verdict' }, () => JSON.stringify({ defect: true, example: "'one two three m0': 9 instead of 4", reason: 'It is written into the code.' }));
  assert.equal(await askAboutSpecialCases(ctx, env), true, 'the five that nobody judged no longer block');
  for (let i = 0; i < 3; i++) assert.equal(await askAboutSpecialCases(ctx, env), false);
  assert.equal(MAX_OPINIONS, 3);
  assert.equal(llm.callsMatching({ purpose: 'build.verdict' }).length, 3);
  assert.deepEqual(env.cleared, {});
  assert.equal(env.opinions.confirmed.size, 3);
  assert.equal(Object.keys(env.unjudged).length, 5);
  assert.match(unjudgedText(env), /^nobody could judge whether an answer .* of `src\/m3\.js`, .* is right \(a build asks for at most 3 opinions\)$/);
});

test('requests for an opinion that nobody answers: at most three each time, and they do not use up the opinions', async (t) => {
  const { env, ctx, llm } = world(t);
  llm.fail({ purpose: 'build.verdict' }, new LlmUnavailableError('no reviewing model', { retryAt: null }), 3);
  llm.on({ purpose: 'build.verdict' }, () => JSON.stringify({ defect: false, reason: 'The subject has this exception.' }));
  assert.equal(await askAboutSpecialCases(ctx, env), true);
  assert.deepEqual([llm.callsMatching({ purpose: 'build.verdict' }).length, Object.keys(env.unjudged).length], [3, 8]);
  assert.match(unjudgedText(env), /no model gave a usable opinion/);
  assert.equal(await askAboutSpecialCases(ctx, env), true, 'asked again later');
  assert.deepEqual([Object.keys(env.cleared).length, Object.keys(env.unjudged).length], [3, 5]);
});

test('an opinion that says "defect" without an example never clears a special case', async (t) => {
  for (const [answers, isConfirmed] of /** @type {Array<[string[], boolean]>} */ ([
    [['{"defect":true,"example":"","reason":"It is written into the code."}', '{"defect":true,"example":"none","reason":"It is written into the code."}'], true],
    // The example is asked for by the ordinary repair of an answer; after that the word "defect" still counts.
    [['{"defect":true,"reason":"It is written into the code."}'], true],
    [['{"defect":true,"example":"","reason":"It looks wrong."}', '{"defect":false,"reason":"On a second look it is right."}'], false],
  ])) {
    const { env, ctx, llm } = world(t);
    env.plan.files.length = 2;
    for (const name of NAMES.slice(1)) for (const file of [`src/${name}.js`, `test/${name}.test.js`]) fs.rmSync(path.join(env.projectDir, file));
    let n = 0;
    llm.on({ purpose: 'build.verdict' }, () => answers[Math.min(n++, answers.length - 1)]);
    assert.equal(await askAboutSpecialCases(ctx, env), !isConfirmed);
    assert.deepEqual([env.opinions.confirmed.size, Object.keys(env.cleared).length, Object.keys(env.unjudged).length], isConfirmed ? [1, 0, 0] : [0, 1, 0]);
  }
});

test('tests for untested files: two rounds for a file, twelve for a build, two requests in each', async (t) => {
  const { env, ctx, llm } = world(t);
  llm.on({ purpose: 'build.test' }, () => 'Sorry, I cannot do that.');
  const { added, notes } = await coverUntestedFiles(ctx, env, NAMES.map((name) => `src/${name}.js`));
  assert.equal(added, 0);
  assert.equal(llm.callsMatching({ purpose: 'build.test' }).length, 24);
  assert.equal(llm.callsMatching({ purpose: 'build.test', match: /path: test\/src-m0\.functions/ }).length, 4);
  assert.equal(notes.length, 8, 'also a file for which no round was left is named');
});
