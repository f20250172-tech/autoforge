// @ts-check
/** Signing in while somebody guesses: what an attacker gets at most, and the owner's ways in (SPEC §15). */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { LINK_MS } from '../src/auth.js';
import { ADMIN, CookieJar, loginAsAdmin, startTestApp } from './helpers.js';

/** @param {import('node:test').TestContext} t */
async function setUp(t) {
  const site = await startTestApp({ clock: true, env: { TRUST_PROXY: '1' } });
  t.after(site.close);
  const { auth } = site.app.services;
  /** @param {string} ip @param {string} password @param {CookieJar} [cookieJar] */
  const login = (ip, password, cookieJar) => site.request('POST', '/admin/api/login', {
    headers: { 'x-forwarded-for': ip }, body: { username: ADMIN.username, password }, cookieJar,
  });
  /** @param {string} ip @param {unknown} token @param {CookieJar} [cookieJar] */
  const open = (ip, token, cookieJar) => site.request('POST', '/admin/api/login-link', {
    headers: { 'x-forwarded-for': ip }, body: { token }, cookieJar,
  });
  let guesses = 0;
  /** As many wrong passwords as fit, each from another network. @returns {Promise<number>} how many were checked */
  const attack = async (count = 60) => {
    let checked = 0;
    for (let i = 0; i < count; i++) {
      if ((await login(`2001:db8:${(++guesses).toString(16)}::1`, 'wrong-password')).status === 401) checked++;
    }
    return checked;
  };
  return { site, auth, login, open, attack };
}

test('the link of the command lets the owner in at any time during an attack; the attacker keeps 40 guesses a minute',
  async (t) => {
    const { site, auth, login, open, attack } = await setUp(t);
    for (let minute = 0; minute < 5; minute++) {
      assert.equal(await attack(), 40);
      const phone = new CookieJar();
      const refused = await login('9.9.9.9', ADMIN.password, phone);
      assert.equal(refused.status, 429);
      assert.equal(refused.json.error.message, 'Too many attempts from browsers this site does not know. Use a browser '
        + 'you signed in with before, or on the computer that runs the site run: npm run set-password, and open the '
        + 'link it prints.');
      const opened = await open('9.9.9.9', auth.createLink(ADMIN.username), phone);
      assert.equal(opened.status, 200, opened.text);
      assert.equal((await site.request('GET', '/admin/api/me', { cookieJar: phone })).status, 200);
      assert.equal((await login('8.8.8.8', ADMIN.password, phone)).status, 200, 'and the browser is known from now on');
      site.clock.advance(60_001);
    }
  });

test('a link works once, for 15 minutes, only the newest, and is stored as a hash', async (t) => {
  const { site, auth, open } = await setUp(t);
  const first = auth.createLink(ADMIN.username);
  const token = auth.createLink(ADMIN.username);
  assert.equal(JSON.stringify(site.app.db.all('SELECT * FROM admin_links')).includes(token), false);
  assert.match((await open('9.0.0.1', first)).json.error.message, /has expired/);
  const both = await Promise.all([open('9.0.0.2', token), open('9.0.0.3', token)]);
  assert.deepEqual(both.map((res) => res.status).sort(), [200, 400]);
  const used = await open('9.0.0.4', token);
  assert.deepEqual([used.status, used.json.error.code], [400, 'bad_link']);
  assert.match(used.json.error.message, /was used already.*npm run set-password/);
  assert.equal(used.headers['set-cookie'], undefined);

  const late = auth.createLink(ADMIN.username);
  site.clock.advance(LINK_MS);
  assert.match((await open('9.0.0.5', late)).json.error.message, /has expired/);
  for (const wrong of ['x', '', null, 5, 'a'.repeat(500)]) {
    assert.match((await open('9.0.1.1', wrong)).json.error.message, /is not valid/);
    site.clock.advance(60_001);
  }
  const foreign = await site.request('POST', '/admin/api/login-link', {
    headers: { 'sec-fetch-site': 'cross-site' }, body: { token: auth.createLink(ADMIN.username) },
  });
  assert.equal(foreign.status, 403);
});

