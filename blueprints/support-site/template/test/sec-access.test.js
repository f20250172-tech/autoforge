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

test('the right password works from a clean address while somebody keeps guessing', async (t) => {
  const site = await startTestApp({ clock: true, env: { TRUST_PROXY: '1' } });
  t.after(site.close);
  /** @param {string} ip @param {string} password */
  const login = async (ip, password) => (await site.request('POST', '/admin/api/login', {
    headers: { 'x-forwarded-for': ip }, body: { username: ADMIN.username, password },
  })).status;
  for (let minute = 0; minute < 5; minute++) {
    for (let i = 0; i < 30; i++) await login(`2001:db8:0:${Math.floor(i / 5) + 1}::1`, 'wrong-password');
    site.clock.advance(20_000);
    assert.equal(await login('9.9.9.9', ADMIN.password), 200, `minute ${minute}`);
    site.clock.advance(40_001);
  }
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
