// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { createFakeClock } from '../../../src/core/clock.js';
import { CancelledError, ForgeError, PolicyError, TimeoutError } from '../../../src/core/errors.js';
import { createSecretStore } from '../../../src/core/secrets.js';
import { createSettingsStore } from '../../../src/core/settings.js';
import { createProviderStore } from '../../../src/llm/providers.js';
import { createWebClient, parseDuckDuckGo } from '../../../src/research/web.js';
import { createTestDb } from '../../helpers/db.js';
import { useTempDir } from '../../helpers/tmp.js';

/** @typedef {{ url: string, init: any }} Call */

const PUBLIC = async () => ['93.184.216.34'];

/**
 * @param {import('node:test').TestContext} t
 * @param {{ research?: object, fetch?: (url: string, init: any) => any,
 *   lookup?: (host: string) => Promise<string[]> }} [o]
 */
function setup(t, o = {}) {
  const clock = createFakeClock();
  const db = createTestDb(clock);
  const dir = useTempDir(t);
  t.after(() => db.close());
  const settings = createSettingsStore(db, clock);
  if (o.research) settings.set('research', o.research);
  const secrets = createSecretStore(db, path.join(dir, 'key'), clock);
  const providers = createProviderStore({ db, secrets, clock });
  /** @type {Call[]} */
  const calls = [];
  /** @type {string[]} */
  const logs = [];
  /** @type {any} */
  const logger = {};
  for (const level of ['debug', 'info', 'warn', 'error']) {
    logger[level] = (/** @type {string} */ m, /** @type {any} */ d) => logs.push(`${level} ${m} ${JSON.stringify(d)}`);
  }
  /** @type {any} */
  const fetchImpl = async (/** @type {string} */ url, /** @type {any} */ init) => {
    calls.push({ url, init });
    if (!o.fetch) throw new Error(`unexpected request to ${url}`);
    return o.fetch(url, init);
  };
  const web = createWebClient({ settings, secrets, providers, fetchImpl, logger, lookup: o.lookup ?? PUBLIC });
  /** A client that uses the real fetch against a local test server. */
  const localWeb = () => createWebClient({ settings, secrets, providers, logger });
  return { web, localWeb, settings, secrets, providers, calls, logs };
}

/**
 * @param {import('node:test').TestContext} t
 * @param {http.RequestListener} listener
 * @returns {Promise<string>} origin
 */
async function serve(t, listener) {
  const server = http.createServer(listener);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;
}

const json = (/** @type {unknown} */ value) =>
  new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } });
const page = (/** @type {string} */ body, type = 'text/html; charset=utf-8') =>
  new Response(body, { headers: { 'content-type': type } });
const latin1 = (/** @type {string} */ body, /** @type {string} */ type) =>
  new Response(Buffer.from(body, 'latin1'), { headers: { 'content-type': type } });

const DUCK = `<html><body><div class="result results_links web-result result--ad"><h2 class="result__title">
  <a rel="nofollow" class="result__a" href="https://duckduckgo.com/y.js?ad_domain=x.example">Ad</a></h2>
  <a class="result__snippet" href="https://duckduckgo.com/y.js">Buy</a></div>
  <div class="result"><a class="result__a"
   href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fduckduckgo.com%2Fy.js%3Fad&amp;rut=1">
  Wrapped ad</a><a class="result__snippet">Ad text</a></div>
  <div class="result"><h2><a rel="nofollow" class="result__a"
   href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fnodejs.org%2Fapi%3Fa%3D1%26b%3D2&amp;rut=abc">Node &amp;
  <b>docs</b></a></h2>
  <a class="result__url" href="x">nodejs.org</a>
  <a class="result__snippet" href="//duckduckgo.com/l/?uddg=x">The <b>SQLite</b> module</a></div>
  <div class="result"><a class="result__a" href="https://direct.example/">Direct</a>
  <div class="result__snippet">Plain snippet</div></div></body></html>`;

test('DuckDuckGo results are parsed, unwrapped and freed of advertisements', () => {
  assert.deepEqual(parseDuckDuckGo(DUCK), [
    { title: 'Node & docs', url: 'https://nodejs.org/api?a=1&b=2', snippet: 'The SQLite module', engine: 'duckduckgo' },
    { title: 'Direct', url: 'https://direct.example/', snippet: 'Plain snippet', engine: 'duckduckgo' },
  ]);
  assert.deepEqual(parseDuckDuckGo('<a class="result__a" href="http://[bad">x</a><a class="result__a">y'), []);
});

