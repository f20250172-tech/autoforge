// @ts-check
/** outside(): asking other services, and what answers in their place in a test. Nothing here uses the network. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createOutside } from '../../lib/outside.js';
import { start } from './helper.js';

const API = 'https://api.example.com/v1/messages';

/** @param {(url: URL, options: any) => Promise<Response>} answer @param {number} [timeoutMs] */
const withFetch = (answer, timeoutMs) => createOutside({ fetchImpl: /** @type {any} */ (answer), timeoutMs });

test('a request is sent as JSON or as it is, and the answer is read', async () => {
  /** @type {any[]} */
  const sent = [];
  const outside = withFetch(async (url, { method, headers, body, redirect }) => {
    sent.push([method, url.href, headers.get('content-type'), headers.get('authorization'), body, redirect]);
    return Response.json({ id: 5 }, { status: 201 });
  });
  assert.deepEqual(await outside(API, { headers: { Authorization: 'Bearer k' }, body: { to: 'Ann' } }),
    { status: 201, json: { id: 5 }, text: '{"id":5}' });
  await outside(API);
  const form = new URLSearchParams({ a: '1' });
  await outside(API, { method: 'put', body: form });
  assert.deepEqual(sent, [
    ['POST', API, 'application/json', 'Bearer k', '{"to":"Ann"}', 'manual'],
    ['GET', API, null, null, undefined, 'manual'],
    ['PUT', API, null, null, form, 'manual'],
  ]);
});

test('an error of the other service is an answer, and one that is no JSON has null', async () => {
  const outside = withFetch(async () => new Response('<h1>no</h1>', { status: 503 }));
  assert.deepEqual(await outside(API), { status: 503, json: null, text: '<h1>no</h1>' });
});

test('only full https addresses are asked, and a wrong call says what to write', async () => {
  let asked = 0;
  const outside = withFetch(async () => { asked++; return new Response(''); });
  for (const url of ['http://api.example.com/', '/api/x', 'file:///etc/passwd', 'https://me:pw@api.example.com/', undefined]) {
    await assert.rejects(outside(/** @type {any} */ (url)), /needs a full address that begins with https:\/\//, String(url));
  }
  await assert.rejects(outside(API, /** @type {any} */ ({ json: {} })), /does not know the option "json"/);
  await assert.rejects(outside(API, { method: 'GET', body: {} }), /a GET has no body/);
  assert.equal(asked, 0);
});

test('a service that is silent, broken or endless ends in an error for the visitor and not in waiting', async () => {
  const waiting = withFetch((_, { signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason));
  }), 20);
  const broken = withFetch(async () => { throw new TypeError('fetch failed', { cause: new Error('getaddrinfo ENOTFOUND') }); });
  let pieces = 0;
  const endless = withFetch(async () => new Response(new ReadableStream({
    pull(controller) { pieces++; controller.enqueue(new Uint8Array(100_000)); },
  })));
  const alive = setTimeout(() => {}, 5000); // the timer of a signal keeps no process running
  try {
    for (const [outside, cause] of /** @type {const} */ ([
      [waiting, /^api\.example\.com: .*timeout/], [broken, /ENOTFOUND/], [endless, /larger than 1 MB/],
    ])) {
      await assert.rejects(outside(`${API}?key=secret`), (/** @type {any} */ err) => {
        assert.deepEqual([err.status, err.code], [502, 'outside']);
        assert.match(err.cause.message, cause);
        assert.doesNotMatch(err.cause.message + err.message, /secret/);
        return true;
      });
    }
  } finally {
    clearTimeout(alive);
  }
  assert.ok(pieces < 20, `${pieces} pieces were read`);
  const large = withFetch(async () => new Response('x'.repeat(1_000_000)));
  assert.equal((await large(API)).text.length, 1_000_000);
});

/** @param {import('node:test').TestContext} t @param {Parameters<typeof start>[2]} [options] */
const shop = (t, options) => start(t, ({ router, outside }) => {
  router.post('/api/orders', async ({ body }) => {
    const { status, json } = await outside(API, { headers: { authorization: 'k' }, body: { to: body.name } });
    return { status, id: json?.id ?? null };
  });
  router.post('/api/careless', async () => {
    try { await outside(`${API}?token=abc`); } catch { /* as if nothing had happened */ }
    return { done: true };
  });
}, { quiet: false, ...options });

test('in a test a stand-in answers, and what was asked can be looked at', async (t) => {
  const site = await shop(t);
  site.outside('https://', () => ({ status: 500 }));
  site.outside('https://api.example.com/', ({ method, headers, body }) => (
    { status: 201, json: { id: `${method} ${headers.authorization} ${body.to}` } }));
  const { json } = await site.request('POST', '/api/orders', { body: { name: 'Ann' } });
  assert.deepEqual(json, { status: 201, id: 'POST k Ann' });
  assert.deepEqual(site.outsideCalls, [{ method: 'POST', url: API, body: { to: 'Ann' } }]);
  site.outside('https://api.example.com/', () => ({ text: '{"id":3}' }));
  assert.deepEqual((await site.request('POST', '/api/orders')).json, { status: 200, id: 3 });
  site.outside('https://api.example.com/', null);
  const refused = await site.request('POST', '/api/orders');
  assert.deepEqual([refused.status, refused.json.error.code], [502, 'outside']);
});

test('a call without a stand-in fails the request, also when the handler hides the error', async (t) => {
  const site = await shop(t);
  t.mock.method(process.stderr, 'write', () => true);
  for (const address of ['/api/orders', '/api/careless']) {
    await assert.rejects(site.request('POST', address), (/** @type {Error} */ err) => {
      assert.match(err.message, /outside\(\) was called for (?:GET|POST) https:\/\/api\.example\.com\/v1\/messages, but/);
      assert.ok(err.message.includes("site.outside('https://api.example.com/', (request) => ({ status: 200,"), err.message);
      return true;
    });
  }
  assert.equal((await site.request('GET', '/healthz')).status, 200, 'the next request is not to blame');
});

test('a wrong stand-in is a clear mistake', async (t) => {
  const site = await shop(t);
  t.mock.method(process.stderr, 'write', () => true);
  assert.throws(() => site.outside('api.example.com', () => ({})), /an address that begins with https:\/\//);
  assert.throws(() => site.outside(API, /** @type {any} */ ({ status: 200 })), /and a function/);
  for (const answer of [undefined, { id: 5 }, { status: 'ok' }]) {
    site.outside(API, /** @type {any} */ (() => answer));
    await assert.rejects(site.request('POST', '/api/orders'), /must return \{ status: 200, json/);
  }
});
