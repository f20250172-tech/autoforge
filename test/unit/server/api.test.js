// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as errors from '../../../src/core/errors.js';
import { errorBody, statusOf } from '../../../src/server/http.js';
import { localMidnights } from '../../../src/server/routes-status.js';
import { startFakeLlmServer } from '../../helpers/fake-llm-server.js';
import { ROOT, rawRequest, startWorld } from './helpers.js';

const KEY = 'sk-very-secret-0123456789abcdef';

test('GET /api/status describes the installation and counts work', async (t) => {
  const { api, services, home, addProject } = await startWorld(t);
  const empty = (await api('GET', '/api/status')).json;
  assert.equal(empty.version, JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version);
  assert.equal(empty.node, process.version);
  assert.equal(empty.home, home);
  assert.equal(empty.scheduler.running, false);
  assert.equal(empty.llm.configured, true);
  assert.deepEqual(empty.counts, {
    runs: {
      queued: 0, running: 0, waiting_human: 0, waiting_quota: 0, sleeping: 0, paused: 0, succeeded: 0, failed: 0,
      cancelled: 0,
    },
    projects: 0, humanPending: 0, backlogPending: 0,
  });

  services.engine.registerKind('ask', (ctx) => ctx.human('q', { kind: 'approval', title: 'OK?' }));
  await services.engine.runToCompletion(services.engine.createRun({ kind: 'ask', title: 'Ask' }).id);
  services.engine.createRun({ kind: 'ask', title: 'Later' });
  services.backlog.add({ title: 'a', input: {} });
  addProject({});
  services.projects.archive(addProject({}).id);
  const { counts } = (await api('GET', '/api/status')).json;
  assert.equal(counts.runs.waiting_human, 1);
  assert.equal(counts.runs.queued, 1);
  assert.deepEqual([counts.projects, counts.humanPending, counts.backlogPending], [1, 1, 1]);
});

test('unknown addresses, bad bodies and large bodies are answered as JSON errors', async (t) => {
  const { api, port, token } = await startWorld(t);
  for (const [method, target] of [
    ['GET', '/api/nothing'], ['GET', '/api'], ['POST', '/api/status'], ['PUT', '/ui/js/app.js'], ['POST', '/'],
    ['GET', '/api/status/'], ['GET', '/api/runs//events'],
  ]) {
    const reply = await api(method, target);
    assert.equal(reply.status, 404, target);
    assert.equal(reply.json.error.code, 'E_NOT_FOUND');
  }
  assert.equal((await api('GET', '/api/%zz')).status, 400);
  for (const body of ['{', '[]', '"text"', '1', 'null', 'a=b', '{"request":"abcdef",}']) {
    const reply = await api('POST', '/api/backlog', body);
    assert.equal(reply.status, 400, body);
    assert.equal(reply.json.error.code, 'E_VALIDATION');
  }
  assert.equal((await api('POST', '/api/backlog', '\uFEFF{"request":"a byte order mark"}')).status, 200);

  const limit = 1024 * 1024;
  const padded = (/** @type {number} */ bytes) => '{"request":"just fits"}'.padEnd(bytes, ' ');
  assert.equal((await api('POST', '/api/backlog', padded(limit))).status, 200);
  const tooLarge = await api('POST', '/api/backlog', padded(limit + 1));
  assert.equal(tooLarge.status, 413);
  assert.match(tooLarge.json.error.message, /1 MB/);
  // Without Content-Length the size is known only while reading.
  const chunked = await rawRequest(port, {
    method: 'POST', path: '/api/backlog', body: padded(limit * 3),
    headers: { Authorization: `Bearer ${token}`, 'Transfer-Encoding': 'chunked' },
  });
  assert.equal(chunked.status, 413);
  // Deeply nested JSON must not bring the server down.
  const deep = `{"request":"abcdef","mode":${'['.repeat(200_000)}${']'.repeat(200_000)}}`;
  assert.ok((await api('POST', '/api/backlog', deep)).status >= 400);
  assert.equal((await api('GET', '/api/status')).status, 200);
});

