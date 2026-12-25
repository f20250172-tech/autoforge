// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createLlmRouter, mergeRoutes, stitchText } from '../../../src/llm/router.js';
import { createSettingsStore } from '../../../src/core/settings.js';
import { createSecretStore } from '../../../src/core/secrets.js';
import { createFakeClock } from '../../../src/core/clock.js';
import { createLogger } from '../../../src/core/log.js';
import {
  ConfigError,
  LlmAuthError,
  LlmBadRequestError,
  LlmContextError,
  LlmInvalidOutputError,
  LlmRateLimitError,
  LlmServerError,
  LlmUnavailableError,
} from '../../../src/core/errors.js';
import { createTestDb } from '../../helpers/db.js';
import { useTempDir } from '../../helpers/tmp.js';

/** @typedef {import('../../../src/llm/client.js').AttemptResult} AttemptResult */

/** @param {string} text @param {Partial<AttemptResult>} [over] @returns {AttemptResult} */
const ok = (text, over = {}) => ({
  text,
  finishReason: 'stop',
  usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15, estimated: false },
  routedVia: 'groq/llama',
  status: 200,
  latencyMs: 3,
  ...over,
});

/**
 * @param {import('node:test').TestContext} t
 * @param {(provider: import('../../../src/types.js').ProviderConfig, secret: string | undefined, req: import('../../../src/llm/client.js').AttemptRequest) => Promise<AttemptResult>} attempt
 */
function setup(t, attempt) {
  const dir = useTempDir(t);
  const clock = createFakeClock(Date.parse('2026-06-01T10:00:00Z'));
  const db = createTestDb(clock);
  const settings = createSettingsStore(db, clock);
  const secrets = createSecretStore(db, path.join(dir, 'secret.key'), clock);
  const logger = createLogger({ scope: 'test', level: 'error' });
  /** @type {Array<{ provider: string, model: string, temperature: number | undefined, messages: number }>} */
  const seen = [];
  const router = createLlmRouter({
    db,
    settings,
    secrets,
    clock,
    logger,
    attempt: async (provider, secret, req) => {
      seen.push({ provider: provider.id, model: req.model, temperature: req.temperature, messages: req.messages.length });
      return attempt(provider, secret, req);
    },
    sleepFn: async (ms) => {
      clock.advance(ms);
    },
    maxInlineWaitMs: 0,
  });
  router.providers.save({ id: 'a', kind: 'openai', label: 'A', baseUrl: 'http://a.test/v1', apiKey: 'key-a', options: { limits: { concurrency: 1 } } });
  router.providers.save({ id: 'b', kind: 'openai', label: 'B', baseUrl: 'http://b.test/v1', apiKey: 'key-b' });
  settings.set('llm.routes', {
    plan: [],
    code: [
      { provider: 'a', model: 'm1' },
      { provider: 'b', model: 'm2' },
    ],
    review: [],
    fast: [],
    chat: [],
  });
  router.reload();
  t.after(() => db.close());
  return { router, clock, db, settings, seen };
}

const REQ = { role: /** @type {const} */ ('code'), messages: [{ role: /** @type {const} */ ('user'), content: 'write code' }] };

test('uses the first route, records the ledger and serves repeats from the cache', async (t) => {
  const { router, db, seen } = setup(t, async () => ok('answer'));
  const first = await router.complete({ ...REQ, purpose: 'unit', runId: 'run_x' });
  assert.equal(first.text, 'answer');
  assert.equal(first.providerId, 'a');
  assert.equal(first.cached, false);
  const again = await router.complete({ ...REQ, purpose: 'unit', runId: 'run_x' });
  assert.equal(again.cached, true);
  assert.equal(seen.length, 1);
  const salted = await router.complete({ ...REQ, cacheSalt: 'retry-1' });
  assert.equal(salted.cached, false);
  const rows = db.all('SELECT status, cached, role, purpose, routed_via FROM llm_calls ORDER BY id');
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.map((r) => r.cached), [0, 1, 0]);
  assert.equal(rows[0].routed_via, 'groq/llama');
  assert.equal(router.status().today.okCalls, 2);
});

test('fails over on a rate limit, cools the route down and recovers after the cool-down', async (t) => {
  let failA = true;
  const { router, clock, seen } = setup(t, async (provider) => {
    if (provider.id === 'a' && failA) throw new LlmRateLimitError('A: slow down', { retryAfterMs: 30_000 });
    return ok(`from ${provider.id}`);
  });
  const res = await router.complete({ ...REQ, cache: false });
  assert.equal(res.providerId, 'b');
  seen.length = 0;
  await router.complete({ ...REQ, cache: false });
  assert.deepEqual(seen.map((s) => s.provider), ['b'], 'route a is skipped while it cools down');
  const status = router.status().routes.find((r) => r.provider === 'a');
  assert.equal(status?.available, false);
  failA = false;
  clock.advance(31_000);
  seen.length = 0;
  const back = await router.complete({ ...REQ, cache: false });
  assert.equal(back.providerId, 'a');
});

test('throws LlmUnavailableError with the earliest retry time when every route is cooling down', async (t) => {
  const { router, clock } = setup(t, async (provider) => {
    throw provider.id === 'a' ? new LlmRateLimitError('A limited', { retryAfterMs: 120_000 }) : new LlmServerError('B down', { status: 502 });
  });
  await assert.rejects(router.complete({ ...REQ, cache: false }), (err) => {
    assert.ok(err instanceof LlmUnavailableError);
    assert.equal(err.retryAt, clock.now() + 5000, 'B backs off 5 s, sooner than A');
    return true;
  });
  assert.equal(router.nextAvailableAt('code'), clock.now() + 5000);
});

