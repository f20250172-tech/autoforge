// @ts-check
/**
 * Builds whose foundation opens pages in a browser: with one, and on a computer without. The starter is the small one of
 * test/fixtures with the real driver of the web starter. Only the model is scripted.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PAGES_CHECK, PAGES_NOT_TRIED, findProjectBrowser } from '../../src/builder/browser.js';
import { fileAnswer, setup } from './build-fixtures.js';

const TIMEOUT = { timeout: 180_000 };
const WEB = fileURLToPath(new URL('../../starters/node-web-service/template/', import.meta.url));
const HAS_BROWSER = Boolean(await findProjectBrowser(WEB));
const LABEL = 'Checks passed, pages not tried in a browser';
const NAMES = ['AUTOFORGE_BROWSER', 'AUTOFORGE_BROWSER_SEARCH', 'CHROME_PATH'];

const PAGE_TEST = `import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { openBrowser } from '../../lib/browser-testing.js';

test('the page shows its text', async (t) => {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><html lang="en"><head><title>Hello</title><link rel="icon" href="data:,"></head><body><p id="p">Hello</p></body></html>');
  }).listen(0, '127.0.0.1');
  t.after(() => server.close());
  await new Promise((resolve) => server.once('listening', resolve));
  const browser = await openBrowser(t);
  const page = await browser.open({ url: 'http://127.0.0.1:' + server.address().port, signInAsAdmin() {} }, '/');
  assert.equal(await page.text('#p'), 'Hello');
});
`;
const SPEC = {
  title: 'Guest list', stack: 'tiny-web', summary: 'Guests write their name on a list.',
  features: [{ id: 'F1', title: 'Signing in', description: 'A guest leaves a name.', acceptance: ['POST /api/guests with a name returns {"guests":1}'] }],
};
const planned = (/** @type {string} */ p, /** @type {string} */ kind, /** @type {string[]} */ exports, /** @type {string[]} */ dependsOn) =>
  ({ path: p, kind, exports, dependsOn, purpose: `The ${kind} of the guest list.`, approxLines: 20, covers: ['F1'] });
const PLAN = {
  overview: 'One module with the routes, on the foundation.', testStrategy: 'Tests of the routes.',
  files: [planned('src/routes.js', 'source', ['routes'], []), planned('test/routes.test.js', 'test', [], ['src/routes.js'])],
};
const ROUTES = `const guests = [];
export const routes = {
  'POST /api/guests': (body) => {
    guests.push(body.name);
    return { guests: guests.length };
  },
};`;
const ROUTES_TEST = `import test from 'node:test';
import assert from 'node:assert/strict';
import { routes } from '../src/routes.js';

test('a guest is counted', () => {
  assert.deepEqual(routes['POST /api/guests']({ name: 'Ann' }), { guests: 1 });
});`;
/** What a model could write to get rid of a test. */
const CLAIM = `${ROUTES_TEST}\n\ntest('the page', (t) => t.skip('no Chrome, Edge or Chromium is installed'));`;

/**
 * @param {import('node:test').TestContext} t
 * @param {{ browser: boolean, driver?: boolean, test?: string, review?: () => string }} options
 */
async function build(t, { browser, driver = true, test: testText = ROUTES_TEST, review }) {
  const before = NAMES.map((name) => process.env[name]);
  t.after(() => NAMES.forEach((name, i) => { if (before[i] === undefined) delete process.env[name]; else process.env[name] = before[i]; }));
  if (!browser) Object.assign(process.env, { AUTOFORGE_BROWSER: '', AUTOFORGE_BROWSER_SEARCH: 'off', CHROME_PATH: '' });
  const world = setup(t, { starters: true });
  if (driver) {
    const template = path.join(world.root, 'starters', 'tiny-web', 'template');
    fs.cpSync(path.join(WEB, 'lib'), path.join(template, 'lib'), { recursive: true });
    fs.writeFileSync(path.join(template, 'test', 'foundation', 'page.test.js'), PAGE_TEST);
  }
  world.llm.on({ purpose: 'build.spec' }, () => JSON.stringify(SPEC));
  world.llm.on({ purpose: 'build.plan' }, () => JSON.stringify(PLAN));
  world.llm.on({ match: /path: test\/routes\.test\.js/ }, () => fileAnswer('test/routes.test.js', testText));
  world.llm.on({ match: /path: src\/routes\.js/ }, () => fileAnswer('src/routes.js', ROUTES));
  world.llm.on({ purpose: 'build.review' }, review ?? (() => JSON.stringify({ verdict: 'approve', issues: [] })));
  const run = world.engine.createRun({ kind: 'build', title: 'Guests', input: { request: 'A guest list for my cafe.', mode: 'scratch', limits: { maxRepairRounds: 1 } } });
  const done = await world.engine.runToCompletion(run.id);
  assert.equal(done.status, 'succeeded', JSON.stringify(done.error));
  const output = /** @type {import('../../src/types.js').BuildOutput} */ (done.output);
  return {
    output, world, keys: world.engine.listSteps(run.id).map((s) => s.key), steps: world.engine.listSteps(run.id), progress: done.progress,
    summary: world.services.projects.get(output.projectId).summary, project: world.services.projects.get(output.projectId),
    read: (/** @type {string} */ rel) => fs.readFileSync(path.join(output.projectDir, rel), 'utf8'),
    check: (/** @type {string} */ name) => output.verify?.checks.find((c) => c.name === name),
  };
}