test('errors have the documented status and never show internals', async (t) => {
  const cases = /** @type {Array<[Error, number]>} */ ([
    [new errors.ValidationError('x'), 400], [new errors.ConfigError('x'), 400], [new errors.AuthError('x'), 401],
    [new errors.PolicyError('x'), 403], [new errors.NotFoundError('x'), 404], [new errors.ConflictError('x'), 409],
    [new errors.LlmUnavailableError('x', { retryAt: 1 }), 503], [new errors.LlmQuotaError('x'), 503],
    [new errors.LlmRateLimitError('x'), 503], [new errors.LlmNetworkError('x'), 502],
    [new errors.LlmAuthError('x'), 502],
    [new errors.LlmInvalidOutputError('x'), 502], [new errors.ForgeError('x'), 500], [new TypeError('x'), 500],
  ]);
  for (const [err, status] of cases) assert.equal(statusOf(err), status, err.name);
  assert.equal(errorBody(new errors.LlmNetworkError('proxy is off'), '/logs').error.message, 'proxy is off');

  const { api, services, logger } = await startWorld(t);
  services.workflows.list = () => {
    throw new TypeError('secret detail in /home/someone');
  };
  const reply = await api('GET', '/api/workflows');
  assert.equal(reply.status, 500);
  assert.equal(reply.json.error.code, 'E_UNEXPECTED');
  assert.doesNotMatch(reply.text, /secret detail|someone|TypeError|\.js:/);
  assert.ok(logger.lines.some((line) => line.startsWith('error: request failed')));
});

test('providers can be added, tested and removed, and their keys are never shown', async (t) => {
  const { api, app, services } = await startWorld(t);
  const llm = await startFakeLlmServer();
  let reloads = 0;
  services.llm.reload = () => void reloads++;
  try {
    const before = (await api('GET', '/api/providers')).json;
    assert.deepEqual(before.providers, []);
    assert.ok(before.presets.some((/** @type {any} */ p) => p.id === 'freellmapi' && p.keyUrl));
    assert.deepEqual(before.routes, { plan: [], code: [], review: [], fast: [], chat: [] });

    const added = await api('POST', '/api/providers', {
      preset: 'freellmapi', baseUrl: `${llm.baseUrl}/`, apiKey: ` ${KEY}\n`, options: { headers: { 'X-Extra': KEY } },
    });
    assert.equal(added.status, 200);
    assert.equal(added.json.test.ok, true);
    assert.deepEqual(Object.keys(added.json.test).sort(), ['detail', 'latencyMs', 'models', 'ok', 'probe']);
    assert.deepEqual(added.json.test.probe.models, [{ model: 'auto', state: 'answers', text: 'auto: answers.' }]);
    assert.deepEqual(added.json.provider.options.models, ['auto', 'gemini-test', 'llama-test']);
    assert.equal(added.json.provider.hasKey, true);
    assert.equal(added.json.provider.keyHint, '••••cdef');
    assert.equal(llm.requests[0].headers.authorization, `Bearer ${KEY}`);
    assert.ok(reloads > 0);

    const listed = await api('GET', '/api/providers');
    assert.deepEqual(listed.json.routes.plan,
      [{ provider: 'freellmapi', model: 'auto:smart' }, { provider: 'freellmapi', model: 'auto' }]);
    const tested = await api('POST', '/api/providers/freellmapi/test');
    assert.equal(tested.json.ok, true);

    // Sending back what was shown keeps the hidden header; a chosen route is not touched by saving again.
    const plan = [{ provider: 'freellmapi', model: 'gemini-test' }];
    await api('PUT', '/api/routes', { routes: { ...listed.json.routes, plan } });
    const again = await api('POST', '/api/providers', {
      id: 'freellmapi', label: 'My proxy', options: added.json.provider.options,
    });
    assert.equal(again.json.provider.label, 'My proxy');
    assert.equal(again.json.provider.hasKey, true);
    assert.equal(llm.requests.at(-1)?.headers['x-extra'], KEY, 'the stored value is still sent');
    assert.deepEqual((await api('GET', '/api/providers')).json.routes.plan, plan);

    for (const reply of [added, listed, tested, again]) assert.ok(!reply.text.includes(KEY));

    assert.deepEqual((await api('DELETE', '/api/providers/freellmapi')).json, { ok: true });
    const after = (await api('GET', '/api/providers')).json;
    assert.deepEqual(after.providers, []);
    assert.deepEqual(after.routes.plan, []);
    assert.equal(services.secrets.has('llm.freellmapi.key'), false);
    assert.equal((await api('DELETE', '/api/providers/freellmapi')).status, 404);
    assert.equal((await api('POST', '/api/providers/freellmapi/test')).status, 404);
  } finally {
    await llm.close();
  }
});

