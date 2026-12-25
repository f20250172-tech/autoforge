// @ts-check
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createAuth, hashPasswordNow, LINK_MS } from '../../lib/auth.js';
import { openDatabase } from '../../lib/database.js';
import { createService } from '../../lib/service.js';
import { TEST_HOOKS } from '../../lib/test-hooks.js';
import { resetPassword } from '../../lib/reset-password.js';
import { sha256 } from '../../lib/security.js';
import { CookieJar } from '../../lib/testing.js';
import { signIn, start, tempDir } from './helper.js';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/** @param {Awaited<ReturnType<typeof start>>} site @param {any} [options] */
const me = async (site, options) => (await site.request('GET', '/api/admin/me', options)).status;

/** @param {Awaited<ReturnType<typeof start>>} site @param {unknown} token @param {any} [options] */
const useLink = (site, token, options) => (
  site.request('POST', '/api/admin/login-link', { body: { token }, ...options }));

/** Without the time that a strong password hash takes. @param {string} dataDir */
const reset = (dataDir) => resetPassword(dataDir, { N: 1024, r: 8, p: 1 });

/** As many wrong passwords as fit, each from another network. @param {Awaited<ReturnType<typeof start>>} site */
async function attack(site) {
  let checked = 0;
  for (let i = 0; i < 60; i++) if ((await signIn(site, 'wrong', { ip: `203.0.${i}.1` })).status === 401) checked++;
  return checked;
}

test('the owner signs in, stays signed in, and signs out', async (t) => {
  const site = await start(t);
  const cookieJar = new CookieJar();
  assert.equal(await me(site, { cookieJar }), 401);
  const res = await signIn(site, undefined, { cookieJar });
  assert.deepEqual([res.status, res.json.signedIn], [200, true]);
  const answer = await site.request('GET', '/api/admin/me', { cookieJar });
  assert.deepEqual([answer.status, answer.json.csrf], [200, res.json.csrf]);
  const before = cookieJar.header();
  const headers = { 'x-csrf-token': res.json.csrf };
  assert.equal((await site.request('POST', '/api/admin/logout', { cookieJar, headers })).status, 200);
  assert.equal(await me(site, { cookieJar }), 401);
  assert.equal(await me(site, { headers: { cookie: before } }), 401, 'the old cookie is worth nothing');
});

test('a wrong, empty or odd password opens nothing', async (t) => {
  const site = await start(t);
  assert.equal((await signIn(site, 'wrong-password')).status, 401);
  for (const password of ['', 5, null, { $ne: '' }]) {
    const res = await signIn(site, /** @type {any} */ (password));
    assert.deepEqual([res.status, Object.keys(res.json.error.fields)], [400, ['password']]);
  }
});

test('a page of another site cannot sign the owner in or out', async (t) => {
  const site = await start(t);
  const headers = { origin: 'https://evil.example' };
  assert.equal((await signIn(site, undefined, { headers })).status, 403);
});

test('a password with accents works however the keyboard writes them', async (t) => {
  const site = await start(t, undefined, { env: { ADMIN_PASSWORD: 'cr\u00e8me br\u00fbl\u00e9e' } });
  assert.equal((await signIn(site, 'cre\u0300me bru\u0302le\u0301e')).status, 200);
});

test('neither the database nor the log holds the password, the session id or the token', async (t) => {
  const dataDir = tempDir(t);
  const site = await start(t, undefined, { dataDir });
  const cookieJar = new CookieJar();
  const { json } = await signIn(site, undefined, { cookieJar });
  const values = [...cookieJar.header().matchAll(/=([^;]+)/g)].map((match) => match[1]);
  await site.close();
  const stored = fs.readdirSync(dataDir).map((name) => fs.readFileSync(path.join(dataDir, name), 'latin1')).join('')
    + site.logs.join('');
  assert.equal(values.length, 2);
  for (const secret of [site.adminPassword, json.csrf, ...values]) assert.equal(stored.includes(secret), false);
  assert.match(stored, /scrypt\$/);
});

