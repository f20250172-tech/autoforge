// @ts-check
/** Router, body reader, static files, SSE and security helpers over real HTTP. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { test } from 'node:test';
import { parseJsonBytes } from '../src/http/body.js';
import { createRouter } from '../src/http/router.js';
import {
  clientIp, createRateLimiter, hashIp, ipRateKey, isHttps, isSameOrigin, parseCookies, rateLimit, serializeCookie,
} from '../src/http/security.js';
import { createSseHub } from '../src/http/sse.js';
import { resolveStaticPath, staticFiles } from '../src/http/static.js';
import { HttpError, validationError } from '../src/util.js';
import {
  CookieJar, createCollectingLogger, createFakeClock, httpRequest, openSse, removeDir, tempDir, waitUntil,
} from './helpers.js';

/**
 * A bare router behind a real server.
 * @param {import('node:test').TestContext} t
 * @param {(router: import('../src/http/router.js').Router, log: import('../src/log.js').Logger) => void} register
 * @param {{ trustProxy?: boolean }} [options]
 */
async function serve(t, register, { trustProxy = false } = {}) {
  /** @type {import('./helpers.js').LogEntry[]} */
  const logs = [];
  const log = createCollectingLogger(logs);
  const router = createRouter({
    log,
    requestInfo: (req) => ({ ip: clientIp(req, trustProxy), secure: isHttps(req, trustProxy), ipHash: 'hash' }),
  });
  register(router, log);
  const server = http.createServer((req, res) => void router.handle(req, res));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  t.after(() => new Promise((resolve) => {
    server.close(() => resolve(undefined));
    server.closeAllConnections();
  }));
  const { port } = /** @type {net.AddressInfo} */ (server.address());
  const url = `http://127.0.0.1:${port}`;
  return {
    url,
    port,
    logs,
    errors: () => logs.filter((l) => l.level === 'error'),
    /** @type {(method: string, path: string, options?: import('./helpers.js').RequestOptions) => ReturnType<typeof httpRequest>} */
    request: (method, requestPath, options) => httpRequest(url, method, requestPath, options),
  };
}

/** Send raw bytes and return everything the server answers. @param {number} port @param {string} text @returns {Promise<string>} */
function rawExchange(port, text) {
  return new Promise((resolve, reject) => {
    let answer = '';
    const socket = net.connect(port, '127.0.0.1', () => socket.write(text));
    socket.setEncoding('latin1');
    socket.on('data', (chunk) => { answer += chunk; });
    socket.on('close', () => resolve(answer));
    socket.on('error', reject);
  });
}

/* ---------------------------------------------------------------------------------------------- router */

test('router: parameters, suffixes, wildcards, precedence and query', async (t) => {
  const site = await serve(t, (router) => {
    router.get('/api/items/:id', (ctx) => ({ route: 'item', ...ctx.params, q: ctx.query.get('q') }));
    router.get('/api/items/special', () => ({ route: 'special' }));
    router.get('/api/export/:entity.csv', (ctx) => ({ route: 'csv', ...ctx.params }));
    router.get('/api/a/:x/b/:y', (ctx) => ({ ...ctx.params }));
    router.get('/files/*', (ctx) => ({ rest: ctx.params['*'] }));
  });
  /** @param {string} p */
  const get = async (p) => (await site.request('GET', p)).json;
  assert.deepEqual(await get('/api/items/7?q=a%20b'), { route: 'item', id: '7', q: 'a b' });
  assert.deepEqual(await get('/api/items/special'), { route: 'special' }, 'exact paths win whatever the order');
  assert.deepEqual(await get('/api/items/caf%C3%A9%2Fx'), { route: 'item', id: 'café/x', q: null });
  assert.deepEqual(await get('/api/export/orders.csv'), { route: 'csv', entity: 'orders' });
  assert.deepEqual(await get('/api/a/1/b/2'), { x: '1', y: '2' });
  assert.deepEqual(await get('/files/a/%2e%2e/b'), { rest: 'a/%2e%2e/b' });
  assert.equal((await site.request('GET', '/api/export/ordersXcsv')).status, 404, 'the dot is literal');
  assert.equal((await site.request('GET', '/api/items/%zz')).status, 400);
  assert.equal((await site.request('GET', '/api/items/')).status, 404);
  assert.equal((await site.request('GET', '/api/items/1/2')).status, 404);
  assert.deepEqual(site.errors(), []);
});

test('router: registration mistakes are found at start-up', async (t) => {
  await serve(t, (router) => {
    router.get('/x', () => 1);
    router.post('/x', () => 1);
    assert.throws(() => router.get('/x', () => 1), /registered twice/);
    assert.throws(() => router.get('/y'), /must be a function/);
    assert.throws(() => router.get('/y', /** @type {any} */ (undefined)), /must be a function/);
    assert.throws(() => router.get('y', () => 1), /must start with/);
    assert.throws(() => router.get('/*/y', () => 1), /Invalid route pattern/);
    assert.throws(() => router.get('/:a/:a', () => 1), /Duplicate parameter/);
  });
});

