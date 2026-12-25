// @ts-check
import assert from 'node:assert/strict';
import dns from 'node:dns';
import dnsPromises from 'node:dns/promises';
import http from 'node:http';
import path from 'node:path';
import { test } from 'node:test';
import zlib from 'node:zlib';
import { createFakeClock } from '../../../src/core/clock.js';
import { createPinnedFetch } from '../../../src/core/outbound.js';
import { createSecretStore } from '../../../src/core/secrets.js';
import { createSettingsStore } from '../../../src/core/settings.js';
import { createWebClient } from '../../../src/research/web.js';
import { registerBuiltinTools } from '../../../src/tools/builtin.js';
import { createToolRegistry } from '../../../src/tools/registry.js';
import { createTestDb } from '../../helpers/db.js';
import { useTempDir } from '../../helpers/tmp.js';

/** @param {import('node:test').TestContext} t @param {http.RequestListener} listener @returns {Promise<number>} port */
async function serve(t, listener) {
  const server = http.createServer(listener);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return /** @type {import('node:net').AddressInfo} */ (server.address()).port;
}

/**
 * A hostile DNS server: the check of an address gets a public answer, the connection gets this computer.
 * @param {import('node:test').TestContext} t
 */
function rebindNames(t) {
  t.mock.method(dnsPromises, 'lookup', async () => [{ address: '93.184.216.34', family: 4 }]);
  t.mock.method(dns, 'lookup', (/** @type {string} */ _host, /** @type {any} */ options, /** @type {any} */ done) => {
    if (options.all) done(null, [{ address: '127.0.0.1', family: 4 }]);
    else done(null, '127.0.0.1', 4);
  });
}

/** @param {import('node:test').TestContext} t */
function world(t) {
  const clock = createFakeClock();
  const db = createTestDb(clock);
  t.after(() => db.close());
  const settings = createSettingsStore(db, clock);
  const secrets = createSecretStore(db, path.join(useTempDir(t), 'key'), clock);
  /** @type {any} */
  const logger = { debug() {}, info() {}, warn() {}, error() {} };
  const web = createWebClient({ settings, secrets, providers: { list: () => [], secretOf: () => undefined }, logger });
  return { settings, web };
}

test('a name that changes to a local address after the check is refused by web.read and http.fetch', async (t) => {
  const { settings, web } = world(t);
  let hits = 0;
  const port = await serve(t, (_req, res) => {
    hits++;
    res.writeHead(200, { 'Content-Type': 'text/plain' }).end('INTERNAL');
  });
  const tools = createToolRegistry();
  registerBuiltinTools(tools);
  rebindNames(t);
  const url = `http://rebind.example:${port}/admin`;
  const refusal = { code: 'E_POLICY', message: /private or local network addresses are blocked \(rebind\.example\)/ };
  await assert.rejects(web.fetchPage(url), refusal);
  const ctx = /** @type {any} */ ({ services: { settings, web }, workspace: null, runId: null, log() {} });
  await assert.rejects(tools.invoke('web.read', { url }, ctx), refusal);
  await assert.rejects(tools.invoke('http.fetch', { url }, ctx), refusal);
  assert.equal(hits, 0);

  // The person can allow local addresses; then the same request goes through.
  settings.set('research', { allowLocal: true });
  assert.equal((await web.fetchPage(url)).text, 'INTERNAL');
});