test('a session is extended while it is used and ends after a week without use', async (t) => {
  const site = await start(t);
  const owner = await site.signInAsAdmin();
  for (let day = 0; day < 4; day++) {
    site.clock.advance(5 * DAY);
    assert.equal(await me(site, owner), 200, `day ${5 * (day + 1)}`);
  }
  site.clock.advance(7 * DAY + 1);
  assert.equal(await me(site, owner), 401);
});

test('the cookie is renewed together with the session', async (t) => {
  const site = await start(t);
  const owner = await site.signInAsAdmin();
  assert.equal((await site.request('GET', '/api/admin/me', owner)).headers['set-cookie'], undefined, 'not every time');
  site.clock.advance(DAY);
  const [line] = (await site.request('GET', '/api/admin/me', owner)).headers['set-cookie'] ?? [];
  assert.match(line, /^session_\w+=.*Max-Age=60\d{4};/);
});

test('even a session in daily use ends after a month', async (t) => {
  const site = await start(t);
  const owner = await site.signInAsAdmin();
  for (let day = 1; day < 30; day++) {
    site.clock.advance(DAY);
    assert.equal(await me(site, owner), 200, `day ${day}`);
  }
  site.clock.advance(DAY);
  assert.equal(await me(site, owner), 401);
});

test('signing out everywhere ends all sessions and links and forgets all other browsers', async (t) => {
  /** @type {any} */
  let db;
  const site = await start(t, (service) => { db = service.db; });
  const [here, there] = [await site.signInAsAdmin(), await site.signInAsAdmin()];
  db.run('INSERT INTO lib_links VALUES (?, 1, ?, NULL)', sha256('a link'), Date.now() + LINK_MS);
  db.run('DELETE FROM lib_browsers'); // a browser whose mark was lost becomes known by what it does
  assert.equal((await site.request('POST', '/api/admin/logout', { ...here, body: { everywhere: true } })).status, 200);
  assert.deepEqual([await me(site, here), await me(site, there)], [401, 401]);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM lib_browsers').n, 1);
  assert.match((await useLink(site, 'a link')).json.error.message, /has expired/);
  await attack(site);
  assert.equal((await signIn(site, undefined, { cookieJar: there.cookieJar, ip: '198.51.100.2' })).status, 429);
  assert.equal((await signIn(site, undefined, { cookieJar: here.cookieJar })).status, 200, 'this one has a way in');
});

test('an ordinary sign-out leaves the other devices alone', async (t) => {
  const site = await start(t);
  const [here, there] = [await site.signInAsAdmin(), await site.signInAsAdmin()];
  await site.request('POST', '/api/admin/logout', here);
  assert.equal(await me(site, there), 200);
});

/* ------------------------------------------------------------------------------------ changing the password */

test('a new password ends the other sessions, keeps this one, and replaces the old password', async (t) => {
  const site = await start(t);
  const [here, thief] = [await site.signInAsAdmin(), await site.signInAsAdmin()];
  const body = { currentPassword: site.adminPassword, newPassword: 'a new long password' };
  const res = await site.request('POST', '/api/admin/password', { ...here, body });
  assert.equal(res.status, 200, res.text);
  assert.deepEqual([await me(site, here), await me(site, thief)], [200, 401]);
  assert.equal((await signIn(site)).status, 401);
  assert.equal((await signIn(site, 'a new long password')).status, 200);
});