test('router: 404 and 405 are JSON for the API and HTML for pages', async (t) => {
  const site = await serve(t, (router) => {
    router.post('/api/thing', () => ({}));
    router.get('/page', (ctx) => ctx.html(200, '<p>page</p>'));
    router.get('/admin/*', () => 'static');
  });
  const missing = await site.request('GET', '/api/nope');
  assert.equal(missing.status, 404);
  assert.deepEqual(missing.json, { error: { code: 'not_found', message: 'There is nothing at this address.' } });
  const wrong = await site.request('GET', '/api/thing');
  assert.equal(wrong.status, 405);
  assert.equal(wrong.headers.allow, 'POST, OPTIONS');
  assert.equal(wrong.json.error.code, 'method_not_allowed');
  const admin = await site.request('GET', '/admin/api/nope');
  assert.deepEqual([admin.status, admin.json?.error.code], [404, 'not_found'], 'the /admin/* files do not swallow the API');
  assert.equal((await site.request('POST', '/admin/api/nope')).status, 404);
  assert.equal((await site.request('GET', '/webhooks/nope')).json.error.code, 'not_found');

  const page = await site.request('GET', '/%3Cscript%3E');
  assert.equal(page.status, 404);
  assert.match(String(page.headers['content-type']), /^text\/html/);
  assert.ok(!page.text.includes('<script'));
  const options = await site.request('OPTIONS', '/page');
  assert.deepEqual([options.status, options.headers.allow], [204, 'GET, HEAD, OPTIONS']);
});

test('router: HEAD answers like GET without a body', async (t) => {
  const site = await serve(t, (router) => router.get('/api/x', () => ({ a: 1 })));
  const res = await site.request('HEAD', '/api/x');
  assert.deepEqual([res.status, res.text, res.headers['content-length']], [200, '', '7']);
});

test('router: the slash at the end is corrected for pages, never towards another host', async (t) => {
  const site = await serve(t, (router) => {
    router.get('/track', () => 'x');
    router.get('/admin/*', () => 'x');
    router.get('/:slug', () => 'x');
    router.get('/api/x', () => 'x');
  });
  const res = await site.request('GET', '/track/?code=1');
  assert.deepEqual([res.status, res.headers.location], [308, '/track?code=1']);
  assert.equal((await site.request('GET', '/api/x/')).status, 404);
  for (const evil of ['//evil.test/', '/\\evil.test/', '//evil.test', '/%5Cevil.test/x/']) {
    const answer = await site.request('GET', evil);
    assert.ok(!/^(\/\/|\/\\|http)/.test(answer.headers.location ?? ''), `${evil} → ${answer.headers.location}`);
  }
});

test('router: handler chain, middleware prefixes and returned values', async (t) => {
  /** @type {string[]} */
  const trace = [];
  const site = await serve(t, (router) => {
    router.use('/admin/api', (ctx) => { trace.push('prefix'); ctx.state.user = 'ann'; });
    router.use('/', () => { trace.push('all'); });
    router.get('/admin/api/a', async () => { trace.push('first'); }, (ctx) => ({ user: ctx.state.user }), () => { trace.push('never'); });
    router.get('/admin/apis', () => null);
    router.get('/silent', () => {});
  });
  assert.deepEqual((await site.request('GET', '/admin/api/a')).json, { user: 'ann' });
  assert.deepEqual(trace.splice(0), ['prefix', 'all', 'first']);
  const other = await site.request('GET', '/admin/apis');
  assert.deepEqual([other.status, other.text, trace.splice(0)], [200, 'null', ['all']]);
  assert.equal((await site.request('GET', '/silent')).status, 500);
  assert.match(site.errors()[0].message, /no handler answered/);
});

test('router: errors never leak internals and are logged', async (t) => {
  const site = await serve(t, (router) => {
    router.get('/api/crash', () => { throw new Error('SELECT secret FROM table'); });
    router.get('/api/reject', async (ctx) => { ctx.res.setHeader('ETag', 'x'); throw 'a string'; });
    router.get('/api/fields', () => { throw validationError({ name: 'Required' }); });
    router.get('/api/wait', () => { throw new HttpError(429, 'Slow down', { headers: { 'Retry-After': '7' } }); });
    router.get('/crash', () => { throw new Error('page secret'); });
    router.get('/api/half', (ctx) => { ctx.res.writeHead(200, { 'content-length': 100 }); ctx.res.write('x'); throw new Error('half'); });
  });
  for (const p of ['/api/crash', '/api/reject']) {
    const res = await site.request('GET', p);
    assert.equal(res.status, 500);
    assert.deepEqual(Object.keys(res.json.error), ['code', 'message']);
    assert.ok(!/SELECT|string|at /.test(res.text), res.text);
    assert.equal(res.headers.etag, undefined);
  }
  const page = await site.request('GET', '/crash');
  assert.deepEqual([page.status, /page secret/.test(page.text)], [500, false]);
  assert.equal(site.errors().length, 3);
  const fields = await site.request('GET', '/api/fields');
  assert.deepEqual([fields.status, fields.json.error.fields], [400, { name: 'Required' }]);
  const wait = await site.request('GET', '/api/wait');
  assert.deepEqual([wait.status, wait.headers['retry-after'], wait.json.error.code], [429, '7', 'rate_limited']);
  await assert.rejects(site.request('GET', '/api/half'), 'a broken answer must not look complete');
  assert.equal(site.errors().length, 4);
});

