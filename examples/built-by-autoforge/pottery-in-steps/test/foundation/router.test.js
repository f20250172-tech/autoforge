// @ts-check
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { format, inspect } from 'node:util';
import { createService, HttpError, reply, validationError } from '../../lib/service.js';
import { startTestService } from '../../lib/testing.js';
import { start, tempDir } from './helper.js';

/** Everything a handler can read, sent back. @param {import('../../lib/service.js').Service} service */
const echo = ({ router }) => {
  router.post('/api/echo', ({ body, query, method, path }) => ({ body, query, method, path }));
};

test('a handler reads parameters, query and body, and what it returns is sent as JSON', async (t) => {
  const site = await start(t, ({ router }) => {
    router.put('/api/notes/:id/lines/:line', ({ params, query, body }) => ({ params, query, body }));
  });
  const res = await site.request('PUT', '/api/notes/a%20b/lines/2?sort=new&sort=old', { body: { text: 'Grüße' } });
  assert.equal(res.status, 200);
  assert.match(String(res.headers['content-type']), /^application\/json/);
  assert.deepEqual(res.json, { params: { id: 'a b', line: '2' }, query: { sort: 'new' }, body: { text: 'Grüße' } });
});

test('a text is sent as plain text, so that typed HTML never becomes a page', async (t) => {
  const site = await start(t, ({ router }) => router.get('/api/hello', ({ query }) => `Hello ${query.name}`));
  const res = await site.request('GET', '/api/hello?name=%3Cscript%3E');
  assert.deepEqual([res.text, res.headers['content-type']], ['Hello <script>', 'text/plain; charset=utf-8']);
});

test('a prepared answer sets status, headers and several cookies', async (t) => {
  const site = await start(t, ({ router }) => {
    router.post('/api/things', () => reply(201, { id: 7 },
      { Location: '/api/things/7', 'Set-Cookie': ['a=1', 'b=2'] }));
  });
  const res = await site.request('POST', '/api/things');
  assert.deepEqual([res.status, res.json, res.headers.location], [201, { id: 7 }, '/api/things/7']);
  assert.deepEqual(res.headers['set-cookie'], ['a=1', 'b=2']);
});

test('data that happens to have a status and a body is data, not a prepared answer', async (t) => {
  const site = await start(t, ({ router }) => router.get('/api/order', () => ({ status: 404, body: 'x' })));
  const res = await site.request('GET', '/api/order');
  assert.deepEqual([res.status, res.json], [200, { status: 404, body: 'x' }]);
});

test('a handler that returns nothing answers 204, and null is JSON', async (t) => {
  const site = await start(t, ({ router }) => {
    router.delete('/api/a', () => {});
    router.get('/api/null', async () => null);
  });
  assert.deepEqual([(await site.request('DELETE', '/api/a')).status, (await site.request('GET', '/api/null')).text],
    [204, 'null']);
});

test('errors thrown by a handler carry their message and fields', async (t) => {
  const site = await start(t, ({ router }) => {
    router.get('/api/gone', () => { throw new HttpError(410, 'This offer has ended.'); });
    router.post('/api/form', async () => { throw validationError({ day: 'We are closed on that day.' }); });
  });
  const gone = await site.request('GET', '/api/gone');
  assert.deepEqual([gone.status, gone.json], [410, { error: { message: 'This offer has ended.' } }]);
  const form = await site.request('POST', '/api/form');
  assert.equal(form.status, 400);
  assert.deepEqual(form.json.error.fields, { day: 'We are closed on that day.' });
});

test('an unexpected error is logged with its stack, and the visitor sees none of it', async (t) => {
  const site = await start(t, ({ router }) => {
    router.get('/api/broken', () => { throw new Error('no such table: secret_plans'); });
  });
  const res = await site.request('GET', '/api/broken');
  assert.equal(res.status, 500);
  assert.doesNotMatch(res.text, /secret_plans|router\.test|at /);
  assert.match(site.logs.join(''), /ERROR GET \/api\/broken failed: no such table: secret_[\s\S]*router\.test\.js/);
});

