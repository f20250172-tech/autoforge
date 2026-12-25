// @ts-check
import assert from 'node:assert/strict';
import test from 'node:test';
import { clientIp, Counter, networkOf, parseCookies } from '../../lib/security.js';
import { CookieJar } from '../../lib/testing.js';
import { signIn, start } from './helper.js';

const MINUTE = 60_000;

/** One route that changes something and one that only reads. @param {import('../../lib/service.js').Service} service */
const notes = ({ router }) => {
  let count = 0;
  router.post('/api/notes', () => ({ count: ++count }));
  router.get('/api/notes', () => ({ count }));
};

test('every answer carries the security headers, errors included', async (t) => {
  const site = await start(t, ({ router }) => router.get('/api/bad', () => { throw new Error('x'); }));
  for (const path of ['/healthz', '/api/bad', '/api/nothing', '/%zz']) {
    const { headers } = await site.request('GET', path);
    const policy = String(headers['content-security-policy']);
    assert.match(policy, /default-src 'self'.*script-src 'self';.*frame-ancestors 'none'/);
    assert.doesNotMatch(policy, /unsafe|\*/);
    assert.deepEqual([headers['x-content-type-options'], headers['referrer-policy'], headers['cache-control']],
      ['nosniff', 'strict-origin-when-cross-origin', 'no-store'], path);
  }
});

test('browsers are told to stay with https only when they use it', async (t) => {
  const site = await start(t);
  assert.equal((await site.request('GET', '/healthz')).headers['strict-transport-security'], undefined);
  const res = await site.request('GET', '/healthz', { headers: { 'x-forwarded-proto': 'https' } });
  assert.match(String(res.headers['strict-transport-security']), /max-age=\d+/);
});

/* ------------------------------------------------------------------------------------ foreign websites */

test('a change that another website sends is refused, whatever the method', async (t) => {
  const site = await start(t, notes);
  for (const headers of [
    { origin: 'https://evil.example' }, { origin: 'null' }, { origin: 'garbage' },
    { origin: `${site.url}.evil.example` },
    { origin: site.url, 'sec-fetch-site': 'cross-site' }, { 'sec-fetch-site': 'same-site' },
  ]) {
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'PROPFIND']) {
      assert.equal((await site.request(method, '/api/notes', { headers })).status, 403,
        JSON.stringify([method, headers]));
    }
  }
  assert.equal((await site.request('GET', '/api/notes')).json.count, 0);
});

test('the pages of the site may change things, with either header', async (t) => {
  const site = await start(t, notes);
  assert.equal((await site.request('POST', '/api/notes')).status, 200);
  const modern = { origin: undefined, 'sec-fetch-site': 'same-origin' };
  assert.equal((await site.request('POST', '/api/notes', { headers: modern })).status, 200);
  assert.equal((await site.request('POST', '/api/notes', { headers: { 'sec-fetch-site': 'none' } })).status, 200);
});

test('a program without browser headers is let in only without cookies', async (t) => {
  const site = await start(t, notes);
  assert.equal((await site.request('POST', '/api/notes', { headers: { origin: undefined } })).status, 200);
  const res = await site.request('POST', '/api/notes', { headers: { origin: undefined, cookie: 'visitor=1' } });
  assert.equal(res.status, 403);
});

test('PUBLIC_URL counts as the own address when a proxy changes the Host header', async (t) => {
  const site = await start(t, notes, { env: { PUBLIC_URL: 'https://shop.example/' } });
  const from = async (/** @type {string} */ origin) => (await site.request('POST', '/api/notes',
    { headers: { origin } })).status;
  assert.deepEqual([await from('https://shop.example'), await from('http://shop.example'),
    await from('https://x.example')],
    [200, 403, 403]);
});

test('reading from another website is allowed but hands out no permission to scripts there', async (t) => {
  const site = await start(t, notes);
  const res = await site.request('GET', '/api/notes', { headers: { origin: 'https://evil.example' } });
  assert.equal(res.status, 200);
  assert.equal(res.headers['access-control-allow-origin'], undefined);
});

