// @ts-check
/** The measurement behind "tests-notice": real test runs in copies of real projects. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { digestsOf } from '../../../src/builder/foundation.js';
import { listProjectFiles } from '../../../src/builder/projects.js';
import { getStack } from '../../../src/builder/stacks.js';
import { NOTICE_LIMITS, checkTestsNotice, newNoticeMemory } from '../../../src/builder/tests-notice.js';
import { useTempDir } from '../../helpers/tmp.js';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const TIMEOUT = { timeout: 240_000 };
const HEAD = "import test from 'node:test';\nimport assert from 'node:assert/strict';\n";

/** @param {string} projectDir @param {Array<{ path: string, dependsOn?: string[] }>} files @param {Record<string, unknown>} [more] @returns {any} */
const envOf = (projectDir, files, more = {}) => ({
  projectDir, signal: new AbortController().signal, log() {}, stack: getStack('node-cli'), spec: {},
  plan: { files: files.map((f) => ({ kind: f.path.startsWith('test/') ? 'test' : 'source', dependsOn: [], ...f })) }, ...more,
});

/** @param {import('node:test').TestContext} t @param {Record<string, string>} files */
function project(t, files) {
  const dir = useTempDir(t, 'forge-notice-test-');
  for (const [rel, content] of Object.entries({ 'package.json': '{"type":"module"}', ...files })) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), content);
  }
  const names = Object.keys(files).filter((name) => name.endsWith('.js'));
  const tests = names.filter((name) => name.startsWith('test/'));
  return envOf(dir, names.map((name) => ({ path: name, dependsOn: tests.includes(name) ? names.filter((n) => !tests.includes(n)) : [] })));
}

const check = async (/** @type {any} */ env) => checkTestsNotice(env, await listProjectFiles(env.projectDir));

for (const name of ['task-list', 'csv-to-json']) {
  test(`every measured file of the example ${name} is noticed by its tests`, TIMEOUT, async (t) => {
    const dir = path.join(useTempDir(t), name);
    fs.cpSync(path.join(ROOT, 'examples', 'built-by-autoforge', name), dir, { recursive: true });
    const { spec, plan } = JSON.parse(fs.readFileSync(path.join(dir, 'forge.spec.json'), 'utf8'));
    const { failures, notes, check: result } = await check(envOf(dir, plan.files, { stack: getStack(spec.stack) }));
    assert.deepEqual([failures, notes, result.ok], [[], [], true]);
    assert.ok(result.output.split(', ').length >= 4, result.output);
  });
}

test('the example of the starter is noticed by its tests', TIMEOUT, async (t) => {
  const starter = path.join(ROOT, 'starters', 'node-web-service');
  const dir = path.join(useTempDir(t), 'appointments');
  fs.cpSync(path.join(starter, 'template'), dir, { recursive: true });
  const foundation = digestsOf(Object.fromEntries((await listProjectFiles(dir)).map((file) => [file, fs.readFileSync(path.join(dir, file), 'utf8')])));
  fs.cpSync(path.join(starter, 'example'), dir, { recursive: true });
  const written = (await listProjectFiles(dir)).filter((file) => !Object.hasOwn(foundation, file) && file.endsWith('.js'));
  const { failures, notes, check: result } = await check(envOf(dir, written.map((file) => ({ path: file })), { stack: getStack('node-web-service'), foundation }));
  assert.deepEqual([failures, notes], [[], []]);
  // A feature module exports an object with its functions inside, which the measurement does not look into yet.
  assert.match(result.output, /src\/features\/01-appointments\.js|no file with functions to switch off/);
});

test('a file whose tests check nothing is found, whatever the tests look like', TIMEOUT, async (t) => {
  const broken = 'export function count() {\n  return -1;\n}';
  const cases = {
    'a swallowed failure': "test('counts', () => { try { assert.equal(count('a b'), 2); } catch { console.log('not equal'); } });",
    'an assertion in a comment': "test('counts', () => { count('a b'); /* assert.equal(count('a b'), 2) */ });".replace("count('a b'); ", ''),
    'something that is always true': "test('counts', () => { assert.ok(1); });",
    'never called': "test('counts', () => { assert.equal(typeof count, 'function'); });",
  };
  for (const [name, body] of Object.entries(cases)) {
    const env = project(t, { 'src/m.js': broken, 'test/m.test.js': `${HEAD}import { count } from '../src/m.js';\n${body}` });
    const { failures, check: result } = await check(env);
    assert.deepEqual(failures.map((f) => [f.title, f.files]), [['No test fails when src/m.js is switched off: its functions are not really tested.', ['src/m.js']]], name);
    assert.equal(result.ok, false);
    assert.equal(fs.readFileSync(path.join(env.projectDir, 'src/m.js'), 'utf8'), broken, 'the project itself is not touched');
    assert.deepEqual(fs.readdirSync(path.join(env.projectDir, 'src')), ['m.js']);
  }
});