test('wrong links count like wrong passwords and never stand in the way of the right one', async (t) => {
  const { auth, login, open } = await setUp(t);
  const token = auth.createLink(ADMIN.username);
  const same = [];
  for (let i = 0; i < 7; i++) same.push((await open('6.6.6.6', `wrong${i}`)).status);
  assert.deepEqual(same, [400, 400, 400, 400, 400, 429, 429]);
  assert.equal((await login('6.6.6.6', 'wrong-password')).status, 429, 'one limit for both');
  let checked = 5;
  for (let i = 0; i < 60; i++) if ((await open(`7.7.7.${i}`, `w${i}`)).status === 400) checked++;
  assert.equal(checked, 40);
  assert.equal((await open('6.6.6.6', token)).status, 200, 'also from the address of the attacker');
});

test('a known browser is not refused because of its address, and has 10 wrong passwords a minute', async (t) => {
  const { login } = await setUp(t);
  const jar = new CookieJar();
  assert.equal((await login('5.5.5.5', ADMIN.password, jar)).status, 200);
  for (let i = 0; i < 20; i++) await login('5.5.5.5', 'wrong-password');
  const stranger = await login('5.5.5.5', ADMIN.password);
  assert.match(stranger.json.error.message, /^Too many attempts from your internet connection\. Wait a minute/);
  assert.equal((await login('5.5.5.5', ADMIN.password, jar)).status, 200);

  const statuses = [];
  for (let i = 0; i < 12; i++) statuses.push((await login(`4.4.4.${i}`, 'mistyped', jar)).status);
  assert.deepEqual(statuses, [...Array(10).fill(401), 429, 429]);
  assert.match((await login('4.4.4.4', ADMIN.password, jar)).json.error.message, /wrong passwords in this browser/);
});

test('signing out everywhere and a new password keep only the browser that did it, also during an attack', async (t) => {
  const { site, login, attack } = await setUp(t);
  const [mine, other] = [new CookieJar(), new CookieJar()];
  await login('1.1.1.1', ADMIN.password, other);
  const signedIn = await login('1.1.1.2', ADMIN.password, mine);
  const headers = { 'x-csrf-token': signedIn.json.csrf };
  await attack();
  assert.equal((await site.request('POST', '/admin/api/logout-everywhere', { cookieJar: mine, headers })).status, 200);
  assert.equal((await site.request('GET', '/admin/api/me', { cookieJar: mine })).status, 401, 'every session ended');
  assert.equal((await login('1.1.1.1', ADMIN.password, other)).status, 429);
  const again = await login('1.1.1.2', ADMIN.password, mine);
  assert.equal(again.status, 200, again.text);

  // A browser whose mark was lost while it stayed signed in becomes known by what it does.
  site.app.db.run('DELETE FROM admin_devices');
  const changed = await site.request('POST', '/admin/api/password', {
    cookieJar: mine, headers: { 'x-csrf-token': again.json.csrf },
    body: { currentPassword: ADMIN.password, newPassword: 'another-password' },
  });
  assert.equal(changed.status, 200, changed.text);
  assert.equal((await login('1.1.1.2', 'another-password', mine)).status, 200);
});

test('npm run set-password prints a link that signs in on the running site', async (t) => {
  const { site, open } = await setUp(t);
  await loginAsAdmin(site);
  // The command uses the real time, the site of this test a fixed one.
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const env = { ...process.env, DATA_DIR: site.dataDir, PUBLIC_URL: 'https://oak.example', PORT: '8099' };
  const done = spawnSync(process.execPath, [path.join('scripts', 'set-admin-password.js'), 'a-new-password'],
    { cwd: root, env, encoding: 'utf8' });
  assert.equal(done.status, 0, done.stderr);
  const [, token] = /https:\/\/oak\.example\/admin\/#\/sign-in\/([\w-]{43})\n/.exec(done.stdout) ?? [];
  assert.ok(done.stdout.includes(`http://localhost:8099/admin/#/sign-in/${token}\n`), done.stdout);
  assert.equal(site.app.db.get('SELECT COUNT(*) AS n FROM admin_sessions')?.n, 0);
  assert.equal((await open('9.9.9.9', token)).status, 200);
});