test('a provider that cannot be reached is saved and says why', async (t) => {
  const { api } = await startWorld(t);
  const llm = await startFakeLlmServer();
  await llm.close(); // nothing listens there any more
  const reply = await api('POST', '/api/providers', {
    preset: 'custom', label: 'My Server', baseUrl: llm.baseUrl, apiKey: KEY,
  });
  assert.equal(reply.status, 200);
  assert.equal(reply.json.provider.id, 'my-server', 'a second custom server must not replace the first');
  assert.equal(reply.json.test.ok, false);
  assert.match(reply.json.test.detail, /Cannot reach/);
  assert.ok(!reply.text.includes(KEY));
});

test('provider input is checked without repeating the key', async (t) => {
  const { api, app } = await startWorld(t);
  const base = { preset: 'custom', baseUrl: 'http://127.0.0.1:9/v1' };
  for (const body of [
    {}, { preset: 'nope' }, { ...base, apiKey: `${KEY} and more` }, { ...base, apiKey: `${KEY}\n${KEY}` },
    { ...base, apiKey: { KEY } }, { ...base, enabled: 'yes' }, { ...base, kind: 'mock' },
    { ...base, baseUrl: 'ftp://x' },
    { ...base, baseUrl: `http://user:${KEY}@127.0.0.1:9` }, { ...base, baseUrl: `http://127.0.0.1:9/?key=${KEY}` },
    { ...base, options: { limits: { rpm: 0 } } }, { ...base, options: { headers: { A: '••••' } } },
    { ...base, options: { headers: { A: 1 } } },
  ]) {
    const reply = await api('POST', '/api/providers', body);
    assert.equal(reply.status, 400, JSON.stringify(body));
    assert.ok(!reply.text.includes(KEY), reply.text);
  }
  assert.deepEqual(app.providers.list(), []);
});

test('a chain that AutoForge chose leaves out a model that is not there; one of a person keeps it, and it comes back', async (t) => {
  const { api } = await startWorld(t);
  let isInstalled = false;
  const llm = await startFakeLlmServer((body) => (body.model === 'gemini-test' && !isInstalled
    ? { status: 404, json: { error: { message: 'model "gemini-test" not found' } } } : { text: 'OK' }));
  try {
    const added = await api('POST', '/api/providers', { preset: 'custom', label: 'Mine', baseUrl: llm.baseUrl });
    assert.equal(added.status, 200, added.text);
    assert.deepEqual(added.json.test.probe.models.map((/** @type {any} */ m) => [m.model, m.state]).sort(),
      [['auto', 'answers'], ['gemini-test', 'missing'], ['llama-test', 'answers']]);
    const { routes } = (await api('GET', '/api/providers')).json;
    assert.ok(routes.code.length > 0 && !JSON.stringify(routes).includes('gemini-test'));

    const plan = ['llama-test', 'gemini-test', 'auto'].map((model) => ({ provider: 'mine', model, temperature: 0.1 }));
    await api('PUT', '/api/routes', { routes: { ...routes, plan } });
    assert.equal((await api('POST', '/api/providers/mine/test')).json.probe.answered, true);
    assert.deepEqual((await api('GET', '/api/providers')).json.routes.plan, plan);
    isInstalled = true;
    await api('POST', '/api/providers/mine/test');
    assert.deepEqual((await api('GET', '/api/providers')).json.routes.plan, plan);

    const calls = llm.requests.length;
    const off = await api('POST', '/api/providers', { id: 'mine', enabled: false });
    assert.equal(off.json.test.probe, null, 'switching a provider off tries no models');
    assert.equal(llm.requests.slice(calls).filter((r) => r.method === 'POST').length, 0);
  } finally {
    await llm.close();
  }
});

test('routes must be complete and name existing providers', async (t) => {
  const { api, app } = await startWorld(t);
  app.providers.save({ id: 'local', baseUrl: 'http://127.0.0.1:9/v1' });
  const none = { plan: [], code: [], review: [], fast: [], chat: [] };
  const route = { provider: 'local', model: 'm', temperature: 0.3 };
  const saved = await api('PUT', '/api/routes', { routes: { ...none, plan: [route] } });
  assert.deepEqual(saved.json, { routes: { ...none, plan: [route] } });
  const chat = [route, { provider: 'x', model: 'm' }];
  const unknown = await api('PUT', '/api/routes', { routes: { ...none, chat } });
  assert.equal(unknown.status, 400);
  assert.equal(unknown.json.error.details.errors[0].path, 'routes.chat.1.provider');
  for (const routes of [
    undefined, [], { plan: [] }, { ...none, plan: [{ provider: 'local' }] }, { ...none, other: [] },
  ]) {
    assert.equal((await api('PUT', '/api/routes', { routes })).status, 400);
  }
  assert.deepEqual((await api('GET', '/api/providers')).json.routes.plan, [route]);
});

