// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createAuth, hashPassword, passwordProblem, SESSION_COOKIE, SESSION_MS, verifyPassword } from '../src/auth.js';
import { openDb } from '../src/db.js';
import { migrate } from '../src/schema.js';
import { sha256 } from '../src/util.js';
import { ADMIN, CookieJar, createFakeClock, FAST_COST, loginAsAdmin, startTestApp } from './helpers.js';

/** @param {import('node:test').TestContext} t */
function authOnly(t) {
  const db = openDb(':memory:');
  t.after(() => db.close());
  migrate(db);
  const clock = createFakeClock();
  return { db, clock, auth: createAuth({ db, clock, cost: FAST_COST }) };
}

/** @param {import('node:test').TestContext} t @param {Parameters<typeof startTestApp>[0]} [options] */
async function site(t, options = {}) {
  const started = await startTestApp({ clock: true, ...options });
  t.after(started.close);
  return started;
}

test('passwords: salted, parameters encoded, verified, damaged hashes refused', async () => {
  const [a, b] = await Promise.all([hashPassword('correct horse', FAST_COST), hashPassword('correct horse', FAST_COST)]);
  assert.notEqual(a, b);
  assert.match(a, /^scrypt\$1024\$8\$1\$[\w-]{22}\$[\w-]{43}$/);
  assert.ok(!a.includes('correct'));
  assert.equal(await verifyPassword('correct horse', a), true);
  assert.equal(await verifyPassword('correct horsf', a), false);
  assert.equal(await verifyPassword('', a), false);
  assert.equal(await verifyPassword('caf\u00e9-pass', await hashPassword('cafe\u0301-pass', FAST_COST)), true, 'both ways to type é');
  for (const damaged of ['', 'x', a.slice(0, -1), a.replace('1024', '1023'), a.replace('1024', '0'), 'scrypt$1024$8$1$$', a.replace('scrypt', 'plain')]) {
    assert.equal(await verifyPassword('correct horse', damaged), false, damaged);
  }
});

test('passwords: the default strength works and is not weakened by accident', async () => {
  const hash = await hashPassword('correct horse');
  assert.match(hash, /^scrypt\$32768\$8\$3\$/);
  assert.equal(await verifyPassword('correct horse', hash), true);
});

test('passwords: rules', () => {
  assert.equal(passwordProblem('12345678'), null);
  for (const bad of ['', '1234567', 'x'.repeat(201), '         ', undefined, 12345678]) assert.equal(typeof passwordProblem(bad), 'string');
});

test('first admin: a given password is used, an empty one is generated and returned once', async (t) => {
  const { auth, db } = authOnly(t);
  const first = await auth.ensureAdminUser({ ADMIN_USERNAME: 'boss', ADMIN_PASSWORD: '' });
  assert.equal(first.created, true);
  assert.match(String(first.generatedPassword), /^[A-Za-z0-9]{5}(-[A-Za-z0-9]{5}){3}$/);
  assert.ok(!JSON.stringify([db.all('SELECT * FROM admin_users'), db.all('SELECT * FROM audit_log')]).includes(String(first.generatedPassword)));
  assert.deepEqual(await auth.ensureAdminUser({ ADMIN_USERNAME: 'boss', ADMIN_PASSWORD: '' }),
    { created: false, username: null, generatedPassword: null });
  await auth.login({ username: 'BOSS', password: first.generatedPassword, ipKey: 'x' });

  const other = authOnly(t);
  const given = await other.auth.ensureAdminUser({ ADMIN_USERNAME: 'a', ADMIN_PASSWORD: 'given-password' });
  assert.deepEqual(given, { created: true, username: 'a', generatedPassword: null });
  await other.auth.login({ username: 'a', password: 'given-password', ipKey: 'x' });
});

test('first admin: two simultaneous starts create one account', async (t) => {
  const { auth, db } = authOnly(t);
  const results = await Promise.all([1, 2].map((n) => auth.ensureAdminUser({ ADMIN_USERNAME: `admin${n}`, ADMIN_PASSWORD: '' })));
  assert.equal(results.filter((r) => r.created).length, 1);
  assert.equal(results.filter((r) => r.generatedPassword).length, 1);
  assert.equal(db.get('SELECT COUNT(*) AS n FROM admin_users')?.n, 1);
});

