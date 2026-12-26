// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { withRunCache, withSalt } from '../../../src/builder/run-cache.js';
import { createFakeClock } from '../../../src/core/clock.js';
import { createLogger } from '../../../src/core/log.js';
import { createSecretStore } from '../../../src/core/secrets.js';
import { createSettingsStore } from '../../../src/core/settings.js';
import { createLlmRouter } from '../../../src/llm/router.js';
import { createTestDb } from '../../helpers/db.js';
import { useTempDir } from '../../helpers/tmp.js';

test('cached answers belong to one run and one retry of it', async () => {
  /** @type {string[]} */
  const salts = [];
  /** @type {unknown[]} */
  const kept = [];
  const llm = {
    complete: async (/** @type {any} */ r) => void salts.push(r.cacheSalt),
    completeJson: async (/** @type {any} */ r) => {
      salts.push(r.cacheSalt);
      kept.push(r.keepRejected);
    },
    status: () => 'status',
  };
  const services = { llm, marker: 'm' };
  const context = (/** @type {string} */ runId, /** @type {number} */ retries) =>
    withRunCache(/** @type {any} */ ({ runId, services, getRun: () => ({ progress: { retries } }), step: () => 'step' }));
  const ask = (/** @type {any} */ ctx) => ctx.services.llm.complete({ role: 'code', messages: [], cacheSalt: 'a' });
  await ask(context('run_1', 0));
  await ask(context('run_1', 0));
  await ask(context('run_1', 1));
  await ask(context('run_2', 0));
  assert.equal(salts[0], salts[1], 'a resumed run gets its own answers back');
  assert.equal(new Set(salts).size, 3);
  assert.match(salts[0], /a$/, 'the salt of the caller still counts');

  const ctx = /** @type {any} */ (context('run_1', 0));
  await ctx.services.llm.completeJson({});
  assert.equal(kept.at(-1), true, 'rejected answers stay with the run');
  assert.match(salts.at(-1) ?? '', /run_1/);
  assert.deepEqual([ctx.step(), ctx.services.marker, ctx.services.llm.status()], ['step', 'm', 'status']);
  assert.equal(services.llm, llm, 'the shared services are not changed');
});

test('the same request is sent once under one salt and again under another, within the cache of the run', async (t) => {
  const clock = createFakeClock(1_800_000_000_000);
  const db = createTestDb(clock);
  t.after(() => db.close());
  const settings = createSettingsStore(db, clock);
  let sent = 0;
  const llm = createLlmRouter({
    db, settings, clock, secrets: createSecretStore(db, path.join(useTempDir(t), 'secret.key'), clock), logger: createLogger({ scope: 'test', level: 'error' }),
    attempt: async () => ({
      text: `answer ${++sent}`, finishReason: 'stop', usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2, estimated: false }, status: 200, latencyMs: 1,
    }),
  });
  llm.providers.save({ id: 'a', kind: 'openai', label: 'A', baseUrl: 'http://a.test/v1', apiKey: 'key' });
  settings.set('llm.routes', { plan: [], code: [{ provider: 'a', model: 'm' }], review: [], fast: [] });
  const run = (/** @type {string} */ runId) => withRunCache(/** @type {any} */ ({ runId, services: { llm }, getRun: () => ({ progress: {} }) }));
  const ask = async (/** @type {any} */ ctx) => (await ctx.services.llm.complete({ role: 'code', messages: [{ role: 'user', content: 'write' }], cacheSalt: 'x' })).text;

  assert.equal(await ask(withSalt(run('run_1'), 's3.1:')), 'answer 1');
  assert.equal(await ask(withSalt(run('run_1'), 's3.1:')), 'answer 1', 'a resumed attempt gets its own answer back');
  assert.equal(await ask(withSalt(run('run_1'), 's3.2:')), 'answer 2', 'the second attempt does not get the answer of the first');
  assert.equal(await ask(withSalt(run('run_2'), 's3.1:')), 'answer 3', 'nor does another run');
  assert.equal(await ask(run('run_1')), 'answer 4');
  assert.equal(sent, 4);
});
