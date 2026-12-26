// @ts-check
/** The random id that every browser gets, and the header by which a page knows that it is under test. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { openBrowser } from '../../lib/browser-testing.js';
import { createLog } from '../../lib/log.js';
import { sha256 } from '../../lib/security.js';
import { createService, HttpError, reply } from '../../lib/service.js';
import { CookieJar } from '../../lib/testing.js';
import { start, tempDir } from './helper.js';

/** Tells the ids apart without sending them. @param {import('../../lib/service.js').Service} service */
const who = ({ router }) => {
  router.get('/api/who', ({ visitor }) => ({ visitor: sha256(visitor) }));
  router.get('/api/other', () => ({}));
};
const cookies = (/** @type {{ headers: any }} */ { headers }) => headers['set-cookie'] ?? [];

test('all requests of one browser have the same id, and another browser has another', async (t) => {
  const site = await start(t, who);
  const [ann, ben] = [new CookieJar(), new CookieJar()];
  const ask = async (/** @type {CookieJar | undefined} */ cookieJar) => (
    (await site.request('GET', '/api/who', { cookieJar })).json.visitor);
  const id = await ask(ann);
  assert.equal(await ask(ann), id);
  const others = [await ask(ben), await ask(undefined), await ask(undefined)];
  assert.equal(new Set([id, ...others]).size, 4);
});

test('the cookie is out of reach of scripts and other sites, and goes only over https when the site does', async (t) => {
  const site = await start(t, who);
  const [line] = cookies(await site.request('GET', '/api/who'));
  assert.match(line, /^visitor_\w{8}=[\w-]{22}; Path=\/; Max-Age=\d+; HttpOnly; SameSite=Lax$/);
  const [secure] = cookies(await site.request('GET', '/api/who', { headers: { 'x-forwarded-proto': 'https' } }));
  assert.match(secure, /; HttpOnly; SameSite=Lax; Secure$/);
});

test('an id that this service did not make is replaced, and one that it made is not sent again', async (t) => {
  const site = await start(t, who);
  const jar = new CookieJar();
  const { json } = await site.request('GET', '/api/who', { cookieJar: jar });
  assert.deepEqual(cookies(await site.request('GET', '/api/who', { cookieJar: jar })), []);
  const [name, id] = jar.header().split('=');
  assert.equal(json.visitor, sha256(id));
  for (const wrong of ['admin', '', `${id}x`, "' OR 1=1"]) {
    const answer = await site.request('GET', '/api/who', { headers: { cookie: `${name}=${encodeURIComponent(wrong)}` } });
    const [, made] = /=([\w-]{22});/.exec(cookies(answer)[0]) ?? [];
    assert.notEqual(made, wrong);
    assert.equal(answer.json.visitor, sha256(made));
  }
});

test('a page brings the id, so that two first requests of its scripts have one; nothing else is given it', async (t) => {
  const publicDir = tempDir(t);
  for (const name of ['index.html', 'main.js']) fs.writeFileSync(path.join(publicDir, name), 'x');
  const site = await start(t, who, { publicDir });
  for (const address of ['/', '/index.html?v=1']) {
    const page = await site.request('GET', address);
    assert.equal(cookies(page).length, 1, address);
    // A proxy that keeps the page would give the same id to everybody.
    assert.equal(page.headers['cache-control'], 'private, no-cache', address);
  }
  for (const address of ['/main.js', '/api/other', '/healthz']) {
    assert.deepEqual(cookies(await site.request('GET', address)), [], address);
  }
});

test('a script of a page cannot read the id, and the server gets it with every request', async (t) => {
  const browser = await openBrowser(t);
  const publicDir = tempDir(t);
  fs.writeFileSync(path.join(publicDir, 'index.html'), '<!doctype html><title>x</title><link rel="icon" href="data:,">'
    + '<script type="module" src="/main.js"></script><p id="seen"></p><p id="ids"></p>');
  fs.writeFileSync(path.join(publicDir, 'main.js'), `document.querySelector('#seen').textContent = '[' + document.cookie + ']';
    const ask = async () => (await (await fetch('/api/who')).json()).visitor;
    document.querySelector('#ids').textContent = (await Promise.all([ask(), ask()])).join(' ');`);
  const site = await start(t, who, { publicDir });
  const read = async () => {
    const page = await browser.open(site, '/index.html');
    await page.waitForText('#ids', /\w/);
    assert.equal(await page.text('#seen'), '[]');
    return (await page.text('#ids')).split(' ');
  };
  const [[a, b], [c]] = [await read(), await read()];
  assert.equal(a, b);
  assert.notEqual(a, c);
});

