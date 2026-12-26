// @ts-check
/** Which file a failure points to, and how rounds of repairs are counted. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { failingCount, repairTarget } from '../../../../src/builder/steps/checks.js';
import { DOUBT_AFTER, END_AFTER, createStepRounds } from '../../../../src/builder/steps/check-rounds.js';
import { failureKey, repairOrder } from '../../../../src/builder/steps/check-target.js';
import { findProjectBrowser } from '../../../../src/builder/browser.js';
import { isWorse } from '../../../../src/builder/repair.js';
import { NOTICE_CHECK } from '../../../../src/builder/tests-notice.js';
import { FITTED_CHECK, verifyProject } from '../../../../src/builder/verify.js';
import { MODULE, PAGE_TEST, REQUEST_TEST, SCRIPT, STEP_FILES, stepProject, write } from './checks-project.js';

const PAGE = 'public/orders.html';
/** @param {string} file @param {string} error @param {Record<string, any>} [more] a failed test as `verifyProject` tells it @returns {any} */
const failed = (file, error, more = {}) => ({
  check: 'tests', title: 'F2.1 a visitor orders on the page and is thanked', detail: `${file}:7\n${error}`,
  files: [...(file === PAGE_TEST ? [MODULE, SCRIPT] : file === REQUEST_TEST ? [MODULE] : []), file], ...more,
});
const PAGE_ERROR = `page.waitForText('#message', …) waited for "Thank you": no element matches "#message".
The page /orders.html shows: "Order"
Requests of the page that were refused: POST /api/order → 404
at TestContext.<anonymous> (file:///tmp/x/test/02-orders.page.test.js:12:14)`;

test('what the service answered points to the feature module', (t) => {
  const env = stepProject(t);
  for (const failure of [
    failed(REQUEST_TEST, 'Expected values to be strictly equal:\n\n404 !== 201\n'),
    failed(REQUEST_TEST, "POST /api/orders: the service failed while it answered (status 500). This is a defect in the project's code, not in the test. What the service logged:\nx no such table: order"),
    failed(PAGE_TEST, "POST /api/orders: the service failed while it answered (status 500). This is a defect in the project's code"),
    failed(PAGE_TEST, `${PAGE_ERROR}\nErrors in the page:\n- POST /api/orders was answered with 500: the service failed. It logged: no such table`),
    failed(PAGE_TEST, 'Expected values to be strictly equal:\n\n400 !== 201\n'),
    failed(PAGE_TEST, `${MODULE}: feature.pages names '/order.html', but there is no file public/order.html.`),
    { check: 'smoke', title: 'the application does not start', detail: '', files: [MODULE] },
  ]) assert.equal(repairTarget(env, failure), MODULE, failure.detail);
});

test('a failed step of a page test points to the script of that page', (t) => {
  const env = stepProject(t);
  assert.equal(repairTarget(env, failed(PAGE_TEST, PAGE_ERROR)), SCRIPT);
  assert.equal(repairTarget(env, failed(PAGE_TEST, "The page /orders.html did not open: x.\nThe page /orders.html shows: (nothing)")), SCRIPT);
  // A comparison names no page: the test says which one it was on.
  assert.equal(repairTarget(env, failed(PAGE_TEST, 'Expected values to be strictly equal:\n\nfalse !== true\n')), SCRIPT);
  // The check of the foundation that opens every page.
  assert.equal(repairTarget(env, failed('test/foundation/project-pages-browser.test.js', '1 problem(s) of the pages in a browser:\npublic/orders.html: Uncaught error: x is not defined (public/orders.js:3:1)')), SCRIPT);
  // A page that this step has not written, with a script of the step on it.
  write(env.projectDir, { 'public/chat.js': '//' });
  env.own.add('public/chat.js');
  assert.equal(repairTarget(env, failed('test/foundation/project-pages-browser.test.js', '1 problem(s) of the pages in a browser:\npublic/index.html: Uncaught error: y (public/chat.js:1:1)')), 'public/chat.js');
});