test('an answer that cannot be turned into JSON is a 500 and the service goes on', async (t) => {
  const site = await start(t, ({ router }) => router.get('/api/big', () => ({ n: 1n })));
  assert.equal((await site.request('GET', '/api/big')).status, 500);
  assert.equal((await site.request('GET', '/healthz')).status, 200);
});

test('a header made of typed text cannot add a second header', async (t) => {
  const site = await start(t, ({ router }) => {
    router.get('/api/go', ({ query }) => reply(303, '', { Location: `/x?${query.to}` }));
  });
  const res = await site.request('GET', '/api/go?to=a%0d%0aSet-Cookie:%20evil=1');
  assert.deepEqual([res.status, res.headers['set-cookie']], [500, undefined]);
});

test('unknown addresses are 404 and known ones with another method 405 with Allow', async (t) => {
  const site = await start(t, ({ router }) => {
    router.get('/api/notes/:id', () => 1);
    router.delete('/api/notes/:id', () => 1);
  });
  assert.equal((await site.request('GET', '/api/nothing')).json.error.message, 'There is nothing at this address.');
  const res = await site.request('POST', '/api/notes/5');
  assert.deepEqual([res.status, res.headers.allow], [405, 'GET, DELETE, HEAD']);
  assert.equal((await site.request('OPTIONS', '/api/notes/5')).headers.allow, 'GET, DELETE, HEAD');
});

test('HEAD answers like GET without the content', async (t) => {
  const site = await start(t, ({ router }) => router.get('/api/list', () => [1, 2, 3]));
  const res = await site.request('HEAD', '/api/list');
  assert.deepEqual([res.status, res.text, res.headers['content-length']], [200, '', '7']);
});

test('a fixed path wins over a pattern, whatever was registered first', async (t) => {
  const site = await start(t, ({ router }) => {
    router.get('/api/notes/:id', ({ params }) => `id ${params.id}`);
    router.get('/api/notes/newest', () => 'newest');
    router.get('/api/notes/:id.csv', ({ params }) => `csv ${params.id}`);
  });
  assert.equal((await site.request('GET', '/api/notes/newest')).text, 'newest');
  assert.equal((await site.request('GET', '/api/notes/old')).text, 'id old');
});

test('a dot in a path is only a dot', async (t) => {
  const site = await start(t, ({ router }) => router.get('/api/notes.csv', () => 'csv'));
  assert.equal((await site.request('GET', '/api/notesxcsv')).status, 404);
});

test('an address that cannot be decoded is refused politely', async (t) => {
  const site = await start(t, ({ router }) => router.get('/api/notes/:id', () => 1));
  assert.equal((await site.request('GET', '/api/notes/%E0%A4%A')).status, 400);
  assert.equal((await site.request('GET', 'http://evil.example/api/notes/1')).status, 400);
});

test('a page that does not exist is a readable page for browsers and JSON for programs', async (t) => {
  const site = await start(t);
  const page = await site.request('GET', '/nothing', { headers: { accept: 'text/html,*/*' } });
  assert.deepEqual([page.status, page.headers['content-type']], [404, 'text/html; charset=utf-8']);
  assert.match(page.text, /There is nothing at this address\./);
  assert.ok((await site.request('GET', '/nothing')).json.error.message);
});

test('mistakes in a route stop the program at its start', async (t) => {
  await start(t, ({ router }) => {
    router.get('/api/a', () => 1);
    assert.throws(() => router.get('/api/a', () => 2), /GET \/api\/a exists already/);
    assert.throws(() => router.post('/api/c', /** @type {any} */ (undefined)), /must be a function/);
    assert.throws(() => reply(/** @type {any} */ ({ id: 1 }), 201), /status first/);
    assert.throws(() => new HttpError(/** @type {any} */ ('Not found'), /** @type {any} */ (404)), /needs a status/);
  });
});