test('only a service under test says so, and a handler cannot say it', async (t) => {
  const claim = (/** @type {import('../../lib/service.js').Service} */ { router }) => (
    router.get('/api/claim', () => reply(200, {}, { 'x-under-test': '1' })));
  const site = await start(t, claim);
  assert.equal((await site.request('GET', '/api/claim')).headers['x-under-test'], '1');

  const service = createService({ dataDir: tempDir(t), env: {} }); // as server.js starts it
  t.after(service.close);
  claim(service);
  await new Promise((resolve) => { service.server.listen(0, '127.0.0.1', () => resolve(undefined)); });
  const { port } = /** @type {import('node:net').AddressInfo} */ (service.server.address());
  for (const address of ['/api/claim', '/healthz']) {
    const answer = await fetch(`http://127.0.0.1:${port}${address}`);
    assert.deepEqual([answer.status, answer.headers.get('x-under-test')], [200, null], address);
  }
});

/* ----------------------------------------------------------------------------------- the id is a secret */

/** A chat that is careless in every way, and careful in others. @param {import('../../lib/service.js').Service} service */
const chat = ({ router, db, log }) => {
  router.post('/api/posts', ({ body, visitor }) => {
    log.info(`new post of ${visitor}`, { visitor, by: `browser ${visitor}`, visitors: 12, others: [{ visitor_id: 'someone' }] });
    db.run('INSERT INTO posts (visitor, text) VALUES (?, ?)', visitor, body.text);
    return { saved: true };
  });
  router.get('/api/posts', () => db.all('SELECT * FROM posts'));
  router.get('/api/posts/safe', ({ visitor }) => db.all('SELECT text, visitor = ? AS mine FROM posts', visitor));
  router.get('/api/text', ({ visitor }) => `you are ${visitor}`);
  router.get('/api/bytes', ({ visitor }) => Buffer.from(`<p>${visitor}</p>`));
  router.get('/api/link', ({ visitor }) => reply(303, '', { Location: `/cart.html?of=${visitor}` }));
  router.get('/api/refused', ({ visitor }) => { throw new HttpError(404, `There is no cart of ${visitor}.`); });
  router.get('/api/echo', ({ query }) => query);
  router.admin('GET', '/api/admin/posts', () => db.all('SELECT visitor, text FROM posts'));
};
const POSTS = { migrations: ['CREATE TABLE posts (id INTEGER PRIMARY KEY, visitor TEXT NOT NULL, text TEXT NOT NULL) STRICT;'] };

test('an answer with the id of a visitor is not sent, neither to that visitor nor to a stranger', async (t) => {
  const site = await start(t, chat, POSTS);
  const [ann, ben] = [new CookieJar(), new CookieJar()];
  await site.request('POST', '/api/posts', { body: { text: 'Hi' }, cookieJar: ann });
  const id = ann.header().split('=')[1];
  /** @type {[string, CookieJar | undefined, RegExp][]} */
  const leaks = [
    ['/api/posts', ann, /contains the secret id of this visitor in the field "visitor", so it was not sent\. Use visitor only to find/],
    ['/api/posts', ben, /of another visitor in the field "visitor"/], ['/api/posts', undefined, /of another visitor/],
    ['/api/text', ann, /of this visitor, so/], ['/api/text', undefined, /of this visitor, so/],
    ['/api/bytes', ann, /of this visitor, so/], ['/api/link', ann, /of this visitor, so/], ['/api/refused', ann, /of this visitor/],
  ];
  for (const [address, cookieJar, message] of leaks) {
    const answer = await site.request('GET', address, { cookieJar });
    assert.equal(answer.status, 500, address);
    assert.ok(!(answer.text + answer.headers.location).includes(id), address);
    assert.match(String(site.logs.at(-1)), message, address);
  }
  assert.ok(!site.logs.join('').includes(id));

  assert.deepEqual((await site.request('GET', '/api/posts/safe', { cookieJar: ann })).json, [{ text: 'Hi', mine: 1 }]);
  assert.deepEqual((await site.request('GET', '/api/posts/safe', { cookieJar: ben })).json, [{ text: 'Hi', mine: 0 }]);
  // The owner may tell the entries of one visitor from those of another.
  assert.equal((await site.request('GET', '/api/admin/posts', await site.signInAsAdmin())).json[0].text, 'Hi');
  // Any code of the same form is no id, also when somebody sends it as one.
  const code = 'abcdefghijklmnopqrstuv';
  const name = ann.header().split('=')[0];
  await site.request('GET', '/api/who', { headers: { cookie: `${name}=${code}` } });
  assert.deepEqual((await site.request('GET', `/api/echo?code=${code}`)).json, { code });
});

