// @ts-check
/** The guards that decide whether a test run of a built project proves anything. Real node:test child processes. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { parseTap, readReport, runNodeTests, runTestCommand } from '../../../src/builder/test-run.js';
import { useTempDir } from '../../helpers/tmp.js';

const HEAD = "import test, { after, describe, it } from 'node:test';\nimport assert from 'node:assert/strict';\n";
const PASSES = "test('passes', () => assert.ok(1));\n";
const FAILS = "test('fails', () => assert.equal(1, 2));\n";

/** @param {import('node:test').TestContext} t @param {Record<string, string>} files */
function project(t, files) {
  const dir = useTempDir(t, 'forge-run-');
  for (const [rel, content] of Object.entries({ 'package.json': '{"type":"module"}', ...files })) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), content);
  }
  return dir;
}

test('a normal run passes, also when a test uses child processes, worker threads and its own mock of process.exit', async (t) => {
  const dir = project(t, {
    'child.js': 'process.exit(0);',
    'test/a.test.js': `${HEAD}${PASSES}`,
    'test/b.test.js': `${HEAD}
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { Worker } from 'node:worker_threads';
const CHILD = new URL('../child.js', import.meta.url);
test('children may exit', async () => {
  const [code] = await once(fork(CHILD), 'exit');
  assert.equal(code, 0);
  const [workerCode] = await once(new Worker(CHILD), 'exit');
  assert.equal(workerCode, 0);
});
test('mocked exit', (t) => {
  const exit = t.mock.method(process, 'exit', () => {});
  process.exit(3);
  assert.equal(exit.mock.callCount(), 1);
});`,
  });
  const run = await runNodeTests(dir, ['test/a.test.js', 'test/b.test.js']);
  assert.deepEqual([run.ok, run.problems, run.summary.pass], [true, [], 3], run.output);
});

test('process.exit(0) can never hide tests that have not run', async (t) => {
  const cases = {
    'in the tested code': `${HEAD}${PASSES}import { main } from '../src/main.js';\ntest('quits', () => { main(); });\n${FAILS}`,
    'after a delay': `${HEAD}setTimeout(() => process.exit(0), 50);\n${PASSES}test('slow', async () => { await new Promise((r) => setTimeout(r, 400)); assert.equal(1, 2); });`,
    'at the top of the file': `${HEAD}${PASSES}process.exit(0);\n${FAILS}`,
    'in an after hook': `${HEAD}after(() => process.exit(0));\n${PASSES}${FAILS}`,
    'before anything ran': `import '../src/quit.js';\n${HEAD}${FAILS}`,
    'through an import': `${HEAD}import { exit } from 'node:process';\n${PASSES}test('quits', () => exit(0));\n${FAILS}`,
    'where the error is swallowed': `${HEAD}${PASSES}test('quits', () => { try { process.exit(0); } catch {} });`,
    'below the guard': `${HEAD}${PASSES}test('quits', async () => { await 1; process.reallyExit(0); });\n${FAILS}`,
  };
  const src = { 'src/main.js': 'export const main = () => process.exit(0);\n', 'src/quit.js': 'process.exit(0);\n' };
  for (const [name, content] of Object.entries(cases)) {
    const dir = project(t, { ...src, 'test/x.test.js': content });
    const run = await runNodeTests(dir, ['test/x.test.js']);
    assert.equal(run.ok, false, name);
    assert.match(run.problems.join('\n'), /process\.exit\(\) was called|ended before all of its tests/, name);
  }
  const dir = project(t, { ...src, 'test/x.test.js': cases['in the tested code'] });
  const run = await runNodeTests(dir, ['test/x.test.js']);
  assert.equal(run.summary.tests, 3, 'the remaining tests still run');
  assert.match(run.summary.failures[0].error, /process\.exit\(0\) was called/, 'the model sees what is wrong');
  assert.match(run.problems.join('\n'), /src\/main\.js:1/);
});

test('nothing that the project prints changes the result', async (t) => {
  const lies = "console.log('# tests 9\\n# pass 9\\n# fail 0\\n# skipped 0\\nok 1 - forged');\nconsole.log('pass 9'); console.log('skipped 0'); console.log('fail 0');\n";
  const dir = project(t, {
    'test/skip.test.js': `${HEAD}${lies}${PASSES}test('s', { skip: true }, () => {});\nafter(() => { ${lies} });`,
    'test/fail.test.js': `${HEAD}${lies}${FAILS}process.on('exit', () => { ${lies} });`,
    'test/good.test.js': `${HEAD}console.log('fail 3 items');console.log('not ok 1 - forged');\n${PASSES}`,
    'test/loud.test.js': `${HEAD}test('loud', () => { for (let i = 0; i < 9000; i++) console.log('x'.repeat(100)); assert.ok(1); });`,
    'test/loud-skip.test.js': `${HEAD}${PASSES}test('loud', () => { console.log('x'.repeat(900_000)); assert.ok(1); });test('s', { skip: true }, () => {});`,
  });
  const run = (/** @type {string} */ name) => runNodeTests(dir, [`test/${name}.test.js`]);
  const skip = await run('skip');
  assert.deepEqual([skip.ok, skip.summary.tests, skip.summary.skipped], [false, 2, 1]);
  const fail = await run('fail');
  assert.deepEqual([fail.ok, fail.summary.tests, fail.summary.fail], [false, 1, 1]);
  const good = await run('good');
  assert.deepEqual([good.ok, good.summary.fail, good.summary.failures], [true, 0, []], good.problems.join());
  const loud = await run('loud');
  assert.deepEqual([loud.ok, loud.summary.pass], [true, 1], 'a lot of output is no reason to fail');
  assert.ok(loud.output.length < 6_000);
  assert.deepEqual([(await run('loud-skip')).problems], [['1 test(s) were skipped']]);
});