test('the password is changed only with the old one and only to a usable one', async (t) => {
  const site = await start(t);
  const owner = await site.signInAsAdmin();
  const change = async (/** @type {any} */ currentPassword, /** @type {any} */ newPassword) => {
    const res = await site.request('POST', '/api/admin/password', { ...owner, body: { currentPassword, newPassword } });
    return [res.status, ...Object.keys(res.json.error?.fields ?? {})];
  };
  for (const bad of ['short', '         ', 'x'.repeat(201), 12345678, undefined]) {
    assert.deepEqual(await change(site.adminPassword, bad), [400, 'newPassword'], String(bad));
  }
  assert.deepEqual(await change('wrong', 'a new long password'), [400, 'currentPassword']);
  assert.deepEqual(await change(undefined, 'a new long password'), [400, 'currentPassword']);
  assert.equal((await signIn(site)).status, 200, 'the old password still works');
});

test('a sign-in with the old password that overlaps a change opens no session', async (t) => {
  /** @type {any} */
  let db;
  const site = await start(t, (service) => { db = service.db; });
  const owner = await site.signInAsAdmin();
  const auth = createAuth({ db, now: Date.now, cookieSuffix: 'x' });
  // The check has begun with the old password and is still computing when the password is replaced.
  const login = auth.login({ body: { password: site.adminPassword }, ip: '203.0.113.7', secure: false, cookies: {} });
  db.run("UPDATE lib_account SET password_hash = 'replaced'");
  await assert.rejects(login, { status: 401 });
  assert.equal(db.get('SELECT COUNT(*) AS n FROM lib_sessions').n, 1);
  assert.equal(await me(site, owner), 200);
});

test('of two overlapping password changes only one succeeds', async (t) => {
  const site = await start(t);
  const owner = await site.signInAsAdmin();
  const results = await Promise.all(['first password', 'second password'].map((newPassword) => (
    site.request('POST', '/api/admin/password',
      { ...owner, body: { currentPassword: site.adminPassword, newPassword } }))));
  assert.deepEqual(results.map((res) => res.status).sort(), [200, 400]);
});

/* --------------------------------------------------------------------------------------------- guessing */

test('one address gets five guesses a minute, and typing mistakes cost no more than that minute', async (t) => {
  const site = await start(t);
  const guess = async (/** @type {string} */ password) => (await signIn(site, password, { ip: '203.0.113.7' })).status;
  for (let i = 0; i < 5; i++) assert.equal(await guess('wrong'), 401);
  assert.equal(await guess(site.adminPassword), 429);
  site.clock.advance(MINUTE + 1);
  assert.equal(await guess(site.adminPassword), 200);
});

test('strangers cannot lock out the owner\'s browser, and together get 40 guesses a minute', async (t) => {
  const site = await start(t);
  const cookieJar = new CookieJar();
  assert.equal((await signIn(site, undefined, { cookieJar, ip: '9.9.9.9' })).status, 200);
  for (let minute = 0; minute < 3; minute++) {
    site.clock.advance(MINUTE + 1);
    let checked = 0;
    for (let i = 0; i < 100; i++) {
      // Also from the address of the owner, as in one office.
      const ip = i % 20 === 0 ? '9.9.9.9' : `203.0.${i}.1`;
      if ((await signIn(site, 'wrong', { ip })).status === 401) checked++;
    }
    assert.equal(checked, 40, 'however many addresses take part');
    assert.equal((await signIn(site, 'mistyped', { cookieJar, ip: '9.9.9.9' })).status, 401);
    assert.equal((await signIn(site, undefined, { cookieJar, ip: '9.9.9.9' })).status, 200, `minute ${minute}`);
    assert.equal((await signIn(site, undefined, { cookieJar, ip: `8.8.8.${minute}` })).status, 200, 'on the way');
  }
});

test('one IPv6 customer with thousands of networks does not use up the guesses of everybody', async (t) => {
  const site = await start(t);
  let checked = 0;
  for (let i = 0; i < 60; i++) {
    if ((await signIn(site, 'wrong', { ip: `2001:db8:1:${i.toString(16)}::1` })).status === 401) checked++;
  }
  assert.equal(checked, 15);
  assert.equal((await signIn(site, undefined, { ip: '203.0.113.9' })).status, 200, 'the owner on a new device');
});

