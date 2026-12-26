// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mapText, readMap } from '../../../../src/builder/steps/map.js';
import { digestsOf } from '../../../../src/builder/foundation.js';
import { loadStarters } from '../../../../src/builder/starters.js';
import { useTempDir } from '../../../helpers/tmp.js';

const FIXTURES = fileURLToPath(new URL('../../../fixtures/starters/', import.meta.url));
const FEATURE = `const SQL = 'CREATE TABLE products (id INTEGER PRIMARY KEY, title TEXT NOT NULL, cents INTEGER NOT NULL) STRICT';
export function productById(db, id) {
  return db.get('SELECT id, title FROM products WHERE id = ?', id);
}
export const feature = { migrations: [SQL], routes({ router, db }) { router.get('/api/products', () => db.all('SELECT id, title FROM products')); } };
`;
/** @type {any} */
const KEPT = [{ id: 'F1', number: 1, title: 'Products', description: 'The things on sale.', statements: [], files: { added: ['src/features/01-products.js'], changed: [] } }];

/** @param {import('node:test').TestContext} t @param {string} module */
function project(t, module) {
  const dir = useTempDir(t);
  const stack = /** @type {import('../../../../src/builder/stacks.js').Stack} */ (loadStarters(FIXTURES).find(({ id }) => id === 'tiny-grow'));
  const files = stack.scaffold({ name: 'Shop', slug: 'shop', spec: /** @type {any} */ ({ summary: 'A shop.' }) });
  for (const [name, text] of Object.entries({ ...files, 'src/features/01-products.js': module, 'test/01-products.test.js': '// a test' })) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
  /** @type {string[]} */
  const log = [];
  return { dir, log, env: { projectDir: dir, stack, foundation: digestsOf(files), log: (/** @type {string} */ _level, /** @type {string} */ text) => log.push(text) } };
}

test('the map has the real columns, the recorded answers and the exports of the modules that exist', async (t) => {
  const { dir, env, log } = project(t, FEATURE);
  const recordDir = path.join(dir, '..', `${path.basename(dir)}-record`);
  t.after(() => fs.rmSync(recordDir, { recursive: true, force: true }));
  fs.mkdirSync(recordDir);
  fs.writeFileSync(path.join(recordDir, '1.jsonl'), `${JSON.stringify({ method: 'GET', pattern: '/api/products', status: 200, fields: '[{ id, title }]', takes: '{ page }' })}\n`);
  const map = await readMap(env, { kept: KEPT, recordDir });
  assert.deepEqual([map.problem, log], ['', []]);
  assert.equal(mapText(map, 6000), `MODULES
src/features/01-products.js: Products. The things on sale. exports: function productById(db, id) ; feature
TABLES (SQLite; exactly these columns)
products(id, title, cents)
ROUTES (with the names of the fields that they take and answer)
GET /api/products takes { page } → [{ id, title }]
TESTS (finished, never changed)
test/01-products.test.js`);
});

test('a project that does not start is described by its modules, and the log says so', async (t) => {
  const { env, log } = project(t, FEATURE.replace('CREATE TABLE', 'CREATE TABEL'));
  const map = await readMap(env, { kept: KEPT });
  assert.match(map.problem, /cannot be described/);
  assert.equal(log.length, 1);
  assert.match(mapText(map, 6000), /^MODULES\nsrc\/features\/01-products\.js[^\n]*\nTESTS/);
});

/** @type {import('../../../../src/builder/steps/map.js').ProjectMap} */
const MAP = {
  modules: [{ path: 'src/features/01-a.js', about: '', exports: ['feature'] }], tables: [{ name: 'a', columns: ['id', 'name'] }],
  routes: [{ method: 'GET', pattern: '/api/a', admin: true, takes: '{ q }', answer: '[{ id }]' }, { method: 'POST', pattern: '/api/admin/login', admin: false, answer: '' }, { method: 'GET', pattern: '/api/site', admin: false, answer: '{ pages }' }],
  pages: [{ address: '/a.html', title: 'All of A', owner: true, ids: ['list', 'form'], fields: [], scripts: ['/lib/site.js', '/a.js'] }],
  others: ['public/a.js', 'public/style.css'], tests: ['test/01-a.test.js'], problem: '',
};

test('a route is shown with what it takes, and one of an older foundation without', () => {
  const route = { method: 'PUT', pattern: '/api/admin/dates', admin: true, takes: '{ dates: [{ dateLabel, capacity }] }', answer: '{ saved }' };
  const text = (/** @type {any} */ one) => mapText({ ...MAP, routes: [one] }, 6000);
  assert.match(text(route), /^owner: PUT \/api\/admin\/dates takes \{ dates: \[\{ dateLabel, capacity \}\] \} → \{ saved \}$/m);
  assert.match(text({ ...route, answer: '' }), /^owner: PUT \/api\/admin\/dates takes \{ dates: \[\{ dateLabel, capacity \}\] \}$/m);
  for (const takes of ['', undefined]) assert.match(text({ ...route, takes }), /^owner: PUT \/api\/admin\/dates → \{ saved \}$/m);
});

test('at the limit everything is shown; one character less costs the ids, then the titles, then the tests, never a table or route', () => {
  const full = mapText(MAP, 6000);
  assert.match(full, /\/a\.html "All of A" \(owner\) script \/a\.js ids: list, form/);
  assert.match(full, /of the foundation: GET \/api\/site → \{ pages \}/);
  assert.doesNotMatch(full, /login/);
  assert.match(full, /OTHER FILES OF THE PAGES\npublic\/style\.css\n/);
  assert.equal(mapText(MAP, full.length), full);
  const noIds = mapText(MAP, full.length - 1);
  assert.deepEqual([/ids:/.test(noIds), /All of A/.test(noIds)], [false, true]);
  const noTitles = mapText(MAP, noIds.length - 1);
  assert.deepEqual([/All of A/.test(noTitles), /TESTS/.test(noTitles)], [false, true]);
  const least = mapText(MAP, 1);
  for (const kept of ['src/features/01-a.js: exports: feature', 'a(id, name)', 'owner: GET /api/a takes { q } → [{ id }]', '/a.html (owner)']) assert.ok(least.includes(kept), kept);
  assert.equal(mapText({ modules: [], tables: [], routes: [], pages: [], others: [], tests: [], problem: '' }, 6000), '');
});