test('with two pages it is the page that the test was on', (t) => {
  const pageTest = STEP_FILES[PAGE_TEST].replace("test('F2.2 a visitor who gives no name reads that it is missing', async (t) => {",
    "test('F2.2 a visitor who gives no name reads that it is missing', async (t) => {\n  const other = '/orders.html';\n  const owner = await b.open(site, '/admin-orders.html');");
  const env = stepProject(t, { files: {
    [PAGE_TEST]: pageTest, 'public/admin-orders.js': '//', 'public/admin-orders.html': '<!-- <script src="/orders.js"></script> --><script type=module src=/lib/site.js></script><script type="module" src="./admin-orders.js"></script>',
  } });
  const compare = 'Expected values to be strictly equal:\n\nfalse !== true\n';
  assert.equal(repairTarget(env, failed(PAGE_TEST, PAGE_ERROR.replace('/orders.html', '/admin-orders.html'))), 'public/admin-orders.js');
  assert.equal(repairTarget(env, failed(PAGE_TEST, compare)), SCRIPT);
  const line = pageTest.split('\n').findIndex((text) => text.includes('/admin-orders.html')) + 2;
  assert.equal(repairTarget(env, failed(PAGE_TEST, `${compare}at x (file:///tmp/x/${PAGE_TEST}:${line}:3)`, { title: 'F2.2 a visitor who gives no name reads that it is missing' })), 'public/admin-orders.js');
  // Pages that only another test of the file opens do not count.
  const at = STEP_FILES[PAGE_TEST].indexOf("test('F2.2");
  write(env.projectDir, { [PAGE_TEST]: STEP_FILES[PAGE_TEST].slice(0, at) + STEP_FILES[PAGE_TEST].slice(at).replace('/orders.html', '/admin-orders.html') });
  assert.equal(repairTarget(env, failed(PAGE_TEST, compare)), SCRIPT);
});

test('a page without a script of its own is the target itself', (t) => {
  const env = stepProject(t, { files: { [SCRIPT]: null, [PAGE]: '<p>Hello</p>' } });
  assert.equal(repairTarget(env, failed(PAGE_TEST, PAGE_ERROR)), PAGE);
});

test('the test file is the target when the gate, a missing test or the test itself is at fault', (t) => {
  const env = stepProject(t);
  for (const failure of [
    { check: 'acceptance', title: 'x', detail: '', files: [PAGE_TEST], ownFault: true },
    failed(PAGE_TEST, '', { ownFault: true }),
    failed(PAGE_TEST, 'site.adminAuth is not a function', { ownFault: true }),
    failed(PAGE_TEST, 'page.goto does not exist. A page has: click(selector, text)'),
    failed(PAGE_TEST, 'cookieJar is not defined\nat x'),
    failed(PAGE_TEST, "page.waitForHidden('#a') takes a selector and nothing else. For a text use page.waitForText"),
  ]) assert.equal(repairTarget(env, failure), PAGE_TEST, failure.detail);
  assert.equal(repairTarget(env, { check: 'reach', title: 'x', detail: '', files: [REQUEST_TEST], ownFault: true }), REQUEST_TEST);
  // The same words about a script of the page or about the service do not blame the test.
  assert.equal(repairTarget(env, failed(PAGE_TEST, `${PAGE_ERROR}\nErrors in the page:\n- Uncaught error: ReferenceError: foo is not defined (public/orders.js:1:1)`)), SCRIPT);
  assert.equal(repairTarget(env, failed(REQUEST_TEST, 'GET /x: the service failed while it answered (status 500). What the service logged:\nfoo is not defined')), MODULE);
});

test('a failure that names only files of earlier steps points to the feature module, because the state before was green', (t) => {
  const env = stepProject(t);
  assert.equal(repairTarget(env, failed('test/01-notes.test.js', '200 !== 500')), MODULE);
  assert.equal(repairTarget(env, { check: 'smoke', title: 'x', detail: '', files: ['public/main.js'] }), MODULE);
  assert.equal(repairTarget(env, { check: 'secrets', title: 'x', detail: '', files: ['src/features/01-notes.js'] }), MODULE);
  // A file of the earlier step that this one has changed is nearer.
  env.own.add('src/features/01-notes.js');
  assert.equal(repairTarget(env, failed('test/01-notes.test.js', 'x', { files: ['src/features/01-notes.js', 'test/01-notes.test.js'] })), 'src/features/01-notes.js');
});