test('the cookie of a known browser opens nothing and allows no endless guessing', async (t) => {
  const site = await start(t);
  const cookieJar = new CookieJar();
  await signIn(site, undefined, { cookieJar });
  const cookie = String(/browser_\w+=[\w-]+/.exec(cookieJar.header()));
  assert.equal(await me(site, { headers: { cookie } }), 401);
  let checked = 0;
  for (let i = 0; i < 80; i++) {
    const res = await signIn(site, 'wrong', { ip: `203.0.113.${i}`, headers: { cookie } });
    if (res.status === 401) checked++;
  }
  assert.equal(checked, 10);
});

test('the owner\'s browser is not turned away because of its address', async (t) => {
  const site = await start(t);
  const cookieJar = new CookieJar();
  await signIn(site, undefined, { cookieJar });
  for (let i = 0; i < 8; i++) await signIn(site, 'wrong');
  const stranger = await signIn(site);
  assert.deepEqual([stranger.status, /from your internet connection/.test(stranger.text)], [429, true]);
  for (let i = 0; i < 9; i++) assert.equal((await signIn(site, 'mistyped', { cookieJar })).status, 401);
  assert.equal((await signIn(site, undefined, { cookieJar })).status, 200);
});

test('whoever is turned away during an attack has not used up a guess', async (t) => {
  const site = await start(t);
  await attack(site);
  site.clock.advance(MINUTE / 2);
  for (let i = 0; i < 6; i++) assert.equal((await signIn(site, undefined, { ip: '198.51.100.1' })).status, 429);
  site.clock.advance(MINUTE / 2 + 1);
  assert.equal((await signIn(site, undefined, { ip: '198.51.100.1' })).status, 200);
});

test('at most four passwords are checked at once, one of them for a known browser', async (t) => {
  const db = openDatabase(tempDir(t));
  t.after(() => db.close());
  db.run('INSERT INTO lib_account VALUES (1, ?, 0)', hashPasswordNow('right password', { N: 1024, r: 8, p: 1 }));
  const auth = createAuth({ db, now: Date.now, cookieSuffix: 'x' });
  const login = (/** @type {number} */ i, /** @type {string} */ password, /** @type {any} */ cookies = {}) => (
    auth.login({ body: { password }, ip: `203.0.113.${i}`, secure: false, cookies })
      .then((answer) => answer, (err) => err));
  const first = await login(1, 'right password');
  const browser = /browser_x=([\w-]+)/.exec(String(first.headers['Set-Cookie']))?.[1];
  const flood = Array.from({ length: 20 }, (_, i) => login(i + 2, 'wrong'));
  assert.equal((await login(1, 'right password', { browser_x: browser })).status, 200, 'the owner does not wait');
  const statuses = (await Promise.all(flood)).map((answer) => answer.status);
  assert.deepEqual([statuses.filter((s) => s === 401).length, statuses.filter((s) => s === 429).length], [3, 17]);
});

test('a flood of guesses at the same moment leaves a place for the owner', async (t) => {
  const site = await start(t);
  const cookieJar = new CookieJar();
  await signIn(site, undefined, { cookieJar });
  const flood = Array.from({ length: 20 }, (_, i) => signIn(site, 'wrong', { ip: `203.0.113.${i}` }));
  assert.equal((await signIn(site, undefined, { cookieJar })).status, 200);
  const statuses = (await Promise.all(flood)).map((res) => res.status);
  assert.ok(statuses.every((status) => status === 401 || status === 429), String(statuses));
});

/* ----------------------------------------------------------------------------------------- the first password */

/** @param {{ logs: string[] }} site @returns {string | undefined} */
const printed = (site) => /sign-in: (\w{5}(?:-\w{5}){3})\n/.exec(site.logs.join(''))?.[1];

