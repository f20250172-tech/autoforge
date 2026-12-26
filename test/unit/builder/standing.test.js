// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { notCalledByPages } from '../../../src/builder/standing.js';
import { useTempDir } from '../../helpers/tmp.js';

const EXAMPLE = fileURLToPath(new URL('../../../starters/node-web-service/', import.meta.url));

/** @param {string} dir @param {Record<string, string>} files */
function write(dir, files) {
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
}
/** @param {string} title @param {string[]} added @param {'kept' | 'missing'} [state] @returns {any} */
const growthWith = (title, added, state = 'kept') => ({ features: [{ id: 'F1', number: 1, title, state, statements: [], files: { added, changed: [] } }] });
const MODULE = 'src/features/01-workshops.js';
const GROWTH = growthWith('Sign-up page', [MODULE]);
/** The third real build in steps: the page of the owner is missing. */
const ROUTES = `export const feature = { routes({ router, db }) {
  router.get('/api/workshop-dates', () => db.all('SELECT 1'));
  router.admin('POST', '/api/admin/workshop-dates', ({ body }) => body);
  router.post('/api/signups', ({ body }) => body);
  // router.post('/api/later', later);
} };`;
const PAGE = "const dates = await api('GET', '/api/workshop-dates');\nawait api('POST', '/api/signups', body);\n";

test('a route of the owner that only the tests call is told, with the feature and what a person cannot do', (t) => {
  const dir = useTempDir(t);
  write(dir, { [MODULE]: ROUTES, 'public/main.js': `// later: /api/admin/workshop-dates\n${PAGE}` });
  assert.deepEqual(notCalledByPages(dir, GROWTH, [{ method: 'POST', pattern: '/api/admin/workshop-dates' }]), [{
    id: 'F1', text: 'F1 Sign-up page: POST /api/admin/workshop-dates is used by the tests only; no page of the project calls it yet, so a person cannot do this in a browser',
  }]);
  assert.deepEqual(notCalledByPages(dir, growthWith('Sign-up page', [MODULE], 'missing'), []), [], 'only of what is in the project');
});

test('no note when a script, a form or a page in the tests calls the route, and none for a project without pages', (t) => {
  for (const [name, text] of [
    ['public/admin.js', "await api('POST', '/api/admin/workshop-dates', body);"],
    ['public/admin/dates.js', 'await api("POST", `/api/admin/workshop-dates?from=${page}`, body);'],
    ['public/admin.html', '<form method="post" action="/api/admin/workshop-dates"><button>Save</button></form>'],
  ]) {
    const dir = useTempDir(t);
    write(dir, { [MODULE]: ROUTES, 'public/main.js': PAGE, [name]: text });
    assert.deepEqual(notCalledByPages(dir, GROWTH, []), [], name);
  }
  // An address that is put together from pieces cannot be read, but the page asked for it in the tests.
  const dir = useTempDir(t);
  write(dir, { [MODULE]: ROUTES, 'public/main.js': PAGE, 'public/admin.js': "await api('POST', `${BASE}/workshop-dates`, body);" });
  assert.equal(notCalledByPages(dir, GROWTH, []).length, 1);
  assert.deepEqual(notCalledByPages(dir, GROWTH, [{ method: 'POST', pattern: '/api/admin/workshop-dates', page: true }]), []);
  const service = useTempDir(t);
  write(service, { [MODULE]: ROUTES });
  assert.deepEqual(notCalledByPages(service, GROWTH, []), []);
});

test('a path counts up to its first parameter, and one that only begins alike does not count', (t) => {
  const dir = useTempDir(t);
  write(dir, {
    [MODULE]: "router.admin('PATCH', '/api/admin/orders/:id', a);\nrouter.admin('DELETE', '/api/admin/notes/:id', b);\nrouter.post('/api/orders', c);\nrouter.put('/api/shop', d);",
    'public/main.js': "api('PATCH', `/api/admin/orders/${id}`); api('GET', '/api/admin/notes'); api('GET', '/api/orders-old'); api('GET', '/api/shop/7');",
  });
  assert.match(notCalledByPages(dir, GROWTH, [])[0].text, /^F1 Sign-up page: DELETE \/api\/admin\/notes\/:id, POST \/api\/orders, PUT \/api\/shop are used by the tests only; no page of the project calls them yet/);
});

test('the example application of the web starter gets no note, and it gets one when the script of its owner page is gone', (t) => {
  const dir = useTempDir(t);
  for (const part of ['template', 'example']) fs.cpSync(path.join(EXAMPLE, part), dir, { recursive: true });
  const growth = growthWith('Appointments', ['src/features/01-appointments.js']);
  assert.deepEqual(notCalledByPages(dir, growth, []), []);
  fs.rmSync(path.join(dir, 'public/admin.js'));
  assert.match(notCalledByPages(dir, growth, [])[0].text, /: PATCH \/api\/admin\/appointments\/:id is used by the tests only/);
});
