// @ts-check
import assert from 'node:assert/strict';
import http from 'node:http';
import { test } from 'node:test';
import { readPage } from '../html.js';
import { tools } from '../index.js';

/** @typedef {string | { status?: number, headers?: Record<string, string>, body?: string, hang?: boolean }} Route */

const page = (/** @type {string} */ body) => (
  `<!doctype html><html><head><title>T</title></head><body>${body}</body></html>`
);

/**
 * @param {import('node:test').TestContext} t
 * @param {Record<string, Route>} routes
 */
async function serve(t, routes) {
  /** @type {string[]} */
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push(req.url ?? '');
    const route = routes[req.url ?? ''];
    if (route === undefined) {
      res.writeHead(404, { 'content-type': 'text/html' }).end('nope');
      return;
    }
    const { status = 200, headers = {}, body = '', hang = false } = typeof route === 'string' ? { body: route } : route;
    if (hang) return;
    res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', ...headers }).end(body);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
  return { base: `http://127.0.0.1:${port}`, requests };
}

test('a healthy site has no problems', async (t) => {
  const { base, requests } = await serve(t, {
    '/': page('<a href="/about?a=1&amp;b=2">About</a><a href="mailto:x@y.z">m</a><a href="#top">t</a><img src="/i.png">'
      + '<a href="https://example.invalid/">elsewhere</a>'
      + '<link rel="stylesheet" href="s.css"><script src="/a.js"></script>'),
    '/about?a=1&b=2': page('<a href="/">Home</a>'),
    '/i.png': { headers: { 'content-type': 'image/png' } },
    '/s.css': { headers: { 'content-type': 'text/css' } },
    '/a.js': { headers: { 'content-type': 'text/javascript' } },
  });
  assert.deepEqual(await tools.check({ baseUrl: base }), { pagesChecked: 2, ok: true, complete: true, problems: [] });
  assert.equal(new Set(requests).size, requests.length, 'nothing is requested twice');
  assert.equal(requests.length, 5);
});

test('reports broken pages, links, assets, missing titles and duplicate ids', async (t) => {
  const { base } = await serve(t, {
    '/': page('<a href="/gone">x</a><a href="/error">x</a><script src="/no.js"></script><img src="/no.png">'
      + '<link rel="stylesheet" href="/no.css"><a href="/untitled">x</a><p id="a"></p><p id="a"></p><p id="b"></p>'
      + '<a href="http://[bad">x</a>'),
    '/error': { status: 500 },
    '/untitled': '<html><head><title> </title></head><svg><title>icon</title></svg></html>',
  });
  const result = await tools.check({ baseUrl: base });
  assert.equal(result.ok, false);
  const seen = result.problems.map((p) => `${p.url.replace(base, '')} ${p.problem}`).sort();
  assert.deepEqual(seen, [
    '/ duplicate id "a"',
    '/ invalid URL in a link: http://[bad',
    '/error broken link: HTTP 500 (found on /)',
    '/gone broken link: HTTP 404 (found on /)',
    '/no.css broken style: HTTP 404 (found on /)',
    '/no.js broken script: HTTP 404 (found on /)',
    '/no.png broken image: HTTP 404 (found on /)',
    '/untitled the page has no <title>',
  ]);
});

test('follows redirects inside the site only', async (t) => {
  const other = await serve(t, { '/': page('other') });
  const { base } = await serve(t, {
    '/': page('<a href="/old">1</a><a href="/away">2</a><a href="/loop">3</a>'
      + '<a href="/nowhere">4</a><a href="/stale">5</a>'),
    '/old': { status: 301, headers: { location: '/new' } },
    '/new': '<p>no title</p>',
    '/away': { status: 302, headers: { location: `${other.base}/` } },
    '/loop': { status: 302, headers: { location: '/loop' } },
    '/nowhere': { status: 302 },
    '/stale': { status: 302, headers: { location: '/missing' } },
  });
  const { problems } = await tools.check({ baseUrl: base });
  assert.deepEqual(problems.map((p) => `${p.url.replace(base, '')} ${p.problem}`).sort(), [
    '/loop broken link: more than 5 redirects (found on /)',
    '/new the page has no <title>',
    '/nowhere broken link: HTTP 302 without a usable Location (found on /)',
    '/stale broken link: HTTP 404 at /missing (found on /)',
  ]);
  assert.deepEqual(other.requests, [], 'another origin is never contacted');
});

test('stops at maxPages but still notices broken links', async (t) => {
  /** @type {Record<string, Route>} */
  const routes = { '/': page('<a href="/p1">n</a><a href="/gone">x</a>') };
  for (let i = 1; i < 50; i++) routes[`/p${i}`] = page(`<a href="/p${i + 1}">n</a>`);
  const { base, requests } = await serve(t, routes);
  const result = await tools.check({ baseUrl: base, maxPages: 3 });
  assert.equal(result.complete, false);
  assert.ok(result.pagesChecked <= 3);
  assert.ok(requests.length < 10);
  assert.ok(result.problems.some((p) => p.url.endsWith('/gone')));
});

test('unreachable and hanging sites are problems, not exceptions', async (t) => {
  const { base } = await serve(t, { '/': { hang: true } });
  const slow = await tools.check({ baseUrl: base, timeoutMs: 150 });
  assert.equal(slow.ok, false);
  assert.match(slow.problems[0].problem, /within 150 ms/);
  const dead = await tools.check({ baseUrl: 'http://127.0.0.1:1/' });
  assert.equal(dead.pagesChecked, 0);
  assert.equal(dead.problems.length, 1);
});

test('refuses anything but this computer unless allowed', async () => {
  for (const baseUrl of [
    'http://example.com/', 'http://169.254.169.254/', 'http://127.0.0.1.example.com/', 'http://localhost@example.com/',
    'file:///etc/passwd', 'nonsense', '',
  ]) {
    await assert.rejects(tools.check({ baseUrl }), TypeError, baseUrl);
  }
});

test('the scanner copes with awkward markup', () => {
  const info = readPage(`<!-- <a href="/comment"> --><TITLE>x</TITLE>
    <script>var s = '<a href="/in-script" id="s">';</script><a title="a > b" HREF='/one'>1</a><a href=/two>2</a>
    <template><i id="s"></i><i id="s"></i></template><textarea><a href="/text"></textarea>
    <img srcset="/a.png 1x, /b,c.png 2x"> 1 < 2 <br/><a href="/unclosed`);
  assert.equal(info.hasTitle, true);
  assert.deepEqual(info.links, ['/one', '/two']);
  assert.deepEqual(info.assets.map((a) => a.url), ['/a.png', '/b,c.png']);
  assert.deepEqual(info.duplicateIds, []);
});

test('the scanner stays fast on hostile input', () => {
  const started = performance.now();
  for (const piece of ['<', '<a', '<a "', '<!--', '<a b=\'', '<title>', '<a =', '</']) readPage(piece.repeat(300_000));
  assert.ok(performance.now() - started < 10_000);
});