test('ADMIN_PASSWORD is used for the first password only, and a later start says that it is not used', async (t) => {
  const dataDir = tempDir(t);
  const open = async (/** @type {string} */ password) => {
    const site = await start(t, undefined, { dataDir, env: { ADMIN_PASSWORD: password } });
    const statuses = [];
    for (const typed of ['the first one', 'another one']) statuses.push((await signIn(site, typed)).status);
    const said = site.logs.filter((line) => line.includes('ADMIN_PASSWORD'));
    await site.close();
    return { statuses, said };
  };
  assert.deepEqual(await open('the first one'), { statuses: [200, 401], said: [] });
  const later = await open('another one');
  assert.deepEqual(later.statuses, [200, 401]);
  assert.equal(later.said.length, 1);
  assert.match(later.said[0], /^ADMIN_PASSWORD is not used, because a password exists already\. .*npm run reset-password$/);
  assert.doesNotMatch(later.said[0], /another one/);
  assert.deepEqual((await open('')).said, [], 'nothing to say when it is not set');
});

test('without ADMIN_PASSWORD a password is made and printed once, and later starts leave it alone', async (t) => {
  const dataDir = tempDir(t);
  const open = () => start(t, undefined, { dataDir, env: { ADMIN_PASSWORD: '' } });
  const first = await open();
  const password = printed(first);
  assert.ok(password);
  assert.match(first.logs.join(''), /only this once\. Choose your own after signing in; this one stays in the log/);
  await first.close();
  const second = await open(); // nobody has signed in so far
  assert.equal(printed(second), undefined);
  assert.equal((await signIn(second, password)).status, 200);
});

test('a second copy on the same data, started or failed, does not change the password of the first', async (t) => {
  const dataDir = tempDir(t);
  const running = await start(t, undefined, { dataDir, env: { ADMIN_PASSWORD: '' } });
  /** @type {string[]} */
  const lines = [];
  const env = /** @type {any} */ ({ [TEST_HOOKS]: { write: (/** @type {string} */ line) => lines.push(line) } });
  const failed = createService({ dataDir, env, admin: true });
  const error = await new Promise((resolve) => {
    failed.server.once('error', resolve).listen(Number(new URL(running.url).port), '127.0.0.1');
  });
  assert.equal(/** @type {any} */ (error).code, 'EADDRINUSE');
  await failed.close();
  const second = await start(t, undefined, { dataDir, env: { ADMIN_PASSWORD: 'other password' } });
  assert.deepEqual([lines.join(''), printed(second)], ['', undefined]);
  assert.equal((await signIn(running, printed(running))).status, 200);
});

test('a start that fails on an empty folder makes no password; the next one prints it', async (t) => {
  const dataDir = tempDir(t);
  await createService({ dataDir, env: {}, admin: true }).close(); // never listened
  const site = await start(t, undefined, { dataDir, env: { ADMIN_PASSWORD: '' } });
  assert.equal((await signIn(site, printed(site))).status, 200);
});

test('ADMIN_PASSWORD never replaces a password, also when nobody has signed in yet', async (t) => {
  const dataDir = tempDir(t);
  const first = await start(t, undefined, { dataDir, env: { ADMIN_PASSWORD: 'first password' } });
  assert.equal(printed(first), undefined, 'the owner knows it');
  await first.close();
  const second = await start(t, undefined, { dataDir, env: { ADMIN_PASSWORD: 'other password' } });
  assert.deepEqual([(await signIn(second, 'other password')).status, (await signIn(second, 'first password')).status],
    [401, 200]);
});

test('a page is told that the generated password is still in use, until the owner has chosen one', async (t) => {
  const site = await start(t, undefined, { env: { ADMIN_PASSWORD: '' } });
  const cookieJar = new CookieJar();
  const { json } = await signIn(site, printed(site), { cookieJar });
  const generated = async () => (await site.request('GET', '/api/admin/me', { cookieJar })).json.generated;
  assert.deepEqual([json.generated, await generated()], [true, true]);
  const body = { currentPassword: printed(site), newPassword: 'my own password' };
  const headers = { 'x-csrf-token': json.csrf };
  assert.equal((await site.request('POST', '/api/admin/password', { cookieJar, headers, body })).status, 200);
  assert.equal(await generated(), false);
  assert.equal((await signIn(site, 'my own password')).json.generated, false);
  const chosen = await start(t);
  assert.equal((await signIn(chosen)).json.generated, false, 'ADMIN_PASSWORD was chosen by the owner');
});