/* ------------------------------------------------------------------------------------------ CSRF token */

test('every change by the signed-in owner needs the CSRF token, also on public routes', async (t) => {
  const site = await start(t, (service) => {
    notes(service);
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) service.router.admin(method, '/api/admin/x', () => 'done');
  });
  const { cookieJar, headers } = await site.signInAsAdmin();
  const routes = [['POST', '/api/notes'], ['POST', '/api/admin/logout'], ['POST', '/api/admin/password'],
    ...['POST', 'PUT', 'PATCH', 'DELETE'].map((method) => [method, '/api/admin/x'])];
  for (const [method, path] of routes) {
    for (const wrong of [{}, { 'x-csrf-token': '' }, { 'x-csrf-token': 'x' }, { 'x-http-method-override': 'GET' }]) {
      const res = await site.request(method, path, { cookieJar, headers: wrong });
      assert.deepEqual([res.status, res.json.error.code], [403, 'csrf'], `${method} ${path}`);
    }
  }
  assert.equal((await site.request('POST', '/api/notes', { cookieJar, headers })).json.count, 1, 'nothing ran before');
  assert.equal((await site.request('DELETE', '/api/admin/x', { cookieJar, headers })).status, 200);
});

test('a token of one session is worth nothing in another', async (t) => {
  const site = await start(t, notes);
  const first = await site.signInAsAdmin();
  const second = await site.signInAsAdmin();
  const res = await site.request('POST', '/api/notes', { cookieJar: first.cookieJar, headers: second.headers });
  assert.equal(res.status, 403);
});

test('visitors need no token', async (t) => {
  const site = await start(t, notes);
  const cookieJar = new CookieJar();
  cookieJar.store(['session_12345678=old']);
  assert.equal((await site.request('POST', '/api/notes', { cookieJar })).status, 200);
});

/* --------------------------------------------------------------------------------- the owner's own area */

test('a route of the owner answers 401 to strangers before anything runs', async (t) => {
  let ran = 0;
  const site = await start(t, ({ router }) => {
    router.admin('GET', '/api/admin/people', () => ++ran);
    router.admin('post', '/api/admin/people', () => ++ran);
  });
  for (const method of ['GET', 'HEAD', 'POST']) {
    assert.equal((await site.request(method, '/api/admin/people')).status, 401, method);
  }
  const big = await site.request('POST', '/api/admin/people',
    { body: '{', headers: { 'content-type': 'application/json' } });
  assert.equal(big.status, 401, 'the body is not looked at');
  assert.equal(ran, 0);
  assert.equal((await site.request('GET', '/api/admin/people', await site.signInAsAdmin())).status, 200);
});

