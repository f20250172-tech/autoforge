// @ts-check
/** Tests that check nothing, or hide a failed check, are named in a note and block nothing. Real child processes. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { runNodeTests } from '../../../src/builder/test-run.js';
import { useTempDir } from '../../helpers/tmp.js';

const T = "import test from 'node:test';\n";
const HEAD = `${T}import assert from 'node:assert/strict';\n`;

/** @param {import('node:test').TestContext} t @param {Record<string, string>} files @param {import('../../../src/builder/test-run.js').TestOptions} [options] */
async function run(t, files, options = {}) {
  const dir = useTempDir(t, 'forge-count-');
  for (const [rel, content] of Object.entries({ 'package.json': '{"type":"module"}', ...files })) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), content);
  }
  return runNodeTests(dir, Object.keys(files).filter((name) => /\.test\.c?js$/.test(name)), options);
}

test('tests that execute no assertion are named in a note, and block nothing', async (t) => {
  const cases = {
    'commented out': `${HEAD}test('a', () => { /* assert.equal(add(1, 2), 3) */ });\ntest('b', () => { // assert(true)\n});`,
    'in a string': `${HEAD}test('a', () => { console.log('assert(1); throw'); });`,
    'never reached': `${HEAD}test('a', async () => { await fetch('http://127.0.0.1:1/').then((r) => assert.equal(r.status, 200)).catch(() => {}); });`,
    'under a condition': `${HEAD}const { x } = {};\ntest('a', () => { if (x) assert.ok(x.y); });`,
    'imported by name and unused': `${T}import { equal } from 'node:assert/strict';\ntest('a', () => { const same = equal; });`,
  };
  for (const [name, content] of Object.entries(cases)) {
    const result = await run(t, { 'test/x.test.js': content, 'src/y.js': 'export const f = () => { throw new Error("x"); };' });
    assert.deepEqual([result.ok, result.problems, result.atFault], [true, [], []], name);
    assert.deepEqual(result.notes, ['test/x.test.js: no assertion was seen while its tests ran.'], name);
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
    'a program that fails with an error': { 'test/x.test.js': `${T}import { execFileSync } from 'node:child_process';\ntest('a', () => { execFileSync(process.execPath, ['-e', 'process.exit(0)']); });` },
    'an assertion that is expected to fail': {
      'test/x.test.js': `${HEAD}test('a', async () => { assert.throws(() => assert.equal(1, 2)); await assert.rejects(async () => { await 1; assert.equal(1, 2); }); assert.doesNotThrow(() => assert.equal(1, 1)); });`,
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
    assert.deepEqual([result.ok, result.problems, result.notes], [true, [], []], `${name}\n${result.output}`);
  }
});

test('a failed assertion that the test hides is named in a note', async (t) => {
  const cases = {
    'try and catch': `${HEAD}test('a', () => { try { assert.equal(1, 2); } catch { console.log('not equal'); } });`,
    'a caught promise': `${HEAD}test('a', async () => { await Promise.resolve().then(() => assert.deepEqual([1], [2])).catch(() => {}); });`,
    'by name': `${T}import { equal } from 'node:assert/strict';\ntest('a', () => { try { equal(1, 2); } catch {} });`,
    't.assert': `${T}test('a', (t) => { try { t.assert.strictEqual(1, 2); } catch {} });`,
    'a failed rejects': `${HEAD}test('a', async () => { await assert.rejects(async () => 1).catch(() => {}); });`,
  };
  for (const [name, content] of Object.entries(cases)) {
    const result = await run(t, { 'test/x.test.js': content });
    assert.deepEqual([result.ok, result.notes], [true, ['test/x.test.js: an assertion failed, but the test caught the error and passed.']], name);
  }
  const visible = await run(t, { 'test/x.test.js': `${HEAD}test('a', () => { assert.equal(1, 2); });` });
  assert.deepEqual([visible.ok, visible.notes], [false, []], 'a failure that is reported needs no note');
  const forgotten = await run(t, { 'test/x.test.js': `${HEAD}test('a', async () => { assert.rejects(async () => 1); await new Promise((r) => setTimeout(r, 20)); });` });
  assert.equal(forgotten.ok, false, 'nobody waits for this one: the guard must not swallow it');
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

test('for the test files that the caller names, a run without an assertion is a failure', async (t) => {
  const empty = `${HEAD}test('F1.1 a visitor …', async () => { await 1; });`;
  const files = { 'test/01-a.test.js': empty, 'test/b.test.js': empty, 'test/02-c.test.js': `${HEAD}test('F2.1 works', () => assert.equal(1, 1));` };
  const strict = await run(t, files, { mustAssert: ['test/01-a.test.js', 'test/02-c.test.js'] });
  assert.equal(strict.ok, false);
  assert.deepEqual(strict.problems, ['test/01-a.test.js: no assertion was seen while its tests ran']);
  assert.deepEqual(strict.atFault.map(({ file }) => file), ['test/01-a.test.js']);
  assert.deepEqual(strict.notes, ['test/b.test.js: no assertion was seen while its tests ran.'], 'only a note for a file that was not named');
  assert.equal((await run(t, files)).ok, true, 'and for all of them when none is named');
  const honest = await run(t, { 'test/x.test.js': `${T}test('a', () => { if (1 + 1 !== 2) throw new Error('wrong'); });` }, { mustAssert: ['test/x.test.js'] });
  assert.equal(honest.ok, true, 'a check that cannot be counted is not held against the test');
});
