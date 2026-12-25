// @ts-check
import assert from 'node:assert/strict';
import test from 'node:test';
import { isBotUserAgent } from '../src/visitors.js';
import { CookieJar, startTestApp } from './helpers.js';

const BROWSER = {
  'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0 Safari/537.36',
};
const MINUTE = 60_000;

/** @param {import('../src/app.js').App} app @param {string} type */
function record(app, type) {
  /** @type {any[]} */
  const seen = [];
  app.bus.on(type, (payload) => void seen.push(payload));
  return seen;
}

test('bots, monitors, libraries and empty signatures are not people', () => {
  for (const ua of [
    '', '   ', undefined, 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
    'Mozilla/5.0 (compatible; bingbot/2.0)', 'facebookexternalhit/1.1', 'Mozilla/5.0 (compatible; Yahoo! Slurp)',
    'Mozilla/5.0 (compatible; UptimeRobot/2.0; http://www.uptimerobot.com/)', 'Pingdom.com_bot_version_1.4',
      'curl/8.5.0',
    'python-requests/2.32', 'Go-http-client/1.1', 'WhatsApp/2.23.20.0', 'TelegramBot (like TwitterBot)', 'node',
    'Mozilla/5.0 (X11; Linux x86_64) HeadlessChrome/140.0', 'Better Uptime Bot', 'kube-probe/1.30', 'Bytespider',
  ]) assert.equal(isBotUserAgent(ua), true, String(ua));
  for (const ua of [
    BROWSER['user-agent'],
    'Mozilla/5.0 (Linux; Android 11; CUBOT_X50) AppleWebKit/537.36 Chrome/120.0 Mobile Safari/537.36',
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile Safari/604.1',
    'Mozilla/5.0 (Linux; Android 14) Chrome/130 Mobile Safari/537.36 [FBAN/FB4A;FBAV/480.0]',
  ]) assert.equal(isBotUserAgent(ua), false, ua);
});

test('POST /api/visit: a new visitor gets the cookie, one row and one visitor.new event', async (t) => {
  const site = await startTestApp({ clock: true });
  t.after(site.close);
  const events = record(site.app, 'visitor.new');
  const visit = (/** @type {any} */ body) =>
    site.request('POST', '/api/visit', { body, cookieJar: site.jar, headers: BROWSER });

  const first = await visit({ path: '/?email=a@b.example#x', referrer: 'https://search.example/?q=me',
    utm: { source: 'ad', x: 1 } });
  assert.deepEqual([first.status, first.json], [200, { isNew: true, chatEnabled: true }]);
  const id = String(site.jar.get('vid'));
  assert.match(id, /^[0-9a-f]{32}$/);
  assert.equal(first.headers['set-cookie']?.[0], `vid=${id}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Lax`);

  site.clock.advance(MINUTE);
  const second = await visit({ path: '/track', referrer: 'https://other.example/', utm: { source: 'mail' } });
  assert.deepEqual(second.json, { isNew: false, chatEnabled: true });
  assert.equal(second.headers['set-cookie'], undefined);

  const visitor = site.app.services.visitors.get(id);
  assert.equal(visitor.landing_path, '/');
  assert.equal(visitor.referrer, 'https://search.example/');
  assert.deepEqual(visitor.utm, { source: 'ad' });
  assert.deepEqual([visitor.visits, visitor.is_bot, visitor.last_seen - visitor.first_seen], [1, 0, MINUTE]);
  assert.match(visitor.ip_hash, /^[0-9a-f]{32}$/);
  assert.deepEqual(site.app.db.all('SELECT path FROM page_views ORDER BY id').map((r) => r.path), ['/', '/track']);
  assert.equal(events.length, 1);
  assert.equal(events[0].visitor.id, id);
  assert.equal(site.app.db.all("SELECT 1 FROM event_log WHERE type = 'visitor.new'").length, 1);
  assert.deepEqual(site.errors(), []);
});

