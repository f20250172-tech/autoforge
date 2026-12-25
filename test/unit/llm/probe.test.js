// @ts-check
/** Trying the models of a provider: which are asked, what the person is told, and which chain comes out of it. */
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import test from 'node:test';
import { createFakeClock } from '../../../src/core/clock.js';
import { CancelledError, LlmModelGoneError, LlmRateLimitError, LlmTimeoutError } from '../../../src/core/errors.js';
import { createSecretStore } from '../../../src/core/secrets.js';
import { createSettingsStore, getSetting } from '../../../src/core/settings.js';
import { chatCompletion } from '../../../src/llm/client.js';
import { MAX_PROBES, applyProbe, testWithModels } from '../../../src/llm/probe.js';
import { createProviderStore, defaultRoutesFor } from '../../../src/llm/providers.js';
import { createTestDb } from '../../helpers/db.js';
import { useTempDir } from '../../helpers/tmp.js';

/** @typedef {import('../../../src/types.js').ProviderConfig} ProviderConfig */
/** @typedef {[status: number, body: unknown]} Answer */

const KEY = 'AIza-SECRET-0123456789abcdef';
/** @type {Answer} */
const OK = [200, { choices: [{ message: { content: 'OK' }, finish_reason: 'stop' }], usage: { prompt_tokens: 4, completion_tokens: 1 } }];
/** @type {Answer} */
const GONE = [404, [{ error: { code: 404, status: 'NOT_FOUND',
  message: 'This model models/gemini-2.5-pro is no longer available to new users.' } }]];
/** @type {Answer} */
const NO_ALLOWANCE = [429, [{ error: { code: 429, status: 'RESOURCE_EXHAUSTED',
  message: `You exceeded your current quota, limit: 0. Key ${KEY}` } }]];
/** @type {Answer} */
const BUSY = [503, { error: { code: 503, message: 'This model is currently experiencing high demand.' } }];

/** The test server stands for one far away, although its address is on this computer. @type {typeof chatCompletion} */
const asRemote = (provider, secret, request, options) => chatCompletion(provider, secret, request, {
  ...options, ...(provider.kind === 'freellmapi' ? {} : { modelHome: 'remote' }),
});

/**
 * A provider whose list of models says nothing about what works.
 * @param {import('node:test').TestContext} t @param {Record<string, Answer>} answers by model
 */
