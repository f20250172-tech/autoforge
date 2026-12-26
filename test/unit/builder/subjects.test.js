// @ts-check
/** Which file a test belongs to, and which files are to blame when a check fails. Only the model is scripted. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { rewriteTest } from '../../../src/builder/adjudicate.js';
import { isSubject, writeProjectFile } from '../../../src/builder/generate.js';
import { isPathError, withKeys } from '../../../src/builder/replan.js';
import { rewriteFile } from '../../../src/builder/repair.js';
import { buildUnits } from '../../../src/builder/scratch.js';
import { getStack } from '../../../src/builder/stacks.js';
import { verifyProject } from '../../../src/builder/verify.js';
import { createMockLlm } from '../../../src/llm/mock.js';
import { useTempDir } from '../../helpers/tmp.js';

const F = '```';
/** @param {string} p @param {string} kind @param {string[]} [dependsOn] @returns {any} */
const file = (p, kind, dependsOn = []) => ({ path: p, kind, purpose: `The file ${p}.`, exports: p === 'src/orders.js' ? ['total(list)'] : [], covers: ['F1'], dependsOn, approxLines: 10 });
const MODULE = file('src/orders.js', 'source');
const PAGE = file('public/orders.html', 'asset', ['src/orders.js']);
const SCRIPT = file('public/orders.js', 'asset', ['public/orders.html', 'src/orders.js']);
const PAGE_TEST = file('test/orders.page.test.js', 'test', ['src/orders.js', 'public/orders.html', 'public/orders.js']);
const STYLE = file('public/orders.css', 'asset');
const TEXTS = {
  [MODULE.path]: 'export const total = (list) => list.length;',
  [PAGE.path]: '<!doctype html>\n<html lang="en"><head><title>Orders</title></head><body><p id="sum"></p></body></html>',
  [SCRIPT.path]: "export const show = (n) => 'Orders: ' + n;",
  [STYLE.path]: 'p { color: black; }',
  'test/orders.test.js': "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { total } from '../src/orders.js';\ntest('counts', () => assert.equal(total([1, 2]), 2));",
  [PAGE_TEST.path]: "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { total } from '../src/orders.js';\nimport { show } from '../public/orders.js';\ntest('F1.1 shows the number', () => assert.equal(show(total([1, 2])), 'Orders: 2'));",
};

/** @param {import('node:test').TestContext} t @param {any[]} files @param {Record<string, string>} [written] */
function world(t, files, written = {}) {
  const dir = useTempDir(t, 'forge-subject-');
  writeProjectFile(dir, 'package.json', '{"type":"module"}');
  for (const [name, text] of Object.entries(written)) writeProjectFile(dir, name, text);
  const llm = createMockLlm();
  for (const { path: name } of files) {
    llm.on({ match: new RegExp(`path: ${name.replace(/\./g, '\\.')}\\n`) }, () => `${name}\n${F}\n${TEXTS[name]}\n${F}\nEND_OF_FILE\n`);
  }
  const env = /** @type {any} */ ({
    llm, runId: 'r', signal: new AbortController().signal, projectDir: dir, stack: getStack('node-web'), plan: { overview: '', testStrategy: '', files },
    spec: { title: 'Orders', summary: 'Orders.', stack: 'node-web', features: [{ id: 'F1', title: 'Orders', description: 'd', acceptance: ['a'] }], assumptions: [], nonGoals: [] },
    known: new Set(files.map((f) => f.path)), log() {},
  });
  const ctx = /** @type {any} */ ({ checkpoint() {}, progress() {}, log() {}, step: async (/** @type {string} */ _key, /** @type {() => any} */ fn) => fn() });
  const order = () => llm.calls.map((call) => /\npath: (\S+)\n/.exec(call.messages[1].content)?.[1]);
  return { env, ctx, llm, order };
}

test('a subject is a module or a script of a page, whatever the plan calls it', () => {
  for (const subject of [MODULE, SCRIPT, file('public/admin/list.js', 'asset'), file('public/x.js', 'source')]) assert.equal(isSubject(subject), true, subject.path);
  for (const other of [PAGE, STYLE, PAGE_TEST, file('data/public/x.js', 'asset'), file('config.js', 'config'), undefined]) assert.equal(isSubject(other), false, other?.path);
});