test('router: a custom error page is used, and a broken one is survived', async (t) => {
  let broken = false;
  const site = await serve(t, (router) => router.setErrorPage((_ctx, error) => {
    if (broken) throw new Error('template');
    return `<h1>custom ${error.status}</h1>`;
  }));
  assert.equal((await site.request('GET', '/x')).text, '<h1>custom 404</h1>');
  broken = true;
  const res = await site.request('GET', '/x');
  assert.deepEqual([res.status, /404 Not Found/.test(res.text)], [404, true]);
});

test('router: odd request targets are answered, not crashed on', async (t) => {
  const site = await serve(t, (router) => router.get('/', () => 'home'));
  for (const target of ['*', 'http://evil.test/', '/?%', '/%', '/\u00ff']) {
    const answer = await rawExchange(site.port, `GET ${target} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`);
    assert.match(answer, /^HTTP\/1\.1 (200|400|404) /, target);
  }
  assert.deepEqual(site.errors(), []);
});

test('every response carries the security headers; HSTS only over https', async (t) => {
  const site = await serve(t, (router) => router.get('/api/x', () => 1), { trustProxy: true });
  for (const p of ['/api/x', '/missing', '/api/missing']) {
    const { headers } = await site.request('GET', p);
    const csp = String(headers['content-security-policy']);
    assert.match(csp, /default-src 'self'/);
    assert.ok(!csp.includes('unsafe'), 'no inline code');
    assert.equal(headers['x-content-type-options'], 'nosniff');
    assert.equal(headers['x-frame-options'], 'DENY');
    assert.ok(headers['referrer-policy'] && headers['permissions-policy']);
    assert.equal(headers['strict-transport-security'], undefined);
  }
  const secure = await site.request('GET', '/api/x', { headers: { 'x-forwarded-proto': 'https' } });
  assert.match(String(secure.headers['strict-transport-security']), /max-age=\d+/);
  assert.equal(secure.headers['cache-control'], 'no-store');
});

/* ------------------------------------------------------------------------------------------------ body */

/** @param {import('node:test').TestContext} t */
const bodySite = (t) => serve(t, (router) => {
  router.post('/api/json', async (ctx) => ({ got: await ctx.readJson(), again: await ctx.readJson() }));
  router.post('/api/optional', async (ctx) => ({ got: await ctx.readJson({ allowEmpty: true }) }));
  router.post('/api/raw', async (ctx) => ({ hex: (await ctx.readRaw({ limit: 3 * 1024 * 1024 })).subarray(0, 8).toString('hex'), length: (await ctx.readRaw()).length }));
  router.post('/api/ignore', () => ({ ok: true }));
});

test('body: JSON objects are read, everything else is refused', async (t) => {
  const site = await bodySite(t);
  const ok = await site.request('POST', '/api/json', { body: { a: 'é' } });
  assert.deepEqual(ok.json, { got: { a: 'é' }, again: { a: 'é' } });
  const json = { 'content-type': 'application/json; charset=UTF-8' };
  /** @type {[string | Buffer, Record<string, string>, number, string][]} */
  const cases = [
    ['{"a":', json, 400, 'invalid_json'], ['', json, 400, 'invalid_json'], ['[1]', json, 400, 'invalid_json'],
    ['null', json, 400, 'invalid_json'], ['"x"', json, 400, 'invalid_json'],
    [Buffer.from([0x7b, 0x22, 0xff, 0x22, 0x3a, 0x31, 0x7d]), json, 400, 'invalid_json'],
    ['a=1', { 'content-type': 'application/x-www-form-urlencoded' }, 415, 'unsupported_media_type'],
    ['{}', { 'content-type': 'text/plain' }, 415, 'unsupported_media_type'],
    ['{}', {}, 415, 'unsupported_media_type'],
    ['{}', { 'content-type': 'application/json; charset=utf-16' }, 415, 'unsupported_media_type'],
    ['{}', { ...json, 'content-encoding': 'gzip' }, 415, 'unsupported_media_type'],
  ];
  for (const [body, headers, status, code] of cases) {
    const res = await site.request('POST', '/api/json', { body, headers });
    assert.deepEqual([res.status, res.json.error.code], [status, code], `${body} ${JSON.stringify(headers)}`);
  }
  assert.deepEqual((await site.request('POST', '/api/optional')).json, { got: {} });
  assert.equal((await site.request('POST', '/api/optional', { body: '{', headers: json })).status, 400);
  assert.deepEqual(site.errors(), []);
});

test('body: prototype keys and extreme nesting are harmless', () => {
  for (const text of ['{"__proto__":{"admin":true},"a":1}', '{"\\u005f_proto__":{"admin":true},"a":1}']) {
    const parsed = parseJsonBytes(Buffer.from(text));
    assert.equal(Object.assign({}, parsed).admin, undefined);
    assert.equal(parsed.a, 1);
  }
  const deep = `{"__proto__":1,"a":${'['.repeat(30_000)}${']'.repeat(30_000)}}`;
  try {
    parseJsonBytes(Buffer.from(deep));
  } catch (err) {
    assert.ok(err instanceof HttpError && err.status === 400);
  }
});

