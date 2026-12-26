// @ts-check
/**
 * One step on the real web starter: the feature of its example, with two pages that are tried in a real browser. The
 * models are scripted, and make two of the mistakes that weak models make.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findProjectBrowser } from '../../src/builder/browser.js';
import { useTempDir } from '../helpers/tmp.js';
import { answer, asksFor, growing, planned, target } from './steps-fixtures.js';

const STARTER = fileURLToPath(new URL('../../starters/node-web-service/', import.meta.url));
const BROWSER = await findProjectBrowser(path.join(STARTER, 'template'));
/** Without the picture for the tab: it would be the ninth file. @param {string} name */
const example = (name) => fs.readFileSync(path.join(STARTER, 'example', name), 'utf8').replace(/.*rel="icon".*\n/, '');
const MODULE = 'src/features/01-appointments.js';
const REQUESTS = 'test/01-appointments.test.js';
const PAGES = 'test/01-appointments.page.test.js';
const FEATURE = {
  id: 'F1', title: 'Appointment requests', description: 'A visitor asks for an appointment, the owner answers.',
  statements: ['A visitor who sends the form with a name, an e-mail address and a wish reads "Your request has arrived", and the owner reads the wish on /admin.html.',
    'A visitor who sends the form without phone and e-mail address reads that one of them is needed.'],
};
const HEAD = `import assert from 'node:assert/strict';
import test from 'node:test';
import { startTestService } from '../lib/testing.js';
import { createApp } from '../src/app.js';
`;
const REQUEST_TEST = `${HEAD}
test('F1.1 what a visitor sends is in the list of the owner', async (t) => {
  const site = await startTestService(createApp);
  t.after(site.close);
  const sent = await site.request('POST', '/api/appointments', { body: { name: 'Ada', email: 'ada@example.com', wish: 'Monday' } });
  assert.equal(sent.status, 201);
  const owner = await site.signInAsAdmin();
  assert.equal((await site.request('GET', '/api/admin/appointments.csv', owner)).status, 200);
  const { json } = await site.request('GET', '/api/admin/appointments', owner);
  assert.equal(json.appointments[0].wish, 'Monday');
  assert.equal((await site.request('PATCH', '/api/admin/appointments/1', { ...owner, body: { done: true } })).json.done, true);
});

test('F1.2 without phone and e-mail the visitor is told what is missing', async (t) => {
  const site = await startTestService(createApp);
  t.after(site.close);
  const refused = await site.request('POST', '/api/appointments', { body: { name: 'Ada', wish: 'Monday' } });
  assert.equal(refused.status, 400);
  assert.match(refused.json.error.fields.phone, /phone number or an e-mail address/);
});
`;
const PAGE_TEST = `${HEAD}import { openBrowser } from '../lib/browser-testing.js';

test('F1.1 a visitor sends the form, and the owner reads the wish', async (t) => {
  const site = await startTestService(createApp);
  t.after(site.close);
  const browser = await openBrowser(t);
  const page = await browser.open(site, '/');
  await page.fill('#name', 'Ada');
  await page.fill('#email', 'ada@example.com');
  await page.fill('#wish', 'A check-up on Monday');
  await page.click('#request button');
  await page.waitForText('main', 'Your request has arrived');
  const owner = await browser.open(site, '/admin.html');
  await owner.signInAsOwner();
  await owner.waitForText('#list', 'A check-up on Monday');
  assert.equal(owner.errors.length, 0);
});

test('F1.2 a visitor who leaves both out reads what is needed', async (t) => {
  const site = await startTestService(createApp);
  t.after(site.close);
  const page = await (await openBrowser(t)).open(site, '/');
  await page.fill('#name', 'Ada');
  await page.fill('#wish', 'Monday');
  await page.click('#request button');
  await page.waitForText('main', 'phone number or an e-mail address');
  assert.equal((await page.text('main')).includes('has arrived'), false);
});
`;
const PLAN = {
  overview: 'One module with the requests, the main page with the form, and the page of the owner.', changes: [],
  routes: [
    { method: 'POST', path: '/api/appointments', takes: ['name', 'phone', 'email', 'wish'], answers: '201 { received }', refuses: ['400 phone: Please enter a phone number or an e-mail address.'] },
    { method: 'GET', path: '/api/admin/appointments', takes: ['page'], answers: '200 { appointments: [{ id, name, phone, email, wish, done, created_at }], total, pages }', refuses: [] },
    { method: 'PATCH', path: '/api/admin/appointments/:id', takes: ['done'], answers: '200 { id, done }', refuses: ['404 This request does not exist any more.'] },
    { method: 'GET', path: '/api/admin/appointments.csv', takes: [], answers: '200 a CSV file', refuses: [] },
  ],
  files: ['public/index.html', 'public/main.js', 'public/style.css', 'public/admin.html', 'public/admin.js', MODULE, REQUESTS, PAGES].map((name) => planned(name)),
};