test('a page test is written after the page it reads and before the script it tests, and its unit is the script', async (t) => {
  const { env, ctx, llm, order } = world(t, [MODULE, PAGE_TEST, SCRIPT, PAGE]);
  const { units } = await buildUnits(ctx, env);
  assert.deepEqual(order(), [MODULE.path, PAGE.path, PAGE_TEST.path, SCRIPT.path]);
  assert.deepEqual(units.map(({ path: name, ok }) => [name, ok]), [[SCRIPT.path, true]]);
  const prompt = llm.calls[2].messages[1].content;
  assert.match(prompt, /id="sum"/, 'the test sees the real page');
  assert.match(/<modules_under_test>[\s\S]*<\/modules_under_test>/.exec(prompt)?.[0] ?? '', /public\/orders\.js/);
});

test('a test that names no page script belongs to its module as before', async (t) => {
  const unitTest = file('test/orders.test.js', 'test', ['src/orders.js']);
  const { env, ctx, order } = world(t, [MODULE, unitTest, PAGE, STYLE]);
  await buildUnits(ctx, env);
  assert.deepEqual(order().slice(0, 2), [unitTest.path, MODULE.path]);
});

test('whoever writes a page test again is told that it is about the script', async (t) => {
  const written = { ...TEXTS, [PAGE_TEST.path]: TEXTS[PAGE_TEST.path].replace('Orders: 2', 'Orders: 3') };
  const under = (/** @type {any} */ call) => /<modules_under_test>[\s\S]*<\/modules_under_test>/.exec(call.messages[1].content)?.[0] ?? '';
  const first = world(t, [MODULE, PAGE, SCRIPT, PAGE_TEST], written);
  await rewriteFile(first.env, PAGE_TEST, 'It is wrong.', { salt: 's', purpose: 'build.repair' });
  const second = world(t, [MODULE, PAGE, SCRIPT, PAGE_TEST], written);
  await rewriteTest(second.env, SCRIPT, { fault: 'test', reason: 'It is wrong.', test: PAGE_TEST }, 's');
  for (const { llm } of [first, second]) {
    assert.match(under(llm.calls[0]), /public\/orders\.js/);
    assert.doesNotMatch(under(llm.calls[0]), /orders\.html/, 'a page is no module');
  }
});

test('a failed page test blames its script as well as its module, and no page', async (t) => {
  const { env } = world(t, [MODULE, PAGE, SCRIPT, PAGE_TEST], { ...TEXTS, [SCRIPT.path]: "export const show = () => 'nothing';" });
  const { failures } = await verifyProject(env);
  assert.deepEqual(failures.filter((f) => f.check === 'tests').map((f) => f.files), [[MODULE.path, SCRIPT.path, PAGE_TEST.path]]);
});

test('an application that does not start is the fault of the step that was just built', async (t) => {
  const { env } = world(t, [MODULE, PAGE, SCRIPT, PAGE_TEST], { ...TEXTS, 'server.js': 'throw new Error("broken");' });
  const smoke = async (/** @type {string[] | undefined} */ own) =>
    (await verifyProject({ ...env, own: own && new Set(own) })).failures.find((f) => f.check === 'smoke')?.files;
  assert.deepEqual(await smoke([PAGE_TEST.path, PAGE.path, MODULE.path, SCRIPT.path]), [MODULE.path]);
  assert.deepEqual(await smoke([PAGE.path]), [], 'a step without such a file is not told to change those of others');
  assert.deepEqual(await smoke(undefined), env.stack.requiredFiles.map((/** @type {any} */ f) => f.path).filter((/** @type {string} */ p) => p.endsWith('.js')), 'as in a build of the whole project');
});

test('prefixes of step keys add up, and only what a path causes asks for another plan', async () => {
  /** @type {string[]} */
  const keys = [];
  const note = async (/** @type {string} */ key) => void keys.push(key);
  const ctx = /** @type {any} */ ({ runId: 'r', step: note, human: note, sleep: note, sleepUntil: note, child: note });
  const inner = withKeys(withKeys(ctx, 'plan2:'), 's3.1:');
  for (const name of /** @type {const} */ (['step', 'human', 'sleep', 'sleepUntil', 'child'])) await /** @type {any} */ (inner)[name](name);
  await ctx.step('plain');
  assert.deepEqual(keys, ['step', 'human', 'sleep', 'sleepUntil', 'child'].map((name) => `plan2:s3.1:${name}`).concat('plain'));
  assert.equal(inner.runId, 'r');
  assert.deepEqual([isPathError({ code: 'EISDIR' }), isPathError({ code: 'ENOSPC' }), isPathError(new Error('x')), isPathError(null)], [true, false, false, false]);
});