test('a project that returns something else than the server is told so', async () => {
  const create = (/** @type {any} */ options) => createService({ ...options, admin: false });
  await assert.rejects(startTestService(/** @type {any} */ (create)), /must return the server: return service\.server/);
  await assert.rejects(startTestService(() => { throw new Error('mistake in src/app.js'); }), /mistake in src\/app\.js/);
});

test('healthz answers while the database works', async (t) => {
  let db = /** @type {any} */ (null);
  const site = await start(t, (service) => { db = service.db; });
  assert.deepEqual((await site.request('GET', '/healthz')).json, { ok: true });
  db.close();
  assert.equal((await site.request('GET', '/healthz')).status, 500);
});

/* ------------------------------------------------------------------------------------------------- bodies */

test('a form without JavaScript is read like JSON', async (t) => {
  const site = await start(t, echo);
  const res = await site.request('POST', '/api/echo', {
    body: 'name=O%27Brien+%26+Sons&name=second&day=', headers: { 'content-type': 'application/x-www-form-urlencoded' },
  });
  assert.deepEqual(res.json.body, { name: 'O\'Brien & Sons', day: '' });
});

test('broken bodies are refused with 400 and the service goes on', async (t) => {
  const site = await start(t, echo);
  const headers = { 'content-type': 'application/json' };
  for (const body of ['{"a":', '[1]', 'null', '"text"', Buffer.from('{"a":"\xff"}', 'latin1'),
    '['.repeat(60_000)]) {
    const res = await site.request('POST', '/api/echo', { body, headers });
    assert.equal(res.status, 400, String(body).slice(0, 10));
    assert.ok(res.json.error.message);
  }
  assert.deepEqual((await site.request('POST', '/api/echo', { body: { a: 1 } })).json.body, { a: 1 });
});

test('a body may have 100 kB and not more, whether its size is announced or not', async (t) => {
  const site = await start(t, echo);
  const fits = JSON.stringify({ a: 'x'.repeat(100_000 - 8) });
  assert.equal(fits.length, 100_000);
  const headers = { 'content-type': 'application/json' };
  assert.equal((await site.request('POST', '/api/echo', { body: fits, headers })).status, 200);
  const announced = await site.request('POST', '/api/echo', { body: `${fits} `, headers });
  assert.deepEqual([announced.status, announced.json.error.message], [413, 'This is too much data (at most 100 kB).']);
  const chunked = await site.request('POST', '/api/echo', {
    body: `${fits} `, headers: { ...headers, 'content-length': undefined, 'transfer-encoding': 'chunked' },
  });
  assert.equal(chunked.status, 413);
});

test('other kinds of data are refused with 415, also JSON that pretends to be a text', async (t) => {
  const site = await start(t, echo);
  for (const type of ['text/plain', 'multipart/form-data; boundary=x', 'application/json; charset=utf-16', undefined]) {
    const res = await site.request('POST', '/api/echo', { body: '{"a":1}', headers: { 'content-type': type } });
    assert.equal(res.status, 415, type);
  }
  const packed = { 'content-type': 'application/json', 'content-encoding': 'gzip' };
  assert.equal((await site.request('POST', '/api/echo', { body: '{}', headers: packed })).status, 415);
});

test('a "__proto__" in the body changes no object', async (t) => {
  const site = await start(t, ({ router }) => {
    router.post('/api/merge', ({ body }) => {
      const merged = Object.assign({}, body, body.inner);
      return { admin: merged.isAdmin ?? null, keys: Object.keys(body) };
    });
  });
  const body = '{"__proto__":{"isAdmin":true},"inner":{"\\u005f_proto__":{"isAdmin":true}},"name":"x"}';
  const res = await site.request('POST', '/api/merge', { body, headers: { 'content-type': 'application/json' } });
  assert.deepEqual(res.json, { admin: null, keys: ['inner', 'name'] });
});