test('engines are tried in order until one has results', async (t) => {
  const { web, calls, logs } = setup(t, {
    fetch: (url) => (url.includes('duckduckgo') ? page(DUCK) : json({})),
  });
  const results = await web.search('  node   sqlite & more ', { limit: 1 });
  assert.equal(results.length, 1);
  assert.equal(results[0].url, 'https://nodejs.org/api?a=1&b=2');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://html.duckduckgo.com/html/?q=node%20sqlite%20%26%20more');
  assert.match(calls[0].init.headers['User-Agent'], /Chrome/);
  assert.ok(logs.some((l) => l.startsWith('debug') && l.includes('freellmapi')), 'not configured is not a warning');
});

test('searxng, brave and tavily are queried with their own protocols', async (t) => {
  const row = { title: 'T <strong>x</strong>', url: 'https://r.example/', content: 'C &amp; c', description: 'D' };
  const { web, calls, logs, settings, secrets } = setup(t, {
    fetch: (url) =>
      json(url.includes('brave') ? { web: { results: [row] } } : { results: [row, row, { url: 'ftp://x' }, null] }),
  });
  /** @param {string} engine */
  const use = async (engine) => {
    settings.set('research', { engines: [engine], searxngUrl: 'http://localhost:8080/sx/' });
    return web.search('q&a', { limit: 5 });
  };
  assert.deepEqual(await use('searxng'), [
    { title: 'T x', url: 'https://r.example/', snippet: 'C & c', engine: 'searxng' },
  ]);
  assert.equal(calls[0].url, 'http://localhost:8080/sx/search?q=q%26a&format=json');

  await assert.rejects(use('brave'), { code: 'E_SEARCH_FAILED' }, 'no key: not asked');
  assert.equal(calls.length, 1);
  secrets.set('research.brave.key', 'brave-secret-key');
  secrets.set('research.tavily.key', 'tavily-secret-key');
  assert.equal((await use('brave'))[0].snippet, 'D');
  assert.equal(calls[1].url, 'https://api.search.brave.com/res/v1/web/search?q=q%26a&count=5');
  assert.equal(calls[1].init.headers['X-Subscription-Token'], 'brave-secret-key');
  assert.equal(calls[1].init.redirect, 'error');

  assert.equal((await use('tavily'))[0].engine, 'tavily');
  assert.equal(calls[2].url, 'https://api.tavily.com/search');
  assert.equal(calls[2].init.method, 'POST');
  assert.equal(calls[2].init.headers.Authorization, 'Bearer tavily-secret-key');
  assert.deepEqual(JSON.parse(calls[2].init.body), { query: 'q&a', max_results: 5 });
  assert.ok(!logs.join().includes('secret-key'));
});

test('the FreeLLMAPI proxy is used when an enabled provider exists', async (t) => {
  /** @type {any[]} */
  const seen = [];
  const origin = await serve(t, (req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      seen.push([req.method, req.url, req.headers.authorization, JSON.parse(body)]);
      res.end(JSON.stringify({ engine: 'x', results: [{ title: 'T', url: 'https://r.example/', content: 'C' }] }));
    });
  });
  const { web, providers } = setup(t);
  providers.save({ id: 'off', kind: 'freellmapi', label: 'Off', baseUrl: 'http://127.0.0.1:9/v1', enabled: false });
  providers.save({ id: 'proxy', kind: 'freellmapi', label: 'Proxy', baseUrl: `${origin}/v1`, apiKey: 'proxy-key-123' });
  assert.deepEqual(await web.search('hello', { limit: 3 }), [
    { title: 'T', url: 'https://r.example/', snippet: 'C', engine: 'freellmapi:x' },
  ]);
  assert.deepEqual(seen, [['POST', '/v1/search', 'Bearer proxy-key-123', { query: 'hello', max_results: 3 }]]);
});

