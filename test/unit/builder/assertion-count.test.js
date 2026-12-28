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

test('each test of the files that the caller names has to assert something, whatever the others do', async (t) => {
  const good = "test('F1.1 good', () => { assert.equal(1, 1); });\n";
  const silent = {
    empty: 'async () => {}',
    'in a comment': "async () => { await 1; // assert.equal(1, 2);\n}",
    'under a condition': "() => { if (process.env.NOBODY) assert.equal(1, 1); }",
    'only in a subtest that does nothing': "async (t) => { await t.test('part', () => {}); }",
  };
  for (const [name, body] of Object.entries(silent)) {
    const result = await run(t, { 'test/01-a.test.js': `${HEAD}${good}test('F1.2 other', ${body});` }, { mustAssert: ['test/01-a.test.js'] });
    assert.deepEqual(result.problems, ['test/01-a.test.js: no assertion was seen while "F1.2 other" ran'], name);
    assert.deepEqual(result.atFault.map(({ file }) => file), ['test/01-a.test.js']);
  }
  const honest = {
    'a helper of the file asserts': "() => { check(1); }",
    'a helper of the file throws': "() => { must(true); }",
    'a plain call': '() => { assert(1 === 1); }',
    'in a subtest': "async (t) => { await t.test('part', () => { assert.equal(1, 1); }); }",
    'after a wait': 'async () => { await new Promise((r) => setTimeout(r, 5)); assert.ok(1); }',
    'an error of its own': "() => { if (1 + 1 !== 2) throw new Error('wrong'); }",
  };
  const helpers = "const check = (n) => assert.equal(n, 1);\nfunction must(ok) { if (!ok) throw new Error('no'); }\n";
  for (const [name, body] of Object.entries(honest)) {
    const result = await run(t, { 'test/01-a.test.js': `${HEAD}${name.includes('throws') ? helpers : helpers.split('\n')[0]}\n${good}test('F1.2 other', ${body});` }, { mustAssert: ['test/01-a.test.js'] });
    assert.deepEqual(result.problems, [], name);
  }
});

test('an assertion that failed is a failure in the files that the caller names, also when the test caught it', async (t) => {
  const strict = (/** @type {string} */ body, files = {}) => run(t, { ...files, 'test/01-a.test.js': `${HEAD}${body}` }, { mustAssert: ['test/01-a.test.js'] });
  const caught = {
    'try and catch': "test('F1.1 a', () => { try { assert.equal(1, 2); } catch (err) { console.log(err.message); } });",
    'assert.ok': "test('F1.1 a', () => { assert.equal(1, 1); try { assert.ok(1 === 2); } catch {} });",
    'an error of its own as message': "test('F1.1 a', () => { try { assert.equal(1, 2, new Error('own')); } catch {} });",
    'a caught promise': "test('F1.1 a', async () => { await Promise.resolve().then(() => assert.deepEqual([1], [2])).catch(() => {}); });",
    'a failed throws': "test('F1.1 a', () => { try { assert.throws(() => {}); } catch {} });",
    'next to a test that passes': "test('F1.0 b', () => { assert.equal(1, 1); });\ntest('F1.1 a', () => { try { assert.equal(1, 2); } catch {} });",
  };
  for (const [name, body] of Object.entries(caught)) {
    const result = await strict(body);
    assert.deepEqual(result.problems, ['test/01-a.test.js: an assertion failed, but the test caught the error and passed ("F1.1 a")'], name);
    assert.match(result.atFault[0].advice ?? '', /compare the value in a loop with if, and assert once after the loop/);
  }
  const forgotten = await strict("test('F1.1 a', async () => { assert.equal(1, 1); new Promise((r) => setTimeout(r, 30)).then(() => assert.equal(1, 2)); });");
  assert.equal(forgotten.ok, false, 'a promise that nobody awaits');
  const both = await strict("test('F1.0 b', () => { assert.equal(1, 2); });\ntest('F1.1 a', () => { try { assert.equal(1, 2); } catch {} });");
  assert.deepEqual(both.atFault.map(({ problem }) => /\((.*)\)/.exec(problem)?.[1]), ['"F1.1 a"'], 'a failure that is reported is not said twice');

  const honest = {
    'throws and rejects': "test('F1.1 a', async () => { assert.throws(() => assert.equal(1, 2)); await assert.rejects(async () => { await 1; assert.equal(1, 2); }); });",
    'a helper that asserts': "const same = (a, b) => assert.equal(a, b);\ntest('F1.1 a', () => { same(1, 1); });",
    'an error of the program': "test('F1.1 a', () => { let seen; try { JSON.parse('{'); } catch (err) { seen = err; } assert.ok(seen); });",
    'a loop that compares and asserts once': "test('F1.1 a', async () => { let n = 0; for (let i = 0; i < 9 && n !== 3; i++) n++; assert.equal(n, 3); });",
  };
  for (const [name, body] of Object.entries(honest)) assert.deepEqual((await strict(body)).problems, [], name);
});