test('the exact bytes are there to check the signature of a webhook', async (t) => {
  const site = await start(t, ({ router }) => router.post('/api/hooks/pay', ({ rawBody }) => rawBody.toString('utf8')));
  const body = '{ "paid" :  true }';
  const headers = { 'content-type': 'application/json', origin: undefined };
  assert.equal((await site.request('POST', '/api/hooks/pay', { body, headers })).text, body);
});

test('somebody who sends a request too slowly is cut off', { timeout: 10_000 }, async (t) => {
  const site = await start(t, echo, { requestMs: 200 });
  const socket = net.connect(Number(new URL(site.url).port), '127.0.0.1');
  t.after(() => socket.destroy());
  socket.write('POST /api/echo HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Length: 50\r\n\r\n{');
  const ended = new Promise((resolve) => {
    let text = '';
    socket.on('data', (chunk) => { text += chunk; }).on('error', () => {}).on('close', () => resolve(text));
  });
  assert.equal((await site.request('POST', '/api/echo', { body: {} })).status, 200);
  assert.match(String(await ended), /^HTTP\/1\.1 408|^$/);
});

test('closing waits for a running answer and not for idle connections', { timeout: 5000 }, async (t) => {
  let release = () => {};
  /** @type {Promise<void>} */
  const started = new Promise((resolve) => { release = resolve; });
  const site = await start(t, ({ router, db }) => {
    router.get('/api/slow', async () => {
      release();
      await new Promise((resolve) => setTimeout(resolve, 100));
      return db.get('SELECT 5 AS five');
    });
  });
  const idle = net.connect(Number(new URL(site.url).port), '127.0.0.1').on('error', () => {});
  await new Promise((resolve) => idle.once('connect', resolve));
  const slow = site.request('GET', '/api/slow');
  await started;
  await site.close();
  assert.deepEqual((await slow).json, { five: 5 });
  await assert.rejects(site.request('GET', '/healthz'));
});

