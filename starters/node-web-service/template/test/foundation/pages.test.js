// @ts-check
/** public/lib/api.js without a browser: the few parts of a page that it uses are played by small stand-ins. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { CookieJar } from '../../lib/testing.js';
import { start } from './helper.js';

class Node {
  /** @type {any[]} */ children = [];
  /** @type {Record<string, any>} */ attributes = {};
  /** @type {Record<string, any>} */ listeners = {};
  style = {};
  /** @param {string} tag */
  constructor(tag) { this.tag = tag; }
  /** @param {any} child */
  append(child) { this.children.push(child); }
  /** @param {string} name @param {any} value */
  setAttribute(name, value) { this.attributes[name] = value; }
  /** @param {string} name @param {any} fn */
  addEventListener(name, fn) { this.listeners[name] = fn; }
}

/** @type {any} */
const page = globalThis;
page.Node = Node;
page.document = { createElement: (/** @type {string} */ tag) => new Node(tag) };
page.location = { href: 'https://site.example/admin/' };

/** A fresh copy of the script, as after loading a page. @returns {Promise<any>} */
const load = () => import(`../../public/lib/api.js?${Math.random()}`);

/** Send what the page sends to a real service. @param {import('node:test').TestContext} t @param {any} site */
function connect(t, site) {
  const cookieJar = new CookieJar();
  /** @type {string[]} */
  const sent = [];
  t.mock.method(globalThis, 'fetch', async (/** @type {string} */ path, /** @type {any} */ options) => {
    sent.push(`${options.method} ${path}`);
    const { status, text } = await site.request(options.method, path,
      { body: options.body, headers: options.headers, cookieJar });
    return new Response(status === 204 ? null : text, { status });
  });
  return sent;
}

test('elements are built from text, attributes and lists', async () => {
  const { el } = await load();
  const click = () => {};
  const node = el('ul', { class: 'notes', onclick: click, hidden: false, title: null, 'aria-busy': true },
    [1, 2].map((n) => el('li', n)), null, false, 'text');
  assert.deepEqual([node.attributes, node.listeners], [{ class: 'notes', 'aria-busy': '' }, { click }]);
  assert.equal(node.hidden, false);
  assert.deepEqual(node.children.map((/** @type {any} */ c) => c.tag ?? c), ['li', 'li', 'text']);
  assert.deepEqual(el('p', 'no attributes').children, ['no attributes']);
});

test('an empty text for disabled, checked, selected and hidden means yes, as in HTML', async () => {
  const { el } = await load();
  for (const name of ['disabled', 'checked', 'selected', 'hidden']) {
    const read = (/** @type {any} */ value) => el('option', { [name]: value })[name];
    assert.deepEqual([read(''), read(true), read(false), read(null), read(undefined)], [true, true, false, undefined, undefined], name);
  }
  assert.equal(el('option', { value: '' }).value, '', 'the value of an option can be empty');
});

test('the names of properties that people know from scripts mean what they expect', async () => {
  const { el } = await load();
  const label = el('label', { htmlFor: 'name', className: 'wide' }, 'Name');
  assert.deepEqual(label.attributes, { for: 'name', class: 'wide' });
  const node = el('p', { textContent: '<b>5 < 6</b>' }, el('b', 'x'));
  assert.deepEqual([node.attributes, node.children[0], node.children[1].tag], [{}, '<b>5 < 6</b>', 'b']);
  assert.deepEqual(el('p', { innerText: 0 }).children, ['0']);
  assert.deepEqual(el('p', { textContent: null }).children, []);
});

test('typed text never becomes HTML, a script or a dangerous link', async () => {
  const { el } = await load();
  assert.deepEqual(el('p', {}, '<img src=x onerror=alert(1)>').children, ['<img src=x onerror=alert(1)>']);
  for (const attributes of [{ innerHTML: '<b>' }, { outerHTML: '' }, { srcdoc: '<b>' }, { onclick: 'alert(1)' }]) {
    assert.throws(() => el('p', attributes), TypeError);
  }
  for (const href of ['javascript:alert(1)', ' JaVaScRiPt:alert(1)', 'java\nscript:alert(1)', 'data:text/html,x',
      'vbscript:x']) {
    assert.equal(el('a', { href }).attributes.href, '#', href);
  }
  for (const href of ['page.html', '/a?b=1#c', 'https://a.example', 'mailto:a@example.com', 'tel:+44', '#top',
      '?page=2']) {
    assert.equal(el('a', { href }).attributes.href, href);
  }
});

test('an error of the server arrives with message, status and fields', async (t) => {
  const { api } = await load();
  const site = await start(t);
  connect(t, site);
  await assert.rejects(api('post', '/api/admin/login', { password: '' }), {
    status: 400, message: 'Please check the marked fields.', fields: { password: 'Please enter your password.' },
  });
  assert.deepEqual(await api('GET', '/healthz'), { ok: true });
});

test('after signing in changes carry the token, also when the page is loaded again', async (t) => {
  const site = await start(t, ({ router }) => router.admin('DELETE', '/api/admin/notes/:id', () => {}));
  const sent = connect(t, site);
  const first = await load();
  await first.api('POST', '/api/admin/login', { password: site.adminPassword });
  assert.equal(await first.api('DELETE', '/api/admin/notes/1'), null);
  assert.equal(sent.length, 2, 'the token of the sign-in was used');
  const again = await load();
  await again.api('DELETE', '/api/admin/notes/2');
  assert.deepEqual(sent.slice(2), ['DELETE /api/admin/notes/2', 'GET /api/admin/me', 'DELETE /api/admin/notes/2']);
});

test('without a connection the visitor reads what to do', async (t) => {
  const { api } = await load();
  t.mock.method(globalThis, 'fetch', async () => { throw new TypeError('fetch failed'); });
  await assert.rejects(api('GET', '/api/x'), { status: 0, fields: {}, message: /check your connection/ });
});

test('an answer that is no JSON, such as the page of a proxy, is still a readable error', async (t) => {
  const { api } = await load();
  t.mock.method(globalThis, 'fetch', async () => new Response('<html>Bad gateway</html>', { status: 502 }));
  await assert.rejects(api('GET', '/api/x'), { status: 502, message: 'The server reported an error (502).' });
});
