// @ts-check
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import dns from 'node:dns';
import dnsPromises from 'node:dns/promises';
import http from 'node:http';
import path from 'node:path';
import { test } from 'node:test';
import zlib from 'node:zlib';
import { createFakeClock } from '../../../src/core/clock.js';
import { createGuardedFetch, createPinnedFetch, usesProxy } from '../../../src/core/outbound.js';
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

/* ───────────── behind a proxy ───────────── */

/** Older versions of Node, such as 22.13, send everything directly whatever the variables say. */
const KNOWS_PROXY = process.allowedNodeEnvironmentFlags.has('--use-env-proxy');
const PROXY = { NODE_USE_ENV_PROXY: '1', HTTPS_PROXY: 'http://proxy.example:8080' };

test('usesProxy reads the variables as Node does', () => {
  /** @type {Array<[string, Record<string, string>, boolean]>} */
  const cases = [
    ['https://a.example/', PROXY, true],
    ['https://a.example/', { ...PROXY, NODE_USE_ENV_PROXY: '' }, false],
    ['https://a.example/', { HTTPS_PROXY: 'http://proxy.example' }, false],
    ['https://a.example/', { NODE_USE_ENV_PROXY: '1' }, false],
    ['http://a.example/', PROXY, false],
    ['http://a.example/', { NODE_USE_ENV_PROXY: '1', HTTP_PROXY: 'http://p' }, true],
    ['https://a.example/', { NODE_USE_ENV_PROXY: '1', http_proxy: 'http://p' }, true],
    ['https://a.example/', { ...PROXY, https_proxy: '' }, false],
  ];
  /** @type {Array<[string, string, boolean]>} */
  const exempt = [
    ['https://a.example/', 'a.example', false], ['https://b.a.example/', 'a.example', true], ['https://a.example/', 'localhost, A.example', false],
    ['https://a.example/', '*', false], ['https://b.a.example/', '.a.example', false], ['https://b.a.example/', '*.a.example', false],
    ['https://a.example/', '.a.example', true], ['https://a.example/', 'a.example:443', false], ['https://a.example/', 'a.example:0443', false],
    ['https://a.example/', 'a.example:0', false], ['https://a.example/', 'a.example:8443', true], ['https://a.example:8443/', 'a.example:8443', false],
    ['https://[2606::1]/', '[2606::1]', false], ['https://a.example/', '::1,127.0.0.0/8 b.example', true], ['https://a.example/', '', true],
  ];
  for (const [url, env, want] of cases) assert.equal(usesProxy(new URL(url), env), want && KNOWS_PROXY, `${url} ${JSON.stringify(env)}`);
  for (const [url, noProxy, want] of exempt) {
    assert.equal(usesProxy(new URL(url), { ...PROXY, NO_PROXY: noProxy }), want && KNOWS_PROXY, `${url} NO_PROXY=${noProxy}`);
  }
});

/** Sets variables for one test. @param {import('node:test').TestContext} t @param {Record<string, string>} values */
function setEnv(t, values) {
  const names = ['NODE_USE_ENV_PROXY', 'HTTP_PROXY', 'http_proxy', 'HTTPS_PROXY', 'https_proxy', 'NO_PROXY', 'no_proxy'];
  const before = names.map((name) => process.env[name]);
  const put = (/** @type {string} */ name, /** @type {string | undefined} */ value) => {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  };
  for (const name of names) put(name, values[name]);
  t.after(() => names.forEach((name, i) => put(name, before[i])));
}

