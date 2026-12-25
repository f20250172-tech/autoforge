// @ts-check
/** Visitors cannot keep the owner out: login limits, sessions after a password change, live connections (SPEC §9). */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createAuth } from '../src/auth.js';
import { openDb } from '../src/db.js';
import { createSseHub } from '../src/http/sse.js';
import { migrate } from '../src/schema.js';
import { ADMIN, CookieJar, createCollectingLogger, FAST_COST, loginAsAdmin, startTestApp, waitUntil }
  from './helpers.js';

test('the right password works in the owner’s browser while somebody keeps guessing', async (t) => {
  const site = await startTestApp({ clock: true, env: { TRUST_PROXY: '1' } });
  t.after(site.close);
  const cookieJar = new CookieJar();
  /** @param {string} ip @param {string} password @param {CookieJar} [jar] */
  const login = async (ip, password, jar) => (await site.request('POST', '/admin/api/login', {
    headers: { 'x-forwarded-for': ip }, body: { username: ADMIN.username, password }, cookieJar: jar,
  })).status;
  assert.equal(await login('9.9.9.9', ADMIN.password, cookieJar), 200);
  for (let minute = 0; minute < 5; minute++) {
    site.clock.advance(60_001);
    let checked = 0;
    for (let i = 0; i < 100; i++) if (await login(`2001:db8:${i}::1`, 'wrong-password') === 401) checked++;
    assert.equal(checked, 40, 'however many addresses take part');
    assert.equal(await login('9.9.9.9', 'mistyped', cookieJar), 401);
    assert.equal(await login('9.9.9.9', ADMIN.password, cookieJar), 200, `minute ${minute}`);
    // Also on the way, in another network.
    assert.equal(await login(`8.8.8.${minute}`, ADMIN.password, cookieJar), 200, `minute ${minute}`);
  }
});

test('the cookie of a known browser opens nothing and is well protected', async (t) => {
  const site = await startTestApp({ clock: true, env: { TRUST_PROXY: '1' } });
  t.after(site.close);
  const res = await site.request('POST', '/admin/api/login', {
    body: ADMIN, headers: { 'x-forwarded-proto': 'https', 'x-forwarded-for': '9.9.9.9' },
  });
  const cookie = String(res.headers['set-cookie']?.find((line) => line.startsWith('admin_device=')));
  for (const part of ['Path=/admin', 'HttpOnly', 'Secure', 'SameSite=Lax', `Max-Age=${180 * 24 * 60 * 60}`]) {
    assert.ok(cookie.includes(part), `${part} in ${cookie}`);
  }
  const me = await site.request('GET', '/admin/api/me', { headers: { cookie: cookie.split(';')[0] } });
  assert.equal(me.status, 401);
  const token = cookie.slice('admin_device='.length).split(';')[0];
  assert.equal(JSON.stringify(site.app.db.all('SELECT * FROM admin_devices')).includes(token), false, 'only a hash');
});

test('a known browser does not allow endless guessing either', async (t) => {
  const { auth, sessions } = await account(t);
  const { device } = await auth.login({ username: 'admin', password: 'old-password', ipKey: 'x' });
  let checked = 0;
  for (let i = 0; i < 100; i++) {
    await auth.login({ username: 'admin', password: 'wrong', ipKey: `ip${i}`, device })
      .catch((err) => { if (err.status === 401) checked++; });
  }
  assert.equal(checked, 10, 'its own limit, and no share of that of others on top');
  assert.equal(sessions(), 1);
});

test('at most four passwords are checked at once, one of them for a known browser', async (t) => {
  const { auth } = await account(t);
  /** @param {string} ipKey @param {string} password @param {string} [device] */
  const status = (ipKey, password, device) => auth.login({ username: 'admin', password, ipKey, device })
    .then(() => 200, (err) => err.status);
  const { device } = await auth.login({ username: 'admin', password: 'old-password', ipKey: 'x' });
  const flood = Array.from({ length: 20 }, (_, i) => status(`ip${i}`, 'wrong'));
  const owner = status('x', 'old-password', device);
  const second = status('y', 'old-password', device);
  assert.equal(await owner, 200, 'the owner does not wait behind the others');
  assert.equal(await second, 429);
  const results = await Promise.all(flood);
  assert.deepEqual([results.filter((s) => s === 401).length, results.filter((s) => s === 429).length], [3, 17]);
  assert.equal(await status('ip19', 'old-password'), 200, 'whoever was turned away can try again at once');
});

