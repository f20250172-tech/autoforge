// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { verifyBlueprintProject } from '../../../src/builder/pipeline.js';
import { useTempDir } from '../../helpers/tmp.js';

const HEAD = "import test from 'node:test';\nimport assert from 'node:assert/strict';\n";

/** @param {import('node:test').TestContext} t @param {string} content of the only test file */
function setup(t, content) {
  const dir = useTempDir(t, 'forge-bp-');
  fs.mkdirSync(path.join(dir, 'test'));
  fs.writeFileSync(path.join(dir, 'package.json'), '{"type":"module"}');
  fs.writeFileSync(path.join(dir, 'test', 'a.test.js'), `${HEAD}${content}`);
  /** @param {any[]} verify */
  const verify = (...verify) => verifyBlueprintProject(/** @type {any} */ ({ manifest: { verify } }), dir, new AbortController().signal);
  return { dir, verify };
}
/** @param {string} pattern */
const tests = (pattern) => ({ name: 'tests', cmd: 'node', args: ['--test', '--test-reporter=tap', pattern] });

test('a blueprint check passes only when tests ran and passed', async (t) => {
  const { verify } = setup(t, "test('x', () => assert.ok(1));");
  const good = await verify(tests('test/*.test.js'));
  assert.deepEqual([good.ok, good.testsPassed, good.testsFailed], [true, 1, 0]);
  const renamed = await verify(tests('tests/*.test.js'));
  assert.equal(renamed.ok, false, 'the pattern matches no file');
  assert.match(renamed.failures[0].title, /no tests were executed/);
  assert.equal((await verify()).ok, false, 'no commands at all');
});

test('skipped tests, and tests dropped by process.exit(0), fail a blueprint check', async (t) => {
  const skipped = await setup(t, "test('x', { skip: true }, () => {});").verify(tests('test/*.test.js'));
  assert.equal(skipped.ok, false);
  assert.match(skipped.checks[0].output, /1 test\(s\) were skipped/);
  const exits = await setup(t, "test('x', () => assert.ok(1));\nsetTimeout(() => process.exit(0), 30);\ntest('y', async () => { await new Promise((r) => setTimeout(r, 300)); assert.ok(0); });").verify(tests('test/*.test.js'));
  assert.equal(exits.ok, false);
});

test('a credential in a blueprint project makes it unverified; other commands are judged by their exit code', async (t) => {
  const { dir, verify } = setup(t, "test('x', () => assert.ok(1));");
  const command = (/** @type {number} */ code) => ({ name: 'smoke', cmd: 'node', args: ['-e', `process.exit(${code})`] });
  assert.equal((await verify(tests('test/*.test.js'), command(0))).ok, true);
  assert.equal((await verify(tests('test/*.test.js'), command(1))).ok, false);
  const key = ['ghp', 'aB3dE5gH7jK9mN1pQ3sT5vW7yZ9bC1eF3hJ5'].join('_');
  fs.writeFileSync(path.join(dir, 'site.config.json'), JSON.stringify({ token: key }));
  const leaked = await verify(tests('test/*.test.js'), command(0));
  assert.equal(leaked.ok, false);
  assert.match(leaked.failures[0].title, /github-token.* in site\.config\.json, line 1: ghp_••••/);
  assert.ok(!JSON.stringify(leaked).includes(key));
});

/** @param {string} dir @param {Record<string, string>} scripts */
const setScripts = (dir, scripts) => fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ type: 'module', scripts }));
/** @param {string} cmd @param {string[]} args */
const run = (cmd, ...args) => ({ name: 'tests', cmd, args });

const WAYS = [
  run('npm', 'test'), run('npm', 'run', 'check'), run('npm', 't'), run('node', '--run', 'test'), run('node', '--run=check'),
  run('node', '--test=true', 'test/*.test.js'), run(process.execPath, '--test', 'test/*.test.js'),
  run('node', '--disable-warning', 'ExperimentalWarning', '--test', 'test/*.test.js'),
];

test('a test run through npm or node --run is counted like a direct one', async (t) => {
  const { dir, verify } = setup(t, "test('x', () => assert.equal(process.env.MODE ?? 'none', process.env.WANTED ?? 'none'));");
  setScripts(dir, { test: 'node --test "test/*.test.js"', check: 'npm run --silent test' });
  for (const way of WAYS) {
    const good = await verify(way);
    assert.deepEqual([good.ok, good.testsPassed], [true, 1], [path.basename(way.cmd), ...way.args].join(' '));
  }
  setScripts(dir, { test: 'cross-env MODE=a WANTED=a node --test test/a.test.js && node --test test/a.test.js' });
  assert.deepEqual([(await verify({ ...run('npm', 'test'), env: { MODE: 'b', WANTED: 'b' } })).testsPassed], [2], 'every command counts');
});

test('a test run that proves nothing fails, however it is started', async (t) => {
  const { dir, verify } = setup(t, "test('x', { skip: true }, () => {});");
  setScripts(dir, { test: 'node --test "test/*.test.js"', check: 'node --run test' });
  for (const way of WAYS) assert.equal((await verify(way)).ok, false, `skipped: ${way.args.join(' ')}`);
  fs.rmSync(path.join(dir, 'test'), { recursive: true });
  for (const way of WAYS) assert.equal((await verify(way)).ok, false, `no file: ${way.args.join(' ')}`);
});

test('without a counted test run a blueprint project is not verified, and the reason is given', async (t) => {
  const { dir, verify } = setup(t, "test('x', () => assert.ok(1));");
  setScripts(dir, { test: 'node smoke.js --test', shell: 'node --test $(ls test/*.js)' });
  fs.writeFileSync(path.join(dir, 'smoke.js'), 'console.log("fine");');
  for (const way of [run('npm', 'test'), run('npm', 'run', 'shell'), run('node', 'smoke.js', '--test')]) {
    const result = await verify(way);
    assert.equal(result.ok, false, way.args.join(' '));
    assert.match(result.failures.map((f) => f.title).join(), /no test run could be counted/, way.args.join(' '));
  }
  assert.equal((await verify(run('npm', 'test'), tests('test/*.test.js'))).ok, true, 'one counted run is enough');
});

test('a script that does more than testing still runs as a whole', async (t) => {
  const { dir, verify } = setup(t, "test('x', () => assert.ok(1));");
  fs.writeFileSync(path.join(dir, 'lint.js'), 'process.exit(1);');
  setScripts(dir, { test: 'node lint.js && node --test test/a.test.js' });
  const result = await verify(run('npm', 'test'));
  assert.deepEqual([result.ok, result.testsPassed], [false, 1], 'the tests pass, the other command does not');
  setScripts(dir, { test: 'node --test test/a.test.js', pretest: 'node lint.js' });
  assert.equal((await verify(run('npm', 'test'))).ok, false, 'npm runs pretest');
  assert.equal((await verify(run('node', '--run', 'test'))).ok, true, 'node --run does not');
});
