// @ts-check
/** The random id that every browser gets, and the header by which a page knows that it is under test. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { openBrowser } from '../../lib/browser-testing.js';
import { createService, reply } from '../../lib/service.js';
import { CookieJar } from '../../lib/testing.js';
import { start, tempDir } from './helper.js';

/** @param {import('../../lib/service.js').Service} service */
const who = ({ router }) => {
  router.get('/api/who', ({ visitor }) => ({ visitor }));
  router.get('/api/other', () => ({}));
};
const cookies = (/** @type {{ headers: any }} */ { headers }) => headers['set-cookie'] ?? [];

test('all requests of one browser have the same id, and another browser has another', async (t) => {
  const site = await start(t, who);
  const [ann, ben] = [new CookieJar(), new CookieJar()];
  const ask = async (/** @type {CookieJar | undefined} */ cookieJar) => (
    (await site.request('GET', '/api/who', { cookieJar })).json.visitor);
  const id = await ask(ann);
  assert.match(id, /^[\w-]{22}$/);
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
  const name = jar.header().split('=')[0];
  for (const wrong of ['admin', '', `${json.visitor}x`, "' OR 1=1"]) {
    const answer = await site.request('GET', '/api/who', { headers: { cookie: `${name}=${encodeURIComponent(wrong)}` } });
    assert.match(answer.json.visitor, /^[\w-]{22}$/);
    assert.notEqual(answer.json.visitor, wrong);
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