test('the generated password may be copied with spaces around it; those of a chosen one count', async (t) => {
  const site = await start(t, undefined, { env: { ADMIN_PASSWORD: '' } });
  assert.equal((await signIn(site, ` ${printed(site)}\n`)).status, 200);
  const chosen = await start(t, undefined, { env: { ADMIN_PASSWORD: ' with spaces ' } });
  assert.deepEqual([(await signIn(chosen, 'with spaces')).status, (await signIn(chosen, ' with spaces ')).status],
    [401, 200]);
});

test('the generated password is limited like every other one', async (t) => {
  const site = await start(t, undefined, { env: { ADMIN_PASSWORD: '' } });
  assert.equal(await attack(site), 40);
  assert.equal((await signIn(site, printed(site), { ip: '198.51.100.1' })).status, 429);
});

/* ------------------------------------------------------------------------------- the reset on the server */

test('a lost password can be replaced on the server while the service runs', async (t) => {
  const dataDir = tempDir(t);
  assert.throws(() => reset(dataDir), /Start the service once first/);
  const site = await start(t, undefined, { dataDir });
  const owner = await site.signInAsAdmin();
  const { password, token } = reset(dataDir);
  assert.equal(await me(site, owner), 401, 'everybody is signed out');
  assert.deepEqual([(await signIn(site)).status, (await signIn(site, password)).status], [401, 200]);
  const linked = await useLink(site, token);
  assert.deepEqual([linked.status, linked.json.signedIn, linked.json.generated], [200, true, true]);
});

test('the link lets the owner in from a new browser during an attack; the attacker keeps 40 guesses', async (t) => {
  const dataDir = tempDir(t);
  const site = await start(t, undefined, { dataDir });
  for (let minute = 0; minute < 3; minute++) {
    const { password, token } = reset(dataDir);
    assert.equal(await attack(site), 40);
    const cookieJar = new CookieJar();
    const refused = await signIn(site, password, { cookieJar, ip: '198.51.100.9' });
    assert.equal(refused.status, 429);
    assert.match(refused.json.error.message, /run "npm run reset-password" and open the link it prints/);
    assert.equal((await useLink(site, token, { cookieJar, ip: '203.0.1.1' })).status, 200, 'even from their address');
    assert.equal(await me(site, { cookieJar }), 200);
    assert.equal((await signIn(site, password, { cookieJar })).status, 200, 'and the browser is known from now on');
    site.clock.advance(MINUTE + 1);
  }
});

test('a link works once, for 15 minutes, only the newest, and is stored as a hash', async (t) => {
  const dataDir = tempDir(t);
  /** @type {any} */
  let db;
  const site = await start(t, (service) => { db = service.db; }, { dataDir });
  const first = reset(dataDir).token;
  const { token } = reset(dataDir);
  assert.equal(JSON.stringify(db.all('SELECT * FROM lib_links')).includes(token), false);
  assert.match((await useLink(site, first, { ip: '198.51.1.1' })).json.error.message, /has expired/);
  const both = await Promise.all(['198.51.1.2', '198.51.1.3'].map((ip) => useLink(site, token, { ip })));
  assert.deepEqual(both.map((res) => res.status).sort(), [200, 400]);
  const used = await useLink(site, token, { ip: '198.51.1.4' });
  assert.deepEqual([used.status, used.json.error.code, used.headers['set-cookie']], [400, 'bad_link', undefined]);
  assert.match(used.json.error.message, /was used already.*npm run reset-password/);
  const late = reset(dataDir).token;
  site.clock.advance(LINK_MS);
  assert.match((await useLink(site, late, { ip: '198.51.1.5' })).json.error.message, /has expired/);
  for (const wrong of ['x', '', null, 5, 'a'.repeat(500)]) {
    assert.match((await useLink(site, wrong, { ip: '198.51.1.6' })).json.error.message, /is not valid/);
  }
  const headers = { origin: 'https://evil.example' };
  assert.equal((await useLink(site, reset(dataDir).token, { headers })).status, 403);
});