test('body: 64 KB limit with and without a declared length; the answer arrives even for large uploads', async (t) => {
  const site = await bodySite(t);
  const json = { 'content-type': 'application/json' };
  const exact = `{"a":"${'x'.repeat(64 * 1024 - 8)}"}`;
  assert.equal(exact.length, 64 * 1024);
  assert.equal((await site.request('POST', '/api/json', { body: exact, headers: json })).status, 200);
  for (const size of [64 * 1024 + 1, 500_000, 6_000_000]) {
    const res = await site.request('POST', '/api/json', { body: 'x'.repeat(size), headers: json });
    assert.deepEqual([res.status, res.json.error.code], [413, 'payload_too_large'], `${size}`);
  }
  const chunk = `${(40_000).toString(16)}\r\n${'x'.repeat(40_000)}\r\n`;
  const answer = await rawExchange(site.port, 'POST /api/json HTTP/1.1\r\nHost: x\r\nConnection: close\r\n'
    + `Content-Type: application/json\r\nTransfer-Encoding: chunked\r\n\r\n${chunk}${chunk}0\r\n\r\n`);
  assert.match(answer, /^HTTP\/1\.1 413 /);
  assert.deepEqual(site.errors(), []);
});

test('body: raw bytes are exact and use the limit of the route', async (t) => {
  const site = await bodySite(t);
  const bytes = Buffer.concat([Buffer.from([0, 255, 13, 10, 0xc3, 0x28, 1, 2]), Buffer.alloc(3 * 1024 * 1024 - 8)]);
  assert.deepEqual((await site.request('POST', '/api/raw', { body: bytes })).json, { hex: '00ff0d0ac3280102', length: bytes.length });
  assert.equal((await site.request('POST', '/api/raw', { body: Buffer.concat([bytes, Buffer.from('x')]) })).status, 413);
});

test('body: a client that disconnects or stalls does no harm', async (t) => {
  const site = await bodySite(t);
  const socket = net.connect(site.port, '127.0.0.1');
  socket.write('POST /api/json HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Length: 50\r\n\r\n{"a":');
  await new Promise((resolve) => setTimeout(resolve, 30));
  socket.destroy();
  // Announces far too much and then sends nothing: the refusal must not wait for the data.
  const answer = await rawExchange(site.port,
    'POST /api/json HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Length: 999999999\r\n\r\n{');
  assert.match(answer, /^HTTP\/1\.1 413 /);
  assert.equal((await site.request('POST', '/api/json', { body: {} })).status, 200);
  assert.deepEqual(site.errors(), []);
});

/* ---------------------------------------------------------------------------------------------- static */

test('static: path resolution refuses everything that is not a plain name below the root', () => {
  const root = path.resolve('some', 'root');
  assert.equal(resolveStaticPath(root, 'css/site.css'), path.join(root, 'css', 'site.css'));
  assert.equal(resolveStaticPath(root, 'my%20app.js'), path.join(root, 'my app.js'));
  assert.equal(resolveStaticPath(root, ''), root);
  for (const bad of [
    '..', '../x', 'a/../../x', '%2e%2e/x', '%2e%2e%2fx', '..%2fx', '..%5cx', '..\\x', 'a%5c..%5c..%5cx', '.env', 'a/.git/config',
    './x', 'a//b', '//x', '%00', 'a%00.css', 'C:/Windows/win.ini', 'C:%5cx', 'file.css::$DATA', 'site.css.', 'site.css%20',
    'con', 'CON.css', 'aux.js', 'a/nul', 'com1.txt', '%', '%ff', '%c0%ae%c0%ae/x', 'a%0ab', '%5c%5cserver%5cshare', 'x*', 'x?y',
  ]) assert.equal(resolveStaticPath(root, bad), null, bad);
  // Decoded once only: the rest is an ordinary (missing) file name.
  assert.equal(resolveStaticPath(root, '%252e%252e/x'), path.join(root, '%2e%2e', 'x'));
});

/** @param {import('node:test').TestContext} t */
async function staticSite(t) {
  const dir = tempDir();
  t.after(() => removeDir(dir));
  const root = path.join(dir, 'public');
  fs.mkdirSync(path.join(root, 'css'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'public-secret'));
  fs.writeFileSync(path.join(dir, 'secret.txt'), 'TOP SECRET');
  fs.writeFileSync(path.join(dir, 'public-secret', 'x.txt'), 'TOP SECRET');
  fs.writeFileSync(path.join(root, 'index.html'), '<h1>hi</h1>');
  fs.writeFileSync(path.join(root, 'css', 'site.css'), 'body{}');
  fs.writeFileSync(path.join(root, 'empty.txt'), '');
  fs.writeFileSync(path.join(root, 'big.bin'), Buffer.alloc(3_000_000, 7));
  const site = await serve(t, (router) => {
    router.get('/assets/*', staticFiles({ root }));
    router.get('/plain/*', staticFiles({ root, index: null }));
  });
  return { ...site, root, dir };
}

