// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import { withRunCache } from '../../../src/builder/run-cache.js';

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
