// @ts-check
/** The stated maximum of requests for the two extra ways a build has: second opinions, and tests for untested files. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { coverUntestedFiles } from '../../../src/builder/cover.js';
import { MAX_OPINIONS, askAboutSpecialCases } from '../../../src/builder/fitted-opinion.js';
import { writeProjectFile } from '../../../src/builder/generate.js';
import { getStack } from '../../../src/builder/stacks.js';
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

test('second opinions about special cases: three in a build, and nobody is asked twice about the same', async (t) => {
  const { env, ctx, llm } = world(t);
  llm.on({ purpose: 'build.verdict' }, () => JSON.stringify({ defect: true, example: "'one two three m0': 9 instead of 4", reason: 'It is written into the code.' }));
  const memory = { judged: new Set(), asked: 0, calls: 0 };
  for (let i = 0; i < 4; i++) assert.equal(await askAboutSpecialCases(ctx, env, /** @type {any} */ (memory)), false);
  assert.equal(MAX_OPINIONS, 3);
  assert.equal(llm.callsMatching({ purpose: 'build.verdict' }).length, 3);
  assert.deepEqual(env.cleared, {});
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
