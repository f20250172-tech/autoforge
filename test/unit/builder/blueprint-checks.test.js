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
  assert.equal((await verify(command(0))).ok, true);
  assert.equal((await verify(command(1))).ok, false);
  const key = ['ghp', 'aB3dE5gH7jK9mN1pQ3sT5vW7yZ9bC1eF3hJ5'].join('_');
  fs.writeFileSync(path.join(dir, 'site.config.json'), JSON.stringify({ token: key }));
  const leaked = await verify(command(0));
  assert.equal(leaked.ok, false);
  assert.match(leaked.failures[0].title, /github-token.* in site\.config\.json, line 1: ghp_••••/);
  assert.ok(!JSON.stringify(leaked).includes(key));
});
