// @ts-check
/** The driver in lib/browser-testing.js, with a small site of its own. Without a browser most of this is skipped. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { findBrowsers, startBrowser } from '../../lib/browser-program.js';
import { holdsNow } from '../../lib/browser-page.js';
import { NO_BROWSER_REASON, openBrowser } from '../../lib/browser-testing.js';
import { start, tempDir } from './helper.js';

const LIB = path.join(import.meta.dirname, '..', '..', 'lib');
const head = (/** @type {string} */ script) => '<!doctype html><title>x</title><link rel="icon" href="data:,">'
  + `<link rel="stylesheet" href="/style.css"><script type="module" src="/${script}"></script>`;

/** @type {Record<string, string>} */
const FILES = {
  'style.css': '.open { display: flex; } #under { position: relative; } #cover { position: absolute; inset: 0; }',
  'index.html': `${head('main.js')}<form id="form"><label for="name">Name</label>
    <input id="name" name="name" maxlength="5"><select id="date" name="date">
    <option value="">Choose</option><option value="2">Second of May</option></select>
    <label><input id="agree" name="agree" type="checkbox"> I agree</label><input id="day" name="day" type="date">
    <button id="send">Send</button></form><p id="message"></p><ul id="list"></ul>
    <div class="open" id="open" hidden>still here</div><p id="off" hidden>secret</p>
    <div id="under"><button id="low">Low</button><div id="cover"></div></div>
    <button id="busy" disabled>Wait</button>`,
  'main.js': `import { api, el } from './lib/api.js';
    const [form, message, list] = ['#form', '#message', '#list'].map((one) => document.querySelector(one));
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const { text } = await api('POST', '/api/echo', Object.fromEntries(new FormData(form)));
      message.textContent = text;
      const onclick = () => confirm('Sure?') && list.replaceChildren();
      list.append(el('li', 'one ', el('button', { onclick }, 'Delete')));
    });`,
  'entries.html': `${head('entries.js')}<ul id="entries"><li>One <button>Delete</button></li>
    <li>Two <button>Delete</button></li></ul><select id="date"><option value="">Choose</option>
    <option value="1" disabled>First (full)</option><option value="2">Second</option></select>`,
  'entries.js': `document.querySelector('#entries').addEventListener('click', (event) => {
      if (event.target.localName === 'button') event.target.parentElement.remove();
    });`,
  'broken.html': `${head('broken.js')}<script type="module" src="/none.js"></script><p onclick="x()">Hi</p>`,
  'broken.js': `import { api } from './lib/api.js';
    console.error('first', { a: 1 });
    api('GET', '/api/admin/me').catch((error) => console.error(error));
    api('GET', '/api/fails').catch(() => {});
    try { document.body.innerHTML = '<b>x</b>'; } catch {}
    undefinedThing.call();`,
  'admin.html': `${head('admin.js')}<form id="login"><input name="password" type="password">
    <button>Sign in</button></form><section id="area" hidden>Orders</section>`,
  'admin.js': `import { api } from './lib/api.js';
    const [login, area] = ['#login', '#area'].map((one) => document.querySelector(one));
    login.addEventListener('submit', async (event) => {
      event.preventDefault();
      await api('POST', '/api/admin/login', Object.fromEntries(new FormData(login)));
      if (location.search === '') { login.hidden = true; area.hidden = false; }
    });`,
};

/** The site above and a browser. @param {import('node:test').TestContext} t @param {number} [waitMs] */
async function open(t, waitMs) {
  const browser = await openBrowser(t, { waitMs });
  const publicDir = tempDir(t);
  fs.cpSync(path.join(LIB, '..', 'public', 'lib'), path.join(publicDir, 'lib'), { recursive: true });
  for (const [name, text] of Object.entries(FILES)) fs.writeFileSync(path.join(publicDir, name), text);
  const site = await start(t, ({ router }) => {
    router.post('/api/echo', ({ body: { name, date, agree, day } }) => ({ text: [name, date, agree, day].join(' ') }));
    router.get('/api/fails', () => { throw new Error('no such table: notes'); });
  }, { publicDir });
  return { browser, site };
}

test('a test uses a page as a person does', async (t) => {
  const { browser, site } = await open(t);
  const page = await browser.open(site, '/index.html');
  await page.fill('#name', 'Bob');
  await page.fill('#name', 'Ann');
  await page.select('#date', 'Second of May');
  await page.check('#agree');
  await page.fill('#day', '2026-05-31');
  await page.click('#send');
  assert.equal(await page.text('#message'), 'Ann 2 on 2026-05-31');
  await page.waitForText('#list', /^one/);
  await page.click('#list button', 'Delete');
  await page.waitForHidden('#list li');
  assert.deepEqual([await page.isVisible('#name'), await page.isVisible('#off')], [true, false]);
  assert.equal(await page.text('#off'), '');
  await page.open('/admin.html');
  await page.signInAsOwner();
  await page.waitForVisible('#area');
  await page.open('/index.html');
  assert.deepEqual(page.errors, []);
});

