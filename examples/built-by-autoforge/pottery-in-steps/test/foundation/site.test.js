// @ts-check
/** public/lib/site.js and the strict answers of public/lib/api.js in a browser. Without one this is skipped. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { openBrowser } from '../../lib/browser-testing.js';
import { serveFeatures } from '../../lib/features.js';
import { resetPassword } from '../../lib/reset-password.js';
import { startTestService } from '../../lib/testing.js';
import { tempDir } from './helper.js';

/** Written apart, so that nobody takes the texts below for imports of this file. */
const LOAD = 'import';
const page = (/** @type {string} */ script, /** @type {string} */ body) => `<!doctype html><html lang="en"><title>x</title>
<link rel="icon" href="data:,"><link rel="stylesheet" href="/style.css"><script type="module" src="/lib/site.js"></script>
<script type="module" src="/${script}"></script><nav id="site-nav"></nav>${body}</html>`;

/** @type {Record<string, string>} */
const FILES = {
  'public/style.css': '.grid { display: grid !important; } form { display: block; }',
  'public/index.html': page('main.js', '<h1>Shop</h1><p id="out"></p><button id="go">Go</button>'),
  'public/main.js': `${LOAD} { api } from './lib/api.js';
    const out = document.querySelector('#out');
    document.querySelector('#go').addEventListener('click', async () => {
      const answer = await api('GET', '/api/order');
      const copy = structuredClone(answer);
      answer.chosen = true;
      const { id, lines } = JSON.parse(JSON.stringify(answer));
      out.textContent = [id, lines.length, answer.lines[9], 'x' in answer, answer.chosen, Object.keys(copy)].join(' ');
      if (location.hash === '#wrong') out.textContent = answer.lines[0].prize;
      if (location.hash === '#hidden') try { answer.status; } catch { out.textContent = 'hidden'; }
      if (location.hash === '#list') out.textContent = (await api('GET', '/api/orders')).orders;
    });`,
  'public/admin.html': page('admin.js', `<main><h1>Orders</h1><section id="part" class="grid"><p id="list"></p>
    <button id="again">Again</button></section><p id="soon" hidden>soon</p></main>`),
  'public/admin.js': `${LOAD} { api } from './lib/api.js';
    ${LOAD} { ownerReady } from './lib/site.js';
    const show = async () => {
      await Promise.all([ownerReady(), ownerReady()]);
      document.querySelector('#list').textContent = 'total ' + (await api('GET', '/api/admin/orders')).total;
    };
    document.querySelector('#again').addEventListener('click', show);
    show();`,
  'public/chat.js': `${LOAD} { el } from './lib/api.js';
    document.body.append(el('p', { id: 'chat' }, 'Chat'));`,
  'public/broken.js': "throw new Error('this widget is broken');",
  'src/01-shop.js': `export const feature = {
    routes({ router }) {
      router.get('/api/order', () => ({ id: 5, lines: [{ price: 3 }] }));
      router.get('/api/orders', () => []);
      router.admin('GET', '/api/admin/orders', () => ({ total: 7 }));
    },
    pages: [{ address: '/', title: 'Shop' }, { address: '/admin.html', title: 'Orders', owner: true }],
    widgets: ['/chat.js'],
  };`,
};

/** @param {import('node:test').TestContext} t @param {Record<string, string>} [more] @param {Record<string, string>} [env] @param {string} [dataDir] */
async function open(t, more = {}, env = {}, dataDir = undefined) {
  const browser = await openBrowser(t);
  const dir = tempDir(t);
  const [folder, publicDir] = [path.join(dir, 'src'), path.join(dir, 'public')];
  fs.cpSync(path.join(import.meta.dirname, '..', '..', 'public', 'lib'), path.join(publicDir, 'lib'), { recursive: true });
  fs.mkdirSync(folder);
  for (const [name, text] of Object.entries({ ...FILES, ...more })) fs.writeFileSync(path.join(dir, name), text);
  const site = await startTestService((given) => serveFeatures({ ...given, folder, publicDir }), { env, dataDir });
  t.after(site.close);
  return { browser, site };
}

test('every page has the links of all features and their widgets; those of the owner only after the sign-in', async (t) => {
  const { browser, site } = await open(t);
  const visitor = await browser.open(site, '/index.html');
  await visitor.waitForText('#site-nav', 'Shop');
  assert.equal(await visitor.text('#site-nav'), 'Shop');
  assert.equal(await visitor.text('#site-nav [aria-current="page"]'), 'Shop');
  assert.equal(await visitor.text('#chat'), 'Chat');
  await visitor.open('/admin.html');
  await visitor.signInAsOwner();
  await visitor.waitForText('#site-nav', 'Shop Orders');
  await visitor.waitForText('#chat', 'Chat');
  await visitor.open('/');
  await visitor.click('#site-nav a', 'Orders');
  await visitor.waitForText('#list', 'total 7');
  await visitor.click('#site-sign-out');
  await visitor.waitForVisible('#owner-sign-in');
  assert.equal(await visitor.text('#site-nav'), 'Shop');
  assert.deepEqual(visitor.errors, []);
});