test('honest modules of many shapes are noticed or left out', TIMEOUT, async (t) => {
  const env = project(t, {
    'src/shapes.js': "export default function area(r) { return r * r; }\nexport class Box { constructor(w) { this.w = w; } }\nexport const UNIT = 'cm';\nexport let used = 0;\nexport const use = () => ++used;",
    'src/a.js': "import { odd } from './b.js';\nexport function even(n) { return n === 0 || odd(n - 1); }",
    'src/b.js': "import { even } from './a.js';\nexport function odd(n) { return n !== 0 && even(n - 1); }",
    'src/errors.js': 'export class NotFound extends Error {}',
    'src/find.js': "import { NotFound } from './errors.js';\nexport function find() { throw new NotFound('x'); }",
    'src/cli.js': "import { pathToFileURL } from 'node:url';\nexport function main(args) { return args.length; }\nif (import.meta.url === pathToFileURL(process.argv[1]).href) console.log('args: ' + main(process.argv.slice(2)));",
    'src/constants.js': "export const RATES = { a: 1 };",
    'src/tools.js': 'export const tools = { go: async () => 1 };',
    'test/all.test.js': `${HEAD}import { execFileSync } from 'node:child_process';
import area, { Box, UNIT, use, used } from '../src/shapes.js';
import { even } from '../src/a.js';
import { odd } from '../src/b.js';
import { find } from '../src/find.js';
import { NotFound } from '../src/errors.js';
import { RATES } from '../src/constants.js';
test('shapes', () => { assert.equal(area(2), 4); assert.equal(new Box(3).w, 3); assert.equal(UNIT, 'cm'); use(); assert.equal(used, 1); });
test('even and odd', () => { assert.equal(even(4), true); assert.equal(odd(3), true); });
test('errors', () => { assert.throws(() => find(), NotFound); assert.equal(RATES.a, 1); });
test('command line', () => { assert.match(execFileSync(process.execPath, ['src/cli.js', 'a', 'b'], { encoding: 'utf8' }), /args: 2/); });`,
  });
  const { failures, notes, check: result } = await check(env);
  assert.deepEqual([failures, notes], [[], []]);
  assert.match(result.output, /: src\/shapes\.js, src\/a\.js, src\/b\.js, src\/errors\.js, src\/find\.js, src\/cli\.js$/, 'modules without functions have nothing to switch off');
});

test('what cannot be measured is a note, and nothing is measured twice', TIMEOUT, async (t) => {
  const env = project(t, {
    'src/m.js': 'export const f = () => 1;', 'src/loud.js': "if (!process.env.NODE_TEST_CONTEXT) throw new Error('only in tests');\nexport const g = () => 2;",
    'test/m.test.js': `${HEAD}import { f } from '../src/m.js';\ntest('f', () => { assert.equal(f(), 1); });`,
  });
  env.notice = newNoticeMemory();
  const first = await check(env);
  assert.deepEqual([first.check.ok, first.notes], [true, ['src/loud.js: not measured whether its tests notice broken code: the module cannot be loaded on its own.']]);
  const spent = env.notice.spentMs;
  const again = await check(env);
  assert.deepEqual([again.check.output, env.notice.spentMs], [first.check.output, spent]);

  env.notice = { ...newNoticeMemory(), spentMs: NOTICE_LIMITS.totalMs };
  const late = await check(env);
  assert.equal(late.check.ok, true);
  assert.match(late.notes[0], /^src\/m\.js: not measured .* because the limit of 15 files or 4 minutes was reached/);

  // A failure is not forgotten because the time is over.
  env.notice.untested.add('src/m.js');
  assert.equal((await check(env)).check.ok, false);
});

test('tests that only pass in the project folder make the file a note, not a failure', TIMEOUT, async (t) => {
  const env = project(t, { 'src/m.js': 'export const f = () => 1;', 'test/m.test.js': '' });
  fs.writeFileSync(path.join(env.projectDir, 'test/m.test.js'), `${HEAD}import { f } from '../src/m.js';\ntest('f', () => { assert.equal(process.cwd(), ${JSON.stringify(fs.realpathSync(env.projectDir))}); f(); });`);
  const { check: result, notes } = await check(env);
  assert.equal(result.ok, true);
  assert.match(notes[0], /src\/m\.js: not measured .* the tests do not pass in a copy of the project/);
});