test('failing engines are logged and skipped; when none answers, that is said, not "nothing found"', async (t) => {
  const answers = [ // duckduckgo and searxng in turn
    () => new Response('challenge-form', { status: 202 }),
    () => Promise.reject(new TypeError('fetch failed', { cause: new Error('ECONNREFUSED') })),
    () => page('<div class="anomaly-modal">Are you human?</div>'),
    () => new Response('<html>not json', { status: 200 }),
    () => page('<p>No results.</p>'),
    () => json({ results: 'nope' }),
    () => page('<p>No results.</p>'),
    () => json({ results: [], unresponsive_engines: [['google', 'CAPTCHA'], ['bing', 'timeout']] }),
  ];
  const { web, logs, settings } = setup(t, {
    research: { engines: ['nonsense', 'constructor', 'duckduckgo', 'searxng'], searxngUrl: 'http://s.example' },
    fetch: () => /** @type {any} */ (answers.shift())(),
  });
  const failed = { code: 'E_SEARCH_FAILED' };
  await assert.rejects(web.search('x'), {
    ...failed, message: /No search engine answered \(duckduckgo: .*HTTP 202.*; searxng: .*ECONNREFUSED/,
  });
  await assert.rejects(web.search('x'), { ...failed, message: /human check.*not JSON/ });
  assert.deepEqual(await web.search('x'), [], 'both answered, and found nothing');
  assert.deepEqual(await web.search('x'), [], 'one answered, and found nothing');
  const all = logs.join('\n');
  for (const part of ['google CAPTCHA, bing timeout', 'HTTP 202', 'human check', 'nonsense', 'constructor', 'ECONNREFUSED', 'not JSON']) {
    assert.ok(all.includes(part), part);
  }
  assert.equal(answers.length, 0);
  settings.set('research', { engines: 'duckduckgo' });
  await assert.rejects(web.search('x'), { ...failed, message: /No search engine is set up/ });
  settings.set('research', { engines: ['searxng'], searxngUrl: 'not a url' });
  await assert.rejects(web.search('x'), failed);
  assert.deepEqual(await web.search('  '), []);
});

test('switching the web off stops search and reading', async (t) => {
  const { web, calls } = setup(t, { research: { webEnabled: false } });
  assert.deepEqual(await web.search('x'), []);
  await assert.rejects(web.fetchPage('https://example.com'), PolicyError);
  assert.equal(calls.length, 0);
});

test('a cancelled search reports cancellation instead of trying the next engine', async (t) => {
  const controller = new AbortController();
  const { web, calls } = setup(t, {
    research: { engines: ['duckduckgo', 'searxng'], searxngUrl: 'http://s.example' },
    fetch: () => {
      controller.abort();
      throw new DOMException('aborted', 'AbortError');
    },
  });
  await assert.rejects(web.search('x', { signal: controller.signal }), CancelledError);
  assert.equal(calls.length, 1);
});

test('pages are converted according to their type', async (t) => {
  /** @type {Record<string, Response>} */
  const pages = {
    '/a': page('<title>T</title><p>Body <a href="https://x.example">link</a></p>'),
    '/notes.md': page('# Hi\r\nthere', 'text/markdown'),
    '/d.json': page('{"a":1}', 'application/json;charset=utf-8'),
    '/x': page('<r>1</r>', 'application/xml'),
    '/latin': latin1('<p>caf\xe9</p>', 'text/html; charset=ISO-8859-1'),
    '/meta': latin1('<meta charset="windows-1252"><p>\x80 5</p>', 'text/html'),
    '/odd': page('<p>ok</p>', 'text/html; charset=nonsense'),
    '/none': new Response(Buffer.from('<!DOCTYPE html><title>N</title>text')),
    '/empty': new Response(null, { status: 204 }),
  };
  const { web, calls } = setup(t, { fetch: (url) => pages[new URL(url).pathname] });
  const get = (/** @type {string} */ p) => web.fetchPage(`https://site.example${p}`);
  assert.deepEqual(await get('/a'), {
    url: 'https://site.example/a',
    title: 'T',
    text: 'Body link (https://x.example)',
    contentType: 'text/html',
    bytes: 64,
  });
  assert.equal(calls[0].init.redirect, 'manual');
  assert.deepEqual([(await get('/notes.md')).title, (await get('/d.json')).text], ['notes.md', '{"a":1}']);
  assert.equal((await get('/x')).text, '<r>1</r>');
  assert.equal((await get('/latin')).text, 'café');
  assert.equal((await get('/meta')).text, '€ 5');
  assert.equal((await get('/odd')).text, 'ok');
  assert.deepEqual([(await get('/none')).title, (await get('/empty')).text], ['N', '']);
});

test('unreadable types, error statuses and network failures are explained', async (t) => {
  const { web } = setup(t, {
    fetch: (url) => {
      if (url.endsWith('pdf')) return page('%PDF', 'application/pdf');
      if (url.endsWith('bin')) return new Response(new Uint8Array([0, 1, 2]));
      if (url.endsWith('404')) return new Response('gone', { status: 404 });
      if (url.endsWith('503')) return new Response('busy', { status: 503 });
      if (url.endsWith('304')) return new Response(null, { status: 304 });
      throw new TypeError('fetch failed', { cause: new Error('getaddrinfo ENOTFOUND') });
    },
  });
  const failure = (/** @type {string} */ name) =>
    web.fetchPage(`https://site.example/${name}`).then(assert.fail, (e) => e);
  for (const [name, code, pattern, retryable] of /** @type {const} */ ([
    ['pdf', 'E_FETCH_TYPE', /application\/pdf/, false],
    ['bin', 'E_FETCH_TYPE', /binary/, false],
    ['404', 'E_FETCH_STATUS', /HTTP 404/, false],
    ['503', 'E_FETCH_STATUS', /HTTP 503/, true],
    ['304', 'E_FETCH_STATUS', /HTTP 304/, false],
    ['down', 'E_FETCH', /ENOTFOUND/, true],
  ])) {
    const err = await failure(name);
    assert.ok(err instanceof ForgeError, name);
    assert.deepEqual([err.code, err.retryable], [code, retryable]);
    assert.match(err.message, pattern);
  }
});

test('local, private and non-http addresses are refused before any request', async (t) => {
  const { web, calls } = setup(t, {
    lookup: async (host) => {
      if (host === 'evil.example') return ['93.184.216.34', '10.0.0.1'];
      return host === 'mapped.example' ? ['::ffff:7f00:1'] : ['93.184.216.34'];
    },
  });
  for (const url of [
    'http://127.0.0.1/', 'http://localhost:4317/', 'http://169.254.169.254/latest', 'http://[::1]/',
    'http://2130706433/',
    'http://[::ffff:127.0.0.1]/', 'http://[::ffff:169.254.169.254]/', 'http://[::127.0.0.1]/',
    'http://[2002:7f00:1::]/',
    'http://[2002:7f00::]/', 'http://evil.example/', 'http://mapped.example/', 'file:///etc/passwd', 'ftp://a.example/',
    'https://user:pw@a.example/', 'nonsense', '',
  ]) {
    await assert.rejects(web.fetchPage(url), PolicyError, url);
  }
  assert.equal(calls.length, 0);
});

test('every redirect hop passes the guard', async (t) => {
  const redirect = (/** @type {string} */ to) => new Response(null, { status: 302, headers: { location: to } });
  const { web, calls } = setup(t, {
    fetch: (url) => (url.endsWith('/go') ? redirect('http://192.168.0.1/admin') : redirect('//[bad')),
  });
  await assert.rejects(web.fetchPage('https://a.example/go'), PolicyError);
  await assert.rejects(web.fetchPage('https://a.example/bad'), PolicyError);
  assert.deepEqual(calls.map((c) => c.url), ['https://a.example/go', 'https://a.example/bad']);
});

test('redirects are followed at most five times', async (t) => {
  const origin = await serve(t, (req, res) => {
    const n = Number((req.url ?? '').slice(1));
    if (n > 0) res.writeHead(n % 2 ? 301 : 307, { location: `/${n - 1}` }).end('moved');
    else if (n === 0) res.writeHead(200, { 'content-type': 'text/plain' }).end('arrived');
    else res.writeHead(302).end();
  });
  const { localWeb, settings } = setup(t);
  await assert.rejects(localWeb().fetchPage(`${origin}/0`), PolicyError, 'local addresses need permission');
  settings.set('research', { allowLocal: true });
  const arrived = await localWeb().fetchPage(`${origin}/5`);
  assert.deepEqual([arrived.url, arrived.text], [`${origin}/0`, 'arrived']);
  await assert.rejects(localWeb().fetchPage(`${origin}/6`), { code: 'E_FETCH_REDIRECTS' });
  await assert.rejects(localWeb().fetchPage(`${origin}/-1`), { code: 'E_FETCH_STATUS' });
});

test('an endless body is cut at the size limit and the transfer stops', async (t) => {
  let closed = () => {};
  const connectionClosed = new Promise((resolve) => (closed = () => resolve(true)));
  const origin = await serve(t, (_req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
    const chunk = Buffer.from('é'.repeat(8192));
    const write = () => {
      while (!res.destroyed && res.write(chunk));
    };
    res.on('drain', write);
    res.on('close', closed);
    write();
  });
  const { localWeb } = setup(t, { research: { allowLocal: true } });
  const cut = await localWeb().fetchPage(origin, { maxBytes: 50_001 });
  assert.equal(cut.bytes, 50_001);
  assert.equal(cut.text, 'é'.repeat(25_000), 'the character cut in half is dropped');
  assert.equal(await connectionClosed, true);
  assert.equal((await localWeb().fetchPage(origin)).bytes, 2 * 1024 * 1024);
});

test('a stalled page times out and a cancelled one is reported as cancelled', async (t) => {
  let onRequest = () => {};
  const origin = await serve(t, (req, res) => {
    if (req.url === '/body') res.writeHead(200, { 'content-type': 'text/plain' }).write('start');
    onRequest();
  });
  const { localWeb, web } = setup(t, { research: { allowLocal: true }, lookup: () => new Promise(() => {}) });
  await assert.rejects(localWeb().fetchPage(`${origin}/headers`, { timeoutMs: 100 }), TimeoutError);
  await assert.rejects(localWeb().fetchPage(`${origin}/body`, { timeoutMs: 100 }), TimeoutError);
  const controller = new AbortController();
  onRequest = () => controller.abort();
  await assert.rejects(localWeb().fetchPage(origin, { signal: controller.signal }), CancelledError);
  await assert.rejects(web.fetchPage(origin, { signal: controller.signal }), CancelledError);
});

test('a name lookup that never answers also times out', async (t) => {
  const { web } = setup(t, { lookup: () => new Promise(() => {}) });
  await assert.rejects(web.fetchPage('https://slow.example/', { timeoutMs: 50 }), TimeoutError);
});

test('the HTML of a page is kept only when it is asked for, and only its beginning', async (t) => {
  const head = '<html><head><title>T</title><meta name="date" content="2024-05-17"></head><body>';
  const { web } = setup(t, {
    fetch: (url) => (url.endsWith('.txt') ? page('<b>plain</b>', 'text/plain')
      : page(`${head}${url.endsWith('/long') ? 'x'.repeat(300_000) : 'text'}`)),
  });
  assert.equal((await web.fetchPage('https://a.example/', { withHtml: true })).html, `${head}text`);
  assert.equal('html' in await web.fetchPage('https://a.example/'), false);
  assert.equal('html' in await web.fetchPage('https://a.example/a.txt', { withHtml: true }), false);
  const long = await web.fetchPage('https://a.example/long', { withHtml: true });
  assert.deepEqual([long.html?.length, long.html?.startsWith(head), long.text.length], [200_000, true, 300_000]);
});

test('behind a proxy pages are read through it, and local addresses are refused as written', {
  skip: !process.allowedNodeEnvironmentFlags.has('--use-env-proxy') && 'this version of Node does not know the variable',
}, async (t) => {
  const names = ['NODE_USE_ENV_PROXY', 'HTTPS_PROXY', 'https_proxy', 'NO_PROXY', 'no_proxy'];
  const before = names.map((name) => process.env[name]);
  t.after(() => names.forEach((name, i) => {
    if (before[i] === undefined) delete process.env[name];
    else process.env[name] = before[i];
  }));
  for (const name of names) delete process.env[name];
  Object.assign(process.env, { NODE_USE_ENV_PROXY: '1', HTTPS_PROXY: 'http://proxy.example:8080' });
  /** @type {string[]} */
  const asked = [];
  t.mock.method(globalThis, 'fetch', async (/** @type {string} */ url) => {
    asked.push(url);
    if (url.endsWith('/page')) return page('<title>T</title><p>Hello');
    return new Response(null, { status: 302, headers: { location: url.endsWith('/in') ? 'https://192.168.1.1/' : '/page' } });
  });
  const { localWeb } = setup(t); // looks names up for real, so a name that was looked up here would fail the test
  assert.equal((await localWeb().fetchPage('https://name.invalid/')).text, 'Hello');
  assert.deepEqual(asked, ['https://name.invalid/', 'https://name.invalid/page']);
  for (const url of ['https://name.invalid/in', 'https://localhost/', 'https://router.home.arpa/', 'https://10.0.0.1/', 'https://intranet/']) {
    await assert.rejects(localWeb().fetchPage(url), PolicyError, url);
  }
  assert.deepEqual(asked.slice(2), ['https://name.invalid/in']);
});