test('one entry among several is chosen by the text beside it, and its going is waited for', async (t) => {
  // From a trial with a weak model: it had no way to say "this entry is gone", so it waited for the whole list to
  // vanish, clicked the first button it found, or passed a second argument that was ignored.
  const { browser, site } = await open(t, 400);
  const page = /** @type {any} */ (await browser.open(site, '/entries.html'));
  assert.deepEqual(await page.options('#date'), ['Choose', 'Second']); // only what can be chosen now
  await assert.rejects(page.options('#entries'), /is no <select>/);
  await assert.rejects(page.waitForTextGone('#entries', 'One'), /still shows/);
  await assert.rejects(page.click('#entries button', 'Delete', { beside: 'Nobody' }), /shows no "Nobody"/);
  await assert.rejects(page.click('#entries button', undefined, { beside: 'Delete' }), /exactly one .* but there are 2/);
  await page.click('#entries button', 'Delete', { beside: 'Two' });
  await page.waitForTextGone('#entries', 'Two');
  await page.waitForText('#entries', 'One'); // the other entry stayed
  for (const action of ['waitForHidden', 'waitForVisible', 'isVisible']) {
    await assert.rejects(page[action]('#entries', 'One'), /takes a selector and nothing else[^]*waitForTextGone/, action);
  }
  assert.deepEqual(page.errors, []);
});

test('whether a wait would be over at once is told without waiting, and changes nothing', async (t) => {
  const { browser, site } = await open(t);
  const page = await browser.open(site, '/index.html');
  const before = /** @type {[string, any[], boolean][]} */ ([
    ['waitForText', ['#form', 'Name'], true], ['waitForText', ['#form', /name/i], true],
    ['waitForText', ['#message', 'Ann'], false], ['waitForText', ['main', 'secret'], false],
    ['waitForText', ['p[', 'x'], false], ['waitForTextGone', ['#list', 'one'], true],
    ['waitForVisible', ['#send'], true], ['waitForVisible', ['#off'], false],
    ['waitForHidden', ['#off'], true], ['waitForHidden', ['#send'], false],
  ]);
  const started = Date.now();
  for (const [name, args, holds] of before) assert.equal(await holdsNow(page, name, args), holds, `${name} ${args}`);
  assert.ok(Date.now() - started < 4000, 'none of them waited for the text to come');
  await page.fill('#name', 'Ann');
  await page.click('#send');
  await page.waitForText('#message', 'Ann'); // this one waits as before
  assert.equal(await holdsNow(page, 'waitForText', ['#message', 'Ann']), true);
  assert.equal(await holdsNow(page, 'waitForTextGone', ['#list', 'one']), false);
  assert.equal(await holdsNow(/** @type {any} */ ({}), 'waitForText', ['#message', 'Ann']), false);
});