test('a new visit counts only after 30 minutes without page views', async (t) => {
  const site = await startTestApp({ clock: true });
  t.after(site.close);
  const visits = async (/** @type {number} */ wait) => {
    site.clock.advance(wait);
    await site.request('POST', '/api/visit', { body: { path: '/' }, cookieJar: site.jar, headers: BROWSER });
    return site.app.services.visitors.get(site.jar.get('vid')).visits;
  };
  assert.equal(await visits(0), 1);
  assert.equal(await visits(29 * MINUTE), 1);
  assert.equal(await visits(29 * MINUTE), 1);
  assert.equal(await visits(30 * MINUTE), 2);
});

test('bots are stored as bots and raise no event', async (t) => {
  const site = await startTestApp();
  t.after(site.close);
  const events = record(site.app, 'visitor.new');
  const res = await site.request('POST', '/api/visit', { body: { path: '/' }, cookieJar: site.jar });
  assert.equal(res.json.isNew, true);
  assert.equal(site.app.services.visitors.get(site.jar.get('vid')).is_bot, 1);
  assert.equal(events.length, 0);
});

test('the cookie is Secure on https only; unknown and malformed ids are replaced', async (t) => {
  const site = await startTestApp({ env: { TRUST_PROXY: '1' } });
  t.after(site.close);
  const https = await site.request('POST', '/api/visit', {
    body: { path: '/' }, headers: { ...BROWSER, 'x-forwarded-proto': 'https' },
  });
  assert.match(String(https.headers['set-cookie']), /; Secure/);
  for (const planted of ['a'.repeat(32), "' OR 1=1 --", '']) {
    const jar = new CookieJar();
    jar.set('vid', planted);
    const res = await site.request('POST', '/api/visit', { body: { path: '/' }, cookieJar: jar, headers: BROWSER });
    assert.equal(res.json.isNew, true);
    assert.notEqual(jar.get('vid'), planted);
    assert.doesNotMatch(String(res.headers['set-cookie']), /Secure/);
  }
});

test('identify twice in one request yields one visitor; the first page view decides about "new"', async (t) => {
  const site = await startTestApp({
    clock: true,
    setup(app) {
      app.router.get('/api/probe', (ctx) => {
        const a = app.services.visitors.identify(ctx.req, ctx.res);
        return { same: a.id === app.services.visitors.identify(ctx.req, ctx.res).id };
      });
    },
  });
  t.after(site.close);
  const probe = () => site.request('GET', '/api/probe', { cookieJar: site.jar, headers: BROWSER });
  const res = await probe();
  assert.equal(res.json.same, true);
  assert.equal(res.headers['set-cookie']?.length, 1);
  assert.equal(site.app.services.visitors.list().total, 1);
  const visit = await site.request('POST', '/api/visit',
    { body: { path: '/' }, cookieJar: site.jar, headers: BROWSER });
  assert.equal(visit.json.isNew, true);
  site.clock.advance(25 * 60 * MINUTE);
  assert.equal((await probe()).headers['set-cookie']?.length, 1, 'renewed for regular visitors');
});

test('visit input is validated and long values are cut', async (t) => {
  const site = await startTestApp({ clock: true });
  t.after(site.close);
  const post = (/** @type {any} */ body) =>
    site.request('POST', '/api/visit', { body, cookieJar: site.jar, headers: BROWSER });
  for (const [body, field] of /** @type {[any, string][]} */ ([
    [{}, 'path'], [{ path: 5 }, 'path'], [{ path: 'javascript:x' }, 'path'],
    [{ path: '/', referrer: {} }, 'referrer'], [{ path: '/', utm: [] }, 'utm'],
  ])) {
    const res = await post(body);
    assert.equal(res.status, 400);
    assert.equal(res.json.error.code, 'validation');
    assert.deepEqual(Object.keys(res.json.error.fields), [field]);
  }
  assert.equal(site.app.services.visitors.list().total, 0);
  const res = await post({ path: `/${'\u{1F600}'.repeat(3000)}`, referrer: 'r\u0000'.repeat(5000),
    utm: { utm_source: 's'.repeat(999), medium: {} } });
  assert.equal(res.status, 200);
  const visitor = site.app.services.visitors.get(site.jar.get('vid'));
  assert.equal([...visitor.landing_path].length, 500);
  assert.ok(visitor.landing_path.isWellFormed());
  assert.ok(visitor.referrer.length <= 500 && !visitor.referrer.includes('\0'));
  assert.deepEqual(visitor.utm, { source: 's'.repeat(100) });
});