test('static: content, types, directory index and HEAD', async (t) => {
  const site = await staticSite(t);
  const css = await site.request('GET', '/assets/css/site.css');
  assert.deepEqual([css.status, css.text, css.headers['content-type'], css.headers['cache-control']],
    [200, 'body{}', 'text/css; charset=utf-8', 'no-cache']);
  assert.equal((await site.request('GET', '/assets/css/site.css?v=1.0.0')).headers['cache-control'], 'public, max-age=31536000, immutable');
  assert.equal((await site.request('GET', '/assets/')).text, '<h1>hi</h1>');
  assert.equal((await site.request('GET', '/plain/')).status, 404);
  assert.equal((await site.request('GET', '/assets/css/')).status, 404, 'no listing');
  assert.equal((await site.request('GET', '/assets/css')).status, 404);
  assert.equal((await site.request('GET', '/assets/css/site.css/')).status, 404);
  assert.deepEqual((await site.request('GET', '/assets/empty.txt')).text, '');
  const big = await site.request('GET', '/assets/big.bin');
  assert.deepEqual([big.bytes.length, big.headers['content-type']], [3_000_000, 'application/octet-stream']);
  const head = await site.request('HEAD', '/assets/big.bin');
  assert.deepEqual([head.status, head.bytes.length, head.headers['content-length']], [200, 0, '3000000']);
  assert.equal((await site.request('POST', '/assets/css/site.css')).status, 405);
  assert.deepEqual(site.errors(), []);
});

test('static: ETag and 304, changed files are sent again', async (t) => {
  const site = await staticSite(t);
  const etag = String((await site.request('GET', '/assets/css/site.css')).headers.etag);
  for (const value of [etag, etag.replace('W/', ''), `"x", ${etag}`, '*']) {
    const res = await site.request('GET', '/assets/css/site.css', { headers: { 'if-none-match': value } });
    assert.deepEqual([res.status, res.text, res.headers.etag], [304, '', etag], value);
  }
  fs.writeFileSync(path.join(site.root, 'css', 'site.css'), 'body{color:red}');
  assert.equal((await site.request('GET', '/assets/css/site.css', { headers: { 'if-none-match': etag } })).status, 200);
});

test('static: no request reaches a file outside the directory', async (t) => {
  const site = await staticSite(t);
  try {
    fs.symlinkSync(path.join(site.dir, 'secret.txt'), path.join(site.root, 'link.txt'));
    fs.symlinkSync(path.join(site.dir, 'public-secret'), path.join(site.root, 'linkdir'), 'junction');
  } catch (err) {
    t.diagnostic(`symbolic links are not available here: ${err}`);
  }
  for (const attack of [
    '../secret.txt', '%2e%2e/secret.txt', '..%2fsecret.txt', '%2e%2e%2fsecret.txt', '..%5csecret.txt', '..\\secret.txt',
    'css/../../secret.txt', '%252e%252e/secret.txt', '../public-secret/x.txt', 'link.txt', 'linkdir/x.txt', '/etc/passwd',
    `${encodeURIComponent(path.join(site.dir, 'secret.txt'))}`, 'secret.txt%00.css', '....//secret.txt',
  ]) {
    const res = await site.request('GET', `/assets/${attack}`);
    assert.equal(res.status, 404, attack);
    assert.ok(!res.text.includes('TOP SECRET'), attack);
  }
  assert.deepEqual(site.errors(), []);
});

test('static: an aborted download is cleaned up quietly', async (t) => {
  const site = await staticSite(t);
  await new Promise((resolve) => {
    const req = http.get(`${site.url}/assets/big.bin`, { agent: false }, (res) => res.once('data', () => {
      req.destroy();
      resolve(undefined);
    }));
    req.on('error', () => {});
  });
  assert.equal((await site.request('GET', '/assets/big.bin')).bytes.length, 3_000_000);
  assert.deepEqual(site.errors(), []);
});

/* ------------------------------------------------------------------------------------------------- SSE */

/** @param {import('node:test').TestContext} t @param {Partial<Parameters<typeof createSseHub>[0]>} [options] */
async function sseSite(t, options = {}) {
  /** @type {import('../src/http/sse.js').SseHub[]} */
  const hubs = [];
  /** @type {string[]} */
  const closed = [];
  const site = await serve(t, (router, log) => {
    const hub = createSseHub({ log, ...options });
    hubs.push(hub);
    router.get('/api/stream/:name', (ctx) => {
      hub.subscribe(ctx.req, ctx.res, [ctx.params.name, 'all'], { onClose: () => closed.push(ctx.params.name) });
    });
  });
  t.after(() => hubs[0].closeAll());
  return { ...site, hub: hubs[0], closed };
}

test('SSE: events reach the right channel, with counts', async (t) => {
  const site = await sseSite(t);
  const a = await openSse(site.url, '/api/stream/a');
  const b = await openSse(site.url, '/api/stream/b');
  assert.equal(a.status, 200);
  assert.match(String(a.headers['content-type']), /^text\/event-stream/);
  assert.match(String(a.headers['cache-control']), /no-cache/);
  assert.ok(a.headers['content-security-policy']);
  assert.deepEqual([site.hub.count(), site.hub.count('a'), site.hub.channel('all').count, site.hub.count('zzz')], [2, 1, 2, 0]);
  // Every stream begins with a real event. A browser behind a tunnel that holds events back never sees it and
  // then asks for messages instead of waiting for them.
  for (let tries = 0; tries < 200 && !(a.greeted && b.greeted); tries++) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual([a.greeted, b.greeted], [true, true]);
  assert.equal(site.hub.channel('a').send('message', { text: 'line 1\nline 2\r\n\r\nevent: fake', emoji: '🙂' }), 1);
  assert.equal(site.hub.channel('all').send('ping', undefined), 2);
  assert.equal(site.hub.channel('nobody').send('x', 1), 0);
  assert.deepEqual((await a.waitFor('message')).data, { text: 'line 1\nline 2\r\n\r\nevent: fake', emoji: '🙂' });
  await b.waitFor('ping');
  assert.deepEqual(b.events.map((e) => e.event), ['ping']);
  assert.throws(() => site.hub.channel('a').send('bad\nname', 1), TypeError);
  a.close();
  b.close();
});

