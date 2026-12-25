// @ts-check
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createAuth, hashPasswordNow } from '../../lib/auth.js';
import { openDatabase } from '../../lib/database.js';
import { resetPassword } from '../../lib/reset-password.js';
import { CookieJar } from '../../lib/testing.js';
import { signIn, start, tempDir } from './helper.js';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/** @param {Awaited<ReturnType<typeof start>>} site @param {any} [options] */
const me = async (site, options) => (await site.request('GET', '/api/admin/me', options)).status;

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

test('signing out everywhere ends all sessions and forgets all other browsers', async (t) => {
  /** @type {any} */
  let db;
  const site = await start(t, (service) => { db = service.db; });
  const [here, there] = [await site.signInAsAdmin(), await site.signInAsAdmin()];
  assert.equal((await site.request('POST', '/api/admin/logout', { ...here, body: { everywhere: true } })).status, 200);
  assert.deepEqual([await me(site, here), await me(site, there)], [401, 401]);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM lib_browsers').n, 1);
  for (let i = 0; i < 60; i++) await signIn(site, 'wrong', { ip: `203.0.${i}.1` });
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
  assert.equal(checked, 10 + 40);
});

test('whoever is turned away during an attack has not used up a guess', async (t) => {
  const site = await start(t);
  for (let i = 0; i < 60; i++) await signIn(site, 'wrong', { ip: `203.0.${i}.1` });
  site.clock.advance(MINUTE / 2);
  for (let i = 0; i < 6; i++) assert.equal((await signIn(site, undefined, { ip: '198.51.100.1' })).status, 429);
  site.clock.advance(MINUTE / 2 + 1);
  assert.equal((await signIn(site, undefined, { ip: '198.51.100.1' })).status, 200);
});

test('at most four passwords are checked at once, one of them for a known browser', async (t) => {
  const db = openDatabase(tempDir(t));
  t.after(() => db.close());
  db.run('INSERT INTO lib_account VALUES (1, ?, NULL, 5)', hashPasswordNow('right password', { N: 1024, r: 8, p: 1 }));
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

test('without ADMIN_PASSWORD a password is printed at every start until somebody has signed in', async (t) => {
  const dataDir = tempDir(t);
  const open = () => start(t, undefined, { dataDir, env: { ADMIN_PASSWORD: '' } });
  const printed = (/** @type {{ logs: string[] }} */ site) => /: (\w{5}(?:-\w{5}){3})\n/.exec(site.logs.join(''))?.[1];
  const first = await open();
  const lost = printed(first);
  assert.ok(lost);
  await first.close();
  const second = await open();
  const seen = printed(second);
  assert.ok(seen && seen !== lost);
  assert.equal((await signIn(second, lost)).status, 401);
  assert.equal((await signIn(second, seen)).status, 200);
  await second.close();
  const third = await open();
  assert.equal(printed(third), undefined, 'the owner has it now');
  assert.equal((await signIn(third, seen)).status, 200);
});

test('ADMIN_PASSWORD never replaces a password that is in use', async (t) => {
  const dataDir = tempDir(t);
  const first = await start(t, undefined, { dataDir, env: { ADMIN_PASSWORD: 'first password' } });
  assert.equal((await signIn(first, 'first password')).status, 200);
  await first.close();
  const second = await start(t, undefined, { dataDir, env: { ADMIN_PASSWORD: 'other password' } });
  assert.deepEqual([(await signIn(second, 'other password')).status, (await signIn(second, 'first password')).status],
    [401, 200]);
});

test('a lost password can be replaced on the server while the service runs', async (t) => {
  const dataDir = tempDir(t);
  assert.throws(() => resetPassword(dataDir), /Start the service once first/);
  const site = await start(t, undefined, { dataDir });
  const owner = await site.signInAsAdmin();
  const fresh = resetPassword(dataDir);
  assert.equal(await me(site, owner), 401, 'everybody is signed out');
  assert.deepEqual([(await signIn(site)).status, (await signIn(site, fresh)).status], [401, 200]);
});

test('during an attack the owner gets in from a new browser with a password reset on the server', async (t) => {
  const dataDir = tempDir(t);
  const site = await start(t, undefined, { dataDir });
  const attack = async () => {
    for (let i = 0; i < 60; i++) await signIn(site, 'wrong', { ip: `203.0.${i}.1` });
  };
  await attack();
  const refused = await signIn(site);
  assert.equal(refused.status, 429);
  assert.match(refused.json.error.message, /npm run reset-password/);
  const fresh = resetPassword(dataDir);
  await attack();
  const owner = await signIn(site, ` ${fresh} `);
  assert.equal(owner.status, 200, 'copied with spaces');
  // A password of the owner's own choice can be guessed, so it is limited again.
  const cookieJar = new CookieJar();
  const { json } = await signIn(site, fresh, { cookieJar });
  const body = { currentPassword: fresh, newPassword: 'my own password' };
  const headers = { 'x-csrf-token': json.csrf };
  assert.equal((await site.request('POST', '/api/admin/password', { cookieJar, headers, body })).status, 200);
  assert.deepEqual([(await signIn(site, 'my own password')).status, (await signIn(site, fresh)).status], [429, 429]);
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
  assert.equal(await me(site), 404);
});