test('in a test a server error fails the request with the cause the service logged', async (t) => {
  const mistake = (/** @type {import('../../lib/service.js').Service} */ { router, db }) => {
    router.get('/api/notes', () => db.all('SELECT * FROM notes_with_a_typo'));
    router.get('/api/fine', () => ({ ok: true }));
  };
  // As a project's own test starts it: errors are not expected, so the request itself says what went wrong.
  const site = await start(t, mistake, { quiet: false });
  t.mock.method(process.stderr, 'write', () => true);
  await assert.rejects(site.request('GET', '/api/notes'), (/** @type {Error} */ err) => {
    assert.match(err.message, /GET \/api\/notes: the service failed while it answered \(status 500\)/);
    assert.match(err.message, /defect in the project's code, not in the test/);
    assert.match(err.message, /no such table: notes_with_a_typo/, 'the cause, not only the status');
    assert.doesNotMatch(err.message, /node:internal|node:events/, 'no frames that say nothing to a repair');
    assert.match(err.message, /on purpose, start its service with startTestService\(createApp, \{ quiet: true \}\)[^\n]*$/);
    return true;
  });
  assert.deepEqual((await site.request('GET', '/api/fine')).json, { ok: true });
  assert.equal((await site.request('GET', '/api/none')).status, 404, 'other refusals are ordinary answers');

  // Requests at the same time: each fails with its own cause.
  const [notes, fine] = await Promise.allSettled([site.request('GET', '/api/notes'), site.request('GET', '/api/fine')]);
  assert.deepEqual([notes.status, fine.status], ['rejected', 'fulfilled']);

  // A test that causes the error on purpose asks for quiet and gets the answer a visitor would get.
  const quiet = await start(t, mistake);
  const res = await quiet.request('GET', '/api/notes');
  assert.equal(res.status, 500);
  assert.doesNotMatch(res.text, /notes_with_a_typo/, 'a visitor is never told the cause');
});

test('in a test a status 500 that a route answers itself is an answer like any other', async (t) => {
  const site = await start(t, ({ router }) => {
    router.get('/api/reply', () => reply(500, { broken: 'the printer' }));
    router.get('/api/error', () => { throw new HttpError(500, 'The bank does not answer. Please try again later.'); });
    router.get('/api/mistake', () => /** @type {any} */ (undefined).x);
  }, { quiet: false });
  t.mock.method(process.stderr, 'write', () => true);
  const [chosen, thrown, mistake] = await Promise.allSettled(['reply', 'error', 'mistake']
    .map((name) => site.request('GET', `/api/${name}`)));
  assert.deepEqual(chosen.status === 'fulfilled' && [chosen.value.status, chosen.value.json], [500, { broken: 'the printer' }]);
  assert.match(thrown.status === 'fulfilled' ? thrown.value.json.error.message : '', /The bank does not answer/);
  assert.match(mistake.status === 'rejected' ? mistake.reason.message : '', /reading 'x'/, 'an unexpected one still fails');
});

test('the cause of a server error names its place in the project, also below a folder named lib', async (t) => {
  const dir = path.join(tempDir(t), 'src', 'lib', 'my shop');
  fs.cpSync(path.join(import.meta.dirname, '..', '..', 'lib'), path.join(dir, 'lib'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'src'));
  fs.writeFileSync(path.join(dir, 'package.json'), '{ "type": "module" }');
  fs.writeFileSync(path.join(dir, 'src', 'app.js'), `import { createService } from '../lib/service.js';
export function createApp({ dataDir, env }) {
  const { server, router, db } = createService({ dataDir, env });
  router.get('/api/x', () => db.all('SELECT * FROM nowhere'));
  return server;
}`);
  const load = (/** @type {string} */ name) => import(pathToFileURL(path.join(dir, name)).href);
  const site = await (await load('lib/testing.js')).startTestService((await load('src/app.js')).createApp);
  t.after(site.close);
  t.mock.method(process.stderr, 'write', () => true);
  await assert.rejects(site.request('GET', '/api/x'), (/** @type {Error} */ err) => {
    assert.match(err.message, /no such table: nowhere/);
    assert.match(err.message, /^\s+at (?:.*\()?src\/app\.js:4:\d+\)?$/m);
    assert.doesNotMatch(err.message, /database\.js|router\.js/, 'not the places inside the foundation');
    return true;
  });
});

test('a property that the service, its router or its database does not have is named, with those that exist', async (t) => {
  /** @type {any} */
  let service;
  await start(t, (made) => { service = made; });
  // A weak model called router.handlers.get(…), and "Cannot read properties of undefined" told it nothing.
  assert.throws(() => service.router.handlers.get('x'), { name: 'TypeError',
    message: 'router.handlers does not exist. A router has: get, post, put, patch, delete, admin.' });
  assert.throws(() => service.db.exec('x'), { message: 'db.exec does not exist. A db has: run, get, all, tx.' });
  assert.throws(() => { const { csvFile } = service; return csvFile; }, { message: 'service.csvFile does not exist. '
    + "A service has: router, db, limiter, now, log, outside, server. Everything else is imported from '../../lib/service.js'." });
  for (const [name, one] of Object.entries({ service, router: service.router, db: service.db })) {
    for (const used of name === 'service' ? ['server', 'router', 'db', 'auth', 'log', 'now', 'limiter', 'close']
      : name === 'db' ? ['run', 'get', 'all', 'tx', 'close']
        : ['get', 'post', 'put', 'patch', 'delete', 'admin']) assert.ok(one[used], `${name}.${used}`);
  }
});

test('what the language and tools read by themselves from the service, router and database is no error', async (t) => {
  /** @type {any} */
  let service;
  await start(t, (made) => { service = made; });
  for (const one of [service, service.router, service.db]) {
    assert.equal(await one, one); // reads "then"
    assert.equal(one.constructor === undefined, false);
    assert.deepEqual([one.toJSON, one.length, one[Symbol.iterator], one.inspect, 'nope' in one],
      [undefined, undefined, undefined, undefined, false]);
    assert.notEqual(inspect(one), '');
    assert.notEqual(format('%s %o %O', 'x', one, one), '');
    assert.notEqual(inspect(one, { showHidden: true, getters: true, showProxy: true }), '');
    assert.match(`${one}`, /object/);
    assert.ok(Array.isArray(Object.keys({ ...one })));
    if (one !== service) JSON.stringify(one); // the server refers to itself
    // A failing comparison prints the object in full, however deep it is. It has to stay small: through the server
    // it once reached everything that was running, and a single failed comparison used gigabytes of memory.
    const printed = inspect(one, { customInspect: false, depth: 1000, getters: true }).length;
    assert.ok(printed < 20_000, `printed in full it has ${printed} characters`);
    assert.throws(() => assert.deepEqual(one, { a: 1 }), { code: 'ERR_ASSERTION' });
    assert.throws(() => assert.equal(one, 1), { code: 'ERR_ASSERTION' });
    one.note = 1; // a project may keep something there
    assert.equal(one.note, 1);
    delete one.note;
  }
  const mocked = t.mock.method(service.db, 'get', () => ({ a: 1 }));
  assert.deepEqual(service.db.get('x'), { a: 1 });
  mocked.mock.restore();
});

test('a route of the owner outside /api/admin/ stops the start and says what to write', async (t) => {
  // A weak model registered the owner's routes under "/admin": the page then called addresses that did not exist.
  for (const [pattern, wanted] of [
    ['/admin/signups/:id/delete', '/api/admin/signups/:id/delete'], ['/admin', '/api/admin/'],
    ['/api/signups', '/api/admin/signups'], ['/owner/export.csv', '/api/admin/owner/export.csv'],
  ]) {
    await assert.rejects(start(t, ({ router }) => router.admin('POST', pattern, () => ({}))), (/** @type {Error} */ err) => {
      assert.match(err.message, /a route of the owner begins with \/api\/admin\//, pattern);
      assert.ok(err.message.includes(`router.admin('POST', '${wanted}', handler)`), `${pattern}: ${err.message}`);
      return true;
    });
  }
  const site = await start(t, ({ router }) => router.admin('POST', '/api/admin/signups/:id/delete', () => ({ ok: true })));
  assert.equal((await site.request('POST', '/api/admin/signups/7/delete')).status, 401, 'the right place works as before');
});

test('a route outside /api/ stops the start and says what to write, so that none can hide a page or a style sheet', async (t) => {
  const publicDir = tempDir(t);
  fs.writeFileSync(path.join(publicDir, 'style.css'), 'p {}');
  const site = await start(t, ({ router }) => {
    for (const [pattern, better] of [['/:code', '/api/:code'], ['/s/:code', '/api/s/:code'], ['/', '/api/'],
      ['/healthz', '/api/healthz'], ['api/b', '/api/b'], ['/apis', '/api/apis'], ['*', '/api/*'], ['/api', '/api/']]) {
      assert.throws(() => router.get(pattern, () => 1), (/** @type {Error} */ err) => {
        assert.ok(err.message.includes(`begins with /api/. Write router.get('${better}', handler)`), err.message);
        assert.match(err.message, /Pages are files in public\/, and a page reads what it needs from its own address/);
        return true;
      });
    }
    router.get('/api/:code', ({ params }) => params.code);
    router.post('/api/hooks/pay', () => 1);
  }, { publicDir });
  assert.equal((await site.request('GET', '/style.css')).text, 'p {}');
  assert.equal((await site.request('GET', '/healthz')).json.ok, true);
  assert.equal((await site.request('GET', '/api/x1')).text, 'x1');
});
