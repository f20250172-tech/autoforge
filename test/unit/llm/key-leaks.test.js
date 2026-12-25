// @ts-check
/** Servers that repeat the key they were given: it must not get into errors, the database or any view. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { createFakeClock } from '../../../src/core/clock.js';
import { createLogger } from '../../../src/core/log.js';
import { createSecretStore } from '../../../src/core/secrets.js';
import { createSettingsStore } from '../../../src/core/settings.js';
import { chatCompletion, requestJson } from '../../../src/llm/client.js';
import { createProviderStore, testProvider } from '../../../src/llm/providers.js';
import { createLlmRouter } from '../../../src/llm/router.js';
import { createTestDb, createTestDbFile } from '../../helpers/db.js';
import { useTempDir } from '../../helpers/tmp.js';

/** @typedef {import('../../../src/types.js').ProviderConfig} ProviderConfig */

const KEY = 'flm-SUPER/SECRET-1234567890abcdef';
const HEADER_KEY = 'azure-REAL-KEY-998877665544';

/**
 * @param {import('node:test').TestContext} t @param {http.RequestListener} listener
 * @returns {Promise<string>} base URL
 */
async function serve(t, listener) {
  const server = http.createServer((req, res) => {
    req.resume().on('end', () => listener(req, res));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}/v1`;
}

/** @param {string} baseUrl @param {ProviderConfig['options']} options @returns {ProviderConfig} */
const provider = (baseUrl, options) => (
  { id: 'gw', kind: 'openai', label: 'Gateway', baseUrl, secretName: 'k', options, enabled: true });
const REQUEST = { model: 'm', messages: [{ role: /** @type {const} */ ('user'), content: 'hi' }] };

/** @param {Promise<unknown>} attempt @returns {Promise<any>} */
const failure = (attempt) => attempt.then(() => assert.fail('it should fail'), (err) => err);

/** @param {any} err */
function assertClean(err) {
  const everything = [err.message, err.stack, JSON.stringify(err), err.cause?.message, err.cause?.stack].join('\n');
  for (const key of [KEY, encodeURIComponent(KEY), HEADER_KEY]) assert.ok(!everything.includes(key), everything);
}

test('a 404 that repeats the address does not reveal the token in it', async (t) => {
  const base = await serve(t, (req, res) => {
    res.writeHead(404, { 'Content-Type': 'text/html' });
    res.end(`<!DOCTYPE html><pre>Cannot ${req.method} ${req.url}</pre>`);
  });
  const err = await failure(chatCompletion(provider(base, { auth: 'url-token' }), KEY, REQUEST));
  assertClean(err);
  assert.match(err.message, /Cannot POST \/v1\/t\/••••cdef\/chat\/completions/);
  assert.equal(err.status, 404);

  // The address is longer than the shown excerpt: the key must not survive because it was cut in half.
  const padded = await serve(t, (req, res) => {
    res.writeHead(404);
    res.end(`${'x'.repeat(280)}${req.url}`);
  });
  const cut = await failure(chatCompletion(provider(padded, { auth: 'url-token' }), KEY, REQUEST));
  assert.doesNotMatch(cut.message, /flm-/);
});

test('a 401 that repeats the key does not reveal it, neither in JSON nor in a stream', async (t) => {
  const base = await serve(t, (req, res) => {
    const given = String(req.headers.authorization).slice(7);
    const error = { message: `Incorrect API key provided: ${given}`, code: `bad_${given}`, type: 'authentication_error' };
    if (req.url?.startsWith('/v1/chat')) {
      res.writeHead(401, { 'Content-Type': 'application/json', 'X-Block-Cause': given });
      res.end(JSON.stringify({ error }));
    }
  });
  const err = await failure(chatCompletion(provider(base, { auth: 'bearer' }), KEY, REQUEST));
  assertClean(err);
  assert.match(err.message, /Incorrect API key provided: ••••cdef/);
  assert.equal(err.details.cause, '••••cdef');

  const streaming = await serve(t, (req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const message = `Incorrect API key provided: ${String(req.headers.authorization).slice(7)}`;
    res.end(`data: ${JSON.stringify({ error: { message, type: 'authentication_error' } })}\n\n`);
  });
  const inStream = await failure(chatCompletion(provider(streaming, { auth: 'bearer' }), KEY, REQUEST));
  assertClean(inStream);
  assert.equal(inStream.details.inStream, true);
});

test('a key that the server escapes in its own JSON is not revealed', async (t) => {
  const key = 'AbC1/dEf2+GhI3/jKl4+mNoP5==';
  const answers = [
    (/** @type {string} */ json) => json.replaceAll('/', '\\/'),
    (/** @type {string} */ json) => json.replaceAll('+', '\\u002B').replaceAll('/', '\\u002f'),
    (/** @type {string} */ json) => JSON.stringify({ inner: json.replaceAll('/', '\\/') }),
    (/** @type {string} */ json) => `<p>${json.replaceAll('+', '&#x2B;')}</p>`,
  ];
  let write = answers[0];
  const base = await serve(t, (req, res) => {
    const given = String(req.headers.authorization).slice(7);
    res.writeHead(401, { 'Content-Type': 'application/json' });
    res.end(write(JSON.stringify({ detail: `Invalid key: ${given}`, user: Buffer.from(`user:${given}`).toString('base64') })));
  });
  for (write of answers) {
    const err = await failure(chatCompletion(provider(base, { auth: 'bearer' }), key, REQUEST));
    assert.match(err.message, /Invalid key: ••••P5==/);
    const answer = await requestJson(base, { headers: { Authorization: `Bearer ${key}` } });
    for (const text of [err.message, err.stack, JSON.stringify(err), answer.text]) {
      assert.doesNotMatch(text, /dEf2|GhI3/);
      assert.ok(!text.includes(Buffer.from(`user:${key}`).toString('base64').slice(8, 20)), text);
    }
  }
});

test('a key in a custom header is not revealed either', async (t) => {
  const base = await serve(t, (req, res) => {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: `Access denied for api-key ${req.headers['api-key']}` } }));
  });
  const custom = provider(base, { auth: 'none', headers: { 'api-key': HEADER_KEY } });
  const err = await failure(chatCompletion(custom, undefined, REQUEST));
  assertClean(err);
  assert.match(err.message, /denied for api-key ••••5544/);
});

test('requestJson cleans error answers and leaves results alone', async (t) => {
  const base = await serve(t, (req, res) => {
    const isError = req.url?.includes('fail');
    res.writeHead(isError ? 403 : 200, { 'Content-Type': 'application/json', 'X-Echo': String(req.headers['api-key']) });
    res.end(JSON.stringify({ url: req.url, key: req.headers['api-key'] }));
  });
  const headers = { 'api-key': HEADER_KEY };
  const refused = await requestJson(`${base}/t/${encodeURIComponent(KEY)}/fail`, { headers, secret: KEY });
  assert.deepEqual(refused.json, { url: '/v1/t/••••cdef/fail', key: '••••5544' });
  assert.equal(refused.headers['x-echo'], '••••5544');
  assert.doesNotMatch(refused.text, /flm-|azure-/);
  assert.equal((await requestJson(`${base}/ok`, { headers })).json.key, HEADER_KEY);
});

test('the ledger, the route state and the log of a refused call contain no key', async (t) => {
  const base = await serve(t, (req, res) => {
    res.writeHead(401, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      error: { message: `Bad credentials ${req.headers.authorization} / ${req.headers['api-key']}` },
    }));
  });
  const dir = useTempDir(t);
  const clock = createFakeClock();
  const db = createTestDb(clock);
  t.after(() => db.close());
  const settings = createSettingsStore(db, clock);
  const secrets = createSecretStore(db, path.join(dir, 'key'), clock);
  let log = '';
  const logger = createLogger({ scope: 't', level: 'debug', stream: { write: (text) => (log += text) } });
  const router = createLlmRouter({ db, settings, secrets, clock, logger, maxInlineWaitMs: 0 });
  const saved = router.providers.save({
    id: 'gw', label: 'Gateway', baseUrl: base, apiKey: KEY, options: { headers: { 'api-key': HEADER_KEY } },
  });
  settings.set('llm.routes', { plan: [], code: [], review: [], fast: [], chat: [{ provider: 'gw', model: 'm' }] });
  const err = await failure(router.complete({ role: 'chat', messages: REQUEST.messages }));
  assertClean(err);
  const stored = JSON.stringify([db.all('SELECT * FROM llm_calls'), db.all('SELECT * FROM llm_route_state')]);
  assert.match(stored, /Bad credentials/);
  for (const text of [stored, log, JSON.stringify(router.status())]) {
    assert.ok(!text.includes(KEY) && !text.includes(HEADER_KEY), text);
  }
  const tested = await testProvider(saved, KEY);
  assert.equal(tested.ok, false);
  assertClean(tested);
});

/* ───────────── custom headers at rest ───────────── */

/** @param {import('node:test').TestContext} t */
function fileStore(t) {
  const dir = useTempDir(t);
  const clock = createFakeClock();
  const db = createTestDbFile(dir, clock);
  t.after(() => db.close());
  const secrets = createSecretStore(db, path.join(dir, 'key'), clock);
  const open = () => createProviderStore({ db, secrets, clock });
  /** Whether any database file contains the text. @param {string} text */
  const onDisk = (text) => fs.readdirSync(dir).some((name) => fs.readFileSync(path.join(dir, name)).includes(text));
  return { db, secrets, open, onDisk };
}

test('values of custom headers are stored encrypted and shown hidden, but sent', async (t) => {
  /** @type {http.IncomingHttpHeaders[]} */
  const seen = [];
  const base = await serve(t, (req, res) => {
    seen.push(req.headers);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{"data":[{"id":"m"}]}');
  });
  const { db, secrets, open, onDisk } = fileStore(t);
  const store = open();
  const saved = store.save({ id: 'az', label: 'Azure', baseUrl: base, options: { headers: { 'api-key': HEADER_KEY, B: 'second' } } });
  assert.deepEqual(saved.options.headers, { 'api-key': '••••', B: '••••' });
  assert.equal(onDisk(HEADER_KEY), false);
  assert.deepEqual(JSON.parse(String(db.get('SELECT options FROM llm_providers')?.options)).headerNames, ['api-key', 'B']);
  assert.equal((await testProvider(saved, undefined)).ok, true);
  assert.equal(seen[0]['api-key'], HEADER_KEY);

  store.setModels('az', ['m']);
  store.save({ id: 'az', label: 'Renamed' });
  const [listed] = open().list();
  assert.deepEqual(listed.options, { headers: { 'api-key': '••••', B: '••••' }, auth: 'none', models: ['m'], modelsFetchedAt: listed.options.modelsFetchedAt });
  assert.equal((await testProvider(listed, undefined)).ok, true);
  assert.equal(seen[1]['api-key'], HEADER_KEY);

  // What was shown means "unchanged"; what is left out is deleted.
  const fewer = store.save({ id: 'az', options: { headers: { 'api-key': '••••' } } });
  assert.deepEqual(fewer.options.headers, { 'api-key': '••••' });
  assert.deepEqual(secrets.list().map((s) => s.name), ['llm.az.header.api-key']);
  assert.throws(() => store.save({ id: 'az', options: { headers: { New: '••••' } } }), /Enter the value of the header "New"/);
  assert.throws(() => store.save({ id: 'az', apiKey: 'x-key', options: { headers: { New: '' } } }), { code: 'E_VALIDATION' });
  assert.equal(store.get('az')?.secretName, null, 'a refused change leaves everything as it was');
  assert.deepEqual(secrets.list().map((s) => s.name), ['llm.az.header.api-key']);
  store.remove('az');
  assert.deepEqual(secrets.list(), []);
});

test('header values that an earlier version stored in clear text are moved into the secret store', async (t) => {
  const { db, secrets, open, onDisk } = fileStore(t);
  open().save({ id: 'old', label: 'Old', baseUrl: 'http://127.0.0.1:9/v1' });
  db.run('UPDATE llm_providers SET options = ?', [JSON.stringify({ headers: { 'api-key': HEADER_KEY }, stream: true })]);
  assert.equal(onDisk(HEADER_KEY), true);
  const provider = open().get('old');
  assert.deepEqual(provider?.options, { stream: true, headers: { 'api-key': '••••' } });
  assert.equal(secrets.get('llm.old.header.api-key'), HEADER_KEY);
  assert.equal(onDisk(HEADER_KEY), false, 'nothing of it stays in the database files');
});

test('without the secret store old header values still work and are not shown', (t) => {
  const { db, secrets, open } = fileStore(t);
  open().save({ id: 'old', label: 'Old', baseUrl: 'http://127.0.0.1:9/v1' });
  db.run('UPDATE llm_providers SET options = ?', [JSON.stringify({ headers: { 'api-key': HEADER_KEY } })]);
  const set = secrets.set;
  secrets.set = () => {
    throw new Error('read-only');
  };
  const store = open();
  assert.deepEqual(store.get('old')?.options.headers, { 'api-key': '••••' });
  secrets.set = set;
  store.save({ id: 'old', label: 'Saved again' });
  assert.equal(secrets.get('llm.old.header.api-key'), HEADER_KEY);
});
