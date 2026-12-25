// @ts-check
/** scripts/smoke.js: its checks pass against a working site and fail against a broken one. */
import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { CHECKS, createSmokeContext, runChecks } from '../scripts/smoke.js';
import { loadConfig } from '../src/config.js';
import { ADMIN, startTestApp } from './helpers.js';

const CONFIG_FILE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'site.config.json');
const SECRET = 'smoke-test-secret-0123456789';
const ENV = { OWNER_WHATSAPP: '+12025550100', CALLMEBOT_API_KEY: SECRET };

/** @param {import('./helpers.js').TestSite} site */
const contextOf = (site) => createSmokeContext({
  base: site.url, admin: ADMIN, config: site.app.config, secrets: [SECRET, ADMIN.password],
});

test('every check passes against the site', async (t) => {
  const site = await startTestApp({ config: loadConfig(CONFIG_FILE), env: ENV });
  t.after(site.close);
  /** @type {string[]} */
  const lines = [];
  const results = await runChecks(contextOf(site), (line) => lines.push(line));
  assert.equal(results.length, CHECKS.length);
  assert.equal(lines.length, CHECKS.length);
  assert.deepEqual(results.filter(({ ok }) => !ok).map(({ name, error }) => `${name}: ${error}`), []);
  assert.deepEqual(site.errors(), []);
});

test('a problem is reported by name and does not end the run', async (t) => {
  const site = await startTestApp({
    config: loadConfig(CONFIG_FILE),
    env: ENV,
    setup: ({ services }) => {
      services.orders.publicTracking = () => null;
    },
  });
  t.after(site.close);
  const results = await runChecks(contextOf(site));
  const failed = results.filter(({ ok }) => !ok).map(({ name }) => name);
  assert.ok(failed.includes('the order form creates an order that can be tracked'), failed.join('\n'));
  assert.ok(failed.includes('an order moves to the next stage and the customer sees it'));
  assert.equal(results.length, CHECKS.length);
  assert.ok(results.some(({ name, ok }) => ok && name === 'signing out ends the session'));
});
