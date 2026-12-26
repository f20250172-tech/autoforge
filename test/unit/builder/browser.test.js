// @ts-check
/** Who decides whether the pages of a project were tried: the builder's own look, never a test. Real child processes. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { NO_BROWSER_REASON, PAGES_CHECK, PAGES_NOT_TRIED, findProjectBrowser, pathTooLong } from '../../../src/builder/browser.js';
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
  const dir = project(t, { 'test/a.page.test.js': `${HEAD}${PASSES}${skips()}` });
  const run = (/** @type {string | null | undefined} */ browser) => runNodeTests(dir, ['test/a.page.test.js'], { browser });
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
    const run = await runNodeTests(project(t, { 'test/a.page.test.js': `${HEAD}${PASSES}${content}` }), ['test/a.page.test.js'], { browser: null });
    assert.deepEqual([run.ok, run.problems, run.pagesNotTried], [false, SKIPPED, 1], name);
    assert.equal(run.atFault.length, 1, `${name}: only the one that is not excused is named`);
    if (name !== 'more than the reason') assert.doesNotMatch(run.atFault[0].problem, /"(own|page # 1)"/, name);
  }
  const failing = await runNodeTests(project(t, { 'test/a.page.test.js': `${HEAD}${skips()}test('f', () => assert.equal(1, 2));` }), ['test/a.page.test.js'], { browser: null });
  assert.deepEqual(failing.problems, ['no test passed', '1 test(s) failed']);
});

test('only a page test may lack a browser: the same words in a test of requests are a skipped test', async (t) => {
  const skip = `${HEAD}${PASSES}${skips()}`;
  const dir = project(t, { 'test/01-a.test.js': skip, 'test/01-a.page.test.js': skip, 'test/foundation/pages.test.js': skip });
  const wrong = await runNodeTests(dir, ['test/01-a.test.js', 'test/01-a.page.test.js'], { browser: null });
  assert.deepEqual([wrong.ok, wrong.problems, wrong.pagesNotTried], [false, SKIPPED, 1]);
  assert.deepEqual(wrong.atFault, [{ file: 'test/01-a.test.js', problem: '"page # 1" is skipped or marked todo' }], 'and the file is named');
  const right = await runNodeTests(dir, ['test/01-a.page.test.js', 'test/foundation/pages.test.js'], { browser: null });
  assert.deepEqual([right.ok, right.problems, right.pagesNotTried], [true, [], 2], 'the tests of the foundation lack it as well');
});

/** The driver as it is, with a program that starts only from the n-th try on. @param {number} from */
const flaky = (from) => ({
  'lib/browser-testing.js': `import fs from 'node:fs';
export const openBrowser = (t) => {
  fs.appendFileSync('starts.txt', 'x');
  if (fs.readFileSync('starts.txt', 'utf8').length >= ${from}) return {};
  t.skip('${NO_BROWSER_REASON} that starts. The browser ended at once: no space left on device');
  throw new Error('Skipped, not failed');
};`,
  'test/01-a.page.test.js': `${HEAD}import { openBrowser } from '../lib/browser-testing.js';\ntest('F1.1 page', async (t) => { assert.ok(await openBrowser(t)); });`,
});

test('a browser that was found and does not start in a test: the run is repeated once, and then it is said', async (t) => {
  const run = (/** @type {number} */ from) => runNodeTests(project(t, flaky(from)), ['test/01-a.page.test.js'], { browser: '/usr/bin/browser' });
  const once = await run(2);
  assert.deepEqual([once.ok, once.problems, once.noBrowserStart, once.passed.map(({ name }) => name)], [true, [], null, ['F1.1 page']]);
  const never = await run(9);
  assert.deepEqual([never.ok, never.noBrowserStart, never.atFault], [false, 'The browser ended at once: no space left on device', []], 'no file is at fault');
  assert.ok(never.problems.includes('the browser could not be started: The browser ended at once: no space left on device'));
  // In a test of requests the same words are no reason, whatever they say.
  const files = flaky(9);
  const dir = project(t, { 'lib/browser-testing.js': files['lib/browser-testing.js'], 'test/01-a.test.js': files['test/01-a.page.test.js'] });
  const claimed = await runNodeTests(dir, ['test/01-a.test.js'], { browser: '/usr/bin/browser' });
  assert.deepEqual([claimed.ok, claimed.noBrowserStart, claimed.atFault.map(({ file }) => file)], [false, null, ['test/01-a.test.js']]);
  assert.equal(fs.readFileSync(path.join(dir, 'starts.txt'), 'utf8').length, 1, 'and nothing is repeated');
});