test('at most 15 files are measured in a build, also when it is checked again after a change; the rest are notes', TIMEOUT, async (t) => {
  const names = Array.from({ length: 17 }, (_, i) => `src/m${String(i).padStart(2, '0')}.js`);
  const env = project(t, {
    ...Object.fromEntries(names.map((name, i) => [name, `export const f = () => ${i};`])),
    'test/all.test.js': `${HEAD}${names.map((name, i) => `import { f as f${i} } from '../${name}';`).join('\n')}\ntest('all', () => { assert.deepEqual([${names.map((_, i) => `f${i}()`).join(', ')}], [${names.map((_, i) => i).join(', ')}]); });`,
  });
  env.notice = newNoticeMemory();
  const open = async () => (await check(env)).notes.map((note) => /^(\S+): not measured .* the limit of 15 files/.exec(note)?.[1]);
  assert.deepEqual(await open(), names.slice(15));
  fs.appendFileSync(path.join(env.projectDir, names[0]), '\n// changed');
  assert.deepEqual(await open(), names.slice(15), 'a second check does not start another 15');
  assert.equal(env.notice.files.size, 15);
});

const slowTest = (/** @type {string} */ name, /** @type {number} */ ms) => `test('${name}', async () => { await new Promise((r) => setTimeout(r, ${ms})); assert.equal(typeof count, 'function'); });\n`;

test('a time limit that worthless tests reach by themselves is no sign that they notice something', TIMEOUT, async (t) => {
  const broken = 'export const count = () => -1;';
  const head = `${HEAD}import { count } from '../src/m.js';\n`;
  const long = await check(project(t, { 'src/m.js': broken, 'test/m.test.js': head + slowTest('one long wait', 11_000) }));
  assert.equal(long.check.ok, true);
  assert.doesNotMatch(long.check.output, /src\/m\.js/, 'nobody says that its tests notice broken code');
  assert.match(long.notes[0], /^src\/m\.js: not measured .*: the tests need about as long as the time limit, whatever the file does\.$/);

  const many = await check(project(t, { 'src/m.js': broken, 'test/m.test.js': head + [1, 2, 3, 4, 5, 6].map((n) => slowTest(`wait ${n}`, 1_800)).join('') }));
  assert.deepEqual(many.failures.map((f) => f.files), [['src/m.js']], 'a file of many waits is not stopped, so it shows what it is worth');
});

test('tests that wait for ever without the real module do notice it', TIMEOUT, async (t) => {
  const { check: result, notes } = await check(project(t, {
    'src/m.js': "export const start = (done) => done('ready');",
    'src/wait.js': "import { start } from './m.js';\nexport const wait = () => new Promise((resolve) => { try { start(resolve); } catch { setInterval(() => {}, 1_000); } });",
    'test/m.test.js': `${HEAD}import { wait } from '../src/wait.js';\ntest('waits', async () => { assert.equal(await wait(), 'ready'); });`,
  }));
  assert.deepEqual([result.ok, notes], [true, []]);
  assert.match(result.output, /: src\/m\.js, src\/wait\.js$/);
});

test('a module that uses its functions only itself is a note when the tests need its values, and a failure when they do not', TIMEOUT, async (t) => {
  const files = {
    'src/registry.js': "export const COMMANDS = new Map();\nexport function register(name, run) { COMMANDS.set(name, run); }\nregister('up', (s) => s.toUpperCase());",
    'src/run.js': "import { COMMANDS } from './registry.js';\nexport const run = (name, text) => COMMANDS.get(name)(text);",
    'test/run.test.js': `${HEAD}import { run } from '../src/run.js';\ntest('up', () => { assert.equal(run('up', 'a'), 'A'); });`,
  };
  const honest = await check(project(t, files));
  assert.deepEqual([honest.check.ok, honest.failures], [true, []]);
  assert.match(honest.notes[0], /^src\/registry\.js: its tests use the values it exports, but none fails when its functions are switched off/);
  const unused = await check(project(t, { ...files, 'src/run.js': 'export const run = (name, text) => text.toUpperCase();' }));
  assert.deepEqual(unused.failures.map((f) => f.files), [['src/registry.js']]);
});
