// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as adminApi from '../src/api/admin.js';
import { loginAsAdmin, startTestApp } from './helpers.js';

/** Every route the admin API registers, read from the code, so a new one is covered without touching this file. */
function adminRoutes() {
  /** @type {{ method: string, path: string, guarded: boolean }[]} */
  const routes = [];
  const guard = [() => {}, () => {}];
  /** @param {string} method */
  const record = (method) => (/** @type {string} */ path, /** @type {Function[]} */ ...handlers) => {
    routes.push({ method, path, guarded: handlers[0] === guard[0] && handlers[1] === guard[1] });
  };
  adminApi.install(/** @type {any} */ ({
    services: { auth: { guard } },
    bus: { on() {} },
    router: {
      get: record('GET'), post: record('POST'), patch: record('PATCH'), put: record('PUT'), delete: record('DELETE'),
    },
  }));
  return routes;
}

const ROUTES = adminRoutes();
/** @param {string} path */
const address = (path) => path.replace(':id', '1').replace(':entity', 'customers');

test('the admin API offers every route of the specification', () => {
  const names = new Set(ROUTES.map(({ method, path }) => `${method} ${path.replace('/admin/api/', '')}`));
  for (const name of [
    'GET overview', 'GET stream', 'GET conversations', 'GET conversations/:id', 'POST conversations/:id/messages',
    'POST conversations/:id/mode', 'POST conversations/:id/status', 'POST conversations/:id/read',
    'GET interests', 'GET interests/:id', 'PATCH interests/:id', 'POST interests/:id/convert',
    'GET orders', 'POST orders', 'GET orders/:id', 'PATCH orders/:id', 'POST orders/:id/status',
    'GET customers', 'GET customers/:id', 'PATCH customers/:id', 'GET customers/:id/export', 'DELETE customers/:id',
    'GET whatsapp/status', 'GET whatsapp/messages', 'POST whatsapp/test', 'POST whatsapp/simulate-inbound',
    'POST whatsapp/retry/:id', 'POST whatsapp/pair', 'POST whatsapp/logout',
    'GET kb', 'POST kb', 'PATCH kb/:id', 'DELETE kb/:id', 'GET settings', 'PUT settings',
    'GET export/:entity.csv', 'POST backup',
  ]) assert.ok(names.has(name), `${name} is missing`);
  assert.deepEqual(ROUTES.filter((route) => !route.guarded), []);
});

test('without a session every route answers 401, changes without a valid CSRF token 403', async (t) => {
  const site = await startTestApp();
  t.after(site.close);
  const { cookieJar } = await loginAsAdmin(site);
  const other = await loginAsAdmin(site);
  const before = site.app.db.get('SELECT COUNT(*) AS n FROM audit_log')?.n;
  for (const { method, path } of ROUTES) {
    const name = `${method} ${path}`;
    const body = method === 'GET' || method === 'DELETE' ? undefined : {};
    assert.equal((await site.request(method, address(path), { body })).status, 401, name);
    const forged = { cookie: 'admin_session=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' };
    assert.equal((await site.request(method, address(path), { body, headers: forged })).status, 401, name);
    if (method === 'GET') continue;
    const missing = await site.request(method, address(path), { body, cookieJar });
    assert.equal(missing.status, 403, name);
    assert.equal(missing.json.error.code, 'csrf', name);
    for (const token of ['wrong', '', other.csrf]) {
      const headers = { 'x-csrf-token': token };
      assert.equal((await site.request(method, address(path), { body, cookieJar, headers })).status, 403, name);
    }
  }
  assert.equal(site.app.db.get('SELECT COUNT(*) AS n FROM audit_log')?.n, before, 'nothing was changed');
});

test('ids must be whole numbers and records must exist', async (t) => {
  const site = await startTestApp();
  t.after(site.close);
  const admin = await loginAsAdmin(site);
  const bodies = /** @type {Record<string, any>} */ ({
    'conversations/:id/messages': { text: 'x' }, 'conversations/:id/mode': { mode: 'ai' },
    'conversations/:id/status': { status: 'open' }, 'orders/:id/status': { status: 'received' },
  });
  for (const { method, path } of ROUTES.filter((route) => route.path.includes(':id'))) {
    const body = method === 'GET' || method === 'DELETE' ? undefined
      : bodies[path.replace('/admin/api/', '')] ?? {};
    for (const id of ['abc', '0', '-1', '1.5', '1e3', '%27%20OR%201=1', '99999999999999999999']) {
      const res = await site.request(method, path.replace(':id', id), { ...admin, body });
      assert.equal(res.status, 400, `${method} ${path} with ${id}`);
      assert.ok(res.json.error.fields.id);
    }
    const res = await site.request(method, path.replace(':id', '4711'), { ...admin, body });
    assert.equal(res.status, 404, `${method} ${path}`);
  }
  assert.deepEqual(site.errors(), []);
});

test('changes accept only JSON objects', async (t) => {
  const site = await startTestApp();
  t.after(site.close);
  const admin = await loginAsAdmin(site);
  const send = (/** @type {any} */ body, /** @type {string} */ type) => site.request('PUT', '/admin/api/settings', {
    cookieJar: admin.cookieJar, headers: { ...admin.headers, 'content-type': type }, body,
  });
  assert.equal((await send('a=b', 'application/x-www-form-urlencoded')).status, 415);
  assert.equal((await send('{', 'application/json')).status, 400);
  assert.equal((await send('[]', 'application/json')).status, 400);
  assert.equal((await send(JSON.stringify({ x: 'y'.repeat(70_000) }), 'application/json')).status, 413);
});