test('a module of the step that the service names is the target, and so are files named line by line', (t) => {
  const env = stepProject(t);
  env.own.add('src/prices.js');
  assert.equal(repairTarget(env, failed(REQUEST_TEST, 'POST /x: the service failed while it answered (status 500). What the service logged:\nTypeError\n    at total (src/prices.js:4:2)')), 'src/prices.js');
  assert.equal(repairTarget(env, failed('test/foundation/project-pages.test.js', 'x', { files: ['public/index.html', PAGE], lines: { 'public/index.html': ['x'], [PAGE]: ['y'] } })), PAGE);
  assert.equal(repairTarget(env, { check: 'sql', title: 'x', detail: '', files: [MODULE], ownFault: true }), MODULE);
});

test('no file is named, or no rewriting helps: there is no target', (t) => {
  const env = stepProject(t);
  assert.equal(repairTarget(env, { check: 'tests', title: 'x', detail: '', files: [] }), undefined);
  assert.equal(repairTarget(env, { check: NOTICE_CHECK, title: 'x', detail: '', files: [MODULE] }), undefined);
});

test('what keeps the rest from working is repaired first, and tests last', (t) => {
  const env = stepProject(t);
  const order = repairOrder(env, [
    { check: 'reach', title: '', detail: '', files: [REQUEST_TEST], ownFault: true }, failed(PAGE_TEST, '', { ownFault: true }), failed(PAGE_TEST, PAGE_ERROR), failed(REQUEST_TEST, 'x'),
    { check: 'sql', title: '', detail: '', files: ['src/features/02-orders.js'] }, { check: 'syntax', title: '', detail: '', files: [SCRIPT] },
  ]);
  assert.deepEqual(order.map(({ target, failure }) => [target, failure.check]), [
    [SCRIPT, 'syntax'], [MODULE, 'sql'], [MODULE, 'tests'], [SCRIPT, 'tests'], [PAGE_TEST, 'tests'], [REQUEST_TEST, 'reach']]);
});

/* ─────────────────────────── counting ─────────────────────────── */

/** @param {number} testsFailed @param {Array<[name: string, ok: boolean, skipped?: boolean]>} checks @param {any[]} [failures] @returns {any} */
const result = (testsFailed, checks, failures = [{ check: 'tests', title: 'x', files: [], detail: '' }]) => ({
  ok: false, score: 0.6801, testsFailed, testsPassed: 200, failures, checks: checks.map(([name, ok, skipped = false]) => ({ name, ok, skipped })),
});

test('failing tests and failed checks are counted; what was not measured is not', () => {
  assert.equal(failingCount(result(3, [['tests', false], ['sql', false], ['reach', false, true], ['syntax', true]])), 5);
  assert.equal(failingCount({ ...result(0, [['tests', true]]), testsFailed: null }), 0);
});

test('a round of a step is worse only when more fails, whatever the share of all tests says', () => {
  const two = result(2, [['tests', false]]);
  assert.equal(isWorse(result(3, [['tests', false]]), two, true), true);
  assert.equal(isWorse(result(2, [['tests', false]]), two, true), false);
  assert.equal(isWorse({ ...result(1, [['tests', false]]), score: 0.5 }, two, true), false, 'one less fails');
  assert.equal(isWorse({ ...result(1, [['tests', false]]), score: 0.5 }, two), true, 'the build of a whole project compares the share as before');
  // The request test is solved, and only now the routes are measured.
  assert.equal(isWorse(result(0, [['tests', true], ['reach', false]]), result(1, [['tests', false], ['reach', false, true]]), true), false);
  // A missing statement test is finally there and shows a defect.
  const missing = result(0, [['tests', true], ['acceptance', false]], [{ check: 'acceptance', title: 'x', detail: '', files: [REQUEST_TEST], ownFault: true }]);
  assert.equal(isWorse(result(2, [['tests', false], ['acceptance', true]]), missing, true), false);
});

/* ─────────────────────────── the rounds ─────────────────────────── */

test('the same failures: after two rounds the test is doubted once, after two more it ends', (t) => {
  const env = stepProject(t);
  const rounds = createStepRounds(env);
  const failures = [failed(REQUEST_TEST, '404 !== 201')];
  assert.deepEqual([DOUBT_AFTER, END_AFTER], [2, 4]);
  const doubted = [];
  let count = 0;
  while (!rounds.isAtAnEnd() && count < 10) {
    const choice = rounds.choose(failures);
    assert.equal(choice.target, MODULE);
    doubted.push(choice.doubted);
    rounds.note(failures, [{ ...failures[0], detail: `${REQUEST_TEST}:9\nother words` }], choice);
    count++;
  }
  assert.deepEqual([count, doubted], [4, [null, null, REQUEST_TEST, null]]);
});