test('SSE: connections are removed when the browser leaves, exactly once', async (t) => {
  const site = await sseSite(t);
  const a = await openSse(site.url, '/api/stream/a');
  a.close();
  await waitUntil(() => site.hub.count() === 0);
  assert.deepEqual([site.hub.count('a'), site.hub.count('all'), site.closed], [0, 0, ['a']]);
  assert.equal(site.hub.channel('a').send('x', 1), 0);
});

test('SSE: heartbeat comments keep the connection alive', async (t) => {
  const site = await sseSite(t, { heartbeatMs: 10 });
  const a = await openSse(site.url, '/api/stream/a');
  await waitUntil(() => a.comments.filter((c) => c === 'ping').length >= 2);
  assert.deepEqual(a.events, []);
});

test('SSE: limits, HEAD, and shutdown', async (t) => {
  const site = await sseSite(t, { maxConnections: 3, maxPerChannel: 2 });
  const open = [await openSse(site.url, '/api/stream/a'), await openSse(site.url, '/api/stream/b')];
  const refused = await site.request('GET', '/api/stream/c');
  assert.deepEqual([refused.status, refused.json.error.code, refused.headers['retry-after']], [503, 'unavailable', '30']);
  open[0].close();
  await waitUntil(() => site.hub.count() === 1);
  const head = await site.request('HEAD', '/api/stream/c');
  assert.equal(head.status, 200);
  await waitUntil(() => site.hub.count() === 1);
  site.hub.closeAll();
  await open[1].waitForClose();
  assert.equal(site.hub.count(), 0);
  assert.equal((await site.request('GET', '/api/stream/a')).status, 503);
  site.hub.closeAll();
});

