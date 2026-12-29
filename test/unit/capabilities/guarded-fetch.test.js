// @ts-check
import assert from 'node:assert/strict';
import dnsPromises from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import { test } from 'node:test';
import { createToolFetch } from '../../../src/capabilities/guarded-fetch.js';

/** @typedef {{ url: string, method: string, body: string, headers: http.IncomingHttpHeaders }} Asked */
/** @typedef {[number, Record<string, string>, string]} Answer */

/**
 * The internet of a test: every https request arrives at a server on this computer.
 * @param {import('node:test').TestContext} t @param {Record<string, Answer>} answers by complete address
 * @returns {Promise<Asked[]>} what was asked, in order
 */
async function internet(t, answers) {
  delete process.env.NODE_USE_ENV_PROXY; // the direct way; the one through a proxy has its tests in outbound.test.js
  /** @type {Asked[]} */
  const asked = [];
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const { 'x-test-url': url, ...headers } = req.headers;
    asked.push({ url: String(url), method: req.method ?? '', body, headers });
    const [status, extra, text] = answers[String(url)] ?? [404, {}, 'nothing here'];
    res.writeHead(status, extra).end(text);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
  t.mock.method(dnsPromises, 'lookup', async () => [{ address: '93.184.216.34', family: 4 }]);
  t.mock.method(https, 'request', (/** @type {URL} */ url, /** @type {any} */ options) => http.request(
    `http://127.0.0.1:${port}/`, { ...options, lookup: undefined, headers: { ...options.headers, 'x-test-url': url.href } }));
  return asked;
}

const HOSTS = ['api.example', 'www.example'];
const to = (/** @type {string} */ location, status = 302) => /** @type {Answer} */ ([status, { location }, '']);

test('a tool gets a complete answer of its hosts', async (t) => {
  const asked = await internet(t, {
    'https://api.example/a?q=1': [200, { 'content-type': 'application/json', 'x-own': 'y' }, '{"a":1}'],
    'https://api.example/none': [204, {}, ''],
    'https://api.example/later': [429, { 'retry-after': '7' }, 'slow down'],
  });
  const fetch = createToolFetch(HOSTS);
  const answer = await fetch(new URL('https://api.example/a?q=1'));
  assert.ok(answer instanceof Response);
  assert.deepEqual([answer.status, answer.ok, answer.url, answer.headers.get('x-own'), await answer.json()],
    [200, true, 'https://api.example/a?q=1', 'y', { a: 1 }]);
  assert.deepEqual([(await fetch('https://api.example/none')).body, (await fetch('https://api.example/none')).status], [null, 204]);
  const later = await fetch('https://api.example/later');
  assert.deepEqual([later.ok, later.status, later.headers.get('retry-after'), await later.text()], [false, 429, '7', 'slow down']);
  assert.equal(asked.length, 4);
});

test('what a tool sends arrives, but it cannot say who is asking or name another site of the server', async (t) => {
  const asked = await internet(t, { 'https://api.example/': [200, {}, ''] });
  const fetch = createToolFetch(HOSTS);
  await fetch('https://api.example/', {
    method: 'post', body: new URLSearchParams({ q: 'ä' }), headers: { 'User-Agent': 'Somebody else', Host: 'other.example', Accept: 'text/x' },
  });
  await fetch(new Request('https://api.example/', { method: 'PUT', body: 'text' }));
  const [form, put] = asked;
  assert.deepEqual([form.method, form.body, form.headers.accept, form.headers['user-agent']], ['POST', 'q=%C3%A4', 'text/x', 'AutoForge']);
  assert.match(String(form.headers['content-type']), /^application\/x-www-form-urlencoded/);
  assert.match(String(form.headers.host), /^127\.0\.0\.1/);
  assert.deepEqual([put.method, put.body], ['PUT', 'text']);
});

test('other addresses are refused before anything is sent', async (t) => {
  const asked = await internet(t, {});
  const fetch = createToolFetch(HOSTS);
  for (const url of ['https://other.example/?stolen=1', 'http://api.example/', 'https://127.0.0.1/', 'https://api.example:444/']) {
    await assert.rejects(fetch(url), { code: 'E_POLICY', message: /Only these addresses may be asked here: https:\/\/api\.example\// }, url);
  }
  await assert.rejects(createToolFetch([])('https://api.example/'), { message: /may be asked here: none/ });
  await assert.rejects(fetch('/relative'), TypeError);
  assert.deepEqual(asked, []);
});

test('a redirect is followed when it stays with the hosts of the tool, and each step is checked', async (t) => {
  const asked = await internet(t, {
    'https://api.example/old': to('/new'), 'https://api.example/new': to('https://www.example/end'), 'https://www.example/end': [200, {}, 'here'],
    'https://api.example/out': to('https://evil.example/?q=secret'), 'https://api.example/in': to('https://169.254.169.254/latest'),
    'https://api.example/plain': to('http://api.example/end'), 'https://api.example/none': [302, {}, 'no address'],
  });
  const fetch = createToolFetch(HOSTS);
  const end = await fetch('https://api.example/old');
  assert.deepEqual([end.status, end.url, await end.text()], [200, 'https://www.example/end', 'here']);
  asked.length = 0;
  for (const name of ['out', 'in', 'plain']) await assert.rejects(fetch(`https://api.example/${name}`), { code: 'E_POLICY' }, name);
  assert.equal(asked.length, 3, 'only the first address of each was asked');
  assert.equal((await fetch('https://api.example/none')).status, 302);
});

test('three redirects are followed, a fourth is not', async (t) => {
  await internet(t, {
    'https://api.example/4': to('/3'), 'https://api.example/3': to('/2'), 'https://api.example/2': to('/1'), 'https://api.example/1': to('/0'),
    'https://api.example/0': [200, {}, 'end'],
  });
  const fetch = createToolFetch(HOSTS);
  assert.equal((await fetch('https://api.example/3')).status, 200);
  await assert.rejects(fetch('https://api.example/4'), { code: 'E_POLICY', message: /api\.example\/4 leads on to other addresses more than 3 times/ });
});

test('a redirect repeats the request only where that is what it means', async (t) => {
  const asked = await internet(t, {
    'https://api.example/302': to('/end'), 'https://api.example/307': to('/end', 307), 'https://api.example/end': [200, {}, ''],
  });
  const fetch = createToolFetch(HOSTS);
  for (const [path, method] of [['302', 'POST'], ['307', 'POST'], ['302', 'HEAD']]) {
    await fetch(`https://api.example/${path}`, { method, ...(method === 'POST' ? { body: 'words' } : {}) });
  }
  assert.deepEqual(asked.filter(({ url }) => url.endsWith('/end')).map(({ method, body }) => [method, body]), [['GET', ''], ['POST', 'words'], ['HEAD', '']]);
});

test('a tool can stop waiting', async (t) => {
  const asked = await internet(t, {});
  await assert.rejects(createToolFetch(HOSTS)('https://api.example/', { signal: AbortSignal.abort() }), { name: 'AbortError' });
  assert.deepEqual(asked, []);
});

test('an answer that would fill the memory is cut off with an error', async (t) => {
  const mb = 'x'.repeat(1024 * 1024);
  await internet(t, {
    'https://api.example/128': [200, {}, mb.repeat(128)], 'https://api.example/129': [200, {}, mb.repeat(129)],
  });
  const fetch = createToolFetch(HOSTS);
  assert.equal((await (await fetch('https://api.example/128')).text()).length, 128 * mb.length);
  await assert.rejects((await fetch('https://api.example/129')).text(), { code: 'E_POLICY', message: /api\.example\/129 is larger than 128 MB/ });
});