test('a round that changes what fails starts the count again', (t) => {
  const rounds = createStepRounds(stepProject(t));
  const [one, two] = [[failed(REQUEST_TEST, 'x')], [failed(REQUEST_TEST, 'x', { title: 'F2.2 other' })]];
  const go = (/** @type {any[]} */ before, /** @type {any[]} */ after) => {
    const choice = rounds.choose(before);
    rounds.note(before, after, choice);
    return choice.doubted;
  };
  assert.deepEqual([go(one, one), go(one, one), go(one, two), go(two, two), go(two, two), go(two, two), rounds.isAtAnEnd(), go(two, two), rounds.isAtAnEnd()],
    [null, null, REQUEST_TEST, null, null, REQUEST_TEST, false, null, true]);
});

test('a test of an earlier step or of the foundation is never doubted', (t) => {
  const rounds = createStepRounds(stepProject(t));
  const failures = [failed('test/01-notes.test.js', 'x'), failed('test/foundation/project-routes.test.js', 'x')];
  for (let i = 0; i < 4; i++) {
    const choice = rounds.choose(failures);
    assert.deepEqual([choice.target, choice.doubted], [MODULE, null]);
    rounds.note(failures, failures, choice);
  }
});

test('a file that was written in vain lets the next failure go first', (t) => {
  const rounds = createStepRounds(stepProject(t));
  const [server, page] = [failed(REQUEST_TEST, 'x'), failed(PAGE_TEST, PAGE_ERROR)];
  const first = rounds.choose([server, page]);
  assert.deepEqual([first.target, first.about], [MODULE, [failureKey(server)]]);
  rounds.note([server, page], [server, page], first);
  const second = rounds.choose([server, page]);
  assert.equal(second.target, SCRIPT);
  rounds.note([server, page], [server], second);
  assert.equal(rounds.choose([server]).target, MODULE, 'nothing else is left');
});

test('a failure that names no file goes to the feature module, the same on another line is the same', (t) => {
  const rounds = createStepRounds(stepProject(t));
  assert.equal(rounds.choose([{ check: 'tests', title: 'the test run did not finish', detail: '', files: [] }]).target, MODULE);
  assert.equal(failureKey({ check: FITTED_CHECK, title: 'a.js:12:4 x', detail: '', files: [] }), failureKey({ check: FITTED_CHECK, title: 'a.js:9 x', detail: '', files: [] }));
});

/* ─────────────────────────── with a browser ─────────────────────────── */

test('real failures of pages and of the service point to the right file', { timeout: 240_000 }, async (t) => {
  const env = stepProject(t);
  env.browser = await findProjectBrowser(env.projectDir);
  if (!env.browser) return t.skip('no browser on this computer');
  /** @type {Array<[file: string, from: string, to: string, target: string]>} */
  const defects = [
    [SCRIPT, "message.textContent = `Thank you, ${order.name}`;", '', SCRIPT],
    [SCRIPT, "'/api/orders', Object", "'/api/order', Object", SCRIPT],
    [SCRIPT, "document.querySelector('#form')", "document.querySelector('#order-form')", SCRIPT],
    [MODULE, 'return order;', 'return { id: order.id };', SCRIPT], // the page reads a field that is not there; the request test names the module
    [MODULE, 'INSERT INTO orders', 'INSERT INTO order_list', MODULE],
  ];
  for (const [file, from, to, target] of defects) {
    write(env.projectDir, { ...STEP_FILES, [file]: STEP_FILES[file].replace(from, to) });
    assert.notEqual(STEP_FILES[file].replace(from, to), STEP_FILES[file]);
    const { failures } = await verifyProject(env);
    const pages = failures.filter((failure) => failure.files.includes(PAGE_TEST));
    assert.ok(pages.length > 0, JSON.stringify(failures));
    for (const failure of pages) assert.equal(repairTarget(env, failure), target, failure.detail);
    for (const failure of failures.filter((one) => one.files.includes(REQUEST_TEST))) assert.equal(repairTarget(env, failure), MODULE, failure.detail);
    assert.equal(createStepRounds(env).choose(failures).target, file, 'and the file with the defect is written first');
  }
});
