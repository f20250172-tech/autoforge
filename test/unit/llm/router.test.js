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
  LlmModelGoneError,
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
 * @param {{ maxInlineWaitMs?: number }} [options]
 */
function setup(t, attempt, options = {}) {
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
    maxInlineWaitMs: options.maxInlineWaitMs ?? 0,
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

test('auth failure disables the route', async (t) => {
  const { router, seen } = setup(t, async (provider) => {
    if (provider.id === 'a') throw new LlmAuthError('A: bad key', { status: 401 });
    return ok('from b');
  });
  assert.equal((await router.complete({ ...REQ, cache: false })).providerId, 'b');
  assert.match(String(router.status().routes.find((r) => r.provider === 'a')?.disabledReason), /bad key/);
  seen.length = 0;
  await router.complete({ ...REQ, cache: false });
  assert.deepEqual(seen.map((s) => s.provider), ['b'], 'disabled route is not attempted again');
});

test('a prompt that is too large for one model goes to the next one, without a cool-down', async (t) => {
  /** @type {Record<string, unknown>} */
  const errors = { a: new LlmContextError('A: too long', { status: 413 }) };
  const { router, seen, clock } = setup(t, async (provider) => {
    if (errors[provider.id]) throw errors[provider.id];
    return ok(`from ${provider.id}`);
  });
  const ask = () => router.complete({ ...REQ, cache: false });
  assert.equal((await ask()).providerId, 'b');
  assert.equal(router.status().routes.find((r) => r.provider === 'a')?.available, true, 'the model itself is fine');

  errors.b = new LlmContextError('B: too long', { status: 413 });
  await assert.rejects(ask(), LlmContextError, 'every model refused it for its size');

  // A model that is only unavailable right now may take the prompt later, so the caller waits instead of failing.
  errors.b = new LlmRateLimitError('B: slow down', { retryAfterMs: 60_000 });
  await assert.rejects(ask(), (err) => err instanceof LlmUnavailableError && err.retryAt === clock.now() + 60_000);
  seen.length = 0;
  clock.advance(61_000);
  delete errors.b;
  assert.equal((await ask()).providerId, 'b');

  errors.a = new LlmBadRequestError('A: unknown model', { status: 404 });
  assert.equal((await ask()).providerId, 'b', 'bad requests also go to the next route');
  errors.b = new LlmContextError('B: too long', { status: 413 });
  await assert.rejects(ask(), LlmContextError, 'the caller may be able to shorten the prompt');
});

test('a model whose limit is too small is not asked again while the router waits for another one', async (t) => {
  let limited = true;
  const { router, seen } = setup(t, async (provider) => {
    if (provider.id === 'a') throw new LlmContextError('A: too long', { status: 413 });
    if (!limited) return ok('from b');
    limited = false;
    throw new LlmRateLimitError('B: slow down', { retryAfterMs: 0 });
  }, { maxInlineWaitMs: 5_000 });
  assert.equal((await router.complete({ ...REQ, cache: false })).providerId, 'b');
  assert.deepEqual(seen.map((s) => s.provider), ['a', 'b', 'b']);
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

test('line breaks at the seam of a continued answer are kept', async (t) => {
  assert.equal(stitchText('First paragraph.', '\n\n## Next'), 'First paragraph.\n\n## Next');
  assert.equal(stitchText('const a = 1;\nconst b = 2;', '\nconst b = 2;\nconst c = 3;'), 'const a = 1;\nconst b = 2;\nconst c = 3;');
  // The client takes blank lines off the start of an answer and hands them over separately.
  const parts = [ok('First paragraph.', { finishReason: 'length' }), { ...ok('## Next'), leading: '\n\n' }];
  const { router } = setup(t, async () => /** @type {AttemptResult} */ (parts.shift()));
  assert.equal((await router.complete({ ...REQ, cache: false })).text, 'First paragraph.\n\n## Next');
});

test('requests that continue an answer count in the daily budget', async (t) => {
  let requests = 0;
  const { router, db } = setup(t, async () => {
    requests++;
    return ok(`part ${requests} of a very long answer`, { finishReason: 'length' });
  });
  router.providers.save({ id: 'a', options: { limits: { rpd: 3, concurrency: 1 } } });
  router.providers.save({ id: 'b', enabled: false });
  const first = await router.complete({ ...REQ, purpose: 'unit', cache: false });
  assert.equal(requests, 3, 'it stops continuing when the budget is used up');
  assert.deepEqual([first.finishReason, first.continuations, first.usage.totalTokens], ['length', 2, 45]);
  await assert.rejects(router.complete({ ...REQ, cache: false }), LlmUnavailableError);
  assert.equal(requests, 3);
  const rows = db.all('SELECT purpose, prompt_tokens + completion_tokens AS tokens FROM llm_calls ORDER BY id');
  assert.deepEqual(rows.map((r) => [r.purpose, r.tokens]), [['unit', 15], ['unit.continue', 15], ['unit.continue', 15]]);
});

test('answers that do not validate, or that the caller rejects, are not kept in the cache', async (t) => {
  let answer = 'I am not able to do that.';
  const { router, seen } = setup(t, async () => ok(answer));
  const request = { ...REQ, schema: { type: /** @type {const} */ ('object') }, maxRepairs: 1 };
  await assert.rejects(router.completeJson(request), LlmInvalidOutputError);
  assert.equal(seen.length, 2);
  answer = '{"good": true}';
  const { value, result } = await router.completeJson(request);
  assert.deepEqual(value, { good: true }, 'a model was asked again');
  assert.equal(seen.length, 3);
  assert.equal((await router.completeJson(request)).result.cached, true, 'a usable answer is kept');

  router.forget?.(result);
  assert.equal((await router.completeJson(request)).result.cached, false);
  router.forget?.({ ...result, cacheKey: undefined }); // an answer that was never cached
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

test('rejected answers are kept while the attempts go on, so that a pause does not cost them again', async (t) => {
  let left = 2;
  let good = false;
  const { router, clock, seen } = setup(t, async () => {
    if (left <= 0) throw new LlmRateLimitError('quota used up', { retryAfterMs: 3600_000 });
    left--;
    return ok(good ? '{"good": true}' : 'no JSON at all');
  });
  const request = { ...REQ, schema: { type: /** @type {const} */ ('object') } };
  await assert.rejects(router.completeJson(request), LlmUnavailableError);
  clock.advance(2 * 3600_000);
  left = 2;
  good = true;
  const before = seen.length;
  assert.deepEqual((await router.completeJson(request)).value, { good: true });
  assert.equal(seen.length - before, 1, 'the two rejected answers were not asked for again');
});

test('a run that owns its cache keeps its rejected answers for good', async (t) => {
  const { router, seen } = setup(t, async () => ok('no JSON at all'));
  const request = { ...REQ, schema: { type: /** @type {const} */ ('object') }, maxRepairs: 1, cacheSalt: 'run_1|x', keepRejected: true };
  await assert.rejects(router.completeJson(request), LlmInvalidOutputError);
  await assert.rejects(router.completeJson(request), LlmInvalidOutputError);
  assert.equal(seen.length, 2);
});

const SENTENCE = 'This model models/gemini-2.5-pro is no longer available to new users.';
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

test('"no longer offered" is believed when a second request ten minutes later gets the same answer, and then for a day', async (t) => {
  const { router, seen, clock, db } = setup(t, async (provider) => {
    if (provider.id === 'a') throw new LlmModelGoneError(`A: ${SENTENCE}`, { status: 404 });
    return ok('from b');
  });
  const ask = () => router.complete({ ...REQ, cache: false });
  const asked = () => seen.filter((s) => s.provider === 'a').length;
  const state = () => /** @type {any} */ (router.status().routes.find((r) => r.provider === 'a'));
  for (let i = 0; i < 12; i++) assert.equal((await ask()).providerId, 'b', 'the other routes answer at once');
  assert.equal(asked(), 1);
  assert.deepEqual([state().available, state().cooldownUntil, state().modelGone], [false, clock.now() + 10 * MINUTE, undefined]);
  assert.match(state().note.text, /^the provider answered that it does not offer this model; asking once more at \d\d:\d\d$/);
  assert.ok(state().lastError.includes(SENTENCE));

  clock.advance(10 * MINUTE);
  for (let i = 0; i < 12; i++) await ask();
  assert.equal(asked(), 2);
  assert.deepEqual([state().modelGone, state().cooldownUntil, state().note.state], [true, clock.now() + 24 * HOUR, 'gone']);
  assert.match(state().note.text, /^the provider does not offer this model; it rests until \d{4}-\d\d-\d\d \d\d:\d\d$/);
  assert.equal(state().lastError, `A: ${SENTENCE}`);
  assert.deepEqual(db.all("SELECT status, http_status FROM llm_calls WHERE provider_id = 'a'"),
    Array(2).fill({ status: 'model_gone', http_status: 404 }));
  assert.equal(router.status().routes.find((r) => r.provider === 'b')?.modelGone, undefined);

  clock.advance(24 * HOUR);
  assert.deepEqual([state().available, state().modelGone, state().note], [true, undefined, undefined], 'asked again after a day');
  await ask();
  assert.deepEqual([asked(), state().cooldownUntil], [3, clock.now() + 24 * HOUR]);
});

test('one mistaken "no longer offered" costs a model ten minutes, not a day', async (t) => {
  let isMistaken = true;
  const { router, clock } = setup(t, async (provider) => {
    if (provider.id === 'a' && isMistaken) throw new LlmModelGoneError(`A: ${SENTENCE}`, { status: 404 });
    return ok(`from ${provider.id}`);
  });
  const ask = async () => (await router.complete({ ...REQ, cache: false })).providerId;
  assert.equal(await ask(), 'b');
  isMistaken = false;
  clock.advance(10 * MINUTE);
  assert.equal(await ask(), 'a');
  // After an answer the next such sentence is a first one again.
  isMistaken = true;
  await ask();
  assert.equal(router.status().routes[0].cooldownUntil, clock.now() + 10 * MINUTE);
});

/** Three models of one provider, and a run that wakes up exactly when it was told to. @param {import('node:test').TestContext} t */
function restingWorld(t) {
  /** @type {Set<string>} */
  const working = new Set();
  const world = setup(t, async (_provider, _secret, { model }) => {
    if (working.has(model)) return ok(`from ${model}`);
    throw new LlmModelGoneError(`A: ${SENTENCE}`, { status: 404 });
  });
  const code = ['m1', 'm2', 'm3'].map((model) => ({ provider: 'a', model }));
  world.settings.set('llm.routes', { plan: [], code, review: [], fast: [], chat: [] });
  /** @returns {Promise<LlmUnavailableError | null>} null when a model answered */
  const ask = async () => {
    try {
      await world.router.complete({ ...REQ, cache: false });
      return null;
    } catch (err) {
      assert.ok(err instanceof LlmUnavailableError);
      return err;
    }
  };
  /** One waiting run. @param {number} until */
  const wait = async (until) => {
    for (;;) {
      const err = await ask();
      if (!err || err.retryAt > until) return err;
      world.clock.set(err.retryAt);
    }
  };
  return { ...world, working, ask, wait };
}

test('a provider that really retired everything is not stormed: 3 requests an hour from a waiting run, 12 from any number', async (t) => {
  const w = restingWorld(t);
  const start = w.clock.now();
  await w.wait(start + HOUR);
  assert.ok(w.seen.length <= 2 * 3 + 3, `first hour: ${w.seen.length}`);
  w.seen.length = 0;
  w.clock.set(start + 2 * HOUR);
  await w.wait(start + 5 * HOUR - 1);
  assert.ok(w.seen.length >= 9 && w.seen.length <= 3 * 3 + 1, `three later hours: ${w.seen.length}`);
  assert.equal(new Set(w.seen.map((s) => s.model)).size, 3, 'every model gets its turn');

  w.seen.length = 0;
  for (let i = 0; i < 600; i++) { // ten new runs a minute, for an hour
    await w.ask();
    w.clock.advance(6_000);
  }
  assert.ok(w.seen.length <= 13, `an hour with 600 runs: ${w.seen.length}`);
});

test('a waiting run goes on at its next wake-up when the provider is back, and a new run at once', async (t) => {
  const w = restingWorld(t);
  const start = w.clock.now();
  const last = await w.wait(start + 3 * HOUR);
  assert.ok(last && last.retryAt - w.clock.now() <= 20 * MINUTE);
  assert.match(last.message, /No configured model is offered by its provider right now\. AutoForge asks again at \d\d:\d\d by itself\. "Test"/);
  for (const model of ['m1', 'm2', 'm3']) w.working.add(model);
  w.clock.set(last.retryAt);
  assert.equal(await w.ask(), null);
  assert.equal(await w.ask(), null, 'the model that answered is in use again');

  const fresh = restingWorld(t);
  assert.ok(await fresh.ask());
  for (const model of ['m1', 'm2', 'm3']) fresh.working.add(model);
  assert.equal(await fresh.ask(), null, 'a new run asks once instead of failing without asking');
});

test('when only one of several resting models is back, it is found within as many wake-ups as there are models', async (t) => {
  const w = restingWorld(t);
  await w.wait(w.clock.now() + 3 * HOUR);
  const back = w.clock.now();
  w.working.add('m2');
  assert.equal(await w.wait(back + 3 * 20 * MINUTE), null);
  assert.ok(w.clock.now() - back <= 3 * 20 * MINUTE);
});

test('a new run asks once although a used-up allowance rests for hours, but never beyond a limit that a person has set', async (t) => {
  let isEmpty = true;
  const { router, seen } = setup(t, async () => {
    if (isEmpty) throw new LlmRateLimitError('A: used up', { retryAfterMs: 6 * HOUR });
    return ok('it was filled up');
  });
  const ask = () => router.complete({ ...REQ, cache: false });
  await assert.rejects(ask(), LlmUnavailableError);
  isEmpty = false;
  assert.equal((await ask()).text, 'it was filled up');

  isEmpty = true;
  for (const id of ['a', 'b']) router.providers.save({ id, options: { limits: { rpd: 1 } } });
  await assert.rejects(ask(), LlmUnavailableError);
  seen.length = 0;
  await assert.rejects(ask(), LlmUnavailableError);
  assert.ok(!seen.some((s) => s.provider === 'a'), 'the daily limit of A is used up');
});

test('while every model is gone, a waiting run notices another model that the person chooses', async (t) => {
  const w = restingWorld(t);
  const err = await w.wait(w.clock.now() + HOUR);
  w.settings.set('llm.routes', { plan: [], code: [{ provider: 'a', model: 'new' }], review: [], fast: [], chat: [] });
  w.working.add('new');
  w.clock.set(/** @type {LlmUnavailableError} */ (err).retryAt);
  assert.equal((await w.router.complete({ ...REQ, cache: false })).text, 'from new');
});

test('a model that is not installed is asked again after a minute, and a refused key only after a test', async (t) => {
  let isInstalled = false;
  const { router, clock, db } = setup(t, async (provider) => {
    if (provider.id === 'b') throw new LlmAuthError('B: bad key', { status: 401 });
    if (isInstalled) return ok('here');
    throw new LlmServerError('A: model "x" not found. Run: ollama pull x', { status: 404, retryAfterMs: MINUTE, details: { modelMissing: true } });
  });
  await assert.rejects(router.complete({ ...REQ, cache: false }), (err) => {
    assert.ok(err instanceof LlmUnavailableError && /ollama pull x/.test(err.message));
    assert.equal(err.retryAt, clock.now() + MINUTE);
    return true;
  });
  const notes = router.status().routes.map((r) => /** @type {any} */ (r).note?.state);
  assert.deepEqual(notes, ['missing', 'disabled']);
  isInstalled = true;
  clock.advance(MINUTE);
  assert.equal((await router.complete({ ...REQ, cache: false })).text, 'here');
  assert.equal(db.get("SELECT last_error FROM llm_route_state WHERE route_key = 'a|m1'")?.last_error, null);
});
