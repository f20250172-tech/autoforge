// @ts-check
/**
 * The starter "node-web-service": what AutoForge copies into a new project has to work, the conventions given to the
 * models have to be true, and an application written by them has to pass without touching the foundation.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { auditSource, checkSyntax, scanSecrets, smokeServer } from '../../src/builder/gates.js';
import { isProjectFile } from '../../src/builder/projects.js';
import { runCommand, startProcess } from '../../src/core/proc.js';
import { findBrowsers } from '../../starters/node-web-service/template/lib/browser-program.js';
import { NO_BROWSER_REASON } from '../../starters/node-web-service/template/lib/browser-testing.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const STARTER = path.join(ROOT, 'starters', 'node-web-service');
const TEMPLATE = path.join(STARTER, 'template');
const starter = JSON.parse(fs.readFileSync(path.join(STARTER, 'starter.json'), 'utf8'));
const conventions = fs.readFileSync(path.join(STARTER, starter.conventions), 'utf8');

const [BROWSER] = findBrowsers();
/** As on a computer without a browser. */
const WITHOUT_BROWSER = {
  AUTOFORGE_BROWSER: path.join(ROOT, 'no-such-browser'), CHROME_PATH: '', AUTOFORGE_BROWSER_SEARCH: 'off',
};
/** The runner of the builder passes on few variables, so the browser that was found here is named to the projects. */
const WITH_BROWSER = BROWSER === undefined ? WITHOUT_BROWSER : { AUTOFORGE_BROWSER: BROWSER };
const needsBrowser = { timeout: 200_000, skip: BROWSER === undefined && NO_BROWSER_REASON };

/** @param {string} dir @returns {string[]} files as POSIX paths relative to `dir` */
const filesIn = (dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile())
  .map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'))
  .sort();

/** A new project as a build makes it: the template with its texts filled in, plus the written files. */
function createProject(t, { summary = 'Appointments', from = path.join(STARTER, 'example'), files = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-starter-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  fs.cpSync(TEMPLATE, dir, { recursive: true });
  const file = path.join(dir, 'package.json');
  const text = fs.readFileSync(file, 'utf8').replaceAll('__PROJECT_SLUG__', 'appointments')
    .replaceAll('__PROJECT_SUMMARY__', () => JSON.stringify(summary.slice(0, 200)).slice(1, -1));
  fs.writeFileSync(file, text);
  if (from) fs.cpSync(from, dir, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), content);
  }
  return dir;
}

/**
 * Run the test script of a project and count. The builder's own runner gives it a clean environment: with the variables
 * of this test run the inner `node --test` would skip every file and still exit with 0.
 */