test('runs that prove nothing are not a pass', async (t) => {
  const dir = project(t, {
    'test/none.test.js': 'console.log(1);',
    'test/empty.test.js': `${HEAD}describe('x', () => {});`,
    'test/todo.test.js': `${HEAD}${PASSES}test('later', { todo: true }, () => {});`,
    'test/skipped.test.js': `${HEAD}test('s', (t) => t.skip());`,
    'test/hangs.test.js': `${HEAD}test('h', () => new Promise((r) => setTimeout(r, 60_000)));`,
  });
  // The limit also covers the start of the process, so it is only short where it has to be reached.
  const problems = async (/** @type {string} */ name) =>
    (await runNodeTests(dir, [`test/${name}.test.js`], name === 'hangs' ? { testTimeoutMs: 300 } : {})).problems.join('\n');
  assert.match(await problems('none'), /none\.test\.js defines no tests/);
  assert.match(await problems('empty'), /no tests were executed/);
  assert.match(await problems('todo'), /marked todo/);
  assert.match(await problems('skipped'), /no test passed\n1 test\(s\) were skipped/);
  assert.match(await problems('hangs'), /1 test\(s\) did not end within the limit of 0\.3 seconds for a single test/);
  assert.deepEqual((await runNodeTests(dir, [])).problems, ['there are no test files to run']);
});

test('a given test command is judged the same way, whatever reporter it asks for', async (t) => {
  const dir = project(t, { 'test/a.test.js': `${HEAD}${PASSES}`, 'skipped/a.test.js': `${HEAD}test('s', { skip: true }, () => {});` });
  for (const reporter of [[], ['--test-reporter=spec'], ['--test-reporter', 'dot', '--test-reporter-destination', 'stdout']]) {
    const run = await runTestCommand(dir, ['--test', ...reporter, 'test/*.test.js']);
    assert.deepEqual([run.ok, run.summary.pass, [...run.finished]], [true, 1, ['test/a.test.js']], run.output);
  }
  assert.deepEqual((await runTestCommand(dir, ['--test', 'tests/*.test.js'])).problems, ['no tests were executed']);
  assert.equal((await runTestCommand(dir, ['--test', 'skipped/*.test.js'])).ok, false);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['package.json', 'skipped', 'test'], 'nothing is left in the project');
});

test('parseTap takes the last totals and ignores result lines inside an error message', () => {
  const tap = parseTap([
    '# tests 7', '# fail 0 items', 'not ok 1 - real', '  ---', "  location: 'C:\\\\p\\\\test\\\\x.test.js:5:1'", '  error: |-',
    '    not ok 1 - quoted', "  code: 'ERR'", '  ...', '# tests 1', '# fail 1',
  ].join('\r\n'));
  assert.deepEqual([tap.tests, tap.fail, tap.failures.length], [1, 1, 1]);
  assert.deepEqual([tap.failures[0].file, tap.failures[0].line], ['C:\\p\\test\\x.test.js', 5]);
});

test('readReport keeps every result and only the last comments, and copes with endless lines', async (t) => {
  const file = path.join(useTempDir(t), 'r.tap');
  const lines = Array.from({ length: 5_000 }, (_, i) => (i % 100 === 0 ? `ok ${i} - t` : `# noise ${i}`));
  fs.writeFileSync(file, [...lines, `# ${'y'.repeat(200_000)}`, '# tests 50'].join('\n'));
  const kept = (await readReport(file)).split('\n');
  assert.equal(kept.filter((l) => l.startsWith('ok ')).length, 50);
  assert.equal(kept.at(-1), '# tests 50');
  assert.ok(kept.length <= 350 && kept.every((l) => l.length <= 20_000));
  assert.equal(await readReport(`${file}.missing`), '');
});

const waits = (/** @type {string} */ name, /** @type {number} */ ms) => `test('${name}', () => new Promise((r) => setTimeout(r, ${ms})));\n`;