test('a failure names the selector, what was expected and what the page shows', async (t) => {
  const { browser, site } = await open(t, 50);
  const page = await browser.open(site, '/index.html');
  /** @type {[() => Promise<any>, RegExp][]} */
  const cases = [
    [() => page.click('#sent'),
      /page\.click\('#sent'\): no element matches "#sent"\.\nThe page .* shows: "Name[^]*ids: #form, #name/],
    [() => page.click('button', 'Save'), /no element that matches "button" shows the text "Save"\. They show: "Send"/],
    [() => page.click('#low'), /<button id="low"> is covered by <div id="cover">/],
    [() => page.click('#busy'), /<button id="busy"> is disabled/],
    [() => page.click('<b>'), /"<b>" is no CSS selector/],
    [() => page.fill('#off', 'x'), /<p id="off"> is not visible: it has the attribute hidden/],
    [() => page.fill('#agree', 'x'), /nothing can be typed into <input id="agree".*page\.check/],
    [() => page.fill('#name', 'Annabelle'),
      /contains "Annab" after typing "Annabelle"\. It takes at most 5 characters/],
    [() => page.fill('#day', '31.5.2026'), /takes a value like 2026-05-31/],
    [() => page.select('#date', '3'),
      /has no option "3" that can be chosen\. It has: "" \(Choose\), "2" \(Second of May\)/],
    [() => page.waitForText('label', 'Thanks'), /waited for "Thanks": the element <label> shows instead: "Name"/],
    [() => page.waitForVisible('#off'), /<p id="off"> is not visible: it has the attribute hidden/],
    [() => page.waitForHidden('#open'),
      /still visible and shows "still here"\. It has the attribute hidden, but.*display: flex/],
    [() => page.signInAsOwner(), /the page shows no password field/],
    [() => browser.open(site, '/none.html'), /The page \/none\.html did not open: the service answered 404/],
    [() => browser.open(site, 'index.html'), /begins with "\/"/],
    [async () => /** @type {any} */ (page).goto('/'),
      /page\.goto does not exist\. A page has: click\(selector, text\), fill/],
    [async () => /** @type {any} */ (browser).newPage(), /browser\.newPage does not exist\. A browser has: open/],
  ];
  for (const [action, message] of cases) await assert.rejects(action, message);
  const error = await page.click('#sent').catch((err) => err);
  assert.match(error.stack.split('\n    at ')[1], /browser-testing\.test\.js/, 'the stack begins in the test');
});

test('a page tells every error with its place', async (t) => {
  const { browser, site } = await open(t);
  const { errors } = await browser.open(site, '/broken.html');
  for (const message of [
    /^Uncaught error: ReferenceError: undefinedThing is not defined \(public\/broken\.js:6:5\)$/,
    /^Error in the console: first \{ a: 1 \} \(public\/broken\.js:2:13\)$/,
    /^GET \/api\/fails was answered with 500: the service failed\. It logged: .*no such table: notes/,
    /^public\/none\.js did not load: the service answered 404/,
    /^Refused by the security policy of the site: .*event handler/i,
    /^Refused by the security policy of the site: .*TrustedHTML/,
  ]) assert.ok(errors.some((error) => message.test(error)), `${message}\n${errors.join('\n')}`);
  assert.equal(errors.length, 6, errors.join('\n')); // so the refusal before the sign-in is none of them
});

test('a page that still shows the sign-in form after a successful sign-in fails', async (t) => {
  const { browser, site } = await open(t, 50);
  const page = await browser.open(site, '/admin.html?stays');
  await assert.rejects(page.signInAsOwner(),
    /worked \(POST \/api\/admin\/login → 200\), but the page still shows the sign-in form with <input name/);
});

test('without a browser the test is skipped with a fixed reason', async (t) => {
  const before = process.env; // the real one: with a copy in its place os.tmpdir() would not hear of a change
  t.after(() => { process.env = before; });
  process.env = { ...before, AUTOFORGE_BROWSER: '/none', CHROME_PATH: '', AUTOFORGE_BROWSER_SEARCH: 'off' };
  const skip = t.mock.fn();
  await assert.rejects(openBrowser(/** @type {any} */ ({ after: t.after.bind(t), skip })), /Skipped, not failed/);
  assert.deepEqual(skip.mock.calls.map((call) => call.arguments), [[NO_BROWSER_REASON]]);
});

test('browsers are found in the usual places of each system', () => {
  const find = (/** @type {string} */ platform, /** @type {Record<string, string>} */ env) => (
    findBrowsers({ platform, env, exists: (file) => !file.includes('none') }));
  const windows = find('win32', { ProgramFiles: 'C:\\Program Files', LOCALAPPDATA: 'C:\\Users\\a\\AppData\\Local' });
  assert.equal(windows[0], 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe');
  assert.ok(windows.includes('C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'));
  assert.ok(windows.includes('C:\\Users\\a\\AppData\\Local\\BraveSoftware\\Brave-Browser\\Application\\brave.exe'));
  assert.equal(find('darwin', {})[1], '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge');
  const linux = find('linux', { PATH: '/usr/bin:relative', AUTOFORGE_BROWSER: '/none', CHROME_PATH: '/my/chrome' });
  assert.deepEqual(linux.slice(0, 3), ['/my/chrome', '/usr/bin/google-chrome', '/snap/bin/google-chrome']);
  const named = { PATH: '/usr/bin', CHROME_PATH: '/my/chrome', AUTOFORGE_BROWSER_SEARCH: 'off' };
  assert.deepEqual(find('linux', named), ['/my/chrome']);
});

/**
 * A browser that starts here, or the reason of the driver why these tests are skipped.
 * @param {import('node:test').TestContext} t @returns {Promise<string | undefined>}
 */
async function browserThatStarts(t) {
  let why = '';
  for (const program of findBrowsers()) {
    try {
      await (await startBrowser(program)).end();
      return program;
    } catch (err) {
      why ||= ` that starts. ${/** @type {Error} */ (err).message}`;
    }
  }
  t.skip(NO_BROWSER_REASON + why);
}

test('neither the end of a test nor an interruption leaves the browser or its folder', async (t) => {
  if (process.platform === 'win32') return; // there is no polite signal to send
  const program = await browserThatStarts(t);
  if (program === undefined) return;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'end-'));
  const script = path.join(dir, 'start.mjs');
  const driver = JSON.stringify(path.join(LIB, 'browser-program.js'));
  fs.writeFileSync(script, `import { startBrowser } from ${driver};
    const start = () => startBrowser(${JSON.stringify(program)});
    await (await start()).end();
    await start();
    console.log('started'); setInterval(() => {}, 1000);`);
  const env = { ...process.env, TMPDIR: dir };
  const child = spawn(process.execPath, [script], { env, stdio: ['ignore', 'pipe', 'inherit'] });
  const ended = new Promise((resolve) => { child.once('exit', (_, signal) => resolve(signal)); });
  t.after(async () => {
    child.kill();
    await ended;
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });
  await Promise.race([new Promise((resolve) => { child.stdout.once('data', resolve); }), ended]);
  assert.equal(fs.readdirSync(dir).filter((name) => name.startsWith('bt-')).length, 1, 'only the second one');
  child.kill('SIGTERM');
  assert.equal(await ended, 'SIGTERM');
  assert.deepEqual(fs.readdirSync(dir), ['start.mjs']);
});

