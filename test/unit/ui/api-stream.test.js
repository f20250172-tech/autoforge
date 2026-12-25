// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ApiError, createApi, errorText, isAbort, path, query } from '../../../ui/api.js';
import { createStream, retryDelay } from '../../../ui/stream.js';

/** @param {number} status @param {string} body */
const answering = (status, body) => createApi({ fetchImpl: async () => new Response(status === 204 ? null : body, { status }) });

test('returns JSON and shows the server message on errors', async () => {
  assert.deepEqual(await answering(200, '{"a":1}').get('/x'), { a: 1 });
  const body = JSON.stringify({ error: { code: 'E_CONFLICT', message: 'Already running', details: { port: 1 } } });
  await assert.rejects(answering(409, body).post('/x'), (err) => {
    assert.ok(err instanceof ApiError);
    assert.deepEqual([err.status, err.code, err.message, err.details.port], [409, 'E_CONFLICT', 'Already running', 1]);
    return true;
  });
});

test('explains answers without a usable error body', async () => {
  await assert.rejects(answering(502, '<html>').get('/x'), /could not do this \(HTTP 502\)/);
  await assert.rejects(answering(200, '<html>').get('/x'), /does not understand/);
  await assert.rejects(answering(500, '{"error":{"message":7}}').get('/x'), /HTTP 500/);
});

test('reports 401 to the shell and still rejects', async () => {
  let calls = 0;
  const api = createApi({ fetchImpl: async () => new Response('{}', { status: 401 }), onUnauthorized: () => calls++ });
  await assert.rejects(api.get('/x'), { status: 401 });
  assert.equal(calls, 1);
});

test('tells "not running" apart from "page left"', async () => {
  const down = createApi({ fetchImpl: async () => { throw new TypeError('Failed to fetch'); } });
  await assert.rejects(down.get('/x'), (err) => /forge start/.test(errorText(err)) && !isAbort(err));
  const left = createApi({ fetchImpl: async () => { throw new DOMException('gone', 'AbortError'); } });
  await assert.rejects(left.get('/x'), (err) => isAbort(err));
});

test('sends JSON bodies and the same-origin cookie only', async () => {
  /** @type {any} */
  let seen;
  const api = createApi({ fetchImpl: /** @type {any} */ (async (/** @type {string} */ url, /** @type {any} */ init) => { seen = { url, ...init }; return new Response('{}'); }) });
  await api.put('/x', { a: 1 });
  assert.deepEqual([seen.method, seen.body, seen.credentials, seen.headers['Content-Type']], ['PUT', '{"a":1}', 'same-origin', 'application/json']);
  await api.get('/x');
  assert.equal(seen.body, undefined);
});

test('lists validation problems after the message', () => {
  const err = new ApiError('Invalid workflow.', { details: { errors: [{ path: 'steps.0.id', message: 'is missing' }, null, { message: 'x' }] } });
  assert.equal(errorText(err), 'Invalid workflow. steps.0.id: is missing; x');
});

test('ids cannot change the endpoint', () => {
  assert.equal(path`/api/runs/${'a/../b?c#d'}/cancel`, '/api/runs/a%2F..%2Fb%3Fc%23d/cancel');
  for (const bad of ['..', '.', '']) assert.throws(() => path`/api/projects/${bad}/start`, ApiError);
  assert.equal(query({ q: 'a&b', limit: undefined, status: '' }), '?q=a%26b');
});

/** A stand-in for EventSource that the test drives. */
function fakeStream() {
  /** @type {any[]} */
  const sources = [];
  /** @type {Array<{ fn: () => void, ms: number }>} */
  const timers = [];
  /** @type {unknown[]} */
  const errors = [];
  const stream = createStream({
    createSource: () => {
      const target = /** @type {any} */ (new EventTarget());
      target.closed = false;
      target.close = () => { target.closed = true; };
      sources.push(target);
      return target;
    },
    setTimer: (fn, ms) => timers.push({ fn, ms }),
    clearTimer: () => { timers.length = 0; },
    random: () => 1,
    onError: (err) => errors.push(err),
  });
  return { stream, sources, timers, errors };
}

test('the stream reconnects with growing delays and tells listeners to reload', () => {
  const { stream, sources, timers } = fakeStream();
  /** @type {string[]} */
  const log = [];
  stream.on('connection', (p) => log.push(p.connected ? 'up' : 'down'));
  stream.on('reconnected', () => log.push('reload'));
  stream.start();
  stream.start();
  assert.equal(sources.length, 1);
  sources[0].dispatchEvent(new Event('open'));
  /** @type {number[]} */
  const delays = [];
  for (let i = 0; i < 7; i++) {
    const last = sources[sources.length - 1];
    last.dispatchEvent(new Event('error'));
    last.dispatchEvent(new Event('error'));
    assert.equal(last.closed, true);
    assert.equal(timers.length, 1, 'one retry at a time');
    const [timer] = timers.splice(0);
    delays.push(timer.ms);
    timer.fn();
  }
  assert.deepEqual(delays, [1000, 2000, 4000, 8000, 16_000, 30_000, 30_000]);
  sources[sources.length - 1].dispatchEvent(new Event('open'));
  assert.deepEqual([log[0], log.at(-2), log.at(-1)], ['up', 'up', 'reload']);
  stream.stop();
  assert.equal(sources[sources.length - 1].closed, true);
});

test('a damaged event or a failing listener does not stop the others', () => {
  const { stream, sources, errors } = fakeStream();
  /** @type {any[]} */
  const seen = [];
  stream.on('run.status', () => { throw new Error('listener'); });
  const off = stream.on('run.status', (p) => seen.push(p));
  stream.start();
  sources[0].dispatchEvent(new MessageEvent('run.status', { data: 'not json' }));
  sources[0].dispatchEvent(new MessageEvent('run.status', { data: '{"runId":"r"}' }));
  assert.deepEqual(seen, [{ runId: 'r' }]);
  assert.equal(errors.length, 2);
  off();
  sources[0].dispatchEvent(new MessageEvent('run.status', { data: '{}' }));
  assert.equal(seen.length, 1);
  assert.ok(retryDelay(0, 0) >= 750 && retryDelay(500, 1) === 30_000);
});