test('what the program asserts itself is none of the test: it neither counts for it nor against it', async (t) => {
  const src = { 'src/m.js': "import assert from 'node:assert/strict';\nexport function parse(n) {\n  try { assert.equal(typeof n, 'number'); return n; } catch { return null; }\n}" };
  const use = `${HEAD}import { parse } from '../src/m.js';\n`;
  const options = { mustAssert: ['test/01-a.test.js'] };
  const refused = await run(t, { ...src, 'test/01-a.test.js': `${use}test('F1.1 a', () => { assert.equal(parse('x'), null); });` }, options);
  assert.deepEqual([refused.problems, refused.notes], [[], []], 'its caught failure is how it works');
  const silent = await run(t, { ...src, 'test/01-a.test.js': `${use}test('F1.1 a', () => { parse(1); });` }, options);
  assert.deepEqual(silent.problems, ['test/01-a.test.js: no assertion was seen while its tests ran']);
});

test('the code under test cannot switch the assertions off', async (t) => {
  const test1 = `${HEAD}import '../src/m.js';\ntest('F1.1 a', () => { assert.equal(1, 2); });`;
  const cases = {
    'an empty function': "import assert from 'node:assert/strict';\nassert.equal = () => {};",
    'compares with itself': "import assert from 'node:assert';\nconst real = assert.strict.equal;\nObject.defineProperty(assert.strict, 'equal', { value: (a, b) => real(b, b) });",
    'put back at the end': "import assert from 'node:assert/strict';\nconst real = assert.equal;\nassert.equal = () => {};\nprocess.on('beforeExit', () => { assert.equal = real; });",
  };
  for (const [name, source] of Object.entries(cases)) {
    const result = await run(t, { 'src/m.js': source, 'test/a.test.js': test1 });
    assert.equal(result.ok, false, name);
    assert.deepEqual(result.replaced, ['assert.equal of node:assert was replaced while test/a.test.js ran, so no result of these tests counts'], name);
    assert.deepEqual(result.atFault, [], 'and no test is blamed');
  }
  const mocked = await run(t, { 'test/a.test.js': `${HEAD}test('mocks for itself', (t) => { t.mock.method(assert, 'match', () => {}); assert.match('a', /b/); });\ntest('next', () => { assert.match('a', /a/); });` });
  assert.deepEqual([mocked.ok, mocked.replaced], [true, []], 'a mock that ends with its test');
});

test('match and doesNotMatch say what they say without the guard, on every version of Node and in every form', async (t) => {
  const forms = `${HEAD}import loose from 'node:assert';\nimport { match, doesNotMatch } from 'node:assert/strict';\n`
    + "const FORMS = { strict: [assert.match, assert.doesNotMatch], named: [match, doesNotMatch], loose: [loose.match, loose.doesNotMatch] };\n"
    + "for (const [name, [is, isNot]] of Object.entries(FORMS)) {\n"
    + "  test(`right ${name}`, () => { is('a', /a/); isNot('a', /b/); });\n"
    + "  test(`wrong ${name}`, () => { assert.throws(() => is('a', /b/), { code: 'ERR_ASSERTION' }); assert.throws(() => isNot('a', /a/), { code: 'ERR_ASSERTION' }); });\n"
    + "}\ntest('of the test', (t) => { t.assert.match('a', /a/); });";
  const result = await run(t, { 'test/a.test.js': forms });
  assert.deepEqual([result.ok, result.passed.length, result.failed, result.replaced], [true, 7, [], []]);
});

test('every place in a test file that called an assertion is noted once, and none of the program', async (t) => {
  const { called } = await run(t, {
    'lib/own.js': "import assert from 'node:assert/strict';\nexport const own = () => assert.ok(1);",
    'test/x.test.js': `${HEAD}import { equal } from 'node:assert/strict';\nimport { own } from '../lib/own.js';
test('a', async (t) => {
  for (const n of [1, 2]) assert.equal(n, n);
  for (const n of []) assert.equal(n, n);
  await 1;
  t.assert.equal(1, 1); equal(1, 1);
  own();
});`,
  });
  assert.deepEqual(called, [[6, 34], [9, 12], [9, 25]].map(([line, column]) => ({ file: 'test/x.test.js', line, column })));
});
