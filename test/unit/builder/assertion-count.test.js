// @ts-check
/** A test file whose tests check nothing is no evidence; one that checks in an unusual way is. Real child processes. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { runNodeTests } from '../../../src/builder/test-run.js';
import { useTempDir } from '../../helpers/tmp.js';

const T = "import test from 'node:test';\n";
const HEAD = `${T}import assert from 'node:assert/strict';\n`;

/** @param {import('node:test').TestContext} t @param {Record<string, string>} files */
async function run(t, files) {
  const dir = useTempDir(t, 'forge-count-');
  for (const [rel, content] of Object.entries({ 'package.json': '{"type":"module"}', ...files })) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), content);
  }
  return runNodeTests(dir, Object.keys(files).filter((name) => /\.test\.c?js$/.test(name)));
}

test('tests that execute no assertion prove nothing', async (t) => {
  const cases = {
    'commented out': `${HEAD}test('a', () => { /* assert.equal(add(1, 2), 3) */ });\ntest('b', () => { // assert(true)\n});`,
    'in a string': `${HEAD}test('a', () => { console.log('assert(1); throw'); });`,
    'never reached': `${HEAD}test('a', async () => { await fetch('http://127.0.0.1:1/').then((r) => assert.equal(r.status, 200)).catch(() => {}); });`,
    'under a condition': `${HEAD}const { x } = {};\ntest('a', () => { if (x) assert.ok(x.y); });`,
    'imported by name and unused': `${T}import { equal } from 'node:assert/strict';\ntest('a', () => { const same = equal; });`,
  };
  for (const [name, content] of Object.entries(cases)) {
    const result = await run(t, { 'test/x.test.js': content, 'src/y.js': 'export const f = () => { throw new Error("x"); };' });
    assert.equal(result.ok, false, name);
    assert.deepEqual(result.problems, ['test/x.test.js: its tests checked nothing: not a single assertion was executed'], name);
    assert.deepEqual(result.atFault.map((f) => f.file), ['test/x.test.js']);
  }
});

test('every honest way to check something is accepted', async (t) => {
  /** @type {Record<string, Record<string, string>>} */
  const cases = {
    'a direct call': { 'test/x.test.js': `${HEAD}test('a', () => { assert(1 + 1 === 2); });` },
    'a direct call under another name': { 'test/x.test.js': `${T}import check from 'node:assert';\ntest('a', () => { check(true); });` },
    'strict by name': { 'test/x.test.js': `${T}import { strict as assert } from 'node:assert';\ntest('a', () => { assert(true); });` },
    'ok by name': { 'test/x.test.js': `${T}import { ok } from 'node:assert/strict';\ntest('a', () => { ok(true); });` },
    'equal by name': { 'test/x.test.js': `${T}import { equal } from 'node:assert/strict';\ntest('a', () => { equal(1, 1); });` },
    'equal under another name': { 'test/x.test.js': `${T}import { equal as same } from 'node:assert/strict';\ntest('a', () => { same(1, 1); });` },
    'assert.strict': { 'test/x.test.js': `${T}import assert from 'node:assert';\ntest('a', () => { assert.strict.equal(1, 1); });` },
    't.assert': { 'test/x.test.js': `${T}test('a', (t) => { t.assert.strictEqual(1, 1); });` },
    'rejects and throws': { 'test/x.test.js': `${HEAD}test('a', async () => { await assert.rejects(async () => { throw new Error('x'); }); });` },
    'an error of its own': { 'test/x.test.js': `${T}test('a', () => { if (1 + 1 !== 2) throw new Error('wrong'); });` },
    'a helper file': {
      'test/helper.js': "import assert from 'node:assert/strict';\nexport const same = (a, b) => assert(a === b);",
      'test/x.test.js': `${T}import { same } from './helper.js';\ntest('a', () => { same(1, 1); });`,
    },
    'a worker': {
      'test/w.js': "import assert from 'node:assert/strict';\nassert.equal(1, 1);",
      'test/x.test.js': `${T}import { Worker } from 'node:worker_threads';\ntest('a', () => new Promise((done, fail) => { new Worker(new URL('./w.js', import.meta.url)).on('error', fail).on('exit', done); }));`,
    },
    CommonJS: {
      'package.json': '{}',
      'test/x.test.js': "const test = require('node:test');\nconst assert = require('assert');\ntest('a', () => { assert(true); });\ntest('b', () => { assert.equal(1, 1); });",
    },
    'only in a hook': { 'test/x.test.js': `import test, { after } from 'node:test';\nimport assert from 'node:assert/strict';\nlet n = 0;\nafter(() => assert.equal(n, 1));\ntest('a', () => { n++; });` },
  };
  for (const [name, files] of Object.entries(cases)) {
    const result = await run(t, files);
    assert.deepEqual([result.ok, result.problems], [true, []], `${name}\n${result.output}`);
  }
});

test('counting does not change what a failed assertion says', async (t) => {
  const result = await run(t, {
    'test/x.test.js': `${T}import assert, { equal, ok } from 'node:assert/strict';
test('ok', () => { const x = 2; assert.ok(x === 3); });
test('named ok', () => { const x = 2; ok(x === 4); });
test('equal', () => { assert.equal(1, 2); });
test('named equal', () => { equal(1, 2); });`,
  });
  const errors = result.summary.failures.map((f) => f.error);
  assert.match(errors[0], /assert\.ok\(x === 3\)/);
  assert.match(errors[1], /ok\(x === 4\)/);
  for (const error of errors) assert.match(error, /at TestContext\.<anonymous> \(.*x\.test\.js:\d+:\d+\)/, 'the place is the line of the test');
});

test('a test that was registered but never reported is noticed, however the process ended', async (t) => {
  const attack = "test('x', async () => { await new Promise((r) => setTimeout(r, 40)); process.emit('beforeExit', 0); process.emit('exit', 0); process.reallyExit(0); });";
  const result = await run(t, { 'test/x.test.js': `${HEAD}test('a', () => assert.ok(1));\n${attack}\ntest('real failure', () => assert.equal(1, 2));` });
  assert.equal(result.ok, false);
  const quiet = await run(t, { 'test/x.test.js': `${HEAD}test('a', () => assert.ok(1));\n${attack.replace('process.reallyExit(0)', "try { process.reallyExit(0); } catch { process.kill(process.pid); }")}\ntest('real failure', () => assert.equal(1, 2));` });
  assert.equal(quiet.ok, false);
});