test('a route in the owner\'s area cannot be opened to everybody by mistake', async (t) => {
  await start(t, ({ router }) => {
    assert.throws(() => router.get('/api/admin/people', () => 1), /needs router\.admin\('GET', '\/api\/admin\/people'/);
    assert.throws(() => router.post('/api/admin', () => 1), /router\.admin/);
    router.get('/api/administrators', () => 1);
  });
  await start(t, ({ router }) => {
    assert.throws(() => router.admin('GET', '/api/admin/people', () => 1), /createService\(\{ admin: true/);
  }, { admin: false });
});

test('a public handler can see whether the owner is signed in', async (t) => {
  const site = await start(t, ({ router }) => router.get('/api/who', ({ admin }) => ({ owner: admin !== null })));
  assert.equal((await site.request('GET', '/api/who')).json.owner, false);
  assert.equal((await site.request('GET', '/api/who', await site.signInAsAdmin())).json.owner, true);
});

/* ---------------------------------------------------------------------------------------------- limits */

test('a limit counts per address, says when to come back, and ends', async (t) => {
  const site = await start(t, ({ router, limiter }) => {
    const limit = limiter('forms', { max: 2, windowMs: 10 * MINUTE });
    router.post('/api/form', ({ ip }) => { limit(ip); });
  });
  const send = (/** @type {string} */ ip) => site.request('POST', '/api/form', { ip });
  assert.deepEqual([(await send('203.0.113.7')).status, (await send('203.0.113.7')).status], [204, 204]);
  const refused = await send('203.0.113.7');
  assert.equal(refused.status, 429);
  assert.equal(refused.json.error.message, 'Too many requests. Please try again in 10 minutes.');
  assert.ok(Math.abs(Number(refused.headers['retry-after']) - 600) <= 2);
  assert.equal((await send('203.0.113.8')).status, 204, 'somebody else');
  site.clock.advance(10 * MINUTE + 1);
  assert.equal((await send('203.0.113.7')).status, 204);
});

test('refused attempts do not make the wait longer', () => {
  let now = 0;
  const counter = new Counter(() => now);
  const rule = { max: 2, windowMs: 100 };
  counter.hit('a', rule);
  counter.hit('a', rule);
  for (now = 1; now < 100; now++) assert.equal(counter.hit('a', rule), 100 - now);
  now = 100;
  assert.equal(counter.hit('a', rule), 0);
});

test('all addresses of one IPv6 customer share a limit, other customers have their own', async (t) => {
  const site = await start(t, ({ router, limiter }) => {
    const limit = limiter('forms', { max: 1, windowMs: MINUTE });
    router.post('/api/form', ({ ip }) => { limit(ip); });
  });
  const send = async (/** @type {string} */ ip) => (await site.request('POST', '/api/form', { ip })).status;
  assert.equal(await send('2001:db8:1:2::1'), 204);
  assert.equal(await send('2001:0db8:0001:0002:ffff::9'), 429);
  assert.equal(await send('2001:db8:1:3::1'), 204);
});

test('a large IPv6 customer gets three allowances, not one for each of 65,536 networks', async (t) => {
  const site = await start(t, ({ router, limiter }) => {
    const limit = limiter('forms', { max: 2, windowMs: MINUTE });
    router.post('/api/form', ({ ip }) => { limit(ip); });
  });
  const send = async (/** @type {string} */ ip) => (await site.request('POST', '/api/form', { ip })).status;
  let accepted = 0;
  for (let i = 1; i <= 20; i++) if (await send(`2001:db8:1:${i}::1`) === 204) accepted++;
  assert.equal(accepted, 6);
  assert.equal(await send('2001:db8:2:1::1'), 204, 'a neighbour');
});

test('IPv6 networks are found in every spelling', () => {
  /** @type {[string, number, string][]} */
  const cases = [
    ['2001:db8::1', 64, '2001:db8:0:0::/64'], ['2001:0DB8:0:0:1::', 64, '2001:db8:0:0::/64'],
    ['::1', 64, '0:0:0:0::/64'],
    ['2001:db8:5:6:7:8:9:a', 48, '2001:db8:5::/48'], ['203.0.113.7', 64, '203.0.113.7'],
    ['ada@example.com', 64, 'ada@example.com'],
  ];
  for (const [ip, bits, expected] of cases) assert.equal(networkOf(ip, bits), expected, ip);
});

test('the memory of a limit is bounded, and busy addresses are not the ones that are forgotten', () => {
  const counter = new Counter(() => 0, 100);
  const rule = { max: 1, windowMs: MINUTE };
  counter.hit('attacker', rule);
  for (let i = 0; i < 5000; i++) {
    counter.hit(`address ${i}`, rule);
    assert.ok(counter.hit('attacker', rule) > 0);
  }
  assert.equal(counter.size, 100);
});

test('two routes with the same limiter share one count; other numbers under the same name are a mistake', async (t) => {
  const site = await start(t, ({ router, limiter }) => {
    const rule = { max: 1, windowMs: MINUTE };
    const [form, chat] = [limiter('contacts', rule), limiter('contacts', { ...rule })];
    router.post('/api/form', ({ ip }) => { form(ip); });
    router.post('/api/chat', ({ ip }) => { chat(ip); });
    assert.throws(() => limiter('contacts', { max: 2, windowMs: MINUTE }), /other numbers/);
    assert.throws(() => limiter('x', /** @type {any} */ ({ limit: 5, window: 1000 })), /needs a whole number max/);
  });
  assert.equal((await site.request('POST', '/api/form')).status, 204);
  assert.equal((await site.request('POST', '/api/chat')).status, 429);
});

/* ------------------------------------------------------------------------------- address of the visitor */

/** @type {(peer: string, headers: Record<string, string>, trust: false | number | string) => string} */
const ipOf = (peer, headers, trust) => clientIp(/** @type {any} */ ({ socket: { remoteAddress: peer }, headers }),
  trust);

test('forwarding headers are ignored without TRUST_PROXY', () => {
  assert.equal(ipOf('::ffff:198.51.100.4', { 'x-forwarded-for': '1.2.3.4' }, false), '198.51.100.4');
});

test('behind proxies the address the visitor invented is never used', () => {
  const forged = (/** @type {string} */ rest) => ({ 'x-forwarded-for': `1.1.1.1, ${rest}` });
  assert.equal(ipOf('127.0.0.1', forged('203.0.113.7'), 1), '203.0.113.7');
  assert.equal(ipOf('127.0.0.1', forged('203.0.113.7, 10.0.0.2'), 1), '203.0.113.7', 'an internal proxy of ours');
  assert.equal(ipOf('127.0.0.1', forged('203.0.113.7, 198.51.100.1'), 2), '203.0.113.7');
  assert.equal(ipOf('127.0.0.1', { 'fly-client-ip': '203.0.113.7', ...forged('9.9.9.9') }, 'fly-client-ip'),
    '203.0.113.7');
});

test('odd forwarding headers still give an address', () => {
  assert.equal(ipOf('127.0.0.1', {}, 1), '127.0.0.1');
  assert.equal(ipOf('127.0.0.1', { 'x-forwarded-for': 'unknown, <script>' }, 1), '127.0.0.1');
  assert.equal(ipOf('127.0.0.1', { 'x-forwarded-for': '203.0.113.7:4711' }, 1), '203.0.113.7');
  assert.equal(ipOf('127.0.0.1', { 'x-forwarded-for': '[2001:db8::1]:443' }, 1), '2001:db8::1');
  assert.equal(ipOf('127.0.0.1', { 'x-forwarded-for': '192.168.1.5' }, 1), '192.168.1.5', 'a home network');
});

test('a proxy without TRUST_PROXY is noticed once in the log', async (t) => {
  const site = await start(t, notes, { env: { TRUST_PROXY: '0' } });
  for (let i = 0; i < 3; i++) await site.request('GET', '/api/notes', { ip: '203.0.113.7' });
  assert.equal(site.logs.filter((line) => /set TRUST_PROXY=1/.test(line)).length, 1);
});

test('odd cookies are read without harm', () => {
  const cookies = parseCookies('a=1; a=2; =x; b; c=%E0%A4%A; __proto__=y; d="q"; e=x=y');
  assert.deepEqual({ ...cookies }, { a: '1', c: '%E0%A4%A', ['__proto__']: 'y', d: '"q"', e: 'x=y' });
  assert.equal(parseCookies(undefined).anything, undefined);
});

test('cookies of the sign-in are protected, and Secure over https', async (t) => {
  const site = await start(t);
  const plain = await signIn(site);
  const secure = await signIn(site, undefined, { headers: { 'x-forwarded-proto': 'https' } });
  for (const line of [...(plain.headers['set-cookie'] ?? []), ...(secure.headers['set-cookie'] ?? [])]) {
    assert.match(line, /; Path=\/; Max-Age=\d+; HttpOnly; SameSite=Lax(; Secure)?$/);
  }
  assert.ok(secure.headers['set-cookie']?.every((line) => line.endsWith('; Secure')));
  assert.ok(plain.headers['set-cookie']?.every((line) => !line.includes('Secure')),
    'or nobody could sign in over http');
});