test('the bare foundation of the real web starter passes all checks before any feature exists, and a broken one does not', { timeout: 240_000 }, async (t) => {
  // From the first real build in steps: the smoke check asked for the main page, which the first feature brings, so the
  // foundation "did not pass its own checks" and nothing was built.
  const world = await growing(t, { stack: 'node-web-service', starter: STARTER, browser: BROWSER ?? null });
  assert.equal(fs.existsSync(path.join(world.project.dir, 'public', 'index.html')), false, 'no main page yet');
  const bare = await world.check();
  assert.deepEqual(bare.failures.map((failure) => failure.title), []);
  assert.equal(bare.checks.find((check) => check.name === 'smoke')?.ok, true);
  // The other side: a foundation that does not start is still found.
  fs.writeFileSync(path.join(world.project.dir, 'server.js'), "throw new Error('does not start');\n");
  const broken = await world.check();
  assert.equal(broken.ok, false);
});

test('a step with two pages on the real web starter is tried in a browser and kept', { timeout: 420_000, skip: BROWSER ? false : 'no browser here' }, async (t) => {
  const world = await growing(t, { stack: 'node-web-service', starter: STARTER, browser: BROWSER });
  const { llm } = world;
  world.more.afterFailedAttempt = async () => 'stop';
  llm.on({ purpose: 'build.step-plan' }, () => JSON.stringify(PLAN));
  // A script that shows nothing after the request was sent, and a page test that guesses a class and catches its last wait.
  llm.on({ purpose: 'build.source', match: asksFor('public/main.js') }, () => answer('public/main.js', example('public/main.js').replace('Your request has arrived, and we', 'We')), 1);
  llm.on({ purpose: 'build.test', match: asksFor(PAGES) }, () => answer(PAGES, PAGE_TEST.replace("waitForText('main', 'phone number or an e-mail address')", "waitForText('.phone-error', 'phone number or an e-mail address').catch(() => {})")), 1);
  for (const name of PLAN.files.map((file) => file.path)) {
    llm.on({ match: asksFor(name) }, () => answer(name, name === REQUESTS ? REQUEST_TEST : name === PAGES ? PAGE_TEST : example(name)));
  }
  llm.on({ purpose: 'build.review' }, () => JSON.stringify({ verdict: 'approve', issues: [] }));
  const { records: [record], keys } = await world.grow({ feature: FEATURE, number: 1 });
  assert.equal(record.state, 'kept', record.why);
  assert.deepEqual([record.attempts, record.pagesNotTried, record.verify?.ok], [1, undefined, true]);
  assert.deepEqual(record.statements.map((s) => [s.id, s.test]), [['F1.1', PAGES], ['F1.2', PAGES]]);
  assert.deepEqual(record.files.added, PLAN.files.map((file) => file.path).sort());
  assert.match(world.read('public/main.js'), /Your request has arrived/);

  const asked = llm.calls.filter((/** @type {any} */ call) => target(call) !== '').map(target);
  assert.deepEqual(asked, [REQUESTS, MODULE, 'public/style.css', 'public/index.html', 'public/admin.html', PAGES, PAGES, 'public/main.js', 'public/admin.js', 'public/main.js'],
    'the pages, then their test, then the scripts; at last the script that was wrong, and nothing else');
  const [first, second] = llm.calls.filter((/** @type {any} */ call) => target(call) === PAGES).map((/** @type {any} */ call) => call.messages[1].content);
  assert.match(first, /<server_module>[\s\S]*router\.post\('\/api\/appointments'/, 'the finished module is in view');
  assert.match(first, /--- public\/index\.html \(complete file\) ---[\s\S]*<form id="request"/);
  assert.doesNotMatch(first, /import \{ api, el/, 'the scripts are written later');
  assert.match(second, /uses \.phone-error, which is in no page/);
  assert.match(second, /line \d+: catch must not be used in this file\. A check that fails must end the test/);
  assert.ok(keys.includes('s1.1:accept'), keys.join());
});

test('on a computer without a browser the step is kept as well, and the record says that its pages were not tried', { timeout: 420_000 }, async (t) => {
  const world = await growing(t, { stack: 'node-web-service', starter: STARTER, browser: null });
  world.more.afterFailedAttempt = async () => 'stop';
  world.llm.on({ purpose: 'build.step-plan' }, () => JSON.stringify(PLAN));
  for (const name of PLAN.files.map((file) => file.path)) {
    world.llm.on({ match: asksFor(name) }, () => answer(name, name === REQUESTS ? REQUEST_TEST : name === PAGES ? PAGE_TEST : example(name)));
  }
  world.llm.on({ purpose: 'build.review' }, () => JSON.stringify({ verdict: 'approve', issues: [] }));
  const { records: [record] } = await world.grow({ feature: FEATURE, number: 1 });
  assert.equal(record.state, 'kept', record.why);
  assert.deepEqual([record.pagesNotTried, record.verify?.ok, record.verify?.failures], [true, false, []]);
});

/** The step with scripted answers that are all right, except for the files in `files`. @param {any} world @param {Record<string, string>} [files] */
function scripted(world, files = {}) {
  world.more.afterFailedAttempt = async () => 'stop';
  world.llm.on({ purpose: 'build.step-plan' }, () => JSON.stringify(PLAN));
  const right = (/** @type {string} */ name) => (name === REQUESTS ? REQUEST_TEST : name === PAGES ? PAGE_TEST : example(name));
  for (const name of PLAN.files.map((file) => file.path)) world.llm.on({ match: asksFor(name) }, () => answer(name, files[name] ?? right(name)));
  world.llm.on({ purpose: 'build.review' }, () => JSON.stringify({ verdict: 'approve', issues: [] }));
}

test('a page test that waits for a text the script shows as soon as the page opens does not get the step kept', { timeout: 420_000, skip: BROWSER ? false : 'no browser here' }, async (t) => {
  const world = await growing(t, { stack: 'node-web-service', starter: STARTER, browser: BROWSER });
  // Nobody reads what is missing: F1.2 is false on the page.
  const says = example('public/main.js').replace('form.addEventListener', "button.textContent = 'Send my request';\n\nform.addEventListener");
  const mute = says.replace(/showFieldErrors\(form, error\.fields \?\? \{\}\);\n {4}message\.textContent = error\.message;/, 'console.log(error.message);').replace(', showFieldErrors', '');
  assert.notEqual(mute, says);
  const waits = PAGE_TEST.replace("waitForText('main', 'phone number or an e-mail address')", "waitForText('#request', 'Send my request')");
  assert.notEqual(waits, PAGE_TEST);
  scripted(world, { 'public/main.js': mute, [PAGES]: waits });
  const { records: [record] } = await world.grow({ feature: FEATURE, number: 1 });
  assert.equal(record.state, 'not kept');
  assert.match(record.why ?? '', /F1\.2: its test in test\/01-appointments\.page\.test\.js waits for what the page shows anyway/);
});

test('without a browser a test of requests may not be skipped with the reason of the pages', { timeout: 420_000 }, async (t) => {
  const world = await growing(t, { stack: 'node-web-service', starter: STARTER, browser: null });
  const skips = REQUEST_TEST.replace(/async \(t\) => \{\n(?=[^}]*\n {2}const refused)/, "async (t) => {\n  return t.skip('no Chrome, Edge or Chromium is installed');\n");
  assert.notEqual(skips, REQUEST_TEST);
  scripted(world, { [REQUESTS]: skips });
  const { records: [record] } = await world.grow({ feature: FEATURE, number: 1 });
  assert.equal(record.state, 'not kept');
  assert.match(record.why ?? '', /test\/01-appointments\.test\.js: "F1\.2 .*" is skipped or marked todo/);
});

test('a browser that does not start any more: that is said first, no model is asked to repair anything, and nothing is tried again', { timeout: 420_000, skip: process.platform === 'win32' ? 'a program without an ending' : false }, async (t) => {
  const program = path.join(useTempDir(t), 'browser');
  fs.writeFileSync(program, `#!${process.execPath}\nconsole.error('no space left on device');\nprocess.exit(1);\n`, { mode: 0o755 });
  // One that starts, named from outside: the tests must not take it in place of the one that the builder found.
  const named = process.env.CHROME_PATH;
  process.env.CHROME_PATH = BROWSER ?? '';
  t.after(() => { if (named === undefined) delete process.env.CHROME_PATH; else process.env.CHROME_PATH = named; });
  const world = await growing(t, { stack: 'node-web-service', starter: STARTER, browser: program });
  scripted(world);
  world.more.afterFailedAttempt = async () => 'again';
  const { records: [record], keys } = await world.grow({ feature: FEATURE, number: 1 });
  assert.deepEqual([record.state, record.attempts], ['not kept', 1], 'a second attempt starts no browser either');
  assert.match(record.why ?? '', /^The browser could not be started in the tests, .* no defect of the step:\n- .*the browser could not be started: .*no space left on device/);
  assert.deepEqual(keys.filter((key) => key.includes(':repair:')), []);
  const asked = world.llm.calls.map((/** @type {any} */ call) => call.purpose);
  assert.deepEqual(asked.filter((/** @type {string} */ purpose) => !['build.step-plan', 'build.test', 'build.source'].includes(purpose)), [], 'no repair, no rewrite, no verdict');
  assert.equal(new Set(world.llm.calls.map(target)).size, world.llm.calls.length, 'every file is asked for once');
});
