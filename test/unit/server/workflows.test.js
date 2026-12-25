// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import { LlmUnavailableError } from '../../../src/core/errors.js';
import { rawRequest, startWorld } from './helpers.js';

const STEPS = [{ id: 'one', type: 'set', values: { a: 1 } }];
const DAILY = { type: 'schedule', cron: '0 9 * * *' };

test('workflows can be created, changed, started and deleted', async (t) => {
  const { api, services } = await startWorld(t);
  const definition = {
    id: 'greet', name: 'Greet', steps: STEPS,
    inputs: { type: 'object', required: ['who'], properties: { who: { type: 'string' } } },
  };
  const created = await api('POST', '/api/workflows', { definition });
  assert.equal(created.status, 200, created.text);
  assert.deepEqual(created.json.workflow.definition, definition);
  assert.equal(created.json.workflow.enabled, true);
  assert.equal((await api('POST', '/api/workflows', { definition })).status, 409, 'creating never overwrites');

  const invalid = await api('POST', '/api/workflows', {
    definition: { id: 'x', name: 'X', steps: [{ id: 'a', type: 'nope' }] },
  });
  assert.equal(invalid.status, 400);
  assert.ok(invalid.json.error.details.errors.length > 0);
  for (const body of [
    {}, { definition: 'x' }, { definition: {} }, { definition, enabled: 1 }, { definition: { id: 5 } },
  ]) {
    assert.equal((await api('POST', '/api/workflows', body)).status, 400, JSON.stringify(body));
  }

  const run = await api('POST', '/api/workflows/greet/run', { input: { who: 'Ada' } });
  assert.deepEqual([run.json.run.kind, run.json.run.workflowId, run.json.run.trigger], ['workflow', 'greet', 'manual']);
  assert.equal((await api('POST', '/api/workflows/greet/run')).status, 400, 'the input is missing');
  assert.equal((await api('POST', '/api/workflows/greet/run', { input: [] })).status, 400);

  const renamed = await api('PUT', '/api/workflows/greet', {
    definition: { ...definition, name: 'Hello' }, enabled: false,
  });
  assert.deepEqual([renamed.json.workflow.name, renamed.json.workflow.enabled], ['Hello', false]);
  assert.equal((await api('POST', '/api/workflows/greet/run', { input: { who: 'Ada' } })).status, 409);
  assert.equal((await api('PUT', '/api/workflows/greet', { enabled: true })).json.workflow.enabled, true);
  assert.equal((await api('PUT', '/api/workflows/greet', { definition })).json.workflow.enabled, true, 'unchanged');
  assert.equal((await api('PUT', '/api/workflows/greet', { definition: { ...definition, id: 'other' } })).status, 400);
  assert.equal((await api('PUT', '/api/workflows/greet', {})).status, 400);
  assert.equal((await api('PUT', '/api/workflows/nope', { enabled: true })).status, 404);

  assert.deepEqual((await api('DELETE', '/api/workflows/greet')).json, { ok: true });
  assert.equal(services.workflows.get('greet'), undefined);
  assert.equal((await api('DELETE', '/api/workflows/greet')).status, 404);
  assert.equal((await api('POST', '/api/workflows/greet/run', {})).status, 404);
});

test('a workflow that starts by itself stays off until somebody switches it on', async (t) => {
  const { api } = await startWorld(t);
  const definition = { id: 'daily', name: 'Daily', steps: STEPS, triggers: [{ type: 'manual' }, DAILY] };
  assert.equal((await api('POST', '/api/workflows', { definition })).json.workflow.enabled, false);
  const { workflows, upcoming } = (await api('GET', '/api/workflows')).json;
  assert.ok(workflows.some((/** @type {any} */ w) => w.id === 'daily'));
  assert.ok(!upcoming.some((/** @type {any} */ u) => u.workflowId === 'daily'));
  await api('PUT', '/api/workflows/daily', { enabled: true });
  const [next] = (await api('GET', '/api/workflows')).json.upcoming;
  assert.deepEqual([next.workflowId, next.name, next.cron], ['daily', 'Daily', '0 9 * * *']);
  assert.ok(next.at > Date.now());
  const on = await api('POST', '/api/workflows', { definition: { ...definition, id: 'daily-2' }, enabled: true });
  assert.equal(on.json.workflow.enabled, true);
});

test('a workflow can be written by a model and is not saved', async (t) => {
  const { api, llm, services } = await startWorld(t);
  const definition = { id: 'news', name: 'News', steps: STEPS };
  llm.on({ purpose: 'workflow.generate' }, JSON.stringify({ definition, notes: 'Check it.' }), 1);
  const reply = await api('POST', '/api/workflows/generate', { description: 'collect news' });
  assert.deepEqual(reply.json, { definition, notes: 'Check it.' });
  assert.equal(services.workflows.get('news'), undefined);
  assert.equal((await api('POST', '/api/workflows/generate', { description: ' ' })).status, 400);
  assert.equal((await api('POST', '/api/workflows/generate', {})).status, 400);
  llm.fail({ purpose: 'workflow.generate' }, new LlmUnavailableError('No model is free. Try later.', { retryAt: 5 }));
  const busy = await api('POST', '/api/workflows/generate', { description: 'collect news' });
  assert.equal(busy.status, 503);
  assert.equal(busy.json.error.message, 'No model is free. Try later.');
});