test('a request that brings the id of a visitor is refused before a handler runs, wherever it stands', async (t) => {
  // From a review: a visitor wrote the own id into the guestbook, and from then on nobody else could read it.
  const handled = { count: 0 };
  const site = await start(t, (service) => {
    chat(service);
    const { router } = service;
    const count = () => { handled.count++; return {}; };
    router.post('/api/things/:id', count);
    router.get('/api/things/:id', count);
    router.admin('POST', '/api/admin/things', count);
  }, POSTS);
  const [ann, ben] = [new CookieJar(), new CookieJar()];
  for (const cookieJar of [ann, ben]) await site.request('POST', '/api/posts', { body: { text: 'Hi' }, cookieJar });
  const [[name, id], [, other]] = [ann, ben].map((jar) => jar.header().split('='));
  const form = { headers: { 'content-type': 'application/x-www-form-urlencoded' } };
  const encoded = [...id].map((sign) => `%${sign.charCodeAt(0).toString(16)}`).join('');
  /** @type {[string, string, import('../../lib/testing.js').RequestOptions][]} */
  const wrong = [
    ['POST', '/api/posts', { body: { text: id } }], ['POST', '/api/posts', { body: { text: other }, cookieJar: ann }],
    ['POST', '/api/posts', { body: { text: id }, cookieJar: ann }], ['POST', '/api/posts', { body: { text: `see x${id}y-_z.` } }],
    ['POST', '/api/posts', { body: { text: 'x', more: [{ deep: [id] }] } }], ['POST', '/api/posts', { body: { text: 'x', [id]: 1 } }],
    ['POST', '/api/posts', { body: `{"text":"\\u00${id.charCodeAt(0).toString(16)}${id.slice(1)}"}`, headers: { 'content-type': 'application/json' } }],
    ['POST', '/api/posts', { body: `text=a&text=${id}`, ...form }], ['POST', '/api/posts', { body: `text=${encoded}`, ...form }],
    ['POST', '/api/things/1', { body: {}, headers: { 'user-agent': id } }],
    ['POST', '/api/things/1', { body: {}, headers: { cookie: `${name}=${id}; theme=${id}` } }],
    ['POST', `/api/things/${id}`, { body: {} }], ['GET', `/api/things/${encoded}`, {}], ['GET', `/api/things/1?a=1&a=${id}`, {}],
    ['GET', `/api/things/1?q=${encoded}`, {}], ['POST', '/api/admin/things', { ...await site.signInAsAdmin(), body: { of: id } }],
  ];
  for (const [i, [method, address, options]] of wrong.entries()) {
    const answer = await site.request(method, address, { ip: `203.0.113.${i}`, ...options });
    assert.equal(answer.status, 400, `${i} ${method} ${address}`);
    assert.doesNotMatch(answer.text, /visitor|secret|\bid\b|cookie/i);
    assert.ok(!answer.text.includes(id));
  }
  assert.equal(handled.count, 0);
  assert.ok(!site.logs.join('').includes(id) && !site.logs.join('').includes(other));
  assert.equal(site.logs.filter((line) => line.includes('POST /api/posts: refused, because the request contains the secret id')).length, 1);

  // Everybody still reads what was written, and what only looks like an id is a text like any other.
  const code = 'abcdefghijklmnopqrstuv';
  for (const text of [code, `${id.slice(0, 21)} ${id.slice(21)}`, 'x'.repeat(5000), 'Übung 🙂']) {
    assert.equal((await site.request('POST', '/api/posts', { body: { text }, cookieJar: ann })).status, 200, text);
  }
  const { status, json } = await site.request('GET', '/api/posts/safe', { cookieJar: ben });
  assert.deepEqual([status, json.length], [200, 6]);
  assert.equal((await site.request('POST', '/api/things/7?q=x', { body: { a: null, b: [1, true] }, cookieJar: ann })).status, 200);
});

test('in a test such an answer fails the request with its cause', async (t) => {
  const site = await start(t, chat, { ...POSTS, quiet: false });
  t.mock.method(process.stderr, 'write', () => true);
  await assert.rejects(site.request('GET', '/api/text'),
    /GET \/api\/text: the service failed[^]*Use visitor only to find the visitor's own rows; never send it/);
});

test('the log hides the id by its name and by its value, and nothing that only sounds like it', async (t) => {
  const site = await start(t, chat, POSTS);
  const cookieJar = new CookieJar();
  await site.request('POST', '/api/posts', { body: { text: 'Hi' }, cookieJar });
  const line = String(site.logs.find((one) => one.includes('new post')));
  assert.ok(line.endsWith('INFO  new post of [hidden] {"visitor":"[hidden]","by":"browser [hidden]","visitors":12,'
    + '"others":[{"visitor_id":"[hidden]"}]}\n'), line);
  /** @type {string[]} */
  const lines = [];
  createLog({ write: (one) => lines.push(one) }).info('outside of a request', { visitor: 'x' });
  assert.match(lines[0], /outside of a request \{"visitor":"\[hidden\]"\}/);
});