test('login sets a protected cookie, stores only a hash and answers me', async (t) => {
  const { request, app } = await site(t);
  const jar = new CookieJar();
  const res = await request('POST', '/admin/api/login', { body: ADMIN, cookieJar: jar, headers: { 'user-agent': 'Browser' } });
  assert.equal(res.status, 200);
  assert.deepEqual(Object.keys(res.json).sort(), ['admin', 'csrf', 'expiresAt']);
  assert.deepEqual(res.json.admin, { id: 1, username: 'admin' });
  assert.equal(res.json.expiresAt, app.clock.now() + SESSION_MS);
  const [cookie] = res.headers['set-cookie'] ?? [];
  assert.match(cookie, /^admin_session=[\w-]{43}; Path=\/admin; Max-Age=43200; HttpOnly; SameSite=Lax$/);
  const token = String(jar.get(SESSION_COOKIE));
  const row = app.db.get('SELECT * FROM admin_sessions');
  assert.equal(row?.token_hash, sha256(token));
  assert.equal(row?.ua, 'Browser');
  assert.ok(!res.text.includes(token), 'scripts never see the session token');
  assert.equal(app.db.get('SELECT last_login_at FROM admin_users')?.last_login_at, app.clock.now());

  const me = await request('GET', '/admin/api/me', { cookieJar: jar });
  assert.deepEqual(me.json, res.json);
});

test('the cookie is marked Secure behind an https proxy', async (t) => {
  const { request } = await site(t, { env: { TRUST_PROXY: '1' } });
  const res = await request('POST', '/admin/api/login', { body: ADMIN, headers: { 'x-forwarded-proto': 'https' } });
  assert.match(String(res.headers['set-cookie']), /; Secure;/);
});

test('login failures look the same for unknown users and wrong passwords', async (t) => {
  const { request, app } = await site(t);
  const wrong = await request('POST', '/admin/api/login', { body: { ...ADMIN, password: 'nope-nope' } });
  const unknown = await request('POST', '/admin/api/login', { body: { username: 'typed-my-password', password: 'nope-nope' } });
  assert.deepEqual([wrong.status, wrong.json.error.code], [401, 'invalid_credentials']);
  assert.deepEqual([unknown.status, unknown.text], [wrong.status, wrong.text]);
  assert.equal(wrong.headers['set-cookie'], undefined);
  assert.ok(!JSON.stringify(app.db.all('SELECT * FROM audit_log')).includes('typed-my-password'));
  const long = await request('POST', '/admin/api/login', { body: { username: 'x'.repeat(5000), password: 'y'.repeat(5000) } });
  assert.equal(long.status, 401);
});

test('an unknown user name costs as much time as a wrong password', async (t) => {
  const { db, clock } = authOnly(t);
  const auth = createAuth({ db, clock, cost: { N: 2 ** 14, r: 8, p: 2 } });
  await auth.ensureAdminUser({ ADMIN_USERNAME: 'admin', ADMIN_PASSWORD: 'right-password' });
  /** @param {string} username */
  const fastest = async (username) => {
    let best = Infinity;
    for (let i = 0; i < 4; i++) {
      const started = performance.now();
      await assert.rejects(auth.login({ username, password: 'wrong', ipKey: `${username}${i}` }), { status: 401 });
      best = Math.min(best, performance.now() - started);
    }
    return best;
  };
  const known = await fastest('admin');
  const unknown = await fastest('nobody');
  assert.ok(unknown > known * 0.4, `known ${known} ms, unknown ${unknown} ms`);
});

test('login input is validated', async (t) => {
  const { request } = await site(t);
  for (const [body, fields] of /** @type {[any, string[]][]} */ ([
    [{}, ['username', 'password']], [{ username: 'a' }, ['password']], [{ username: ' ', password: 'x' }, ['username']],
    [{ username: { $ne: 1 }, password: ['x'] }, ['username', 'password']],
  ])) {
    const res = await request('POST', '/admin/api/login', { body });
    assert.equal(res.status, 400);
    assert.deepEqual(Object.keys(res.json.error.fields), fields);
  }
  assert.equal((await request('POST', '/admin/api/login', { body: 'username=admin', headers: { 'content-type': 'application/x-www-form-urlencoded' } })).status, 415);
});

test('login from another site is refused', async (t) => {
  const { request, url } = await site(t);
  assert.equal((await request('POST', '/admin/api/login', { body: ADMIN, headers: { origin: 'https://evil.test' } })).status, 403);
  assert.equal((await request('POST', '/admin/api/login', { body: ADMIN, headers: { origin: url } })).status, 200);
});

test('login throttling: 5 attempts per minute and address, even with the right password', async (t) => {
  const { request, clock } = await site(t, { env: { TRUST_PROXY: '1' } });
  /** @param {string} password @param {string} [ip] */
  const attempt = async (password, ip = '203.0.113.1') => request('POST', '/admin/api/login', {
    body: { username: ADMIN.username, password }, headers: { 'x-forwarded-for': `6.6.6.${Math.random()}, ${ip}` },
  });
  for (let i = 0; i < 5; i++) assert.equal((await attempt('wrong-password')).status, 401);
  const refused = await attempt(ADMIN.password);
  assert.deepEqual([refused.status, refused.headers['retry-after']], [429, '60']);
  assert.equal((await attempt(ADMIN.password, '203.0.113.2')).status, 200, 'the owner elsewhere is not locked out');
  clock.advance(60_000);
  assert.equal((await attempt(ADMIN.password)).status, 200);
  for (let i = 0; i < 5; i++) assert.equal((await attempt('wrong-password')).status, 401, 'a success resets the counter');
});