test('what a killed test left behind is removed by the next start, and nothing else is', async (t) => {
  if (process.platform === 'win32') return; // its processes do not end at once, and its paths are no sockets
  const program = await browserThatStarts(t);
  if (program === undefined) return;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'left-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  const script = path.join(dir, 'start.mjs');
  fs.writeFileSync(script, `import { startBrowser } from ${JSON.stringify(path.join(LIB, 'browser-program.js'))};
    const { end } = await startBrowser(${JSON.stringify(program)});
    if (process.argv[2] === 'end') await end();
    else { console.log('started'); setInterval(() => {}, 1000); }`);
  const env = { ...process.env, TMPDIR: dir };
  /** @param {string} how */
  const run = (how) => {
    const child = spawn(process.execPath, [script, how], { env, stdio: ['ignore', 'pipe', 'inherit'] });
    const ended = new Promise((resolve) => { child.once('exit', resolve); });
    return { child, ended, started: Promise.race([new Promise((resolve) => { child.stdout.once('data', resolve); }), ended]) };
  };
  const profiles = () => fs.readdirSync(dir).filter((name) => name !== 'start.mjs').sort();
  const [killed, living] = [run('stay'), run('stay')];
  t.after(async () => { living.child.kill(); await living.ended; });
  await Promise.all([killed.started, living.started]);
  killed.child.kill('SIGKILL');
  await killed.ended;
  assert.equal(profiles().length, 2, 'nobody could clean up');
  fs.mkdirSync(path.join(dir, 'bt-other-1-abc')); // of another computer, or of somebody else
  assert.equal(await run('end').ended, 0);
  const left = profiles();
  assert.equal(left.length, 2, left.join());
  assert.ok(left.includes('bt-other-1-abc') && left.some((name) => name.includes(`-${living.child.pid}-`)), left.join());
});

test('a long temporary folder does not stop the browser, and the profile is removed from the short one', async (t) => {
  if (process.platform !== 'linux') return; // only there the path of the socket follows TMPDIR
  const program = await browserThatStarts(t);
  if (program === undefined) return;
  const long = path.join(tempDir(t), 'a-folder-with-a-long-name'.repeat(4));
  fs.mkdirSync(long);
  const before = process.env.TMPDIR;
  process.env.TMPDIR = long;
  t.after(() => {
    if (before === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = before;
  });
  const mine = () => [...fs.readdirSync('/tmp'), ...fs.readdirSync(long)].filter((name) => name.includes(`-${process.pid}-`));
  const { end } = await startBrowser(program);
  assert.equal(mine().length, 1);
  await end();
  assert.deepEqual([mine(), fs.readdirSync(long)], [[], []]);

  // As where /tmp cannot be used: then the reason is the path, and not that there is no browser.
  const make = fs.mkdtempSync;
  t.mock.method(fs, 'mkdtempSync', (/** @type {string} */ prefix) => {
    if (prefix.startsWith('/tmp/bt-')) throw new Error('EACCES');
    return make(prefix);
  });
  await assert.rejects(startBrowser(program), /is installed, but it cannot start: the path of the temporary folder is too long.*TMPDIR=\/tmp/);
  const skip = t.mock.fn();
  await assert.rejects(openBrowser(/** @type {any} */ ({ after: t.after.bind(t), skip })), /Skipped, not failed/);
  const reason = String(skip.mock.calls[0].arguments[0]);
  assert.ok(reason.includes('too long') && !reason.includes(NO_BROWSER_REASON), reason);
});