test('settings are validated and merged over the defaults', async (t) => {
  const { api, services } = await startWorld(t);
  const { settings, defaults } = (await api('GET', '/api/settings')).json;
  const keys = ['builder.defaults', 'llm.defaults', 'production', 'research', 'safety', 'server'];
  assert.deepEqual(Object.keys(settings).sort(), keys);
  assert.deepEqual(settings, defaults);

  const windows = [{ days: [1, 5], start: '22:00', end: '06:30' }];
  const saved = await api('PUT', '/api/settings/production', { value: { enabled: true, windows } });
  assert.deepEqual(saved.json, { key: 'production', value: { enabled: true, windows, concurrency: 1 } });
  assert.deepEqual((await api('GET', '/api/settings')).json.settings.production, saved.json.value);
  for (const key of keys) {
    const reply = await api('PUT', `/api/settings/${key}`, { value: defaults[key] });
    assert.equal(reply.status, 200, `${key}: ${reply.text}`); // what the API shows, it also accepts
  }
  const hosts = { host: '0.0.0.0', port: 5000, allowedHosts: ['forge.lan', '[fe80::1]'] };
  assert.deepEqual((await api('PUT', '/api/settings/server', { value: hosts })).json.value, hosts);

  const invalid = {
    'production': [
      { concurrency: 0 }, { concurrency: 5 }, { concurrency: 1.5 }, { windows: [] }, { windows: null },
      { enable: true },
      { windows: [{ days: [7], start: '09:00', end: '10:00' }] },
      { windows: [{ days: [1], start: '9:00', end: '10:00' }] },
      { windows: [{ days: [1], start: '09:00', end: '24:00' }] },
      { windows: [{ days: [], start: '09:00', end: '10:00' }] },
    ],
    'server': [{ port: 0 }, { port: '80' }, { host: 'a b' }, { allowedHosts: 'x' }, { allowedHosts: ['http://x'] }],
    'safety': [
      { allowedCommands: [1] }, { allowedCommands: ['/bin/sh'] }, { deniedPatterns: ['('] }, { commandTimeoutMs: -1 },
    ],
    'builder.defaults': [{ maxFiles: 0 }, { gates: { spec: 'yes' } }, { research: 'maybe' }],
    'research': [{ engines: ['bing'] }, { searxngUrl: 'javascript:alert(1)' }, { maxPagesPerQuestion: 0 }],
    'llm.defaults': [{ dailyCallCap: 0 }, { temperature: { plan: 3 } }, { maxTokens: { plan: -5 } }],
  };
  for (const [key, values] of Object.entries(invalid)) {
    for (const value of values) {
      const reply = await api('PUT', `/api/settings/${key}`, { value });
      assert.equal(reply.status, 400, `${key} ${JSON.stringify(value)}`);
      assert.ok(reply.json.error.details.errors.length > 0);
    }
  }
  assert.equal((await api('PUT', '/api/settings/production', { value: 5 })).status, 400);
  assert.equal((await api('PUT', '/api/settings/production', { enabled: true })).status, 400);
  assert.equal((await api('PUT', '/api/settings/server', '{"value":{"__proto__":{"port":1}}}')).status, 400);
  for (const key of ['llm.routes', 'other', '__proto__', 'constructor']) {
    assert.equal((await api('PUT', `/api/settings/${key}`, { value: {} })).status, 404, key);
  }
  assert.equal(services.settings.get('llm.routes', null), null);
});