test('login throttling: parallel guesses are counted before the slow hash', async (t) => {
  const { request } = await site(t);
  const results = await Promise.all(Array.from({ length: 12 }, () => request('POST', '/admin/api/login', { body: { ...ADMIN, password: 'wrong-password' } })));
  // Fewer than the 5 of this address when others are still being checked.
  const checked = results.filter((r) => r.status === 401).length;
  assert.ok(checked >= 1 && checked <= 5, String(checked));
  assert.equal(results.filter((r) => r.status === 429).length, 12 - checked);
});

test('login throttling: above the limit of a user name all unknown browsers together get ten attempts', async (t) => {
  const { auth, clock } = authOnly(t);
  await auth.ensureAdminUser({ ADMIN_USERNAME: 'admin', ADMIN_PASSWORD: 'right-password' });
  /** @param {string} ipKey @param {string} [password] @param {string} [device] */
  const attempt = (ipKey, password = 'wrong', device = undefined) => (
    auth.login({ username: 'Admin', password, ipKey, device }).then(() => 200, (/** @type {any} */ err) => err.status));
  const { device } = await auth.login({ username: 'admin', password: 'right-password', ipKey: 'home' });
  let checked = 0;
  for (let i = 0; i < 500; i++) if (await attempt(`ip${i}`) === 401) checked++;
  assert.equal(checked, 40);
  assert.equal(await attempt('owner in a new browser', 'right-password'), 429);
  assert.equal(await attempt('owner', 'mistyped', device), 401);
  assert.equal(await attempt('owner', 'right-password', device), 200);
  assert.equal(await attempt('ip501'), 429, 'the sign-in of the owner gives the attacker no fresh start');
  assert.equal(await attempt('ip502', 'right-password', 'invented'), 429);
  clock.advance(60_000);
  assert.equal(await attempt('owner in a new browser', 'right-password'), 200);
});

test('sessions expire after 12 hours and are cleaned up', async (t) => {
  const { request, clock, app } = await site(t);
  const { cookieJar } = await loginAsAdmin({ request });
  clock.advance(SESSION_MS - 1);
  assert.equal((await request('GET', '/admin/api/me', { cookieJar })).status, 200);
  clock.advance(1);
  assert.equal((await request('GET', '/admin/api/me', { cookieJar })).status, 401);
  assert.deepEqual(await app.jobs.runNow('auth.cleanup'), { ok: true, value: 1 });
  assert.equal(app.db.get('SELECT COUNT(*) AS n FROM admin_sessions')?.n, 0);
});

test('requireAdmin refuses missing and invented sessions, also the stored hash', async (t) => {
  const { request, app } = await site(t);
  await loginAsAdmin({ request });
  const hash = app.db.get('SELECT token_hash FROM admin_sessions')?.token_hash;
  for (const value of ['', 'x', hash, "' OR 1=1 --", 'x'.repeat(4000)]) {
    const res = await request('GET', '/admin/api/me', { headers: { cookie: `${SESSION_COOKIE}=${encodeURIComponent(value)}` } });
    assert.deepEqual([res.status, res.json.error.code], [401, 'unauthorized']);
  }
});

test('CSRF: state-changing requests need the token of this very session', async (t) => {
  const { request } = await site(t, { setup: (a) => {
    for (const method of /** @type {const} */ (['get', 'post', 'patch', 'put', 'delete'])) {
      a.router[method]('/admin/api/probe', ...a.services.auth.guard, (ctx) => ({ admin: ctx.admin?.username }));
    }
    a.router.post('/admin/api/unsafe', a.services.auth.requireCsrf, () => 'reached');
  } });
  const mine = await loginAsAdmin({ request });
  const other = await loginAsAdmin({ request });
  assert.equal((await request('GET', '/admin/api/probe', { cookieJar: mine.cookieJar })).status, 200);
  for (const method of ['POST', 'PATCH', 'PUT', 'DELETE']) {
    for (const headers of /** @type {Record<string, string>[]} */ ([{}, { 'x-csrf-token': '' }, { 'x-csrf-token': 'x' }, other.headers])) {
      const res = await request(method, '/admin/api/probe', { cookieJar: mine.cookieJar, headers });
      assert.deepEqual([res.status, res.json.error.code], [403, 'csrf'], method);
    }
    assert.deepEqual((await request(method, '/admin/api/probe', mine)).json, { admin: 'admin' });
    assert.equal((await request(method, '/admin/api/probe', { headers: mine.headers })).status, 401, 'the token alone is worthless');
  }
  assert.equal((await request('POST', '/admin/api/unsafe', mine)).status, 403, 'requireCsrf without requireAdmin fails closed');
});