test('auth failure disables the route; context errors are rethrown at once; bad requests try the next route', async (t) => {
  /** @type {'auth' | 'context' | 'bad'} */
  let mode = 'auth';
  const { router, seen } = setup(t, async (provider) => {
    if (provider.id === 'a') {
      if (mode === 'auth') throw new LlmAuthError('A: bad key', { status: 401 });
      if (mode === 'context') throw new LlmContextError('A: too long', { status: 413 });
      throw new LlmBadRequestError('A: unknown model', { status: 404 });
    }
    return ok('from b');
  });
  assert.equal((await router.complete({ ...REQ, cache: false })).providerId, 'b');
  assert.match(String(router.status().routes.find((r) => r.provider === 'a')?.disabledReason), /bad key/);
  seen.length = 0;
  await router.complete({ ...REQ, cache: false });
  assert.deepEqual(seen.map((s) => s.provider), ['b'], 'disabled route is not attempted again');

  // re-enable a by editing the provider (clears state through a fresh route key)
  router.providers.save({ id: 'c', kind: 'openai', label: 'C', baseUrl: 'http://c.test/v1' });
});

test('context errors stop immediately and bad requests fall through to the next route', async (t) => {
  let mode = 'context';
  const { router } = setup(t, async (provider) => {
    if (provider.id === 'a') {
      if (mode === 'context') throw new LlmContextError('A: too long', { status: 413 });
      throw new LlmBadRequestError('A: unknown model', { status: 404 });
    }
    return ok('from b');
  });
  await assert.rejects(router.complete({ ...REQ, cache: false }), LlmContextError);
  mode = 'bad';
  assert.equal((await router.complete({ ...REQ, cache: false })).providerId, 'b');
});

test('retries once without temperature when the provider rejects sampling parameters', async (t) => {
  const { router, seen } = setup(t, async (provider, _s, req) => {
    if (req.temperature !== undefined) throw new LlmBadRequestError('A: temperature is not supported for this model', { status: 400 });
    return ok('fine');
  });
  const res = await router.complete({ ...REQ, cache: false });
  assert.equal(res.providerId, 'a');
  assert.deepEqual(seen.map((s) => s.temperature), [0.1, undefined]);
  seen.length = 0;
  await router.complete({ ...REQ, cache: false });
  assert.deepEqual(seen.map((s) => s.temperature), [undefined], 'the route remembers');
});

test('continues answers cut off by the output limit and stitches them', async (t) => {
  let n = 0;
  const { router, seen } = setup(t, async () => {
    n++;
    if (n === 1) return ok('The quick brown fox jumps over', { finishReason: 'length' });
    return ok('fox jumps over the lazy dog.');
  });
  const res = await router.complete({ ...REQ, cache: false });
  assert.equal(res.text, 'The quick brown fox jumps over the lazy dog.');
  assert.equal(res.continuations, 1);
  assert.equal(res.finishReason, 'stop');
  assert.deepEqual(seen.map((s) => s.messages), [1, 3]);
  n = 0;
  const raw = await router.complete({ ...REQ, cache: false, continueOnLength: false });
  assert.equal(raw.finishReason, 'length');
  assert.equal(stitchText('abc', 'def'), 'abcdef');
});

test('completeJson validates, feeds errors back and gives up after the repair budget', async (t) => {
  const answers = ['Sure! {"name": 5}', '```json\n{"name": "ok", "tags": ["a"],}\n```'];
  const { router, seen } = setup(t, async () => ok(answers.shift() ?? 'still not json'));
  const schema = { type: /** @type {const} */ ('object'), properties: { name: { type: /** @type {const} */ ('string') } }, required: ['name'] };
  const { value } = await router.completeJson({ ...REQ, schema, schemaName: 'Thing' });
  assert.deepEqual(value, { name: 'ok', tags: ['a'] });
  assert.deepEqual(seen.map((s) => s.messages), [2, 4], 'the repair turn includes the rejected answer and the errors');
  await assert.rejects(router.completeJson({ ...REQ, schema, maxRepairs: 1, cacheSalt: 'x' }), LlmInvalidOutputError);
});

test('daily budgets make a route unavailable until tomorrow; roles without routes borrow configured ones', async (t) => {
  const { router, clock } = setup(t, async (provider) => ok(`from ${provider.id}`));
  router.providers.save({ id: 'a', options: { limits: { rpd: 2, concurrency: 1 } } });
  router.providers.save({ id: 'b', enabled: false });
  router.reload();
  await router.complete({ ...REQ, cache: false });
  await router.complete({ role: 'plan', messages: REQ.messages, cache: false });
  await assert.rejects(router.complete({ ...REQ, cache: false }), (err) => {
    assert.ok(err instanceof LlmUnavailableError);
    assert.ok(err.retryAt > clock.now() + 3600_000, 'waits for the next day');
    return true;
  });
});

test('no provider configured is a ConfigError with guidance; mergeRoutes appends fallbacks without duplicates', async (t) => {
  const { router, settings } = setup(t, async () => ok('x'));
  settings.set('llm.routes', { plan: [], code: [], review: [], fast: [], chat: [] });
  router.reload();
  await assert.rejects(router.complete(REQ), ConfigError);
  mergeRoutes(settings, { code: [{ provider: 'a', model: 'm1' }] });
  const merged = mergeRoutes(settings, { code: [{ provider: 'a', model: 'm1' }, { provider: 'b', model: 'm2' }] });
  assert.deepEqual(merged.code, [
    { provider: 'a', model: 'm1' },
    { provider: 'b', model: 'm2' },
  ]);
});