async function world(t, answers) {
  /** @type {Array<{ model: string, body: any }>} */
  const asked = [];
  let active = 0;
  const state = { answers, mostAtOnce: 0, listStatus: 200 };
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    if (req.method === 'GET') {
      res.writeHead(state.listStatus, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: Object.keys(state.answers).map((id) => ({ id })) }));
      return;
    }
    const body = JSON.parse(raw);
    asked.push({ model: body.model, body });
    state.mostAtOnce = Math.max(state.mostAtOnce, ++active);
    setImmediate(() => {
      active--;
      const [status, json] = state.answers[body.model] ?? [404, { error: { message: `model "${body.model}" not found` } }];
      res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(json));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  const clock = createFakeClock();
  const db = createTestDb(clock);
  t.after(() => {
    db.close();
    server.closeAllConnections();
    server.close();
  });
  const settings = createSettingsStore(db, clock);
  const secrets = createSecretStore(db, path.join(useTempDir(t), 'key'), clock);
  const providers = createProviderStore({ db, secrets, clock });
  const baseUrl = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}/v1`;
  const saved = providers.save({ id: 'g', kind: 'openai', label: 'Gemini', baseUrl, apiKey: KEY });

  /** What the command line and the dashboard do. @param {'every role' | 'empty roles'} [fill] @param {any} [attempt] */
  async function run(fill = 'every role', attempt = asRemote) {
    const provider = /** @type {ProviderConfig} */ (providers.get(saved.id));
    const result = await testWithModels({ db, settings, clock, attempt }, provider, KEY);
    if (result.models.length > 0) providers.setModels(saved.id, result.models);
    applyProbe(settings, provider, /** @type {ProviderConfig} */ (providers.get(saved.id)), result.probe, { fill });
    return result;
  }
  const chain = (/** @type {import('../../../src/types.js').Role} */ role = 'code') =>
    getSetting(settings, 'llm.routes')[role].map((r) => (r.provider === 'g' ? r.model : `${r.provider}/${r.model}`));
  return { db, settings, providers, clock, asked, state, run, chain };
}

const LIVE = {
  'gemini-2.5-pro': GONE, 'gemini-3.1-pro-preview': NO_ALLOWANCE, 'gemini-3-flash': OK, 'gemini-3-flash-lite': OK,
  'gemini-2.5-flash': BUSY, 'text-embedding-004': OK,
};

test('retired models are left out, those that answer come first, the others stay as a fallback', async (t) => {
  const w = await world(t, LIVE);
  const { ok, probe } = await w.run();
  assert.equal(ok, true);
  assert.equal(probe?.answered, true);
  for (const role of /** @type {const} */ (['plan', 'code', 'review', 'fast', 'chat'])) {
    const chain = w.chain(role);
    assert.ok(chain.length > 1 && !chain.includes('gemini-2.5-pro') && !chain.includes('text-embedding-004'), chain.join());
    assert.ok(chain[0].startsWith('gemini-3-flash'), chain.join());
  }
  assert.equal(w.chain().at(-1), 'gemini-3.1-pro-preview');
  const text = Object.fromEntries((probe?.models ?? []).map((r) => [r.model, r.text]));
  assert.match(text['gemini-2.5-pro'], /^gemini-2\.5-pro: the provider answered that it does not offer this model; asking once more at \d\d:\d\d \(This model/);
  assert.match(text['gemini-3.1-pro-preview'], /^gemini-3\.1-pro-preview: no allowance for this account right now; kept as a fallback/);
  assert.equal(text['gemini-3-flash'], 'gemini-3-flash: answers.');

  // Tiny requests, one after another, none twice, and in the ledger like any other.
  assert.equal(w.state.mostAtOnce, 1);
  assert.ok(w.asked.length <= MAX_PROBES && new Set(w.asked.map((a) => a.model)).size === w.asked.length);
  for (const { body } of w.asked) {
    assert.deepEqual(body.messages, [{ role: 'user', content: 'Reply with OK' }]);
    assert.ok(body.stream === false && body.max_tokens <= 20);
  }
  const ledger = w.db.all('SELECT * FROM llm_calls ORDER BY id');
  assert.deepEqual(ledger.map((r) => r.model), w.asked.map((a) => a.model));
  assert.deepEqual([...new Set(ledger.map((r) => r.purpose))], ['provider.test']);
  assert.equal(ledger.find((r) => r.model === 'gemini-2.5-pro')?.status, 'model_gone');
  assert.equal(ledger.find((r) => r.model === 'gemini-3-flash')?.prompt_tokens, 4);
  const everything = JSON.stringify([probe, ledger, w.settings.all()]);
  assert.ok(!everything.includes(KEY) && everything.includes('••••cdef'), 'the key is not repeated');
});

test('a chain chosen by a person keeps every model and its order, also one that is retired', async (t) => {
  const w = await world(t, LIVE);
  const mine = [
    { provider: 'g', model: 'gemini-3.1-pro-preview', temperature: 0.3 }, { provider: 'other', model: 'x' },
    { provider: 'g', model: 'gemini-2.5-pro' }, { provider: 'g', model: 'gemini-3-flash-lite' },
  ];
  w.settings.set('llm.routes', { ...getSetting(w.settings, 'llm.routes'), code: mine });
  await w.run('empty roles');
  assert.deepEqual(getSetting(w.settings, 'llm.routes').code, mine);
  assert.ok(w.asked.some((a) => a.model === 'gemini-2.5-pro'), 'models in use are tried');
  assert.ok(w.chain('plan')[0].startsWith('gemini-3-flash'), 'roles without a model get a chain');
  await w.run('every role');
  assert.deepEqual(getSetting(w.settings, 'llm.routes').code.slice(0, 4), mine);

  // Moving one of the chosen models by hand makes the chain a person's own.
  const [first, second, ...rest] = getSetting(w.settings, 'llm.routes').plan;
  w.settings.set('llm.routes', { ...getSetting(w.settings, 'llm.routes'), plan: [second, first, ...rest] });
  const before = w.chain('plan');
  w.state.answers = { ...LIVE, [before[0]]: BUSY };
  await w.run('empty roles');
  assert.deepEqual(w.chain('plan'), before);
});

test('an automatic chain follows every later test, and a failed test changes nothing', async (t) => {
  const w = await world(t, LIVE);
  await w.run('empty roles');
  const first = w.chain();
  w.state.listStatus = 500;
  assert.equal((await w.run('empty roles')).probe, null);
  assert.equal((await w.run('every role')).probe, null);
  assert.deepEqual(w.chain(), first, 'what was left out does not come back untested');
  w.state.listStatus = 200;
  w.state.answers = Object.fromEntries(Object.keys(LIVE).map((id) => [id, BUSY]));
  await w.run('empty roles');
  assert.deepEqual(w.chain(), first, 'without any answer there is no better order');
  w.state.answers = { ...LIVE, 'gemini-3.1-pro-preview': OK };
  await w.run('empty roles');
  assert.equal(w.chain()[0], 'gemini-3.1-pro-preview', 'the strongest model answers now');
});

test('a chain that an earlier version has chosen from the list alone is repaired', async (t) => {
  const w = await world(t, LIVE);
  w.providers.setModels('g', Object.keys(LIVE));
  w.settings.set('llm.routes', defaultRoutesFor(/** @type {ProviderConfig} */ (w.providers.get('g'))));
  assert.ok(w.chain().includes('gemini-2.5-pro'));
  await w.run('empty roles');
  assert.ok(w.chain()[0].startsWith('gemini-3-flash') && !w.chain().includes('gemini-2.5-pro'), w.chain().join());
});

test('without an answer the provider is still used, and the message says so', async (t) => {
  const names = ['claude-x', 'deepseek-x', 'qwen-72b', 'llama-70b', 'gemma-2b', 'mistral-small', 'phi-4', 'glm-5', 'kimi-2'];
  const w = await world(t, Object.fromEntries(names.map((id) => [id, BUSY])));
  const { ok, probe } = await w.run();
  assert.deepEqual([ok, probe?.answered], [true, false]);
  assert.match(probe?.summary ?? '', /No model of Gemini answered just now\. It is saved and will be tried again/);
  assert.equal(w.asked.length, MAX_PROBES, 'other models of the provider are tried as well, up to the limit');
  assert.ok(w.chain().length > 1);
  // When only a model outside the usual chain answers, it is used.
  const last = w.asked.at(-1)?.model ?? '';
  w.state.answers[last] = OK;
  await w.run();
  assert.equal(w.chain()[0], last);
});

test('a key that is refused by the models is reported, although the list is public', async (t) => {
  const refused = /** @type {Answer} */ ([401, { error: { message: `No such key ${KEY}` } }]);
  const w = await world(t, { 'llama-70b': refused, 'qwen-72b': refused, 'gemma-2b': refused });
  const { ok, detail } = await w.run();
  assert.equal(ok, false);
  assert.match(detail, /^Gemini rejected the key: No such key ••••cdef/);
  assert.equal(w.asked.length, 2, 'one more model was tried before the key was blamed');
});

test('a 401 for one model is not blamed on a key that works for another', async (t) => {
  const refused = /** @type {Answer} */ ([401, { error: { message: 'Not allowed' } }]);
  // Whichever is asked first, the refusal or the answer.
  for (const working of ['llama-70b', 'gemma-2b']) {
    const w = await world(t, { 'llama-70b': refused, 'gemma-2b': refused, [working]: OK });
    const { ok, detail, probe } = await w.run();
    assert.deepEqual([ok, probe?.keyProblem, probe?.answered], [true, null, true], detail);
    const other = probe?.models.find((r) => r.model !== working);
    assert.equal(other?.state, 'no_allowance');
    assert.match(other?.text ?? '', /: this key may not use it, although it works for other models/);
    assert.equal(w.chain()[0], working);
    assert.equal(w.asked.length, 2, 'the test went on');
  }
  // A single model leaves nobody else to ask.
  const single = await world(t, { 'llama-70b': refused });
  assert.match((await single.run()).detail, /rejected the key/);
});

test('a model that is missing on a local server is kept, and used as soon as it is there', async (t) => {
  const w = await world(t, { 'gemma-2b': OK });
  const mine = ['qwen-32b', 'gemma-2b'].map((model) => ({ provider: 'g', model }));
  w.settings.set('llm.routes', { plan: mine, code: mine, review: mine, fast: mine, chat: mine });
  const { probe } = await w.run('empty roles', chatCompletion);
  const missing = probe?.models.find((r) => r.model === 'qwen-32b');
  assert.equal(missing?.state, 'missing');
  assert.match(missing?.text ?? '', /not installed on the server; asking again from \d\d:\d\d/);
  assert.deepEqual(w.chain(), ['qwen-32b', 'gemma-2b']);
  assert.equal(w.db.get('SELECT cooldown_until AS at FROM llm_route_state')?.at, w.clock.now() + 60_000);
  w.state.answers['qwen-32b'] = OK;
  await w.run('empty roles', chatCompletion);
  assert.deepEqual([w.chain(), w.db.all('SELECT * FROM llm_route_state')], [['qwen-32b', 'gemma-2b'], []]);
});

test('tests count as requests: pressing the button twice proves nothing, ten minutes later it does', async (t) => {
  const w = await world(t, { 'llama-70b': GONE, 'gemma-2b': OK });
  const rest = () => Number(w.db.get("SELECT cooldown_until AS at FROM llm_route_state WHERE route_key = 'g|llama-70b'")?.at);
  const first = w.clock.now();
  await w.run();
  w.clock.advance(60_000);
  await w.run();
  assert.equal(rest(), first + 10 * 60_000);
  w.clock.advance(9 * 60_000);
  await w.run();
  assert.equal(rest(), w.clock.now() + 24 * 3600_000);
  w.state.answers['llama-70b'] = OK;
  await w.run();
  assert.equal(w.db.all('SELECT * FROM llm_route_state').length, 0);
  assert.equal(w.chain()[0], 'llama-70b', 'an automatic chain takes it back');
});

test('FreeLLMAPI is asked once, through its own "auto", and keeps its routes', async (t) => {
  const w = await world(t, { auto: GONE, 'gemini-test': OK });
  w.providers.save({ id: 'g', kind: 'freellmapi' });
  const { probe } = await w.run();
  assert.deepEqual(w.asked.map((a) => a.model), ['auto']);
  assert.match(probe?.models[0].text ?? '', /^auto: did not answer/);
  assert.deepEqual([w.chain(), w.chain('fast')], [['auto:smart', 'auto'], ['auto:fast', 'auto']]);
  // When "auto" answers, the rests of its other choices end as well.
  for (const model of ['auto', 'auto:smart', 'auto:fast']) {
    w.db.run('INSERT INTO llm_route_state (route_key, cooldown_until, updated_at) VALUES (?, 9e15, 0)', [`g|${model}`]);
  }
  w.state.answers.auto = OK;
  await w.run();
  assert.equal(w.db.all('SELECT * FROM llm_route_state').length, 0);
});

test('the limits of the provider and those of the person apply to the test as well', async (t) => {
  const w = await world(t, LIVE);
  w.providers.save({ id: 'g', options: { limits: { rpd: 2 } } });
  w.state.answers = { ...LIVE, 'gemini-2.5-pro': OK, 'gemini-3.1-pro-preview': OK };
  await w.run();
  assert.equal(w.asked.length, 2);
  const { probe } = await w.run();
  assert.equal(w.asked.length, 2);
  assert.match(probe?.summary ?? '', /not tried, because your own daily limit is used up/);
  assert.ok(w.chain().length > 1);
  w.clock.advance(86_400_000);
  w.providers.save({ id: 'g', enabled: false });
  assert.equal((await w.run()).probe, null, 'a provider that is switched off is left alone');
});

test('a slow model on this computer keeps its place, a slow one elsewhere does not', async (t) => {
  const w = await world(t, { 'qwen-72b': OK, 'gemma-2b': OK });
  /** @type {any[]} */
  const limits = [];
  const attempt = async (/** @type {any} */ _p, /** @type {any} */ _s, /** @type {any} */ { model }, /** @type {any} */ options) => {
    limits.push(options.totalTimeoutMs);
    if (model === 'qwen-72b') throw new LlmTimeoutError('Gemini: no complete answer within 20 s');
    return { text: 'OK', finishReason: 'stop', usage: { promptTokens: 1, completionTokens: 1 }, routedVia: null, status: 200 };
  };
  await w.run('every role', attempt);
  assert.equal(w.chain()[0], 'qwen-72b', '127.0.0.1');
  assert.ok(limits.every((ms) => ms === 20_000));
  w.providers.save({ id: 'g', baseUrl: w.providers.get('g')?.baseUrl.replace('127.0.0.1', 'localhost.example') });
  const provider = /** @type {ProviderConfig} */ (w.providers.get('g'));
  const probe = { answered: true, summary: '', keyProblem: null, models: [
    { model: 'qwen-72b', state: /** @type {const} */ ('slow'), text: '' },
    { model: 'gemma-2b', state: /** @type {const} */ ('answers'), text: '' },
  ] };
  applyProbe(w.settings, provider, provider, probe, { fill: 'empty roles' });
  assert.equal(w.chain()[0], 'gemma-2b');
});

test('a model that answers may be used at once, whatever happened before; the test can be cancelled', async (t) => {
  const w = await world(t, { 'qwen-72b': OK, 'gemma-2b': OK });
  for (const model of ['qwen-72b', 'gemma-2b']) {
    w.db.run('INSERT INTO llm_route_state (route_key, cooldown_until, updated_at) VALUES (?, 9e15, 0)', [`g|${model}`]);
  }
  const attempt = async (/** @type {any} */ _p, /** @type {any} */ _s, /** @type {any} */ { model }) => {
    if (model === 'qwen-72b') throw new LlmModelGoneError('Gemini: gone', { status: 404 });
    throw new LlmRateLimitError('Gemini: slow down');
  };
  const { probe } = await w.run('every role', attempt);
  assert.deepEqual(probe?.models.map((r) => r.state), ['gone', 'busy']);
  assert.equal(w.db.all('SELECT * FROM llm_route_state').length, 2);
  await w.run();
  assert.equal(w.db.all('SELECT * FROM llm_route_state').length, 0);

  const provider = /** @type {ProviderConfig} */ (w.providers.get('g'));
  const cancelled = async () => {
    throw new CancelledError();
  };
  await assert.rejects(testWithModels({ ...w, attempt: cancelled }, provider, KEY), { code: 'E_CANCELLED' });
});
