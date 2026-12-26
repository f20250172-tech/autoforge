// @ts-check
/** lib/features.js: what src/app.js makes of the files in src/features/, and what it says about a wrong one. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { loadFeatures, serveFeatures } from '../../lib/features.js';
import { startTestService } from '../../lib/testing.js';
import { tempDir } from './helper.js';

const TABLE = (/** @type {string} */ name) => (
  `'CREATE TABLE ${name} (id INTEGER PRIMARY KEY, created_at INTEGER NOT NULL) STRICT;'`);

/**
 * A folder with modules and pages, as the parts of a project.
 * @param {import('node:test').TestContext} t
 * @param {Record<string, string>} modules code by file name @param {string[]} [files] in public/
 */
function project(t, modules, files = ['index.html', 'orders.html', 'admin.html', 'chat.js']) {
  const dir = tempDir(t);
  const [folder, publicDir] = ['features', 'public'].map((name) => path.join(dir, name));
  for (const [name, text] of Object.entries(modules)) write(path.join(folder, name), text);
  for (const name of files) write(path.join(publicDir, name), '<!doctype html><title>x</title>');
  return { dir, folder, publicDir };
}

/** @param {string} file @param {string} text */
function write(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

/**
 * @param {import('node:test').TestContext} t @param {ReturnType<typeof project>} places
 * @param {Parameters<typeof startTestService>[1]} [options]
 */
async function serve(t, { folder, publicDir }, options) {
  const site = await startTestService(({ dataDir, env }) => serveFeatures({ dataDir, env, folder, publicDir }), options);
  t.after(site.close);
  return site;
}

test('without a feature the foundation starts and is served', async (t) => {
  const site = await serve(t, { dir: '', folder: path.join(tempDir(t), 'none'), publicDir: tempDir(t) });
  assert.equal((await site.request('GET', '/healthz')).json.ok, true);
  assert.deepEqual((await site.request('GET', '/api/site')).json, { signedIn: false, pages: [], widgets: [] });
  assert.equal((await site.request('GET', '/api/admin/me', await site.signInAsAdmin())).status, 200);
});

test('features are put together in order of their numbers, and a later one uses the table of an earlier one', async (t) => {
  const site = await serve(t, project(t, {
    '02-orders.js': `export const feature = {
      migrations: [\`CREATE TABLE orders (id INTEGER PRIMARY KEY, customer INTEGER NOT NULL REFERENCES customers (id),
        created_at INTEGER NOT NULL) STRICT; INSERT INTO orders (customer, created_at) SELECT id, 1 FROM customers;\`],
      routes({ router, db }) { router.get('/api/orders', () => db.all('SELECT customer FROM orders')); },
      pages: [{ address: '/orders.html', title: 'Order' }, { address: '/admin.html', title: 'All orders', owner: true }],
      widgets: ['/chat.js'],
    };`,
    '01-customers.js': `export const feature = {
      migrations: [${TABLE('customers')}, 'INSERT INTO customers (id, created_at) VALUES (7, 1);'],
      async routes({ router }, env) { await null; router.get('/api/env', () => ({ country: env.DEFAULT_COUNTRY })); },
      pages: [{ address: '/', title: 'Welcome' }], widgets: ['/chat.js'],
    };
    export const helper = () => 1;`,
    'notes.txt': 'not code',
  }), { env: { DEFAULT_COUNTRY: '49' } });
  assert.deepEqual((await site.request('GET', '/api/orders')).json, [{ customer: 7 }]);
  assert.equal((await site.request('GET', '/api/env')).json.country, '49');
  const pagesFor = async (options = {}) => {
    const { json } = await site.request('GET', '/api/site', options);
    assert.deepEqual(json.widgets, ['/chat.js'], 'once, although two features name it');
    return json.pages.map((/** @type {{ title: string }} */ page) => page.title);
  };
  assert.deepEqual(await pagesFor(), ['Welcome', 'Order'], 'a stranger does not hear of the pages of the owner');
  assert.deepEqual(await pagesFor(await site.signInAsAdmin()), ['Welcome', 'Order', 'All orders']);
});

test('a wrong module stops the start with the file and what to write', async (t) => {
  /** @param {string} members */
  const feature = (members) => `export const feature = { ${members} };`;
  /** @type {[Record<string, string>, RegExp][]} */
  const cases = [
    [{ '01-a.js': feature(''), '01-b.js': feature('') },
      /src\/features\/01-a\.js and src\/features\/01-b\.js have the same number 01\. Give the newer one the next free/],
    [{ 'orders.js': feature('') }, /src\/features\/orders\.js needs another name: two digits.*02-orders\.js/],
    [{ 'orders/02-a.js': feature('') }, /src\/features\/orders\/02-a\.js needs another name/],
    [{ '01-a.js': 'export const migrations = [];' },
      /01-a\.js does not export "feature" \(it exports: migrations\)\. Write: export const feature = \{ migrations/],
    [{ '01-a.js': 'export const feature = () => {};' }, /must export "feature" as an object\. Write: export const/],
    [{ '01-a.js': feature('route() {}') }, /has the member "route", which nothing uses\. It can have: migrations, routes,/],
    [{ '01-a.js': feature('routes: []') }, /feature\.routes must be a function\. Write routes\(\{ router, db \}, env\)/],
    [{ '01-a.js': feature(`migrations: ${TABLE('a')}`) }, /feature\.migrations must be a list\. Write migrations: \[SQL\]/],
    [{ '01-a.js': feature('migrations: [undefined]') }, /feature\.migrations holds undefined\. Write SQL texts/],
    [{ '01-a.js': feature("pages: ['/orders.html']") }, /feature\.pages holds "\/orders\.html"\. Write \{ address:/],
    [{ '01-a.js': feature("pages: [{ address: '/orders.html', titel: 'x' }]") }, /has the member "titel".*address, title, owner/],
    [{ '01-a.js': feature("pages: [{ address: '/orders.html' }]") }, /'\/orders\.html' needs a title.*title: 'Order'/],
    [{ '01-a.js': feature("pages: [{ address: '/none.html', title: 'x' }]") },
      /names '\/none\.html', but there is no file public\/none\.html\. Write that file, or take the address out/],
    [{ '01-a.js': feature("pages: [{ address: 'orders.html', title: 'x' }]") }, /is no address of a file in public\//],
    [{ '01-a.js': feature("pages: [{ address: '/../x.html', title: 'x' }]") }, /is no address of a file in public\//],
    [{ '01-a.js': feature("pages: [{ address: '/orders.html', title: 'x', owner: 'yes' }]") }, /must be true or false/],
    [{ '01-a.js': feature("widgets: ['/none.js']") }, /feature\.widgets names '\/none\.js', but there is no file/],
    [{ '01-a.js': feature("pages: [{ address: '/', title: 'A' }]"), '02-b.js': feature("pages: [{ address: '/index.html', title: 'B' }]") },
      /02-b\.js: the page '\/index\.html' is in feature\.pages of src\/features\/01-a\.js already/],
    [{ '01-a.js': "import '../nothing.js';" }, /src\/features\/01-a\.js cannot be loaded: Cannot find module/],
    [{ '01-a.js': feature("routes({ router }) { router.get('/api/site', () => 1); }") },
      /src\/features\/01-a\.js: The route GET \/api\/site exists already/],
    [{ '01-a.js': feature("migrations: ['CREATE TABEL x;']") }, /Migration 1 of src\/features\/01-a\.js failed/],
  ];
  for (const [modules, message] of cases) {
    await assert.rejects(serve(t, project(t, modules)), (/** @type {Error} */ err) => {
      assert.match(err.message, message);
      return true;
    });
  }
});

test('a feature that is added later never changes the numbers of older migrations', async (t) => {
  const dataDir = tempDir(t);
  const start = async (/** @type {Record<string, string>} */ modules) => {
    const site = await serve(t, project(t, modules), { dataDir });
    await site.close();
  };
  const list = (/** @type {string[]} */ ...names) => `export const feature = { migrations: [${names.map(TABLE).join(', ')}] };`;
  await start({ '02-orders.js': list('orders') });
  await start({ '01-customers.js': list('customers'), '02-orders.js': list('orders') });
  await start({ '01-customers.js': list('customers', 'towns'), '02-orders.js': list('orders', 'lines'), '03-chat.js': list('chat') });
  // The name of a file may change: the number says which feature it is.
  await start({ '01-people.js': list('customers', 'towns'), '02-orders.js': list('orders', 'lines') });
  await assert.rejects(start({ '01-people.js': list('customers', 'towns'), '02-orders.js': list('orders', 'items') }),
    /Migration 2 of src\/features\/02-orders\.js has already run on this database/);
});

test('a feature cannot see that it is tested', async (t) => {
  const site = await serve(t, project(t, { '01-a.js': `export const feature = { routes({ router }, env) {
    router.get('/api/names', () => ({ symbols: Object.getOwnPropertySymbols(env).length, has: 'TRUST_PROXY' in env }));
  } };` }));
  assert.deepEqual((await site.request('GET', '/api/names')).json, { symbols: 0, has: true });
});

test('the modules of this project are in order', async () => {
  const numbers = (await loadFeatures()).map((feature) => feature.number);
  assert.deepEqual(numbers, [...numbers].sort());
});
