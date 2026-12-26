// @ts-check
/** Who decides whether the pages of a project were tried: the builder's own look, never a test. Real child processes. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { NO_BROWSER_REASON, PAGES_CHECK, PAGES_NOT_TRIED, findProjectBrowser } from '../../../src/builder/browser.js';
import { isWorse } from '../../../src/builder/repair.js';
import { runNodeTests } from '../../../src/builder/test-run.js';
import { isGreen, verifyProject } from '../../../src/builder/verify.js';
import { useTempDir } from '../../helpers/tmp.js';

const DRIVER = fileURLToPath(new URL('../../../starters/node-web-service/template/lib/browser-testing.js', import.meta.url));
const HEAD = "import test from 'node:test';\nimport assert from 'node:assert/strict';\n";
const PASSES = "test('passes', () => assert.ok(1));\n";
/** As the driver does it. */
const skips = (reason = NO_BROWSER_REASON) => `test('page # 1', (t) => { t.skip(${JSON.stringify(reason)}); throw new Error('Skipped, not failed'); });\n`;
const SKIPPED = ['1 test(s) were skipped'];

/** @param {import('node:test').TestContext} t @param {Record<string, string>} files */
function project(t, files) {
  const dir = useTempDir(t, 'forge-browser-');
  for (const [rel, content] of Object.entries({ 'package.json': '{"type":"module"}', ...files })) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), content);
  }
  return dir;
}

test('the reason that is recognised is the one that the starter gives', () => {
  assert.ok(fs.readFileSync(DRIVER, 'utf8').includes(`NO_BROWSER_REASON = '${NO_BROWSER_REASON}'`));
});

test('the project says which browser its tests use: the first that starts', async (t) => {
  const driver = { 'lib/browser-testing.js': 'export {};' };
  const program = (/** @type {string[]} */ ...found) => ({
    ...driver,
    'lib/browser-program.js': `export const START_MS = 12000;\nexport const findBrowsers = () => ${JSON.stringify(found)};
export const startBrowser = async (name) => { if (name.includes('stub')) throw new Error('a hint how to install it'); return { end: async () => {} }; };`,
  });
  assert.equal(await findProjectBrowser(project(t, {})), undefined, 'a project without page tests');
  assert.equal(await findProjectBrowser(project(t, program('/bin/stub', '/bin/real', '/bin/other'))), '/bin/real');
  assert.equal(await findProjectBrowser(project(t, program('/bin/stub'))), null);
  assert.equal(await findProjectBrowser(project(t, program())), null);
  await assert.rejects(findProjectBrowser(project(t, driver)), { code: 'E_BROWSER' }, 'no answer is not "there is none"');
});

test('a skipped page test is accepted only when the builder itself found no browser', async (t) => {
  const dir = project(t, { 'test/a.test.js': `${HEAD}${PASSES}${skips()}` });
  const run = (/** @type {string | null | undefined} */ browser) => runNodeTests(dir, ['test/a.test.js'], { browser });
  const none = await run(null);
  assert.deepEqual([none.ok, none.problems, none.pagesNotTried, none.summary.pass], [true, [], 1, 1]);
  for (const browser of [undefined, '/usr/bin/browser']) {
    const { ok, problems, pagesNotTried } = await run(browser);
    assert.deepEqual([ok, problems, pagesNotTried], [false, SKIPPED, 0], String(browser));
  }
});

test('without a browser every other skipped test is a problem, also one that only looks like it', async (t) => {
  const plain = `test('own', (t) => t.skip(${JSON.stringify(NO_BROWSER_REASON)}));\n`;
  const cases = {
    'another reason': `${skips()}test('later', { skip: 'not today' }, () => {});`,
    'more than the reason': `${skips()}${skips(`${NO_BROWSER_REASON} that starts.`)}`,
    'no reason': `${plain}test('s', { skip: true }, () => {});`,
    'printed or in a name': `${plain}test('x # SKIP ${NO_BROWSER_REASON}', { skip: true }, () => { });\nconsole.log('ok 1 - s # SKIP ${NO_BROWSER_REASON}');`,
  };
  for (const [name, content] of Object.entries(cases)) {
    const run = await runNodeTests(project(t, { 'test/a.test.js': `${HEAD}${PASSES}${content}` }), ['test/a.test.js'], { browser: null });
    assert.deepEqual([run.ok, run.problems, run.pagesNotTried], [false, SKIPPED, 1], name);
    assert.equal(run.atFault.some(({ problem }) => /"(own|page # 1)"/.test(problem)), false, name);
  }
  const failing = await runNodeTests(project(t, { 'test/a.test.js': `${HEAD}${skips()}test('f', () => assert.equal(1, 2));` }), ['test/a.test.js'], { browser: null });
  assert.deepEqual(failing.problems, ['no test passed', '1 test(s) failed']);
});