test('the check covers the target of a redirect', async (t) => {
  const { web } = world(t);
  /** @type {string[]} */
  const hosts = [];
  const port = await serve(t, (req, res) => {
    hosts.push(String(req.headers.host));
    res.writeHead(302, { Location: `http://second.example:${port}/` }).end();
  });
  t.mock.method(dnsPromises, 'lookup', async () => [{ address: '93.184.216.34', family: 4 }]);
  // The first connection is let through by a stand-in for a public server; the second one is judged as it is.
  let lookups = 0;
  t.mock.method(dns, 'lookup', (/** @type {string} */ host, /** @type {any} */ options, /** @type {any} */ done) => {
    lookups++;
    assert.match(host, /^(first|second)\.example$/);
    done(null, [{ address: host === 'first.example' ? '93.184.216.34' : '10.0.0.1', family: 4 }]);
  });
  const { request: connect } = http;
  t.mock.method(http, 'request', (/** @type {any} */ url, /** @type {any} */ options) => {
    const { lookup } = options;
    return connect.call(http, url, {
      ...options,
      lookup: (/** @type {string} */ host, /** @type {any} */ o, /** @type {any} */ done) =>
        lookup(host, { ...o, all: true }, (/** @type {any} */ err) => (err ? done(err, '', 0)
          : o.all ? done(null, [{ address: '127.0.0.1', family: 4 }]) : done(null, '127.0.0.1', 4))),
    });
  });
  await assert.rejects(web.fetchPage(`http://first.example:${port}/`), { code: 'E_POLICY', message: /second\.example/ });
  assert.deepEqual(hosts, [`first.example:${port}`]);
  assert.equal(lookups, 2);
});

test('the pinned fetch behaves like fetch where its callers need it', async (t) => {
  /** @type {http.IncomingMessage[]} */
  const seen = [];
  let isClosed = false;
  const port = await serve(t, (req, res) => {
    seen.push(req);
    if (req.url === '/gzip') {
      res.writeHead(200, { 'Content-Encoding': 'gzip', 'Set-Cookie': ['a=1', 'b=2'] }).end(zlib.gzipSync('packed text'));
    } else if (req.url === '/broken') {
      res.writeHead(200, { 'Content-Encoding': 'gzip' }).end('this is not gzip');
    } else if (req.url === '/endless') {
      res.on('close', () => (isClosed = true));
      const timer = setInterval(() => res.write('x'.repeat(10_000)), 1);
      res.on('close', () => clearInterval(timer));
    } else if (req.url === '/cut') {
      res.writeHead(200, { 'Content-Length': 100 });
      res.write('part', () => res.destroy());
    } else if (req.url === '/odd') res.writeHead(999).end();
    else if (req.url === '/silent') return;
    else req.resume().on('end', () => res.writeHead(204).end());
  });
  const base = `http://127.0.0.1:${port}`;
  const pinned = createPinnedFetch({ allowLocal: true });
  const text = async (/** @type {Awaited<ReturnType<typeof pinned>>} */ response) =>
    new Response(/** @type {any} */ (response.body)).text();

  const gzip = await pinned(`${base}/gzip`);
  assert.equal(await text(gzip), 'packed text');
  assert.deepEqual([gzip.status, gzip.ok, gzip.headers.getSetCookie()], [200, true, ['a=1', 'b=2']]);
  assert.equal(seen[0].headers['user-agent'], 'AutoForge');
  await assert.rejects(text(await pinned(`${base}/broken`)));
  await assert.rejects(text(await pinned(`${base}/cut`)));

  const posted = await pinned(`${base}/post`, {
    method: 'POST', body: 'größe', headers: { 'Content-Length': '1', Connection: 'close', 'X-Own': '1', 'User-Agent': 'me' },
  });
  assert.equal(posted.status, 204);
  assert.equal(await text(posted), '');
  assert.deepEqual(['content-length', 'x-own', 'user-agent'].map((name) => seen.at(-1)?.headers[name]), ['7', '1', 'me']);
  await assert.rejects(pinned(base, { headers: { 'Transfer-Encoding': 'chunked' } }), { code: 'E_VALIDATION' });
  assert.deepEqual([(await pinned(`${base}/odd`)).status, (await pinned(`${base}/odd`)).ok], [999, false]);

  const endless = await pinned(`${base}/endless`);
  await endless.body?.cancel();
  while (!isClosed) await new Promise((resolve) => setTimeout(resolve, 5));

  const controller = new AbortController();
  const waiting = pinned(`${base}/silent`, { signal: controller.signal });
  setTimeout(() => controller.abort(), 20);
  await assert.rejects(waiting, { name: 'AbortError' });
});