async function runTests(dir, env = WITH_BROWSER) {
  const { scripts } = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  const args = [...scripts.test.matchAll(/"([^"]+)"|(\S+)/g)].map((m) => m[1] ?? m[2]);
  assert.deepEqual(args.slice(0, 2), ['node', '--test']);
  const { code, output } = await runCommand({
    cmd: process.execPath, args: ['--test', '--test-reporter=tap', ...args.slice(2)], cwd: dir, env, timeoutMs: 180_000,
    maxOutputBytes: 5_000_000,
  });
  const count = (/** @type {string} */ what) => Number(new RegExp(`^# ${what} (\\d+)`, 'm').exec(output)?.[1] ?? -1);
  // A test that is skipped for want of a browser ends with an error, which does not count.
  const failures = output.split('\n').filter((line) => /^\s*not ok/.test(line) && !/ # SKIP /.test(line));
  return { code, failures, output, passed: count('pass'), failed: count('fail'), skipped: count('skipped') };
}

/** @param {string} dir @returns {number} test cases written in the files of a folder */
const testsWritten = (dir) => filesIn(dir).filter((name) => name.endsWith('.test.js'))
  .map((name) => fs.readFileSync(path.join(dir, name), 'utf8'))
  .map((text) => text.match(/^\s*(?:test|onlyWithFileModes)\('/gm)?.length ?? 0)
  .reduce((sum, count) => sum + count, 0);

test('a project with the example passes its tests and those of the foundation', { timeout: 200_000 }, async (t) => {
  const result = await runTests(createProject(t));
  assert.deepEqual(result.failures, [], result.output.slice(-3000));
  assert.deepEqual([result.code, result.failed], [0, 0]);
  if (BROWSER !== undefined) assert.equal(result.skipped, 0, result.output.slice(-3000));
  const foundation = testsWritten(path.join(TEMPLATE, 'test', 'foundation'));
  const example = testsWritten(path.join(STARTER, 'example', 'test'));
  assert.ok(foundation >= 100 && example >= 12, `${foundation} + ${example} tests are written`);
  const onWindows = process.platform === 'win32' ? 3 : 0; // file modes and links
  assert.equal(result.passed + result.skipped, foundation + example - onWindows);
});

/** @returns {Record<string, string>} the files of the example in the conventions */
function printedExample() {
  const code = /```\n([\s\S]*?)```/.exec(conventions)?.[1] ?? '';
  const parts = code.split(/^FILE (\S+)\n/m).slice(1);
  /** @type {Record<string, string>} */
  const files = {};
  for (let i = 0; i < parts.length; i += 2) files[parts[i]] = parts[i + 1];
  return files;
}

/** The check of the pages by their text, without the other tests of the foundation. */
const PAGE_CHECK = ['project-pages.test.js', 'page-rules.js', 'page-scripts.js'];
/** The check of the pages in a browser. */
const BROWSER_CHECK = ['project-pages-browser.test.js'];
/** @param {string} dir @param {string[]} kept */
function keepOnly(dir, kept) {
  const folder = path.join(dir, 'test', 'foundation');
  for (const name of filesIn(folder)) if (!kept.includes(name)) fs.rmSync(path.join(folder, name));
}

test('the example in the conventions is complete and passes its test and the check of the pages',
  { timeout: 200_000 }, async (t) => {
    const files = printedExample();
    assert.deepEqual(Object.keys(files),
      ['src/features/01-entries.js', 'public/index.html', 'public/style.css', 'public/main.js',
        'test/01-entries.test.js', 'test/01-entries.page.test.js']);
    const dir = createProject(t, { from: '', files });
    keepOnly(dir, [...PAGE_CHECK, ...BROWSER_CHECK]);
    const result = await runTests(dir);
    const inBrowser = 2; // its own test of the page, and the check of every page
    assert.deepEqual([result.code, result.passed + result.skipped, result.failed], [0, 6 + inBrowser, 0],
      result.output.slice(-3000));
    assert.equal(result.skipped, BROWSER === undefined ? inBrowser : 0);
  });

test('a page that would stay empty in a browser fails the tests of its project', { timeout: 200_000 }, async (t) => {
  const files = {
    ...printedExample(),
    'public/index.html': '<!doctype html><title>x</title><style>p { color: red }</style>\n'
      + '<a href="/admin/login">Owner</a>\n'
      + '<script type="module" src="/lib/site.js"></script><nav id="site-nav"></nav>'
      + "<script type=\"module\">import { api } from './lib/api.js'; list.innerHTML = await api('GET', '/x');</script>\n"
      + '<ul id="entries"></ul><script type="module" src="/main.js"></script>',
    // What a weak model gets wrong between files it writes in separate calls: the script and the page name an
    // element differently, and the script and the server name an address differently.
    'public/main.js': "import { api } from './lib/api.js';\nconst list = document.querySelector('#entry-list');\n"
      + "list.append(String(await api('GET', '/api/entry')));",
  };
  const dir = createProject(t, { from: '', files });
  keepOnly(dir, PAGE_CHECK);
  const result = await runTests(dir, WITHOUT_BROWSER);
  assert.deepEqual([result.code, result.passed, result.failed], [1, 3, 3], result.output.slice(-3000));
  for (const text of ['public/index.html:1: the styles inside this <style> are blocked',
    'public/index.html:3: the code inside this <script> is blocked', 'public/index.html:3: innerHTML is blocked',
    'public/index.html:2: "/admin/login" leads to nothing',
    'public/main.js:2: no element has the id "entry-list"', 'public/index.html has "site-nav", "entries"',
    'public/main.js:3: GET /api/entry is no route of this service', 'POST /api/entries']) {
    assert.ok(result.output.includes(text), text);
  }
});

test('a copy of the printed example whose page names an element differently fails the check', { timeout: 60_000 }, async (t) => {
  const files = printedExample();
  files['public/index.html'] = files['public/index.html'].replace('id="list"', 'id="entries"');
  const dir = createProject(t, { from: '', files });
  keepOnly(dir, PAGE_CHECK);
  const result = await runTests(dir, WITHOUT_BROWSER);
  assert.deepEqual([result.code, result.passed, result.failed], [1, 5, 1], result.output.slice(-3000));
  assert.match(result.output, /public\/main\.js:3: no element has the id "list"/);
  assert.match(result.output, /public\/index\.html has "site-nav", "form", "text", "message", "entries"/);
});

/** @param {string} dir a project with the printed example */
function removeOwnTests(dir) {
  for (const name of ['01-entries.test.js', '01-entries.page.test.js']) fs.rmSync(path.join(dir, 'test', name));
}

test('a route that fails on every call fails the tests of its project, with the cause', { timeout: 200_000 }, async (t) => {
  // From a real build: the project's own test called its functions and never a route, the owner's export crashed on
  // every call, and the project was called verified.
  const keepRouteCheckOnly = (/** @type {string} */ dir) => keepOnly(dir, ['project-routes.test.js']);
  const example = printedExample();
  const good = createProject(t, { from: '', files: example });
  keepRouteCheckOnly(good);
  removeOwnTests(good);
  const fine = await runTests(good);
  assert.deepEqual([fine.code, fine.passed, fine.failed], [0, 1, 0], fine.output.slice(-3000));

  const own = example['src/features/01-entries.js'];
  const last = '    router.admin(\'DELETE\'';
  assert.ok(own.includes(last), 'the printed example changed: adapt this test');
  const broken = createProject(t, { from: '', files: {
    ...example,
    'src/features/01-entries.js': `import { csvFile } from '../../lib/service.js';\n${own.replace(last,
      `    router.admin('GET', '/api/admin/export', () => csvFile('guests.csv', 'not a list of rows'));\n${last}`)}`,
  } });
  keepRouteCheckOnly(broken);
  removeOwnTests(broken);
  const result = await runTests(broken);
  assert.deepEqual([result.code, result.passed, result.failed], [1, 0, 1], result.output.slice(-3000));
  for (const text of ['1 route(s) of the project fail when they are called', 'GET /api/admin/export: the service failed',
    'defect in the project\'s code, not in the test', 'src/features/01-entries.js:']) {
    assert.ok(result.output.includes(text), `${text}\n${result.output.slice(-2500)}`);
  }
});

test('a second feature that would harm a site in use fails the tests of its project; one that only adds passes', { timeout: 200_000 }, async (t) => {
  // Every other test starts with an empty database, where the first two work.
  const second = (/** @type {string} */ sql) => {
    const dir = createProject(t, { from: '', files: { ...printedExample(),
      'src/features/02-status.js': `export const feature = { migrations: [${JSON.stringify(sql)}] };\n` } });
    keepOnly(dir, ['project-data.test.js', 'stored-data.js']);
    removeOwnTests(dir);
    return runTests(dir);
  };
  for (const [sql, message] of [
    ['DROP TABLE entries; CREATE TABLE entries (id INTEGER PRIMARY KEY, text TEXT, created_at INTEGER) STRICT;',
      'To change a table, add a column'],
    ['ALTER TABLE entries ADD COLUMN status TEXT NOT NULL;', 'has no DEFAULT'],
    ['ALTER TABLE entries ADD COLUMN at TEXT DEFAULT CURRENT_TIMESTAMP;', 'Each table had rows'],
    ['CREATE UNIQUE INDEX one ON entries (text);', 'belongs to an earlier feature'],
    ['CREATE TABLE texts (text TEXT NOT NULL UNIQUE) STRICT; INSERT INTO texts SELECT text FROM entries;', 'UNIQUE constraint failed: texts.text'],
    ['CREATE TABLE texts (text TEXT NOT NULL UNIQUE, created_at INTEGER) STRICT; INSERT INTO texts SELECT DISTINCT text, created_at FROM entries;',
      'End an INSERT with ON CONFLICT DO NOTHING'],
  ]) {
    const { code, passed, failed, output } = await second(sql);
    assert.deepEqual([code, passed, failed], [1, 0, 1], output.slice(-3000));
    assert.ok(output.includes('src/features/02-status.js: the site in use would not start any more'), output.slice(-3000));
    assert.ok(output.includes(message), output.slice(-3000));
  }
  // What stands in routes() runs at every start.
  const atStart = createProject(t, { from: '', files: { ...printedExample(), 'src/features/02-tidy.js':
    "export const feature = { routes({ db }) { setTimeout(() => db.run('DELETE FROM entries'), 0); } };\n" } });
  keepOnly(atStart, ['project-data.test.js', 'stored-data.js']);
  removeOwnTests(atStart);
  const late = await runTests(atStart);
  assert.deepEqual([late.passed, late.failed], [0, 1], late.output.slice(-3000));
  assert.match(late.output, /Starting the service takes away what is stored: the table "entries"/);
  fs.writeFileSync(path.join(atStart, 'src', 'features', '02-tidy.js'),
    "export const feature = { routes({ db }) { db.run('DELETE FROM entries'); } };\n");
  assert.match((await runTests(atStart)).output, /02-tidy\.js: "DELETE FROM entries …" is not possible while the service starts/);
  // What the owner has entered stays when the service starts again.
  const hours = (/** @type {string} */ conflict) => fs.writeFileSync(path.join(atStart, 'src', 'features', '02-tidy.js'), `export const feature = {
  migrations: ['CREATE TABLE hours (id INTEGER PRIMARY KEY, text TEXT NOT NULL) STRICT'],
  routes({ db }) { db.run("INSERT INTO hours VALUES (1, 'Monday 9 to 17') ON CONFLICT (id) ${conflict}"); } };\n`);
  hours('DO UPDATE SET text = excluded.text');
  assert.match((await runTests(atStart)).output, /DO UPDATE is not possible while the service starts.*ON CONFLICT DO NOTHING.*\(src\/features\/02-tidy\.js:3\)/);
  hours('DO NOTHING');
  const seeded = await runTests(atStart);
  assert.deepEqual([seeded.passed, seeded.failed], [1, 0], seeded.output.slice(-3000));
  const good = await second("ALTER TABLE entries ADD COLUMN status TEXT NOT NULL DEFAULT 'new'; UPDATE entries SET status = 'old';");
  assert.deepEqual([good.code, good.passed, good.failed], [0, 1, 0], good.output.slice(-3000));
});

/** The printed example with other files, and of all tests only the check in the browser and `ownTest`. */
function browserProject(t, files, ownTest = '') {
  const { 'test/01-entries.test.js': _, 'test/01-entries.page.test.js': __, ...example } = printedExample();
  const dir = createProject(t, { from: '', files: {
    ...example, ...files, ...(ownTest === '' ? {} : { 'test/page.test.js': ownTest }),
  } });
  keepOnly(dir, BROWSER_CHECK);
  return dir;
}

test('a page that throws while it loads fails in the browser, with the page and the message', needsBrowser, async (t) => {
  const script = `${printedExample()['public/main.js']}\ndocument.querySelector('ul').firstChild.remove();\n`;
  const result = await runTests(browserProject(t, { 'public/main.js': script }));
  assert.deepEqual([result.code, result.passed, result.failed], [1, 0, 1], result.output.slice(-3000));
  assert.match(result.output, /public\/index\.html: Uncaught error: TypeError: Cannot read properties of null \(reading 'remove'\) \(public\/main\.js:\d+:\d+\)/);
});

test('a page that asks a failing address while it loads fails in the browser, with the cause', needsBrowser, async (t) => {
  const file = 'src/features/01-entries.js';
  const own = printedExample()[file].replace('SELECT id, text FROM entries', 'SELECT id, text FROM guests');
  assert.ok(own.includes('guests'), 'the printed example changed: adapt this test');
  const result = await runTests(browserProject(t, { [file]: own }));
  assert.deepEqual([result.code, result.passed, result.failed], [1, 0, 1], result.output.slice(-3000));
  assert.match(result.output, /public\/index\.html: GET \/api\/entries was answered with 500.*no such table: guests/);
});

test('an owner\'s page that keeps its sign-in form after the sign-in fails in the browser', needsBrowser, async (t) => {
  // From a real build that was called verified: the service had signed the owner in, and the page showed the form on.
  const html = '<!doctype html><html lang="en"><title>Owner</title><script type="module" src="/admin.js"></script>\n'
    + '<form id="login"><label for="password">Password</label><input id="password" name="password" type="password">\n'
    + '<button>Sign in</button></form><section id="dashboard" hidden><h1>Entries</h1></section></html>';
  const script = `import { api } from './lib/api.js';
const [login, dashboard] = ['#login', '#dashboard'].map((one) => document.querySelector(one));
const show = (signedIn) => { login.hidden = signedIn; dashboard.hidden = !signedIn; };
login.addEventListener('submit', async (event) => {
  event.preventDefault();
  await api('POST', '/api/admin/login', Object.fromEntries(new FormData(login)));
  show(true);
});
api('GET', '/api/admin/me').then(() => show(true), () => show(false));
`;
  const ownTest = `import assert from 'node:assert/strict';
import test from 'node:test';
import { openBrowser } from '../lib/browser-testing.js';
import { startTestService } from '../lib/testing.js';
import { createApp } from '../src/app.js';
test('the owner signs in and sees the entries', async (t) => {
  const site = await startTestService(createApp);
  t.after(site.close);
  const page = await (await openBrowser(t)).open(site, '/admin.html');
  await page.fill('#password', site.adminPassword);
  await page.click('#login button');
  await page.waitForVisible('#dashboard');
  assert.equal(await page.isVisible('#login'), false);
});
`;
  const good = await runTests(browserProject(t, { 'public/admin.html': html, 'public/admin.js': script }, ownTest));
  assert.deepEqual([good.code, good.passed, good.failed], [0, 2, 0], good.output.slice(-3000));

  const broken = script.replace('  show(true);\n});', '  show(false);\n});');
  assert.notEqual(broken, script);
  const result = await runTests(browserProject(t, { 'public/admin.html': html, 'public/admin.js': broken }, ownTest));
  assert.deepEqual([result.code, result.passed, result.failed], [1, 0, 2], result.output.slice(-3000));
  for (const text of [
    // The check that every project has
    'public/admin.html: page.signInAsOwner(): the sign-in worked (POST /api/admin/login → 200), but the page still shows',
    // The test that the project wrote
    'page.waitForVisible(\'#dashboard\'): the element <section id="dashboard"> is not visible: it has the attribute hidden',
    'The page /admin.html shows: "Password Sign in"', 'test/page.test.js:12',
  ]) assert.ok(result.output.includes(text), `${text}\n${result.output.slice(-4000)}`);
});

test('without a browser the checks of the pages are skipped, and the reason is printed', { timeout: 60_000 }, async (t) => {
  const dir = createProject(t, { from: '', files: printedExample() });
  keepOnly(dir, BROWSER_CHECK);
  const result = await runTests(dir, WITHOUT_BROWSER);
  assert.deepEqual([result.code, result.passed, result.failed, result.skipped], [0, 1, 0, 2], result.output);
  assert.equal(result.output.split(`# SKIP ${NO_BROWSER_REASON}`).length - 1, 2, result.output);
});

test('the started service answers its probes', { timeout: 60_000 }, async (t) => {
  const dir = createProject(t);
  const smoke = await smokeServer(dir, { ...starter.run, cmd: process.execPath, probes: starter.probes });
  assert.equal(smoke.ok, true, `${smoke.detail}\n${smoke.output}`);
  assert.match(smoke.output, /Running at http:\/\/127\.0\.0\.1:\d+/);
});

/** Start server.js as an owner does, in the project's own folder. @returns the output and how to stop it */
async function startService(t, dir, env = {}) {
  let output = '';
  const child = startProcess({
    cmd: process.execPath, args: ['server.js'], cwd: dir, env: { PORT: '0', ...env },
    onOutput: (text) => { output += text; },
  });
  t.after(() => child.stop());
  const ended = child.exited.then(() => 'ended');
  while (!/Running at (\S+)/.test(output)) {
    const state = await Promise.race([ended, new Promise((resolve) => setTimeout(resolve, 20))]);
    if (state === 'ended') throw new Error(`The service ended: ${output}`);
  }
  return { url: String(/Running at (\S+)/.exec(output)?.[1]), output: () => output, child };
}

/** @param {string} url @param {string} route @param {Record<string, string>} body */
const post = (url, route, body) => fetch(`${url}/api/admin/${route}`, {
  method: 'POST', headers: { 'content-type': 'application/json', origin: url }, body: JSON.stringify(body),
});
const PRINTED = /sign-in: (\w{5}(?:-\w{5}){3})/;

test('the owner sees the first password once, and neither a build nor a second start changes it', { timeout: 60_000 },
  async (t) => {
    const dir = createProject(t);
    await smokeServer(dir, { ...starter.run, cmd: process.execPath, probes: starter.probes });
    const service = await startService(t, dir);
    const password = String(PRINTED.exec(service.output())?.[1]);
    const port = new URL(service.url).port;
    const again = await runCommand({
      cmd: process.execPath, args: ['server.js'], cwd: dir, env: { PORT: port }, timeoutMs: 20_000,
    });
    assert.equal(again.code, 1);
    assert.match(again.output, /Port \d+ is in use/);
    assert.doesNotMatch(again.output, PRINTED);
    assert.equal((await post(service.url, 'login', { password })).status, 200);
    await service.child.stop();
    const next = await startService(t, dir);
    assert.doesNotMatch(next.output(), PRINTED);
    assert.equal((await post(next.url, 'login', { password })).status, 200);
  });

test('an update with a changed migration does not start and takes nothing from the running one', { timeout: 60_000 },
  async (t) => {
    const dir = createProject(t);
    const service = await startService(t, dir);
    const file = path.join(dir, 'src', 'features', '01-appointments.js');
    const text = fs.readFileSync(file, 'utf8');
    fs.writeFileSync(file, text.replace('  wish TEXT NOT NULL,', '  wish TEXT NOT NULL, place TEXT,'));
    const update = await runCommand({
      cmd: process.execPath, args: ['server.js'], cwd: dir, env: { PORT: '0' }, timeoutMs: 20_000,
    });
    assert.equal(update.code, 1);
    assert.match(update.output, /Could not start: Migration 1 of src\/features\/01-appointments\.js has already run.*delete the data folder/);
    const sent = await fetch(`${service.url}/api/appointments`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Ada', email: 'ada@example.com', wish: 'Monday' }),
    });
    assert.equal(sent.status, 201);
    const password = String(PRINTED.exec(service.output())?.[1]);
    await service.child.stop();
    fs.writeFileSync(file, text);
    const next = await startService(t, dir);
    const signedIn = await post(next.url, 'login', { password });
    const cookie = signedIn.headers.getSetCookie().map((line) => line.split(';')[0]).join('; ');
    const list = await (await fetch(`${next.url}/api/admin/appointments`, { headers: { cookie } })).json();
    assert.equal(list.total, 1);
  });

test('the service stops by itself when it is asked to, and names a wrong setting', { timeout: 60_000 }, async (t) => {
  const dir = createProject(t);
  const server = { cmd: process.execPath, args: ['server.js'], cwd: dir };
  const wrong = await runCommand({ ...server, env: { PORT: 'abc' }, timeoutMs: 20_000 });
  assert.equal(wrong.code, 1);
  assert.match(wrong.output, /Could not start: Please correct these settings: PORT must be a whole number/);
  if (process.platform === 'win32') return; // there is no polite signal to send
  const { url, output, child } = await startService(t, dir);
  await (await fetch(url)).text(); // leaves a connection open, as browsers do
  process.kill(child.pid, 'SIGTERM');
  assert.equal((await child.exited).code, 0);
  assert.match(output(), /Stopping \(SIGTERM\)/);
});

test('the password can be reset from the command line, and the link signs in', { timeout: 60_000 }, async (t) => {
  const dir = createProject(t);
  const command = { cmd: process.execPath, args: ['lib/reset-password.js'], cwd: dir, timeoutMs: 20_000 };
  const early = await runCommand(command);
  assert.equal(early.code, 1);
  assert.match(early.output, /Start the service once first/);
  const { url } = await startService(t, dir);
  const done = await runCommand({ ...command, env: { PORT: '8099', PUBLIC_URL: 'https://oak.example/' } });
  assert.equal(done.code, 0, done.output);
  const [, password] = /New password: (\w{5}(?:-\w{5}){3})\n/.exec(done.output) ?? [];
  const [, token] = /https:\/\/oak\.example\/lib\/sign-in\.html#([\w-]{43})\n/.exec(done.output) ?? [];
  assert.ok(done.output.includes(`http://localhost:8099/lib/sign-in.html#${token}\n`), done.output);
  const statuses = [];
  for (const [route, body] of [['login-link', { token }], ['login-link', { token }], ['login', { password }]]) {
    statuses.push((await post(url, String(route), /** @type {any} */ (body))).status);
  }
  assert.deepEqual(statuses, [200, 400, 200]);
  assert.equal((await fetch(`${url}/lib/sign-in.html`)).status, 200);
});

test('the package file survives any summary', (t) => {
  const summary = 'Say "hello" \\ to\nour $& guests $1';
  const dir = createProject(t, { summary });
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  assert.deepEqual([pkg.name, pkg.description, pkg.type, pkg.private], ['appointments', summary, 'module', true]);
  assert.deepEqual([pkg.dependencies, pkg.devDependencies], [undefined, undefined]);
});

test('starter.json is complete and names only things that exist', () => {
  assert.equal(starter.id, path.basename(STARTER));
  assert.equal(starter.kind, 'web');
  const template = filesIn(TEMPLATE);
  for (const file of starter.entryFiles) assert.ok(template.includes(file), file);
  const example = filesIn(path.join(STARTER, 'example'));
  for (const { path: file, purpose } of starter.requiredFiles) {
    assert.ok(!template.includes(file) && example.includes(file) && purpose, `${file} is written by the project`);
  }
  assert.deepEqual(example.filter((file) => template.includes(file)), [], 'the example leaves the foundation alone');
  assert.equal(starter.staged, true);
  assert.ok(template.includes(starter.describe), starter.describe);
  assert.ok(starter.specRules.length > 0 && starter.specRules.length <= 1500, `${starter.specRules.length} characters`);
  for (const file of ['src/app.js', 'public/lib/site.js']) assert.ok(template.includes(file), `${file} is delivered`);
  const lessons = filesIn(path.join(ROOT, 'knowledge', 'lessons')).map((file) => path.posix.basename(file, '.md'));
  assert.ok(starter.implementsLessons.length > 0);
  assert.deepEqual(starter.implementsLessons.filter((/** @type {string} */ id) => !lessons.includes(id)), []);
  const documented = fs.readFileSync(path.join(TEMPLATE, 'docs', 'FOUNDATION.md'), 'utf8');
  for (const id of starter.implementsLessons) assert.ok(documented.includes(`\`${id}\``), `${id} is explained`);
});

test('the conventions fit into every prompt and name only files that exist', () => {
  const lines = conventions.trimEnd().split('\n');
  assert.ok(lines.length <= 140, `${lines.length} lines`);
  assert.ok(conventions.length <= 13_000, `${conventions.length} characters`);
  assert.deepEqual(lines.filter((line) => line.length > 118), []);
  const exists = conventions.slice(conventions.indexOf('ALREADY THERE'), conventions.indexOf('They do:'));
  const named = (exists.match(/[\w./-]*[\w/]/g) ?? [])
    .filter((word) => /[./]/.test(word));
  assert.ok(named.length >= 7, String(named));
  for (const name of named) assert.ok(fs.existsSync(path.join(TEMPLATE, name)), name);
});

test('everything the conventions tell a project to call exists', async () => {
  const service = await import(pathToFileURL(path.join(TEMPLATE, 'lib', 'service.js')).href);
  const functions = ['HttpError', 'validationError', 'reply', 'readFields', 'isUniqueViolation',
    'csvFile', 'escapeHtml'];
  for (const name of functions) {
    assert.ok(conventions.includes(name), `${name} is in the conventions`);
    assert.equal(typeof service[name], 'function', name);
  }
  const rules = new Set([...conventions.matchAll(/field\.(\w+)\(/g)].map((match) => match[1]));
  assert.deepEqual([...rules].sort(), Object.keys(service.field).sort());
});

test('the tests that the models copy import only what a test of a statement may, and begin with its id', () => {
  const allowed = new Set(['node:test', 'node:assert/strict', 'node:crypto', '../lib/testing.js',
    '../lib/browser-testing.js', '../src/app.js']);
  const printed = Object.entries(printedExample()).filter(([name]) => name.startsWith('test/'));
  const folder = path.join(STARTER, 'example', 'test');
  const example = filesIn(folder).map((name) => [`test/${name}`, fs.readFileSync(path.join(folder, name), 'utf8')]);
  for (const [name, text] of [...printed, ...example]) {
    assert.match(name, /^test\/\d\d-[\w-]+(?:\.page)?\.test\.js$/);
    for (const [, from] of text.matchAll(/^import .* from '([^']+)';$/gm)) assert.ok(allowed.has(from), `${name}: ${from}`);
  }
  for (const texts of [printed, example]) {
    const ids = texts.flatMap(([, text]) => [...text.matchAll(/^test\('(F\d+\.\d+) /gm)].map((match) => match[1]));
    assert.ok(ids.length >= 2 && new Set(ids).size === ids.length, `each statement has one test: ${ids}`);
  }
  assert.doesNotMatch(printed.map(([, text]) => text).join('\n'), /deepEqual\([^;]*\.json,/, 'no whole answer is compared');
});

test('a second feature uses the table of the first, gets its link by itself, and is found by the map', needsBrowser, async (t) => {
  const dir = createProject(t, { from: '', files: {
    ...printedExample(),
    'src/features/02-likes.js': `import { field, readFields } from '../../lib/service.js';
export const feature = {
  migrations: [\`CREATE TABLE likes (entry_id INTEGER NOT NULL REFERENCES entries (id) ON DELETE CASCADE,
    visitor TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (entry_id, visitor)) STRICT;\`],
  pages: [{ address: '/likes.html', title: 'Favourites' }],
  routes({ router, db, now, outside }) {
    // Asked by the check of all routes, for which no service on the internet answers.
    router.get('/api/weather', async () => ({ sky: (await outside('https://weather.example/today')).json.sky }));
    router.get('/api/likes', () => db.all(\`SELECT e.id, e.text, COUNT(l.visitor) AS likes FROM entries e
      LEFT JOIN likes l ON l.entry_id = e.id GROUP BY e.id ORDER BY e.id\`));
    router.post('/api/likes', ({ body, visitor }) => {
      const { id } = readFields(body, { id: field.integer({ min: 1 }) });
      db.run('INSERT INTO likes VALUES (?, ?, ?) ON CONFLICT DO NOTHING', id, visitor, now());
    });
  },
};
`,
    'public/likes.html': '<!doctype html><html lang="en"><title>Favourites</title><script type="module" src="/lib/site.js"></script>\n'
      + '<script type="module" src="/likes.js"></script><nav id="site-nav"></nav><ul id="likes"></ul></html>',
    'public/likes.js': `import { api, el } from './lib/api.js';
const list = document.querySelector('#likes');
const show = async () => list.replaceChildren(...(await api('GET', '/api/likes')).map((one) => el('li', one.text, ' ',
  el('button', { onclick: async () => { await api('POST', '/api/likes', { id: one.id }); await show(); } }, String(one.likes)))));
show();
`,
    'test/02-likes.page.test.js': `import assert from 'node:assert/strict';
import test from 'node:test';
import { openBrowser } from '../lib/browser-testing.js';
import { startTestService } from '../lib/testing.js';
import { createApp } from '../src/app.js';
test('F2.1 a visitor likes an entry once, however often the button is clicked', async (t) => {
  const site = await startTestService(createApp);
  t.after(site.close);
  await site.request('POST', '/api/entries', { body: { text: 'Hello' } });
  const browser = await openBrowser(t);
  for (const count of ['1', '2']) {
    const page = await browser.open(site, '/index.html');
    await page.click('#site-nav a', 'Favourites');
    await page.click('#likes button');
    await page.waitForText('#likes button', count);
    await page.click('#likes button');
    assert.equal(await page.text('#likes button'), count);
  }
});
`,
  } });
  keepOnly(dir, [...PAGE_CHECK, ...BROWSER_CHECK, 'project-routes.test.js']);
  const record = path.join(dir, 'record');
  const result = await runTests(dir, { ...WITH_BROWSER, TEST_RECORD: record });
  assert.deepEqual([result.code, result.failed, result.skipped], [0, 0, 0], result.output.slice(-3000));
  const { stdout, code, output } = await runCommand({
    cmd: process.execPath, args: [starter.describe, record], cwd: dir, timeoutMs: 20_000,
  });
  assert.equal(code, 0, output);
  const map = JSON.parse(stdout ?? output);
  assert.deepEqual(map.tables.map((/** @type {any} */ table) => table.name), ['entries', 'likes']);
  assert.deepEqual(map.features.map((/** @type {any} */ one) => one.file), ['src/features/01-entries.js', 'src/features/02-likes.js']);
  const answers = Object.fromEntries(map.routes.map((/** @type {any} */ one) => [`${one.method} ${one.pattern}`, one.answer]));
  assert.equal(answers['GET /api/likes'], '[{ id, text, likes }]');
  assert.equal(answers['POST /api/entries'], '{ saved }');
});

test('the files of the starter pass the gates a build applies to every file', async (t) => {
  const dir = createProject(t);
  const files = filesIn(dir);
  const knownFiles = new Set(files);
  /** @type {string[]} */
  const problems = [];
  for (const file of files) {
    const bytes = fs.readFileSync(path.join(dir, file));
    if (bytes.length > 200_000 || bytes.includes(0)) problems.push(`${file} is large or binary`);
    if (!isProjectFile(file)) problems.push(`${file} would be left out of downloads`);
    const text = bytes.toString('utf8');
    if (/^(?:lib|src|public)\//.test(file) && text.split('\n').length > 401) problems.push(`${file} has more than 400 lines`);
    // lib/describe.js is a program of its own: it ends although the project may have left a timer running.
    const entryFiles = [...starter.entryFiles, starter.describe];
    const audit = auditSource(file, text, { zeroDependency: true, knownFiles, entryFiles });
    problems.push(...audit.problems.map((problem) => `${file}: ${problem}`));
  }
  const checks = await Promise.all(files.filter((file) => file.endsWith('.js')).map((file) => checkSyntax(dir, file)));
  problems.push(...checks.filter((check) => !check.ok).map((check) => check.detail));
  problems.push(...scanSecrets(dir, files).map((hit) => `${hit.file}:${hit.line} looks like a ${hit.kind}`));
  assert.deepEqual(problems, []);
});