test('behind a proxy global fetch is used, and only for what is not local as written', { skip: !KNOWS_PROXY }, async (t) => {
  setEnv(t, { ...PROXY, NO_PROXY: 'direct.example' });
  /** @type {Array<{ url: string, init: any }>} */
  const sent = [];
  t.mock.method(globalThis, 'fetch', async (/** @type {string} */ url, /** @type {any} */ init) => {
    sent.push({ url, init });
    return new Response('', { status: 302, headers: { location: 'https://127.0.0.1/' } });
  });
  // The proxy looks names up. Asking here would fail where only the proxy may ask.
  const lookup = t.mock.method(dnsPromises, 'lookup', async () => [{ address: '10.0.0.1', family: 4 }]);
  const guarded = createGuardedFetch({ allowLocal: false });
  const answer = await guarded('https://a.example/x', { method: 'POST', body: 'b', headers: { Accept: 'text/plain' } });
  assert.deepEqual([answer.status, answer.headers.get('location')], [302, 'https://127.0.0.1/']);
  const { url, init } = sent[0];
  assert.deepEqual([url, init.method, init.body, init.redirect, init.headers.accept, init.headers['user-agent']],
    ['https://a.example/x', 'POST', 'b', 'manual', 'text/plain', 'AutoForge']);
  for (const local of ['https://127.0.0.1/', 'https://localhost/', 'https://nas.local/', 'https://db.internal/', 'https://intranet/', 'https://[::1]/']) {
    await assert.rejects(guarded(local), { code: 'E_POLICY', message: /private or local/ }, local);
  }
  await assert.rejects(guarded('https://a.example/', { headers: { 'Proxy-Authorization': 'x' } }), { code: 'E_VALIDATION' });
  assert.equal(lookup.mock.callCount(), 0);
  await assert.rejects(guarded('https://direct.example/'), { code: 'E_POLICY' }, 'a direct connection gets the full check');
  assert.deepEqual([sent.length, lookup.mock.callCount()], [1, 1]);
});

test('an address on this computer that is allowed is asked directly, also behind a proxy', async (t) => {
  setEnv(t, { NODE_USE_ENV_PROXY: '1', HTTP_PROXY: 'http://proxy.example:8080' });
  const port = await serve(t, (_req, res) => res.end('mine'));
  const answer = await createGuardedFetch({ allowLocal: true })(`http://127.0.0.1:${port}/`);
  assert.equal(await new Response(/** @type {any} */ (answer.body)).text(), 'mine');
});

test('with a list of hosts only https to exactly these is asked', async (t) => {
  setEnv(t, {});
  const lookup = t.mock.method(dnsPromises, 'lookup', async () => [{ address: '127.0.0.1', family: 4 }]);
  const guarded = createGuardedFetch({ allowLocal: false, hosts: ['api.example', 'www.example'] });
  for (const url of [
    'http://api.example/', 'https://api.example:8443/', 'https://other.example/', 'https://x.api.example/', 'https://api.example./',
    'https://api.example.evil.example/', 'https://api.example@evil.example/', 'ftp://api.example/', 'api.example',
  ]) await assert.rejects(guarded(url), { code: 'E_POLICY' }, url);
  assert.equal(lookup.mock.callCount(), 0);
  await assert.rejects(guarded('https://other.example/a?b=c'), {
    message: 'Only these addresses may be asked here: https://api.example/, https://www.example/ (got https://other.example)',
  });
  await assert.rejects(guarded('https://API.example:443/'), { message: /private or local/ }, 'a listed name still gets the full check');
  assert.equal(lookup.mock.callCount(), 1);
});

test('requests really pass through the proxy, and a redirect is handed back', { skip: !KNOWS_PROXY }, async (t) => {
  /** @type {string[]} */
  const tunnels = [];
  const origin = http.createServer((req, res) => res.writeHead(302, { location: 'http://10.0.0.1/' }).end(`${req.headers.host}${req.url}`));
  const proxy = http.createServer().on('connect', (req, socket) => {
    tunnels.push(req.url ?? '');
    socket.write('HTTP/1.1 200 OK\r\n\r\n');
    origin.emit('connection', socket);
  });
  await new Promise((resolve) => proxy.listen(0, '127.0.0.1', () => resolve(undefined)));
  t.after(() => {
    origin.closeAllConnections();
    proxy.close();
  });
  const { port } = /** @type {import('node:net').AddressInfo} */ (proxy.address());
  const module = new URL('../../../src/core/outbound.js', import.meta.url).href;
  // Node reads the variables when it starts, so this needs a process of its own.
  const child = spawn(process.execPath, ['--no-warnings', '--input-type=module', '-e', `
    import { createGuardedFetch } from ${JSON.stringify(module)};
    const answer = await createGuardedFetch({ allowLocal: false })('http://public.example/page');
    console.log(answer.status, answer.headers.get('location'), await new Response(answer.body).text());
  `], { env: { PATH: process.env.PATH, NODE_USE_ENV_PROXY: '1', HTTP_PROXY: `http://127.0.0.1:${port}` } });
  t.after(() => child.kill());
  let output = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => (output += chunk));
  await new Promise((resolve) => child.on('close', resolve));
  assert.equal(output, '302 http://10.0.0.1/ public.example/page\n');
  assert.deepEqual(tunnels, ['public.example:80']);
});