test('the page of the owner shows the form in place of its content, says what is wrong, and removes the form', async (t) => {
  const { browser, site } = await open(t);
  const owner = await browser.open(site, '/admin.html');
  await owner.waitForVisible('#owner-sign-in');
  assert.deepEqual([await owner.isVisible('#part'), await owner.isVisible('h1')], [false, true]);
  await owner.fill('#owner-password', 'not the password');
  await owner.click('#owner-sign-in button');
  await owner.waitForText('#owner-sign-in', 'This password is not correct.');
  assert.equal(await owner.isVisible('#part'), false);
  await owner.signInAsOwner();
  await owner.waitForText('#list', 'total 7');
  assert.deepEqual([await owner.isVisible('#owner-sign-in'), await owner.isVisible('#part'), await owner.isVisible('#soon')],
    [false, true, false]);
  await owner.click('#again');
  await owner.open('/admin.html');
  await owner.waitForText('#list', 'total 7');
  assert.equal(await owner.isVisible('#owner-sign-in'), false, 'a second visit asks nothing');
  assert.deepEqual(owner.errors, []);
});

test('signing out clears the screen, also when the session has ended by itself', async (t) => {
  const { browser, site } = await open(t);
  const owner = await browser.open(site, '/admin.html');
  await owner.signInAsOwner();
  await owner.waitForText('#list', 'total 7');
  await owner.click('#site-sign-out');
  await owner.waitForVisible('#owner-sign-in');
  assert.equal(await owner.isVisible('#part'), false);

  await owner.signInAsOwner();
  await owner.waitForText('#list', 'total 7');
  site.clock.advance(60 * 24 * 60 * 60_000);
  await owner.click('#site-sign-out');
  await owner.waitForVisible('#owner-sign-in');
  assert.deepEqual([await owner.isVisible('#part'), await owner.isVisible('#site-sign-out')], [false, false]);
  assert.deepEqual(owner.errors, []);
});

test('an owner who could not be signed out is told so', async (t) => {
  const { browser, site } = await open(t);
  const owner = await browser.open(site, '/admin.html');
  await owner.signInAsOwner();
  await owner.waitForText('#list', 'total 7');
  await site.close();
  await owner.click('#site-sign-out');
  await owner.waitForText('#site-nav', 'You are still signed in. The server cannot be reached.');
  await owner.click('#site-sign-out');
  assert.equal((await owner.text('#site-nav')).split('still signed in').length, 2, 'said once');
});

test('an owner with the printed password is asked to choose another one', async (t) => {
  const { browser, site } = await open(t, {}, { ADMIN_PASSWORD: '' });
  const printed = String(/sign-in: (\S+)/.exec(site.logs.join('\n'))?.[1]);
  const owner = await browser.open(site, '/admin.html');
  await owner.fill('#owner-password', printed);
  await owner.click('#owner-sign-in button');
  await owner.waitForText('#list', 'total 7'); // the page can be used all the same
  await owner.fill('#owner-current', printed);
  await owner.fill('#owner-new', 'short');
  await owner.click('#owner-new-password button');
  await owner.waitForText('#owner-new-password', 'Please use 8 to');
  await owner.fill('#owner-new', 'long enough');
  await owner.click('#owner-new-password button');
  await owner.waitForHidden('#owner-new-password');
  await owner.open('/admin.html');
  await owner.waitForText('#list', 'total 7');
  assert.deepEqual([await owner.isVisible('#owner-new-password'), owner.errors], [false, []]);
});

test('the link of a reset password leads to the first page of the owner, whatever its name', async (t) => {
  const dataDir = tempDir(t);
  const { browser, site } = await open(t, {}, {}, dataDir);
  const { token } = resetPassword(dataDir, { N: 1024, r: 8, p: 1 });
  const owner = await browser.open(site, `/lib/sign-in.html#${token}`);
  await owner.waitForText('#list', 'total 7');
  assert.deepEqual(owner.errors, []);
});

test('a broken widget is an error of the page and takes nothing else with it', async (t) => {
  const { browser, site } = await open(t, {
    'src/02-widgets.js': "export const feature = { widgets: ['/broken.js'] };",
    'src/03-more.js': "export const feature = { widgets: ['/last.js'] };", 'public/last.js': "document.querySelector('#out').textContent = 'the last one ran';",
  });
  const visitor = await browser.open(site, '/index.html');
  await visitor.waitForText('#chat', 'Chat');
  await visitor.waitForText('#out', 'the last one ran');
  assert.match(visitor.errors.join('\n'), /this widget is broken/);
  assert.equal(await visitor.text('#site-nav'), 'Shop');
});

test('a field that an answer does not have is an error that names those it has', async (t) => {
  const { browser, site } = await open(t);
  /** @param {string} hash */
  const click = async (hash) => {
    const visitor = await browser.open(site, `/index.html${hash}`);
    await visitor.click('#go');
    return { shown: await visitor.text('#out'), errors: visitor.errors };
  };
  assert.deepEqual(await click(''), { shown: '5 1 false true id,lines', errors: [] }, 'everything else is as usual');
  /** @type {[string, RegExp][]} */
  const cases = [
    ['#wrong', /an entry of the answer of GET \/api\/order has no field prize; it has: price/],
    ['#hidden', /the answer of GET \/api\/order has no field status; it has: id, lines/],
    ['#list', /the answer of GET \/api\/orders has no field orders; it is a list with 0 entries/],
  ];
  for (const [hash, message] of cases) {
    const { errors } = await click(hash);
    assert.equal(errors.length, 1, errors.join('\n'));
    assert.match(errors[0], message);
    assert.match(errors[0], /\(public\/main\.js:\d+:\d+\)$/, 'the place in the page, not in the foundation');
  }
});