test('logout ends only this session', async (t) => {
  const { request } = await site(t);
  const a = await loginAsAdmin({ request });
  const b = await loginAsAdmin({ request });
  const token = a.cookieJar.get(SESSION_COOKIE);
  const res = await request('POST', '/admin/api/logout', a);
  assert.equal(res.status, 200);
  assert.match(String(res.headers['set-cookie']), /Max-Age=0/);
  assert.equal(a.cookieJar.get(SESSION_COOKIE), undefined);
  assert.equal((await request('GET', '/admin/api/me', { headers: { cookie: `${SESSION_COOKIE}=${token}` } })).status, 401, 'a stolen copy is useless');
  assert.equal((await request('GET', '/admin/api/me', b)).status, 200);
});

test('signing in again replaces the session of this browser', async (t) => {
  const { request, app } = await site(t);
  const { cookieJar } = await loginAsAdmin({ request });
  const before = cookieJar.get(SESSION_COOKIE);
  await request('POST', '/admin/api/login', { body: ADMIN, cookieJar });
  assert.notEqual(cookieJar.get(SESSION_COOKIE), before);
  assert.equal(app.db.get('SELECT COUNT(*) AS n FROM admin_sessions')?.n, 1);
});

test('password change: checks, keeps this session, ends the others, is audited', async (t) => {
  const { request, app } = await site(t);
  const mine = await loginAsAdmin({ request });
  const other = await loginAsAdmin({ request });
  /** @param {any} body */
  const change = (body) => request('POST', '/admin/api/password', { ...mine, body });
  const short = await change({ currentPassword: ADMIN.password, newPassword: 'short' });
  assert.deepEqual([short.status, Object.keys(short.json.error.fields)], [400, ['newPassword']]);
  const wrong = await change({ currentPassword: 'wrong', newPassword: 'a-new-password' });
  assert.deepEqual([wrong.status, Object.keys(wrong.json.error.fields)], [400, ['currentPassword']]);
  assert.equal((await change({ newPassword: 'a-new-password' })).status, 400);
  assert.equal((await request('POST', '/admin/api/password', { cookieJar: mine.cookieJar, body: {} })).status, 403);

  assert.equal((await change({ currentPassword: ADMIN.password, newPassword: 'a-new-password' })).status, 200);
  assert.equal((await request('GET', '/admin/api/me', mine)).status, 200);
  assert.equal((await request('GET', '/admin/api/me', other)).status, 401);
  assert.equal((await request('POST', '/admin/api/login', { body: ADMIN })).status, 401);
  await loginAsAdmin({ request }, { password: 'a-new-password' });
  const entry = app.db.get("SELECT admin_id, detail FROM audit_log WHERE action = 'password.changed'");
  assert.deepEqual(entry, { admin_id: 1, detail: '{}' });
});

test('password change: guessing the current password is throttled', async (t) => {
  const { request } = await site(t);
  const mine = await loginAsAdmin({ request });
  const statuses = [];
  for (let i = 0; i < 6; i++) {
    statuses.push((await request('POST', '/admin/api/password', { ...mine, body: { currentPassword: `x${i}`, newPassword: 'a-new-password' } })).status);
  }
  assert.deepEqual(statuses, [400, 400, 400, 400, 400, 429]);
});

test('audit entries hide secrets', async (t) => {
  const { auth, db } = authOnly(t);
  auth.audit('settings.updated', 'ai', { apiKey: 'sk-123', model: 'm' });
  assert.deepEqual(JSON.parse(db.get('SELECT detail FROM audit_log')?.detail), { apiKey: '[redacted]', model: 'm' });
});

test('setPassword: for the command line', async (t) => {
  const { auth, db } = authOnly(t);
  await assert.rejects(auth.setPassword('admin', 'short'), /at least 8/);
  assert.deepEqual(await auth.setPassword('admin', 'first-password'), { created: true });
  auth.createSession(1);
  assert.deepEqual(await auth.setPassword('ADMIN', 'second-password'), { created: false });
  assert.equal(db.get('SELECT COUNT(*) AS n FROM admin_sessions')?.n, 0);
  await auth.login({ username: 'admin', password: 'second-password', ipKey: 'x' });
  await assert.rejects(auth.setPassword('someone', 'third-password'), /no admin user "someone"\. Existing: admin/);
});
