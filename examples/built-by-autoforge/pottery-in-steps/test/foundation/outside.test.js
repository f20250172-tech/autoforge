// @ts-check
/** outside(): asking other services, and what answers in their place in a test. Nothing here uses the network. */
import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import zlib from 'node:zlib';
import { createInternetFetch, isInternetAddress } from '../../lib/internet.js';
import { createOutside } from '../../lib/outside.js';
import { start } from './helper.js';

const API = 'https://api.example.com/v1/messages';

/** @param {(url: URL, options: any) => Promise<Response>} answer @param {number} [timeoutMs] */
const withFetch = (answer, timeoutMs) => createOutside({ fetchImpl: /** @type {any} */ (answer), timeoutMs });

test('a request is sent as JSON or as it is, and the answer is read', async () => {
  /** @type {any[]} */
  const sent = [];
  const outside = withFetch(async (url, { method, headers, body }) => {
    sent.push([method, url.href, headers.get('content-type'), headers.get('authorization'), body]);
    return Response.json({ id: 5 }, { status: 201 });
  });
  assert.deepEqual(await outside(API, { headers: { Authorization: 'Bearer k' }, body: { to: 'Ann' } }),
    { status: 201, json: { id: 5 }, text: '{"id":5}' });
  await outside(API);
  const form = new URLSearchParams({ a: '1' });
  await outside(API, { method: 'put', body: form });
  assert.deepEqual(sent, [
    ['POST', API, 'application/json', 'Bearer k', '{"to":"Ann"}'],
    ['GET', API, null, null, undefined],
    ['PUT', API, null, null, form],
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

/* ------------------------------------------------------------------------------- where a request may go */

test('an address of this computer or of a private network is known in every form', () => {
  for (const ip of ['127.0.0.1', '127.9.9.9', '0.0.0.0', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1',
    '169.254.169.254', '100.64.0.1', '224.0.0.1', '255.255.255.255', '::', '::1', 'fe80::1', 'fe80::1%eth0', 'fd12::1',
    'fc00::1', 'ff02::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:93.184.215.14', '::127.0.0.1', '64:ff9b::10.0.0.1',
    '2002:7f00:1::', '2002:c0a8:101::1', 'localhost', '']) assert.equal(isInternetAddress(ip), false, ip);
  for (const ip of ['93.184.215.14', '8.8.8.8', '172.15.0.1', '172.32.0.1', '100.63.0.1', '192.169.0.1', '2606:4700::1111',
    '2a00:1450:4001:829::200e', '64:ff9b::8.8.8.8', '2002:808:808::1']) assert.equal(isInternetAddress(ip), true, ip);
});

test('a request to this computer or a private network is refused before a connection is made', async () => {
  let connections = 0;
  const request = /** @type {any} */ (() => { connections++; throw new Error('connected'); });
  /** @type {Record<string, string[]>} */
  const names = { localhost: ['127.0.0.1'], 'inside.example.com': ['10.0.0.5'], 'mixed.example.com': ['8.8.8.8', '::1'], 'none.example.com': [] };
  const resolve = async (/** @type {string} */ name) => names[name].map((address) => ({ address, family: 4 }));
  const outside = createOutside({ fetchImpl: createInternetFetch({ resolve, request }) });
  for (const host of ['localhost', 'inside.example.com', 'mixed.example.com', 'none.example.com', '127.0.0.1', '2130706433',
    '0x7f.1', '017700000001', '127.1', '[::1]', '[::ffff:127.0.0.1]', '[fd00::1]', '169.254.169.254', '0']) {
    await assert.rejects(outside(`https://${host}/x?key=secret`), (/** @type {any} */ err) => {
      assert.deepEqual([err.status, err.code], [502, 'outside'], host);
      assert.match(err.cause.message, /this address leads to this computer or a private network, and outside\(\) asks only/);
      assert.doesNotMatch(err.message, /private/, 'a visitor does not learn what is inside');
      return true;
    }, host);
  }
  assert.equal(connections, 0);
});

test('the request goes to the address that was checked, with the name of the service', async (t) => {
  /** @type {any[]} */
  const got = [];
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    got.push([req.method, req.url, req.headers.host, req.headers['content-type'], body]);
    if (req.url === '/none') res.writeHead(204).end();
    else if (req.url === '/moved') res.writeHead(302, { location: 'https://127.0.0.1/' }).end('moved');
    else if (req.url === '/cut') res.writeHead(200, { 'content-length': 100 }).write('x', () => res.destroy());
    else if (req.url === '/slow') res.writeHead(200).write('x');
    else res.writeHead(200, { 'content-encoding': 'gzip' }).end(zlib.gzipSync(req.url === '/bomb' ? Buffer.alloc(5e6) : '{"id":1}'));
  });
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', () => resolve(undefined)); });
  t.after(() => { server.closeAllConnections(); server.close(); });
  const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
  let asked = 0;
  /** @type {any[]} */
  const targets = [];
  const resolve = async () => [{ address: ++asked % 2 === 1 ? '93.184.215.14' : '127.0.0.1', family: 4 }];
  // In place of TLS to that address: a plain connection to the server above.
  const request = /** @type {any} */ ((/** @type {any} */ options, /** @type {any} */ onAnswer) => {
    targets.push([options.host, options.servername, options.port]);
    return http.request({ ...options, host: '127.0.0.1', port }, onAnswer);
  });
  const fetchImpl = createInternetFetch({ resolve, request });
  const ask = async (/** @type {string} */ path, options = {}) => {
    asked = 0;
    const outside = createOutside({ fetchImpl, timeoutMs: path === '/slow' ? 300 : 10_000 });
    const answer = await outside(`https://api.example.com${path}`, options);
    assert.equal(asked, 1, 'the name is resolved once');
    return answer;
  };
  assert.deepEqual(await ask('/v1?a=1', { body: { to: 'Grüße' } }), { status: 200, json: { id: 1 }, text: '{"id":1}' });
  await ask('/form', { body: new URLSearchParams({ a: '1' }) });
  assert.deepEqual(await ask('/none', { method: 'DELETE' }), { status: 204, json: null, text: '' });
  assert.deepEqual(await ask('/moved'), { status: 302, json: null, text: 'moved' });
  assert.deepEqual(got, [
    ['POST', '/v1?a=1', 'api.example.com', 'application/json', '{"to":"Grüße"}'],
    ['POST', '/form', 'api.example.com', 'application/x-www-form-urlencoded;charset=UTF-8', 'a=1'],
    ['DELETE', '/none', 'api.example.com', undefined, ''], ['GET', '/moved', 'api.example.com', undefined, ''],
  ]);
  assert.deepEqual(targets[0], ['93.184.215.14', 'api.example.com', 443]);
  for (const [path, why] of /** @type {const} */ ([['/cut', /./], ['/slow', /timeout/], ['/bomb', /larger than 1 MB/]])) {
    await assert.rejects(ask(path), (/** @type {any} */ err) => err.status === 502 && why.test(err.cause.message), path);
  }
});

test('a header that cannot be sent is refused without a word of its value, also in a test', async (t) => {
  let asked = 0;
  const outside = withFetch(async (_, { headers }) => { asked++; return Response.json([...headers]); });
  for (const value of ['Bearer SECRETKEY\nabc', 'SECRETKEY\r\nX-Evil: 1', 'SECRETKEY\u0000', 'SECRETKEY…']) {
    await assert.rejects(outside(API, { headers: { Authorization: value } }), (/** @type {any} */ err) => {
      assert.match(err.message, /the value of the header "Authorization" has a line break or another sign/);
      assert.doesNotMatch(String(err.stack), /SECRETKEY/);
      return true;
    });
  }
  await assert.rejects(outside(API, { headers: { 'SECRETKEY\n': 'x' } }), (/** @type {any} */ err) => (
    /the name of header number 1/.test(err.message) && !err.message.includes('SECRETKEY')));
  assert.equal(asked, 0);
  const honest = { Authorization: 'Bearer abc.DEF-1_2~+/==', 'X-Signature': 'sha256=0f, "quoted" é' };
  assert.deepEqual((await outside(API, { headers: honest })).json,
    [['authorization', honest.Authorization], ['x-signature', honest['X-Signature']]]);

  const site = await start(t, ({ router, outside: ask }) => {
    router.post('/api/pay', () => ask(API, { headers: { Authorization: 'SECRETKEY\n' } }));
  });
  site.outside('https://', () => ({ status: 200 }));
  assert.equal((await site.request('POST', '/api/pay')).status, 500);
  assert.match(site.logs.join(''), /the header "Authorization" has a line break/);
  assert.doesNotMatch(site.logs.join(''), /SECRETKEY/);
});