test('browsers are forgotten: the oldest beyond ten, after 180 days, by a new password and by "sign out everywhere"',
  async (t) => {
    const site = await startTestApp({ clock: true, env: { TRUST_PROXY: '1' } });
    t.after(site.close);
    const { auth } = site.app.services;
    const { db } = site.app;
    const known = () => Number(db.get('SELECT COUNT(*) AS n FROM admin_devices')?.n);
    let ip = 0;
    const signIn = async (/** @type {string} */ password = ADMIN.password, /** @type {string} */ device = '') => (
      auth.login({ username: ADMIN.username, password, ipKey: `ip${++ip}`, device }));
    const { device: first } = await signIn();
    for (let i = 0; i < 9; i++) {
      site.clock.advance(1000);
      await signIn();
    }
    site.clock.advance(1000);
    assert.equal((await signIn(ADMIN.password, first)).device, first, 'one browser counts once');
    site.clock.advance(1000);
    await signIn();
    assert.equal(known(), 10);
    assert.equal((await signIn(ADMIN.password, first)).device, first, 'the one in use stays');

    const { cookieJar, headers } = await loginAsAdmin(site);
    const changed = await site.request('POST', '/admin/api/password', {
      cookieJar, headers, body: { currentPassword: ADMIN.password, newPassword: 'another-password' },
    });
    assert.equal(changed.status, 200, changed.text);
    assert.equal(known(), 1, 'the browser in which the password was changed stays known');
    const out = await site.request('POST', '/admin/api/logout-everywhere', { cookieJar, headers });
    assert.deepEqual([out.status, known(), db.get('SELECT COUNT(*) AS n FROM admin_sessions')?.n], [200, 1, 0]);
    const again = await signIn('another-password', String(cookieJar.get('admin_device')));
    assert.equal(again.device, cookieJar.get('admin_device'), 'the browser that signed everybody out stays known');

    await signIn('another-password');
    await auth.setPassword(ADMIN.username, 'third-password');
    assert.equal(known(), 0);
    await signIn('third-password');
    site.clock.advance(180 * 24 * 60 * 60_000);
    await site.app.jobs.runNow('auth.cleanup');
    assert.equal(known(), 0);
  });

/** @param {import('node:test').TestContext} t */
async function account(t) {
  const db = openDb(':memory:');
  t.after(() => db.close());
  migrate(db);
  const auth = createAuth({ db, cost: FAST_COST });
  await auth.ensureAdminUser({ ADMIN_USERNAME: 'admin', ADMIN_PASSWORD: 'old-password' });
  return { db, auth, sessions: () => Number(db.get('SELECT COUNT(*) AS n FROM admin_sessions')?.n) };
}

test('a sign-in with the old password that overlaps a password change opens no session', async (t) => {
  const { db, auth, sessions } = await account(t);
  // The password is replaced while the login is still computing: its check was started with the old one.
  const login = auth.login({ username: 'admin', password: 'old-password', ipKey: 'x' });
  db.run("UPDATE admin_users SET password_hash = 'replaced'");
  await assert.rejects(login, { status: 401, code: 'invalid_credentials' });
  assert.equal(sessions(), 0);
});

test('of two overlapping password changes only one succeeds', async (t) => {
  const { auth } = await account(t);
  const results = await Promise.allSettled(['first-password', 'second-password'].map((next) => (
    auth.changePassword(1, 'old-password', next))));
  assert.deepEqual(results.map((r) => r.status).sort(), ['fulfilled', 'rejected']);
});

test('one address holds at most 30 live connections; others and the owner still get theirs', async (t) => {
  const site = await startTestApp({ env: { TRUST_PROXY: '1' } });
  t.after(site.close);
  const admin = await loginAsAdmin(site);
  /** @param {string} ip */
  const open = (ip) => site.sse('/api/chat/stream', {
    cookieJar: new CookieJar(), headers: { 'x-forwarded-for': ip },
  });
  const held = [];
  for (let i = 0; i < 30; i++) held.push(await open('6.6.6.6'));
  assert.ok(held.every((stream) => stream.status === 200));
  const refused = await site.request('GET', '/api/chat/stream', { headers: { 'x-forwarded-for': '6.6.6.6' } });
  assert.deepEqual([refused.status, refused.headers['retry-after']], [429, '30']);
  assert.equal((await open('9.9.9.9')).status, 200);
  const live = await site.sse('/admin/api/stream', {
    cookieJar: admin.cookieJar, headers: { 'x-forwarded-for': '6.6.6.6' },
  });
  assert.equal(live.status, 200, 'the owner in the same network is not counted');

  held[0].close();
  await waitUntil(() => site.app.sse.count() === 31);
  assert.equal((await open('6.6.6.6')).status, 200, 'a closed connection makes room');
});

test('visitors who use up all connections of the site leave the admin stream alone, and the other way round',
  async (t) => {
    const site = await startTestApp({
      setup(app) {
        const hub = createSseHub({ log: createCollectingLogger([]), maxConnections: 2, maxAdmin: 1 });
        app.onStop(hub.closeAll);
        for (const name of ['admin', 'visitor']) {
          app.router.get(`/api/hub/${name}`, (ctx) => { hub.subscribe(ctx.req, ctx.res, [name]); });
        }
      },
    });
    t.after(site.close);
    const status = async (/** @type {string} */ name) => (await site.sse(`/api/hub/${name}`)).status;
    assert.deepEqual([await status('admin'), await status('visitor'), await status('visitor')], [200, 200, 200]);
    assert.equal((await site.request('GET', '/api/hub/visitor')).status, 503);
    assert.equal((await site.request('GET', '/api/hub/admin')).status, 503, 'its own allowance is used up as well');
  });