test('usage is summed per local day and per model', async (t) => {
  const { api, services, app } = await startWorld(t);
  const midnight = new Date(new Date().setHours(0, 0, 0, 0)).getTime();
  const add = (/** @type {number} */ ts, /** @type {any} */ row = {}) => services.db.run(
    `INSERT INTO llm_calls (ts, role, provider_id, model, routed_via, status, prompt_tokens, completion_tokens, cached)
     VALUES (?, 'code', 'p', ?, ?, ?, 10, 5, ?)`,
    [ts, row.model ?? 'm', row.via ?? null, row.status ?? 'ok', row.cached ?? 0],
  );
  add(midnight);
  add(midnight + 1, { status: 'quota', via: 'groq/llama' });
  add(midnight + 2, { cached: 1 });
  add(midnight - 1);
  add(localMidnights(Date.now(), 3)[0] - 1, { model: 'old' });

  const { json } = await api('GET', '/api/usage?days=3');
  assert.deepEqual(json.today, { calls: 2, okCalls: 1, promptTokens: 20, completionTokens: 10 });
  const days = json.byDay.map((/** @type {any} */ d) => [d.calls, d.okCalls, d.tokens]);
  assert.deepEqual(days, [[0, 0, 0], [1, 1, 15], [2, 1, 30]]);
  const now = new Date();
  const two = (/** @type {number} */ n) => String(n).padStart(2, '0');
  assert.equal(json.byDay[2].day, `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`);
  assert.deepEqual(json.byModel, [
    { model: 'p/m', calls: 2, tokens: 30 }, { model: 'groq/llama', calls: 1, tokens: 15 },
  ]);
  assert.equal(json.freellmapi, null);
  assert.equal((await api('GET', '/api/usage')).json.byDay.length, 7);
  for (const bad of ['0', '-1', 'x', '1.5']) assert.equal((await api('GET', `/api/usage?days=${bad}`)).status, 400);

  const proxy = await startFakeLlmServer(() => ({
    json: { month: '2030-01', requests: 12, tokens: 3400, resetsAt: '2030-02-01', byPlatform: [] },
  }));
  try {
    app.providers.save({ preset: 'freellmapi', baseUrl: proxy.baseUrl, apiKey: KEY });
    assert.deepEqual((await api('GET', '/api/usage')).json.freellmapi, {
      month: '2030-01', requests: 12, tokens: 3400, resetsAt: '2030-02-01',
    });
    proxy.setHandler(() => ({ status: 500, json: {} }));
    assert.equal((await api('GET', '/api/usage')).json.freellmapi, null);
    fs.writeFileSync(services.paths.secretKeyFile, 'damaged');
    assert.equal((await api('GET', '/api/usage')).json.freellmapi, null);
  } finally {
    await proxy.close();
  }
});

test('the dashboard files are served, and nothing else', async (t) => {
  const { api, port, token, home } = await startWorld(t);
  const headers = { Authorization: `Bearer ${token}` };
  for (const target of ['/', '/runs/run_1', '/settings?tab=models', '/ui', '/ui/', '/index.html']) {
    const reply = await rawRequest(port, { path: target, headers });
    assert.equal(reply.status, 200, target);
    assert.equal(reply.headers['content-type'], 'text/html; charset=utf-8');
    assert.match(reply.text, /Test dashboard/);
  }
  const script = await rawRequest(port, { path: '/ui/js/app.js?v=1', headers });
  assert.equal(script.headers['content-type'], 'text/javascript; charset=utf-8');
  assert.equal(script.text, 'export const ok = true;\n');
  const head = await rawRequest(port, { method: 'HEAD', path: '/ui/js/app.js', headers });
  assert.deepEqual([head.status, head.text, head.headers['content-length']], [200, '', '24']);

  for (const target of ['/ui/js/missing.js', '/ui/js', '/ui/js/app.js/x']) {
    assert.equal((await rawRequest(port, { path: target, headers })).status, 404, target);
  }
  fs.writeFileSync(path.join(home, 'outside.txt'), 'outside');
  const attempts = [
    '/ui/../outside.txt', '/ui/%2e%2e/outside.txt', '/ui/..%2foutside.txt', '/ui/..%5coutside.txt',
    '/ui/js/../../outside.txt', '/ui/js/..%2f..%2fdashboard.token', '/ui//etc/passwd', '/ui/%2fetc%2fpasswd',
    '/ui/index.html%00.js', '/ui/C:%5cWindows%5cwin.ini',
  ];
  if (process.platform !== 'win32') {
    fs.symlinkSync(path.join(home, 'outside.txt'), path.join(home, 'ui', 'link.txt'));
    attempts.push('/ui/link.txt');
  }
  for (const target of attempts) {
    const reply = await rawRequest(port, { path: target, headers });
    assert.ok([403, 404].includes(reply.status), `${target}: ${reply.status}`);
    assert.doesNotMatch(reply.text, /^outside|root:/);
    assert.ok(!reply.text.includes(token), target);
  }
  fs.rmSync(path.join(home, 'ui', 'index.html'));
  const broken = await api('GET', '/');
  assert.equal(broken.status, 404);
  assert.match(broken.json.error.message, /not installed completely/);
});