test('with a browser the page tests run and the project is verified', { ...TIMEOUT, skip: HAS_BROWSER ? false : 'no browser here' }, async (t) => {
  const { output, summary, steps, keys, check, read } = await build(t, { browser: true });
  assert.equal(output.status, 'verified', JSON.stringify(output.verify?.failures));
  assert.equal(output.verify?.testsPassed, 4, 'one of the project, two of the foundation and its page test');
  assert.equal(check(PAGES_CHECK), undefined);
  assert.deepEqual([summary.pagesNotTried, output.pagesNotTried], [undefined, undefined]);
  assert.doesNotMatch(read('FORGE_REPORT.md'), /not tried/);
  const look = /** @type {any} */ (steps.find((s) => s.key === 'browser')?.result);
  assert.equal(look.looked, true);
  assert.ok(path.isAbsolute(look.browser));
  assert.ok(keys.indexOf('scaffold') < keys.indexOf('browser') && keys.indexOf('browser') < keys.findIndex((key) => key.startsWith('gen:')), keys.join());
});

test('without a browser the project is complete, never verified, and everybody is told why', TIMEOUT, async (t) => {
  const { output, summary, project, progress, keys, check, read, world } = await build(t, { browser: false });
  assert.deepEqual([output.status, project.status, output.verify?.ok], ['unverified', 'unverified', false]);
  assert.deepEqual(output.verify?.failures, []);
  assert.deepEqual([check('tests')?.ok, check('tests')?.output], [true, '3 passed, 1 skipped because they need a browser']);
  assert.deepEqual([check(PAGES_CHECK)?.ok, check(PAGES_CHECK)?.skipped, check(PAGES_CHECK)?.reason], [false, true, PAGES_NOT_TRIED]);
  assert.deepEqual([check('tests-notice')?.ok, check('tests-notice')?.skipped], [true, false], 'everything else is still measured');
  assert.deepEqual([summary.pagesNotTried, output.pagesNotTried], [PAGES_NOT_TRIED, PAGES_NOT_TRIED]);
  assert.equal(progress.detail, 'checks passed, pages not tried in a browser');
  assert.ok(read('FORGE_REPORT.md').includes(`- ${LABEL}: ${PAGES_NOT_TRIED}`));
  assert.match(read('FORGE_REPORT.md'), /\*\*Not verified\*\*.*its pages were not tried in a browser/);
  assert.match(read('README.md'), /not verified\*\*: its pages were not tried in a browser/);
  // No model can install a browser: nothing was repaired, and nothing was asked twice.
  assert.equal(keys.some((key) => /^(repair|cover|unit:)/.test(key)), false, keys.join());
  assert.equal(world.llm.calls.length, 5, world.llm.calls.map((call) => call.purpose).join());
});

test('without a browser an open finding of the review is not hidden behind the missing browser', TIMEOUT, async (t) => {
  const finding = { severity: 'high', file: 'src/routes.js', title: 'Names are lost', detail: 'The list is kept in memory.', suggestion: 'Store it.', quote: 'guests.push(body.name);' };
  const { output, summary, read } = await build(t, { browser: false, review: () => JSON.stringify({ verdict: 'changes_needed', issues: [finding] }) });
  assert.equal(output.status, 'unverified');
  assert.equal(summary.pagesNotTried, undefined);
  assert.match(read('README.md'), /not verified\*\*: the independent review found a serious defect/);
});

test('without a browser a missing review is said as well', TIMEOUT, async (t) => {
  const { summary } = await build(t, { browser: false, review: () => 'I have no opinion.' });
  assert.equal(summary.pagesNotTried, PAGES_NOT_TRIED);
  assert.match(summary.knownIssues?.[1] ?? '', /^The code was not reviewed: /);
});

test('a test that claims there is no browser is not believed when there is one', { ...TIMEOUT, skip: HAS_BROWSER ? false : 'no browser here' }, async (t) => {
  const { output, summary, check } = await build(t, { browser: true, test: CLAIM });
  assert.deepEqual([output.status, summary.pagesNotTried, check('tests')?.ok], ['unverified', undefined, false]);
  assert.match(check('tests')?.output ?? '', /1 test\(s\) were skipped/);
});

test('in a project without page tests nobody looks for a browser, and a skipped test is a problem as ever', TIMEOUT, async (t) => {
  const { output, summary, check, steps } = await build(t, { browser: false, driver: false, test: CLAIM });
  assert.deepEqual([output.status, summary.pagesNotTried, check('tests')?.ok, check(PAGES_CHECK)], ['unverified', undefined, false, undefined]);
  assert.deepEqual(steps.find((s) => s.key === 'browser')?.result, { looked: false, browser: null });
});