test('SSE: a browser that stops reading is dropped instead of filling the memory', async (t) => {
  const site = await sseSite(t);
  const socket = net.connect(site.port, '127.0.0.1');
  t.after(() => socket.destroy());
  socket.on('error', () => {});
  socket.pause();
  socket.write('GET /api/stream/a HTTP/1.1\r\nHost: x\r\n\r\n');
  await waitUntil(() => site.hub.count('a') === 1);
  const data = 'x'.repeat(256 * 1024);
  let sent = 0;
  while (site.hub.channel('a').send('big', data) === 1) {
    assert.ok(++sent < 200, 'never dropped');
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.equal(site.hub.count(), 0);
  assert.deepEqual(site.closed, ['a']);
});

test('SSE: a browser that left before the subscription does not stay registered', async (t) => {
  /** @type {import('../src/http/sse.js').SseHub | undefined} */
  let hub;
  let subscribed = false;
  const site = await serve(t, (router, log) => {
    const created = createSseHub({ log });
    hub = created;
    router.get('/api/slow', async (ctx) => {
      await new Promise((resolve) => ctx.req.socket.once('close', resolve));
      created.subscribe(ctx.req, ctx.res, ['a']);
      subscribed = true;
    });
  });
  const socket = net.connect(site.port, '127.0.0.1');
  socket.write('GET /api/slow HTTP/1.1\r\nHost: x\r\n\r\n');
  await new Promise((resolve) => setTimeout(resolve, 30));
  socket.destroy();
  await waitUntil(() => subscribed);
  assert.equal(hub?.count(), 0);
});

/* -------------------------------------------------------------------------------------------- security */

test('cookies: parse and serialise', () => {
  const jar = parseCookies('a=1; b="two"; a=3; c=%C3%A9; bad=%zz; =x; __proto__=p; noequals');
  assert.deepEqual(Object.keys(jar), ['a', 'b', 'c', 'bad', '__proto__']);
  assert.deepEqual([jar.a, jar.b, jar.c, jar.bad], ['1', 'two', 'é', '%zz']);
  assert.equal(jar.toString, undefined, 'no inherited names');
  assert.deepEqual({ ...parseCookies(undefined) }, {});
  assert.equal(serializeCookie('vid', 'a b;c', { maxAgeSec: 60.9, secure: true }),
    'vid=a%20b%3Bc; Path=/; Max-Age=60; HttpOnly; Secure; SameSite=Lax');
  assert.equal(serializeCookie('x', 'y', { httpOnly: false, sameSite: 'Strict', path: '/admin' }), 'x=y; Path=/admin; SameSite=Strict');
  assert.throws(() => serializeCookie('a b', 'x'), TypeError);
  assert.throws(() => serializeCookie('a', 'x', { path: '/; Domain=evil' }), TypeError);
});

test('cookies: several cookies on one response, the newest value of a name wins', async (t) => {
  const site = await serve(t, (router) => router.get('/api/c', (ctx) => {
    ctx.setCookie('a', '1');
    ctx.setCookie('b', '2');
    ctx.setCookie('a', '3', { path: '/admin' });
    return { sent: { ...ctx.cookies } };
  }));
  const jar = new CookieJar();
  const res = await site.request('GET', '/api/c', { cookieJar: jar });
  assert.equal(res.headers['set-cookie']?.length, 2);
  assert.deepEqual([jar.get('a'), jar.get('b'), jar.header('/x'), jar.header('/admin/y')], ['3', '2', 'b=2', 'b=2; a=3']);
  assert.deepEqual((await site.request('GET', '/api/c', { cookieJar: jar })).json, { sent: { b: '2' } });
});

/** @param {Record<string, string>} headers @param {string} [remoteAddress] @returns {any} */
const fakeRequest = (headers, remoteAddress = '127.0.0.1') => ({ headers, socket: { remoteAddress } });

test('client address: forwarding headers count only behind a trusted proxy and cannot be forged', () => {
  const forged = { 'x-forwarded-for': '1.1.1.1, 203.0.113.9' };
  assert.equal(clientIp(fakeRequest(forged, '::ffff:198.51.100.7'), false), '198.51.100.7');
  assert.equal(clientIp(fakeRequest(forged), true), '203.0.113.9', 'the entry added by our proxy, not the visitor');
  /** @type {[string, string][]} */
  const chains = [
    // The entry our one proxy added counts as it stands, also when it is an internal address.
    ['203.0.113.9, 10.0.0.2, 192.168.1.1', '192.168.1.1'], ['203.0.113.9:4711', '203.0.113.9'],
    ['[2001:db8::1]:443', '2001:db8::1'], ['garbage', '127.0.0.1'], ['', '127.0.0.1'], ['10.1.1.1', '10.1.1.1'],
    // An entry of ours that is no address: the header is not relied on at all.
    ['203.0.113.9, <script>', '127.0.0.1'], ['::ffff:203.0.113.9', '203.0.113.9'],
  ];
  for (const [header, expected] of chains) assert.equal(clientIp(fakeRequest({ 'x-forwarded-for': header }), true), expected, header);
  assert.equal(clientIp(/** @type {any} */ ({ headers: {}, socket: {} }), true), '');

  // Hosts whose edge appends its own public address (Fly.io, Railway): the visitor is the second from the right.
  const edge = { 'x-forwarded-for': '1.1.1.1, 198.51.100.20, 203.0.113.77' };
  assert.equal(clientIp(fakeRequest(edge), 1), '203.0.113.77', 'with one hop every visitor would share the edge address');
  assert.equal(clientIp(fakeRequest(edge), 2), '198.51.100.20');
  // Internal proxies count like any other: with two of them behind the edge, the visitor is the fourth from the right.
  const inner = { 'x-forwarded-for': '198.51.100.20, 10.0.0.9, 203.0.113.77, 172.16.0.3' };
  assert.equal(clientIp(fakeRequest(inner), 2), '203.0.113.77');
  assert.equal(clientIp(fakeRequest(inner), 4), '198.51.100.20');
  // A visitor in the office or on a VPN has an internal address. Skipping it would let them invent any address and
  // escape every limit: the proxy's own entry counts, the invented one to its left never does.
  const fromTheOffice = { 'x-forwarded-for': '203.0.113.77, 192.168.1.23' };
  assert.equal(clientIp(fakeRequest(fromTheOffice), 1), '192.168.1.23');
  for (const invented of ['1.2.3.4', '8.8.8.8, 9.9.9.9', '10.0.0.1']) {
    assert.equal(clientIp(fakeRequest({ 'x-forwarded-for': `${invented}, 192.168.1.23` }), 1), '192.168.1.23', invented);
  }
  assert.equal(clientIp(fakeRequest({ 'x-forwarded-for': '198.51.100.20' }), 2), '198.51.100.20', 'a shorter chain than expected');
  assert.equal(clientIp(fakeRequest({}, '198.51.100.7'), 2), '198.51.100.7', 'no header at all: the connection counts');

  // A header the host fills with the visitor address.
  const named = { 'fly-client-ip': '198.51.100.20', 'x-forwarded-for': '9.9.9.9, 203.0.113.77' };
  assert.equal(clientIp(fakeRequest(named), 'Fly-Client-IP'), '198.51.100.20');
  assert.equal(clientIp(fakeRequest({ 'cf-connecting-ip': '2001:db8::5' }), 'cf-connecting-ip'), '2001:db8::5');
  assert.equal(clientIp(fakeRequest({ 'fly-client-ip': '<script>' }, '198.51.100.7'), 'fly-client-ip'), '198.51.100.7');
  assert.equal(clientIp(fakeRequest({}, '198.51.100.7'), 'fly-client-ip'), '198.51.100.7');
  assert.equal(isHttps(fakeRequest({ 'x-forwarded-proto': 'https' }), 2), true);
  assert.equal(isHttps(fakeRequest({ 'x-forwarded-proto': 'https' }), 'fly-client-ip'), true);
  assert.equal(isHttps(fakeRequest({ 'x-forwarded-proto': 'https' }), false), false);
  assert.equal(isHttps(fakeRequest({ 'x-forwarded-proto': 'HTTPS, http' }), true), true);
  assert.equal(isHttps(fakeRequest({ 'x-forwarded-proto': 'http' }), true), false);
});

test('address keys and hashes', () => {
  assert.equal(ipRateKey('203.0.113.9'), '203.0.113.9');
  assert.equal(ipRateKey(''), 'unknown');
  const sameNetwork = ['2001:db8:1:2::1', '2001:0db8:1:2:ffff:ffff:ffff:ffff', '2001:db8:1:2:0:0:0:9'].map(ipRateKey);
  assert.equal(new Set(sameNetwork).size, 1, sameNetwork.join(' '));
  assert.notEqual(ipRateKey('2001:db8:1:3::1'), sameNetwork[0]);
  assert.equal(ipRateKey('::1'), ipRateKey('0:0:0:0:0:0:0:1'));
  assert.equal(hashIp('1.2.3.4', 'salt'), hashIp('1.2.3.4', 'salt'));
  assert.notEqual(hashIp('1.2.3.4', 'salt'), hashIp('1.2.3.4', 'other'));
  assert.ok(!hashIp('1.2.3.4', 'salt').includes('1.2.3.4'));
});

test('rate limiter: sliding window, retry time, reset', () => {
  const clock = createFakeClock(0);
  const limiter = createRateLimiter({ clock });
  const rule = { limit: 2, windowMs: 1000 };
  assert.deepEqual(limiter.hit('a', rule), { allowed: true, remaining: 1, retryAfterMs: 0 });
  clock.advance(600);
  assert.deepEqual(limiter.hit('a', rule), { allowed: true, remaining: 0, retryAfterMs: 0 });
  assert.deepEqual(limiter.hit('a', rule), { allowed: false, remaining: 0, retryAfterMs: 400 });
  assert.equal(limiter.hit('b', rule).allowed, true, 'keys are independent');
  clock.advance(399);
  assert.equal(limiter.hit('a', rule).allowed, false, 'refused requests do not extend the wait');
  clock.advance(1);
  assert.equal(limiter.hit('a', rule).allowed, true, 'the first request left the window');
  assert.equal(limiter.hit('a', rule).allowed, false, 'the second one is still inside');
  limiter.reset('a');
  assert.equal(limiter.hit('a', rule).remaining, 1);
});

test('rate limiter: memory is bounded and active keys are kept', () => {
  const limiter = createRateLimiter({ clock: createFakeClock(0), maxKeys: 100 });
  const rule = { limit: 1, windowMs: 1000 };
  for (let i = 0; i < 5000; i++) {
    limiter.hit(`flood-${i}`, rule);
    limiter.hit('attacker', rule);
  }
  assert.equal(limiter.size, 100);
  assert.equal(limiter.hit('attacker', rule).allowed, false);
});

test('rateLimit middleware: 429 with Retry-After, counted per key', async (t) => {
  const clock = createFakeClock(0);
  const limiter = createRateLimiter({ clock });
  const site = await serve(t, (router) => {
    router.get('/api/x', rateLimit(limiter, 'x', { limit: 2, windowMs: 60_000 }, (ctx) => [ctx.ipKey, ctx.query.get('visitor')]), () => 1);
    router.get('/api/y', rateLimit(limiter, 'y', { limit: 1, windowMs: 60_000 }), () => 1);
  }, { trustProxy: true });
  /** @param {string} ip @param {string} visitor */
  const hit = (ip, visitor) => site.request('GET', `/api/x?visitor=${visitor}`, { headers: { 'x-forwarded-for': ip } });
  assert.equal((await hit('203.0.113.1', 'v')).status, 200);
  assert.equal((await hit('203.0.113.2', 'v')).status, 200);
  const refused = await hit('203.0.113.3', 'v');
  assert.deepEqual([refused.status, refused.headers['retry-after']], [429, '60'], 'same visitor from a new address');
  assert.equal((await site.request('GET', '/api/y')).status, 200, 'other names are counted separately');
  clock.advance(60_000);
  assert.equal((await hit('203.0.113.3', 'v')).status, 200);
});

test('same-origin check', () => {
  const publicUrl = 'https://shop.example';
  /** @type {[Record<string, string>, boolean][]} */
  const cases = [
    [{ host: 'shop.example' }, true], [{ host: 'localhost:8080', origin: 'http://localhost:8080' }, true],
    [{ host: 'inner:8080', origin: 'https://shop.example' }, true], [{ host: 'shop.example', origin: 'https://evil.test' }, false],
    [{ host: 'shop.example', origin: 'null' }, false], [{ host: 'shop.example', origin: 'https://shop.example.evil.test' }, false],
    [{ host: 'x', 'sec-fetch-site': 'same-origin' }, true], [{ host: 'x', 'sec-fetch-site': 'none' }, true],
    [{ host: 'x', 'sec-fetch-site': 'cross-site' }, false], [{ host: 'x', 'sec-fetch-site': 'same-site' }, false],
  ];
  for (const [headers, expected] of cases) assert.equal(isSameOrigin(fakeRequest(headers), { publicUrl }), expected, JSON.stringify(headers));
});