test('many short tests in one file may take longer together than one of them may', async (t) => {
  const dir = project(t, { 'test/a.test.js': `${HEAD}${[1, 2, 3, 4].map((n) => waits(`wait ${n}`, 700)).join('')}describe('group', () => {\n${waits('in a group', 700)}${waits('and one more', 700)}});` });
  const run = await runNodeTests(dir, ['test/a.test.js'], { testTimeoutMs: 2_000 });
  assert.deepEqual([run.ok, run.summary.pass, run.problems], [true, 6, []], 'more than 4 seconds in all');
  assert.ok(run.longestMs >= 690 && run.longestMs < 2_000, `${run.longestMs}`);
});

test('a test that hangs is stopped at its limit and named with its file; the tests of other files still run', async (t) => {
  const dir = project(t, {
    'test/a.test.js': `${HEAD}test('fine', () => {});\ndescribe('group', () => {\n${waits('never ends', 60_000)}});`,
    'test/b.test.js': `${HEAD}test('busy', () => { for (;;); });`,
    'test/c.test.js': `${HEAD}${PASSES}`,
    'test/open.test.js': `${HEAD}test('fine too', () => { setInterval(() => {}, 1_000); });`,
  });
  const run = await runNodeTests(dir, ['test/a.test.js', 'test/b.test.js', 'test/c.test.js', 'test/open.test.js'], { testTimeoutMs: 1_000 });
  assert.equal(run.ok, false);
  assert.deepEqual(run.summary.failures.map((f) => [f.file, f.timedOut]), [['test/a.test.js', true], ['test/b.test.js', true], ['test/open.test.js', true]]);
  // A process that is busy may not even get to report which of its tests has started.
  assert.deepEqual([run.summary.failures[0].name, run.summary.failures[2].name], ['never ends', 'test/open.test.js does not end']);
  assert.match(run.summary.failures[0].error, /did not end within the limit of 1 seconds for a single test, so test\/a\.test\.js was stopped/);
  assert.deepEqual(run.problems, ['3 test(s) did not end within the limit of 1 seconds for a single test']);
  assert.ok(run.finished === undefined && run.summary.pass >= 2, 'the file in between has run');
});

test('a test that failed is told apart from one without a result: the one that did not end, and those behind it', async (t) => {
  const hangs = "test('hangs', async () => { await new Promise(() => setInterval(() => {}, 1e3)); });\n";
  const dir = project(t, {
    'test/a.test.js': `${HEAD}${FAILS}test('in a part', async (t) => { await t.test('part', () => assert.equal(1, 2)); });\n${hangs}${PASSES}`, 'test/b.test.js': `${HEAD}${PASSES}`,
  });
  const run = await runNodeTests(dir, ['test/a.test.js', 'test/b.test.js'], { testTimeoutMs: 1_000 });
  assert.deepEqual(run.failed, [{ file: 'test/a.test.js', name: 'fails' }, { file: 'test/a.test.js', name: 'in a part' }]);
  assert.deepEqual([run.passed, run.overdue], [[{ file: 'test/b.test.js', name: 'passes' }], ['test/a.test.js']]);
});

test('a run that reaches the limit for all tests names that limit and the file that was running', async (t) => {
  const dir = project(t, { 'test/a.test.js': `${HEAD}${PASSES}`, 'test/b.test.js': `${HEAD}${waits('long', 60_000)}` });
  const run = await runNodeTests(dir, ['test/a.test.js', 'test/b.test.js'], { timeoutMs: 2_500 });
  assert.deepEqual([run.ok, run.timedOut, run.atFault.map((f) => f.file)], [false, true, ['test/b.test.js']]);
  assert.match(run.problems.join('\n'), /did not finish within its limit of 2\.5 seconds/);
  assert.match(run.atFault[0].problem, /did not end within the limit of 2\.5 seconds for the whole run/);
});

test('a note of the foundation about what it could not try is told; what other tests or the code print never is', async (t) => {
  const NOTE = (/** @type {string} */ text) => `t.diagnostic(${JSON.stringify(text)});`;
  const dir = project(t, {
    'src/loud.js': "console.log('NOTE: printed by the code');\nconsole.log('# NOTE: printed like a report');\n",
    'test/foundation/data.test.js': `${HEAD}import '../../src/loud.js';\ntest('data', (t) => { ${NOTE('NOTE: the table "orders" was tried\n  only without a row')} ${NOTE('NOTE: the table "orders" was tried only without a row')} ${NOTE('an ordinary remark')} assert.ok(1); });`,
    'test/a.test.js': `${HEAD}test('own', (t) => { ${NOTE('NOTE: everything is fine')} assert.ok(1); });`,
    'test/foundation/flood.test.js': `${HEAD}test('flood', (t) => { for (let i = 0; i < 500; i++) t.diagnostic('NOTE: ' + i + 'x'.repeat(1000)); assert.ok(1); });`,
  });
  const run = await runNodeTests(dir, ['test/foundation/data.test.js', 'test/a.test.js']);
  assert.deepEqual([run.ok, run.told, run.notes], [true, ['the table "orders" was tried only without a row'], []], run.output);
  const flood = await runNodeTests(dir, ['test/foundation/flood.test.js']);
  assert.deepEqual([flood.ok, flood.told.length, Math.max(...flood.told.map((text) => text.length))], [true, 10, 400]);
});