test('visits are limited to 60 per minute', async (t) => {
  const site = await startTestApp({ clock: true });
  t.after(site.close);
  const post = () => site.request('POST', '/api/visit', { body: { path: '/' }, cookieJar: site.jar });
  for (let i = 0; i < 60; i++) assert.equal((await post()).status, 200);
  const res = await post();
  assert.equal(res.status, 429);
  assert.equal(res.json.error.code, 'rate_limited');
  assert.equal(res.headers['retry-after'], '60');
  site.clock.advance(MINUTE);
  assert.equal((await post()).status, 200);
});

test('page views are pruned to the newest rows by the daily job; list and linkCustomer', async (t) => {
  const site = await startTestApp({ clock: true });
  t.after(site.close);
  const { db, services, jobs } = site.app;
  db.run("INSERT INTO visitors (id, first_seen, last_seen) VALUES ('a', 1, 1), ('b', 1, 2)");
  db.run("WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 50010) "
    + "INSERT INTO page_views (visitor_id, path, ts) SELECT 'a', '/', i FROM n");
  assert.deepEqual(await jobs.runNow('visitors.prune'), { ok: true, value: 10 });
  assert.deepEqual(db.get('SELECT count(*) AS n, min(ts) AS first FROM page_views'), { n: 50_000, first: 11 });
  assert.equal(services.visitors.prunePageViews(), 0);

  assert.deepEqual(services.visitors.list({ limit: 1 }).items.map((/** @type {any} */ v) => v.id), ['b']);
  const customer = services.customers.upsertByContact({ email: 'a@b.example', source: 'admin' });
  assert.equal(services.visitors.linkCustomer('a', customer.id).customer_id, customer.id);
  assert.equal(services.visitors.linkCustomer('a', null).customer_id, null);
  assert.equal(services.visitors.linkCustomer('nobody', customer.id), null);
  assert.deepEqual(services.visitors.recordVisit({ id: 'nobody' }, { path: '/' }), { isNew: false });
});

test('a visitor carries the fingerprint of the address and of the wide network one IPv6 connection can own', async (t) => {
  const site = await startTestApp({ clock: true, env: { TRUST_PROXY: '1' } });
  t.after(site.close);
  /** @param {string} ip */
  const hashes = async (ip) => {
    const cookieJar = new CookieJar();
    await site.request('POST', '/api/visit', { body: { path: '/' }, cookieJar, headers: { ...BROWSER, 'x-forwarded-for': ip } });
    const { ip_hash: narrow, ip_wide_hash: wide } = site.app.services.visitors.get(cookieJar.get('vid'));
    assert.match(wide, /^[0-9a-f]{32}$/);
    return { narrow, wide };
  };
  const home = await hashes('2001:db8:1:1::5');
  const sameHome = await hashes('2001:db8:1:ffff::7');
  assert.deepEqual([home.narrow === sameHome.narrow, home.wide === sameHome.wide], [false, true]);
  assert.notEqual((await hashes('2001:db8:2:1::5')).wide, home.wide, 'another connection');
  const [one, two] = [await hashes('203.0.113.5'), await hashes('203.0.113.6')];
  assert.notEqual(one.wide, two.wide, 'an IPv4 address stands for itself');
});