/** Answers that fetch reads without complaint. @type {Record<string, [number, Record<string, string | number>, Buffer | string]>} */
const TOLERATED = {
  '/204': [204, { 'Content-Encoding': 'gzip' }, ''],
  '/205': [205, { 'Content-Encoding': 'br' }, ''],
  '/304': [304, { 'Content-Encoding': 'gzip' }, ''],
  '/length0': [202, { 'Content-Encoding': 'br', 'Content-Length': 0 }, ''],
  '/chunked0': [200, { 'Content-Encoding': 'gzip' }, ''],
  '/deflate0': [200, { 'Content-Encoding': 'deflate' }, ''],
  '/raw': [200, { 'Content-Encoding': 'deflate' }, zlib.deflateRawSync('text')],
  '/zlib': [200, { 'Content-Encoding': 'deflate' }, zlib.deflateSync('text')],
  '/mislabelled': [200, { 'Content-Encoding': 'deflate' }, zlib.gzipSync('text')],
  '/gzip-cut': [200, { 'Content-Encoding': 'gzip' }, zlib.gzipSync('text').subarray(0, -8)],
  '/br': [201, { 'Content-Encoding': 'BR' }, zlib.brotliCompressSync('text')],
  '/twice': [200, { 'Content-Encoding': 'gzip, br' }, zlib.brotliCompressSync(zlib.gzipSync('text'))],
  '/identity': [200, { 'Content-Encoding': 'identity' }, 'text'],
  '/unknown': [200, { 'Content-Encoding': 'something' }, 'text'],
};

test('empty and carelessly compressed answers keep their status and their text', async (t) => {
  const port = await serve(t, (req, res) => {
    const [status, headers, body] = TOLERATED[String(req.url)];
    req.resume().on('end', () => {
      res.writeHead(status, headers);
      res.flushHeaders(); // the body does not arrive together with the headers
      res.end(body);
    });
  });
  const { settings, web } = world(t);
  settings.set('research', { allowLocal: true });
  const tools = createToolRegistry();
  registerBuiltinTools(tools);
  const ctx = /** @type {any} */ ({ services: { settings, web }, workspace: null, runId: null, log() {} });
  const pinned = createPinnedFetch({ allowLocal: true });
  for (const [url, [status, , body]] of Object.entries(TOLERATED)) {
    const href = `http://127.0.0.1:${port}${url}`;
    const expected = { status, text: body.length === 0 ? '' : 'text' };
    const response = await pinned(href, { method: 'POST', body: '{"order":1}' });
    const text = await new Response(/** @type {any} */ (response.body)).text();
    assert.deepEqual({ status: response.status, text }, expected, `pinned fetch ${url}`);
    /** @type {any} */
    const result = await tools.invoke('http.fetch', { url: href, method: 'POST', body: { order: 1 } }, ctx);
    assert.deepEqual({ status: result.status, text: result.text }, expected, `http.fetch ${url}`);
  }
});

test('ending the reading of a compressed answer ends the connection, also while the server is silent', async (t) => {
  let isClosed = false;
  const port = await serve(t, (_req, res) => {
    res.on('close', () => (isClosed = true));
    res.writeHead(200, { 'Content-Encoding': 'gzip' });
    res.write(zlib.gzipSync('text').subarray(0, 12));
  });
  const response = await createPinnedFetch({ allowLocal: true })(`http://127.0.0.1:${port}/`);
  const reader = /** @type {ReadableStream<Uint8Array>} */ (response.body).getReader();
  const reading = reader.read().catch(() => {});
  await new Promise((resolve) => setTimeout(resolve, 20));
  await reader.cancel();
  await reading;
  const started = Date.now();
  while (!isClosed && Date.now() - started < 5_000) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.ok(isClosed);
});