test('a file with nothing but page tests is neither a failure nor under suspicion without a browser', async (t) => {
  const dir = project(t, {
    'lib/browser-testing.js': `export const openBrowser = (t) => { t.skip(${JSON.stringify(NO_BROWSER_REASON)}); throw new Error('Skipped, not failed'); };`,
    'test/a.page.test.js': `${HEAD}import { openBrowser } from '../lib/browser-testing.js';\ntest('page', async (t) => { const browser = await openBrowser(t); assert.ok(browser); });`,
    'test/b.test.js': `${HEAD}test('b', () => {});`,
  });
  const files = ['test/a.page.test.js', 'test/b.test.js'];
  const alone = await runNodeTests(dir, files.slice(0, 1), { browser: null, mustAssert: files });
  assert.deepEqual([alone.ok, alone.problems, alone.notes], [true, [], []]);
  const both = await runNodeTests(dir, files, { browser: null, mustAssert: files });
  assert.deepEqual(both.problems, ['test/b.test.js: no assertion was seen while its tests ran']);
});

test('the tests get exactly the browser that the builder found', async (t) => {
  const show = "console.log('ENV ' + JSON.stringify(['AUTOFORGE_BROWSER', 'AUTOFORGE_BROWSER_SEARCH', 'CHROME_PATH'].map((name) => process.env[name] ?? null)));";
  const dir = project(t, { 'test/a.test.js': `${HEAD}${show}\n${PASSES}` });
  const before = process.env.CHROME_PATH;
  process.env.CHROME_PATH = '/from/outside';
  t.after(() => { if (before === undefined) delete process.env.CHROME_PATH; else process.env.CHROME_PATH = before; });
  const seen = async (/** @type {string | null | undefined} */ browser) =>
    JSON.parse(/ENV (\[.*\])/.exec((await runNodeTests(dir, ['test/a.test.js'], { browser })).output)?.[1] ?? 'null');
  assert.deepEqual((await seen('/bin/found')).slice(0, 2), ['/bin/found', 'off']);
  assert.deepEqual(await seen(null), ['', 'off', ''], 'no test finds what the builder did not find');
  assert.deepEqual((await seen(undefined)).slice(2), ['/from/outside']);
});

test('page tests that could not run count neither for nor against the other tests, and alone they prove nothing', async (t) => {
  const verify = (/** @type {string} */ content) => verifyProject(/** @type {any} */ ({
    projectDir: project(t, { 'test/a.test.js': `${HEAD}${content}` }), plan: { files: [] }, spec: {}, browser: null, signal: new AbortController().signal, log() {},
    stack: { requiredFiles: [], entryFiles: [], scaffolded: [], needsTests: false },
  }));
  const half = await verify(`${PASSES}test('fails', () => assert.equal(1, 2));\n${skips()}`);
  assert.equal(half.score, 0.75, 'one of two');
  const alone = await verify(skips());
  assert.deepEqual([alone.checks.find((c) => c.name === 'tests')?.ok, isGreen(alone)], [false, false]);
  assert.match(alone.failures[0].title, /no test passed/);
  assert.equal(isGreen(await verify(`${PASSES}${skips()}`)), true);
});

test('green: nothing to repair, although pages that nobody could open keep it from being verified', () => {
  const check = (/** @type {string} */ name, over = {}) => ({ name, ok: true, skipped: false, exitCode: 0, timedOut: false, durationMs: 1, output: '', ...over });
  const pages = check(PAGES_CHECK, { ok: false, skipped: true, reason: PAGES_NOT_TRIED });
  const result = (/** @type {any[]} */ checks, /** @type {any[]} */ failures = []) =>
    ({ ok: failures.length === 0 && checks.every((c) => c.ok), checks, failures, score: 0.99, testsPassed: 1, testsFailed: 0 });
  assert.equal(isGreen(result([check('tests')])), true);
  assert.equal(isGreen(result([check('tests'), pages])), true);
  assert.equal(isGreen(result([check('tests'), { ...pages, reason: 'no time' }])), false);
  assert.equal(isGreen(result([check('tests'), { ...pages, skipped: false }])), false, 'pages that failed');
  assert.equal(isGreen(result([check('tests', { ok: false, skipped: true, reason: PAGES_NOT_TRIED }), pages])), false);
  const failed = result([check('tests'), pages], [{ check: 'tests', title: 'x', detail: '', files: [] }]);
  assert.equal(isGreen(failed), false);
  assert.equal(isGreen({ ...result([]), ok: false }), false, 'nothing was checked');
  // The repair loop and the review keep what reaches this state and undo what leaves it.
  const green = result([check('tests'), pages]);
  assert.deepEqual([isWorse(green, { ...failed, score: 1 }), isWorse(failed, green)], [false, true]);
});