test('webhooks need no session but check their secret', async (t) => {
  const { port, services } = await startWorld(t);
  services.secrets.set('hook.key', 'open sesame');
  const hook = (/** @type {string} */ id, /** @type {any} */ trigger) => services.workflows.save(
    /** @type {any} */ ({ id, name: id, steps: STEPS, triggers: [{ type: 'webhook', ...trigger }] }), { enabled: true },
  );
  hook('open', { path: 'orders/new' });
  hook('locked', { path: 'in', secretRef: 'hook.key' });
  const post = (/** @type {string} */ target, /** @type {any} */ headers = {}, body = '{"n":1}') =>
    rawRequest(port, { method: 'POST', path: target, headers, body });
  /** @param {any} reply @returns {any} */
  const inputOf = (reply) => /** @type {any} */ (services.engine.getRun(reply.json.runId).input).input;

  const accepted = await post('/hooks/open/orders/new', { 'Content-Type': 'application/json' });
  assert.equal(accepted.status, 202);
  assert.deepEqual(Object.keys(accepted.json), ['runId']);
  assert.deepEqual(inputOf(accepted).body, { n: 1 });
  assert.equal(services.engine.getRun(accepted.json.runId).trigger, 'webhook');
  assert.equal(inputOf(await post('/hooks/open/orders/new', {}, 'a=1&b=2')).body, 'a=1&b=2');
  assert.deepEqual(inputOf(await post('/hooks/open/orders/new', {}, '[1]')).body, [1]);
  assert.equal(inputOf(await post('/hooks/open/orders/new', {}, '')).body, null);

  assert.equal((await post('/hooks/locked/in')).status, 401);
  assert.equal((await post('/hooks/locked/in', { 'X-Forge-Secret': 'wrong' })).status, 401);
  assert.equal((await post('/hooks/locked/in', { 'X-Forge-Secret': 'open sesame' })).status, 202);

  const before = services.engine.listRuns().length;
  for (const target of ['/hooks/open/other', '/hooks/open', '/hooks/open/', '/hooks/nope/in', '/hooks//in', '/hooks']) {
    assert.equal((await post(target)).status, 404, target);
  }
  assert.equal((await rawRequest(port, { path: '/hooks/open/orders/new' })).status, 404, 'only POST');
  assert.equal((await post('/hooks/open/orders/new', { Host: 'evil.example' })).status, 403);
  assert.equal((await post('/hooks/open/orders/new', { Origin: 'https://evil.example' })).status, 403);
  assert.equal((await post('/hooks/open/orders/new', {}, 'x'.repeat(1024 * 1024 + 1))).status, 413);
  services.workflows.setEnabled('open', false);
  assert.equal((await post('/hooks/open/orders/new')).status, 404);
  assert.equal(services.engine.listRuns().length, before);
});

test('a webhook that runs commands needs a secret before it can be switched on', async (t) => {
  const { api, port, services } = await startWorld(t);
  const definition = {
    id: 'deploy', name: 'Deploy', triggers: [{ type: 'webhook', path: 'go' }], steps: [{ id: 's', type: 'shell', cmd: 'node' }],
  };
  assert.equal((await api('POST', '/api/workflows', { definition })).json.workflow.enabled, false);
  const refused = await api('PUT', '/api/workflows/deploy', { enabled: true });
  assert.equal(refused.status, 400);
  assert.match(refused.json.error.message, /webhook "go" has no secret/);
  assert.equal(refused.json.error.details.errors[0].path, 'triggers.0.secretRef');
  assert.equal((await rawRequest(port, { method: 'POST', path: '/hooks/deploy/go' })).status, 404);

  // Everything needed to comply is available through the API.
  const stored = await api('PUT', '/api/secrets/deploy-hook', { value: 'open-sesame-1234' });
  assert.deepEqual(stored.json.secrets.map((/** @type {any} */ s) => [s.name, s.hint]), [['deploy-hook', '••••1234']]);
  definition.triggers = [/** @type {any} */ ({ type: 'webhook', path: 'go', secretRef: 'deploy-hook' })];
  assert.equal((await api('PUT', '/api/workflows/deploy', { definition, enabled: true })).json.workflow.enabled, true);
  const headers = { 'X-Forge-Secret': 'open-sesame-1234' };
  assert.equal((await rawRequest(port, { method: 'POST', path: '/hooks/deploy/go' })).status, 401);
  assert.equal((await rawRequest(port, { method: 'POST', path: '/hooks/deploy/go', headers })).status, 202);

  services.secrets.set('llm.groq.key', 'gsk-0987654321');
  assert.deepEqual((await api('GET', '/api/secrets')).json, stored.json, 'keys of providers are managed elsewhere');
  assert.equal((await api('PUT', '/api/secrets/llm.groq.key', { value: 'x' })).status, 400);
  assert.equal((await api('DELETE', '/api/secrets/llm.groq.key')).status, 400);
  assert.equal((await api('PUT', '/api/secrets/x%20y', { value: 'x' })).status, 400);
  assert.equal((await api('PUT', '/api/secrets/empty', { value: '' })).status, 400);
  assert.deepEqual((await api('DELETE', '/api/secrets/deploy-hook')).json, { secrets: [] });
  assert.equal((await api('DELETE', '/api/secrets/deploy-hook')).status, 404);
});