test('wrong links count like wrong passwords and never stand in the way of the right one', async (t) => {
  const dataDir = tempDir(t);
  const site = await start(t, undefined, { dataDir });
  const { token } = reset(dataDir);
  const statuses = [];
  for (let i = 0; i < 6; i++) statuses.push((await useLink(site, `wrong ${i}`)).status);
  assert.deepEqual(statuses, [400, 400, 400, 400, 400, 429]);
  assert.equal((await signIn(site, 'wrong')).status, 429, 'one limit for both');
  let checked = 5;
  for (let i = 0; i < 60; i++) if ((await useLink(site, 'wrong', { ip: `203.0.${i}.1` })).status === 400) checked++;
  assert.equal(checked, 40);
  assert.equal((await useLink(site, token)).status, 200);
});

test('a new password ends a link that was not used', async (t) => {
  const dataDir = tempDir(t);
  const site = await start(t, undefined, { dataDir });
  const { password, token } = reset(dataDir);
  const cookieJar = new CookieJar();
  const { json } = await signIn(site, password, { cookieJar });
  await site.request('POST', '/api/admin/password', { cookieJar, headers: { 'x-csrf-token': json.csrf },
    body: { currentPassword: password, newPassword: 'my own password' } });
  assert.match((await useLink(site, token)).json.error.message, /has expired/);
});

test('an account of the first version of the foundation keeps its password and its sessions', async (t) => {
  const dataDir = tempDir(t);
  const site = await start(t, undefined, { dataDir });
  const owner = await site.signInAsAdmin();
  await site.close();
  const old = openDatabase(dataDir);
  old.run('DROP TABLE lib_links');
  old.run('ALTER TABLE lib_account DROP COLUMN generated');
  old.run('ALTER TABLE lib_account ADD COLUMN generated_digest TEXT');
  old.run('ALTER TABLE lib_account ADD COLUMN first_login_at INTEGER');
  old.run("UPDATE lib_account SET generated_digest = 'x', first_login_at = 5");
  old.run("DELETE FROM lib_migrations WHERE owner = 'foundation' AND number = 2");
  old.close();
  const next = await start(t, undefined, { dataDir, env: { ADMIN_PASSWORD: '' } });
  assert.equal(await me(next, owner), 200);
  const { status, json } = await signIn(next, site.adminPassword);
  assert.deepEqual([status, json.generated, printed(next)], [200, true, undefined]);
});

test('sessions survive a restart', async (t) => {
  const dataDir = tempDir(t);
  const first = await start(t, undefined, { dataDir });
  const owner = await first.signInAsAdmin();
  await first.close();
  assert.equal(await me(await start(t, undefined, { dataDir }), owner), 200);
});

test('two projects on one computer do not sign each other out', async (t) => {
  const [one, two] = [await start(t), await start(t)];
  const cookieJar = new CookieJar(); // a browser sends its cookies to every port of a host
  await signIn(one, undefined, { cookieJar });
  await signIn(two, undefined, { cookieJar });
  assert.deepEqual([await me(one, { cookieJar }), await me(two, { cookieJar })], [200, 200]);
});

test('a service without sign-in has none of these routes', async (t) => {
  const site = await start(t, undefined, { admin: false });
  assert.equal((await signIn(site)).status, 404);
  assert.equal((await useLink(site, 'x')).status, 404);
  assert.equal(await me(site), 404);
});