const TOO_LONG = '/opt/chrome is installed, but it cannot start: the path of the temporary folder is too long for it (/a/b). Set TMPDIR to a folder with a short path, for example TMPDIR=/tmp';

test('the words for a path that is too long are those of the starter; what a browser printed is no such reason', () => {
  const program = fs.readFileSync(path.join(path.dirname(DRIVER), 'browser-program.js'), 'utf8').replace(/`\s*\+ `/g, '');
  assert.ok(program.includes('is installed, but it cannot start: the path of the temporary folder is too long for it ('));
  assert.equal(pathTooLong(TOO_LONG), 'the path of the temporary folder is too long for it (/a/b). Set TMPDIR to a folder with a short path, for example TMPDIR=/tmp');
  for (const other of [NO_BROWSER_REASON, `${NO_BROWSER_REASON} that starts. /opt/chrome: it ended at once.`, 'not today', '']) assert.equal(pathTooLong(other), null, other);
});

test('a browser that only the path of the temporary folder keeps from starting: said at once, in words of its own, and no test is at fault', async (t) => {
  const files = { 'test/01-a.page.test.js': `${HEAD}import fs from 'node:fs';\nfs.appendFileSync('runs.txt', 'x');\n${PASSES}${skips(TOO_LONG)}`, 'test/01-a.test.js': `${HEAD}${PASSES}${skips(TOO_LONG)}` };
  const dir = project(t, files);
  const run = await runNodeTests(dir, ['test/01-a.page.test.js'], { browser: '/opt/chrome' });
  assert.deepEqual([run.ok, run.atFault, run.problems], [false, [], [`the browser could not be started: ${pathTooLong(TOO_LONG)}`]]);
  assert.equal(fs.readFileSync(path.join(dir, 'runs.txt'), 'utf8'), 'x', 'the path is as long the second time');
  const requests = await runNodeTests(dir, ['test/01-a.test.js'], { browser: '/opt/chrome' });
  assert.deepEqual([requests.noBrowserStart, requests.atFault.map(({ file }) => file)], [null, ['test/01-a.test.js']], 'a test of requests needs no browser');
  const verify = await verifyProject(/** @type {any} */ ({
    projectDir: project(t, { 'test/01-a.page.test.js': files['test/01-a.page.test.js'] }), plan: { files: [] }, spec: {}, browser: '/opt/chrome', signal: new AbortController().signal, log() {},
    stack: { requiredFiles: [], entryFiles: [], scaffolded: [], needsTests: false },
  }));
  assert.equal(verify.failures[0].check, PAGES_CHECK);
  assert.match(verify.failures[0].detail, /is installed\. This is no defect of the code: only the place of the temporary files.*Set TMPDIR to a folder with a short path/);
  assert.doesNotMatch(verify.failures[0].detail, /two times in a row|memory/, 'that is about a browser that printed something');
});

test('the look for a browser tells a path that is too long; every other program that does not start stays unsaid', async (t) => {
  const look = async (/** @type {string} */ code, tells = "export const PATH_TOO_LONG = 'PATH_TOO_LONG';") => {
    /** @type {string[]} */
    const told = [];
    const dir = project(t, {
      'lib/browser-testing.js': 'export {};',
      'lib/browser-program.js': `${tells}\nexport const START_MS = 12000;\nexport const findBrowsers = () => ['/opt/chrome'];
export const startBrowser = async () => { throw Object.assign(new Error('too long'), { code: '${code}' }); };`,
    });
    return [await findProjectBrowser(dir, undefined, (sentence) => told.push(sentence)), told];
  };
  assert.deepEqual(await look('PATH_TOO_LONG'), [null, ['too long']]);
  assert.deepEqual(await look('ENOENT'), [null, []]);
  assert.deepEqual(await look('undefined', ''), [null, []], 'a project from before that code');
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
  assert.deepEqual(await seen('/bin/found'), ['/bin/found', 'off', ''], 'and no second program');
  assert.deepEqual(await seen(null), ['', 'off', ''], 'no test finds what the builder did not find');
  assert.deepEqual((await seen(undefined)).slice(2), ['/from/outside']);
});

test('page tests that could not run count neither for nor against the other tests, and alone they prove nothing', async (t) => {
  const verify = (/** @type {string} */ content) => verifyProject(/** @type {any} */ ({
    projectDir: project(t, { 'test/a.page.test.js': `${HEAD}${content}` }), plan: { files: [] }, spec: {}, browser: null, signal: new AbortController().signal, log() {},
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
