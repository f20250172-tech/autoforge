// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { parseDays, parseHours } from '../../../src/cli/setup.js';
import { LlmModelGoneError } from '../../../src/core/errors.js';
import { createRouteStates } from '../../../src/llm/route-state.js';
import { startFakeLlmServer } from '../../helpers/fake-llm-server.js';
import { useCli } from './helpers.js';

const KEY = 'freellmapi-abcdef0123456789';
/** Nothing listens on the discard port of the loopback address; the connection is refused at once. */
const DEAD_URL = 'http://127.0.0.1:9/v1';

/** @param {import('node:test').TestContext} t */
async function useServer(t) {
  const server = await startFakeLlmServer();
  t.after(() => server.close());
  return server;
}

test('wizard: FreeLLMAPI with key, production hours, next steps; the key is stored but never shown', async (t) => {
  const server = await useServer(t);
  const cli = useCli(t, { llm: null });
  for (const tty of [false, true]) {
    const result = await cli.forge(['setup'], {
      tty,
      script: [
        [/Number \[1\]: $/, ''],
        [/Address of the server \[.*\]: $/, 'not a url'],
        [/not a valid URL[\s\S]*: $/, server.baseUrl],
        [/Key.*hidden.*: $/, KEY],
        [/backup\? \(y\/N\).*: $/, ''],
        [/Number \[1\]: $/, '2'],
        [/Hours \[09:00-15:00\]: $/, '25-3'],
        [/not a time span[\s\S]*: $/, '8-16:30'],
        [/Days.*: $/, 'mon-fri'],
      ],
    });
    assert.equal(result.code, 0, result.out + result.err);
    assert.equal(result.unused, 0, 'every question was asked');
    assert.doesNotMatch(result.out + result.err, new RegExp(KEY));
    assert.doesNotMatch(result.out, /abcdef/);
    assert.match(result.out, /Connected\. 2 models available/);
    assert.match(result.out, /from 08:00 to 16:30, mon, tue, wed, thu, fri/);
    assert.match(result.out, /forge start/);
  }
  assert.equal(server.requests[0].headers.authorization, `Bearer ${KEY}`);
  await cli.withApp(({ providers, services }) => {
    const [provider] = providers.list();
    assert.equal(provider.id, 'freellmapi');
    assert.equal(providers.secretOf(provider), KEY);
    assert.deepEqual(provider.options.models, ['auto', 'gemini-test', 'llama-test']);
    assert.deepEqual(services.settings.get('llm.routes', {}).code,
      [{ provider: 'freellmapi', model: 'auto:smart' }, { provider: 'freellmapi', model: 'auto' }]);
    const production = services.settings.get('production', {});
    assert.deepEqual(production.windows, [{ days: [1, 2, 3, 4, 5], start: '08:00', end: '16:30' }]);
    assert.equal(production.enabled, true);
  });
});

test('wizard with all answers piped in at once', async (t) => {
  const server = await useServer(t);
  const cli = useCli(t, { llm: null });
  const result = await cli.forge(['setup'], { input: `1\n${server.baseUrl}\n${KEY}\nn\n1\n` });
  assert.equal(result.code, 0, result.out + result.err);
  const tooShort = await cli.forge(['setup'], { input: '1\n' });
  assert.equal(tooShort.code, 1);
  assert.match(tooShort.err, /input ended/i);
});

test('wizard: a failed test can be retried, skipped or saved; skipping keeps what was there before', async (t) => {
  const server = await useServer(t);
  const cli = useCli(t, { llm: null });
  const skipped = await cli.forge(['setup'], { input: `1\n${DEAD_URL}\n${KEY}\n3\nn\n1\n` });
  assert.equal(skipped.code, 0, skipped.err);
  assert.match(skipped.out, /Cannot reach/);
  assert.match(skipped.out, /No model provider is set up yet/);
  await cli.withApp(({ providers, services }) => {
    assert.deepEqual(providers.list(), []);
    assert.deepEqual(services.secrets.list(), []);
  });

  const retried = await cli.forge(['setup'], { input: `1\n${DEAD_URL}\n${KEY}\n1\n${server.baseUrl}\n\nn\n1\n` });
  assert.match(retried.out, /Saved FreeLLMAPI/, retried.out);
  const again = await cli.forge(['providers', 'add'], { input: `1\n${DEAD_URL}\nother-key-000000\n3\n` });
  assert.equal(again.code, 1);
  await cli.withApp(({ providers }) => {
    assert.equal(providers.list()[0].baseUrl, server.baseUrl);
    assert.equal(providers.secretOf(providers.list()[0]), KEY);
  });

  const saved = await cli.forge(['providers', 'add'], { input: `2\n${DEAD_URL}\n2\n` });
  assert.equal(saved.code, 0, saved.err);
  assert.match(saved.out, /models are not known yet/);
});

test('Ctrl+C in the wizard stops it and leaves nothing half-saved', async (t) => {
  const cli = useCli(t, { llm: null });
  const signals = new EventEmitter();
  const result = await cli.forge(['setup'], {
    tty: true,
    signals,
    script: [
      [/Number \[1\]: $/, '1'],
      [/Address.*: $/, DEAD_URL],
      [/hidden.*: $/, KEY],
      [/What now\? \[1\]: $/, '\x03'],
    ],
  });
  assert.equal(result.code, 130, result.out + result.err);
  assert.equal(result.listeners, 0, 'signal handlers are removed');
  await cli.withApp(({ providers }) => assert.deepEqual(providers.list(), []));
});

test('without questions: the key comes from an environment variable', async (t) => {
  const server = await useServer(t);
  const cli = useCli(t, { llm: null });
  const args = [
    'setup',
    '--preset',
    'freellmapi',
    '--url',
    server.baseUrl,
    '--key-env',
    'MY_KEY',
    '--hours',
    '22:00-6:00',
    '--days',
    'sat,sun',
  ];
  const { code, json, out, err } = await cli.forgeJson(args, { env: { MY_KEY: KEY } });
  assert.equal(code, 0, err);
  assert.equal(json.test.ok, true);
  assert.equal(json.provider.hasKey, true);
  assert.equal(json.provider.secretName, undefined);
  assert.deepEqual(json.production.windows, [{ days: [0, 6], start: '22:00', end: '06:00' }]);
  assert.ok(!(out + err).includes(KEY));

  const always = await cli.forge(['setup', '--hours', 'always']);
  assert.equal(always.code, 0, always.err);
  await cli.withApp(({ services }) => assert.equal(services.settings.get('production', {}).enabled, false));

  const dead = await cli.forge(['setup', '--preset', 'ollama', '--url', DEAD_URL]);
  assert.equal(dead.code, 1);
  assert.match(dead.out, /did not succeed: .*Cannot reach/);
});

test('without questions: mistakes are explained, and a key given by mistake is not repeated', async (t) => {
  const cli = useCli(t, { llm: null });
  /** @type {Array<[string[], RegExp]>} */
  const cases = [
    [['--preset', 'groq'], /needs a key .*--key-env/],
    [['--preset', 'groq', '--key-env', 'NOT_SET'], /NOT_SET is not set/],
    [['--preset', 'groq', '--key-env', 'gsk_Secret123'], /takes the NAME/],
    [['--preset', 'groq', '--key', 'gsk_Secret123'], /no --key option on purpose/],
    [['--preset', 'grok'], /Did you mean "groq"/],
    [['--preset', 'custom'], /needs the address/],
    [['--url', 'http://x'], /--preset/],
    [['--days', 'mon'], /--hours/],
    [['--json'], /--preset or --hours/],
  ];
  for (const [args, message] of cases) {
    const { code, out, err } = await cli.forge(['setup', ...args]);
    assert.equal(code, 2, `${args}: ${err}`);
    assert.match(err, message);
    assert.ok(!(out + err).includes('gsk_Secret123'));
  }
  const badHours = await cli.forge(['setup', '--preset', 'ollama', '--hours', '9-9']);
  assert.equal(badHours.code, 1);
  await cli.withApp(({ providers }) => assert.deepEqual(
    providers.list(),
    [],
    'nothing is saved when the hours are wrong',
  ));
});

test('the address copied from the browser is completed', async (t) => {
  const server = await useServer(t);
  const cli = useCli(t, { llm: null });
  assert.equal((await cli.forge(['providers', 'add', '--preset', 'ollama', '--url', `${server.origin}/`])).code, 0);
  assert.equal((await cli.forge(['providers', 'add'], { input: `1\n${server.origin}\n${KEY}\n` })).code, 0);
  const { json } = await cli.forgeJson(['providers', 'list']);
  assert.deepEqual(json.providers.map((/** @type {any} */ p) => p.baseUrl), [server.baseUrl, server.baseUrl]);
});

test('hours and days', () => {
  assert.deepEqual(parseHours('9-15'), { start: '09:00', end: '15:00' });
  assert.deepEqual(parseHours(' 22:30 to 24 '), { start: '22:30', end: '00:00' });
  for (const bad of ['', '9', '9:5-10', '24-3', '0-24', '10-10', '9-15-17', '9-24:30']) {
    assert.throws(() => parseHours(bad), undefined, bad);
  }
  assert.deepEqual(parseDays('every day'), [0, 1, 2, 3, 4, 5, 6]);
  assert.deepEqual(parseDays('Weekdays'), [1, 2, 3, 4, 5]);
  assert.deepEqual(parseDays('fri-mon'), [0, 1, 5, 6]);
  assert.deepEqual(parseDays('Wednesday, mon mon'), [1, 3]);
  for (const bad of ['someday', 'mo', '1,2', 'mon-']) assert.throws(() => parseDays(bad), undefined, bad);
});

test('providers: list, test, routes, remove', async (t) => {
  const server = await useServer(t);
  const cli = useCli(t, { llm: null });
  const empty = await cli.forge(['providers', 'test']);
  assert.equal(empty.code, 1);
  const custom = ['providers', 'add', '--preset', 'custom', '--id', 'mine', '--url', server.baseUrl, '--key-env', 'K'];
  assert.equal((await cli.forge(custom, { env: { K: KEY } })).code, 0);
  assert.equal((await cli.forge(['providers', 'add', '--preset', 'ollama', '--url', server.baseUrl])).code, 0);

  const list = await cli.forge(['providers', 'list']);
  assert.match(list.out, /mine .*saved \(\.\.\.6789\)/);
  assert.ok(!list.out.includes(KEY));
  assert.equal((await cli.forge(['providers', 'test'])).code, 0);

  assert.equal((await cli.forge(['providers', 'set-route', 'code', 'ollama', 'llama-test'])).code, 0);
  const second = await cli.forge(['providers', 'set-route', 'code', 'mine', 'lama-test', '--position', '2']);
  assert.match(second.err, /did not list.*Did you mean "llama-test"/);
  const { json } = await cli.forgeJson(['providers', 'routes']);
  assert.deepEqual(
    json.routes.code.slice(0, 2),
    [{ provider: 'ollama', model: 'llama-test' }, { provider: 'mine', model: 'lama-test' }],
  );
  assert.match((await cli.forge(['providers', 'routes'])).out, /code .*1\. ollama \/ llama-test, 2\. mine/);
  assert.equal((await cli.forge(['providers', 'set-route', 'cdoe', 'mine', 'x'])).code, 2);
  assert.match((await cli.forge(['providers', 'set-route', 'code', 'nobody', 'x'])).err, /Known: mine, ollama/);

  assert.equal((await cli.forge(['providers', 'remove', 'mine'])).code, 0);
  const after = await cli.forgeJson(['providers', 'routes']);
  assert.ok(Object.values(after.json.routes).flat().every((/** @type {any} */ r) => r.provider !== 'mine'));
  await cli.withApp(({ services }) => assert.deepEqual(services.secrets.list(), []));
});

test('models are tried when a provider is added; those that are not used now are named wherever models are listed', async (t) => {
  const server = await useServer(t); // lists gemini-test and llama-test
  server.setHandler((body) => (body.model === 'gemini-test'
    ? { status: 404, json: { error: { message: 'This model models/gemini-test is no longer available to new users.' } } } : { text: 'OK' }));
  const cli = useCli(t, { llm: null });
  const added = await cli.forge(['setup'], { input: `3\n${server.baseUrl}\nn\n1\n` });
  assert.equal(added.code, 0, added.out + added.err);
  assert.match(added.out, /gemini-test: not installed on the server; asking again from \d\d:\d\d \(This model/);
  assert.match(added.out, /llama-test: answers\./);
  const { json } = await cli.forgeJson(['providers', 'routes']);
  assert.ok(json.routes.code.length > 0 && !JSON.stringify(json.routes).includes('gemini-test'));
  assert.deepEqual(json.gone, []);

  // A model that a person has entered stays, whatever a test finds.
  await cli.forge(['providers', 'set-route', 'code', 'lmstudio', 'gemini-test']);
  const listed = async () => (await cli.forgeJson(['providers', 'routes'])).json;
  const first = async () => (await listed()).routes.code[0].model;
  const routes = await cli.forge(['providers', 'routes']);
  assert.match(routes.out, /lmstudio \/ gemini-test: not installed on the server; asking again from .*no longer available to new users/);
  assert.match(routes.out, /They stay in the list and are used again as soon as they answer\. Ask them now: .*providers test/);
  assert.match((await cli.forge(['doctor'])).out, /\[note\] Models that are not used now: lmstudio \/ gemini-test: not installed/);
  assert.match((await cli.forge(['providers', 'test'])).out, /gemini-test: not installed/);
  assert.equal(await first(), 'gemini-test');

  // The same for a remote provider that said twice that it does not offer the model.
  await cli.withApp(({ services: { db, clock } }) => {
    let now = clock.now() - 10 * 60_000;
    const states = createRouteStates({ db, clock: { ...clock, now: () => now } });
    states.clear('lmstudio', 'gemini-test');
    const gone = new LlmModelGoneError('LM Studio: it was retired', { status: 404 });
    for (now of [now, now + 10 * 60_000]) states.failed('lmstudio|gemini-test', gone, () => 0);
  });
  assert.match((await cli.forge(['doctor'])).out, /gemini-test: the provider does not offer this model; it rests until \d{4}.*it was retired/);
  assert.deepEqual((await listed()).gone, [{ provider: 'lmstudio', model: 'gemini-test' }]);

  server.setHandler(() => ({ text: 'OK' }));
  assert.match((await cli.forge(['providers', 'test'])).out, /gemini-test: answers/);
  assert.deepEqual([(await listed()).resting, await first()], [[], 'gemini-test']);
  assert.doesNotMatch((await cli.forge(['doctor'])).out, /not used now/);
});

test('a gateway with one paid model passes the test, and what was found is stored', async (t) => {
  const server = await useServer(t);
  server.setHandler((body) => (body.model === 'gemini-test'
    ? { status: 401, json: { error: { message: 'Not for you' } } } : { text: 'OK' }));
  const cli = useCli(t, { llm: null });
  const added = await cli.forge(['providers', 'add', '--preset', 'custom', '--id', 'gw', '--url', server.baseUrl]);
  assert.equal(added.code, 0, added.out + added.err);
  assert.match(added.out, /gemini-test: this key may not use it, although it works for other models/);
  assert.doesNotMatch(added.out, /rejected the key/);
  await cli.withApp(({ providers }) => providers.setModels('gw', []));
  assert.equal((await cli.forge(['providers', 'test'])).code, 0);
  // Also when the key is refused for everything: the list of models is known, the chosen chain stays.
  const before = (await cli.forgeJson(['providers', 'routes'])).json.routes;
  await cli.withApp(({ providers }) => providers.setModels('gw', []));
  server.setHandler(() => ({ status: 401, json: { error: { message: 'Invalid key' } } }));
  assert.equal((await cli.forge(['providers', 'test'])).code, 1);
  await cli.withApp(({ providers }) => assert.ok((providers.get('gw')?.options.models?.length ?? 0) > 0));
  assert.deepEqual((await cli.forgeJson(['providers', 'routes'])).json.routes, before);
});

test('a provider whose models do not answer is saved, and this is said plainly', async (t) => {
  const server = await useServer(t);
  server.setHandler(() => ({ status: 503, json: { error: { message: 'overloaded' } } }));
  const cli = useCli(t, { llm: null });
  const added = await cli.forge(['providers', 'add', '--preset', 'lmstudio', '--url', server.baseUrl]);
  assert.equal(added.code, 0, added.err);
  assert.match(added.out, /llama-test: overloaded right now; kept as a fallback/);
  assert.match(added.out, /No model of LM Studio \(local models\) answered just now\. It is saved/);
  const { json } = await cli.forgeJson(['providers', 'routes']);
  assert.ok(json.routes.code.length > 0);

  // Some providers show their list of models to everybody and check the key only when a model is used.
  server.setHandler(() => ({ status: 401, json: { error: { message: 'Invalid key' } } }));
  const args = ['providers', 'add', '--preset', 'groq', '--url', server.baseUrl, '--key-env', 'K'];
  const refused = await cli.forge(args, { env: { K: KEY } });
  assert.equal(refused.code, 1);
  assert.match(refused.out, /The test did not succeed: Groq \(free tier\) rejected the key/);
});

test('providers test is a check: chains of a person stay as they are, only empty ones are filled, and that is shown', async (t) => {
  const cli = useCli(t, { llm: null });
  for (const id of ['free', 'paid']) {
    const server = await useServer(t);
    const added = await cli.forge(['providers', 'add', '--preset', 'custom', '--id', id, '--url', server.baseUrl]);
    assert.equal(added.code, 0, added.err);
  }
  const added = (await cli.forgeJson(['providers', 'routes'])).json.routes;
  assert.ok(added.code.some((/** @type {any} */ r) => r.provider === 'paid'), '"providers add" uses a provider for everything');

  const free = [{ provider: 'free', model: 'llama-test' }];
  const review = [...free, { provider: 'paid', model: 'llama-test' }];
  const store = (/** @type {any} */ routes) => cli.withApp(({ services }) => services.settings.set('llm.routes', routes));
  await store({ plan: free, code: free, review, fast: free, chat: free });
  const same = await cli.forge(['providers', 'test']);
  assert.equal(same.code, 0, same.err);
  assert.doesNotMatch(same.out, /Changed/);
  assert.deepEqual((await cli.forgeJson(['providers', 'routes'])).json.routes, { plan: free, code: free, review, fast: free, chat: free });

  await store({ plan: free, code: free, review, fast: [], chat: free });
  const filled = await cli.forge(['providers', 'test', 'free']);
  assert.match(filled.out, /Changed the models for small, quick tasks \(fast\): free \/ .*\. Before: none\./);
  assert.equal(filled.out.match(/Changed/g)?.length, 1);
  const { routes } = (await cli.forgeJson(['providers', 'routes'])).json;
  assert.ok(routes.fast.length > 0);
  assert.deepEqual([routes.code, routes.review], [free, review]);
  const again = await cli.forgeJson(['providers', 'test', 'free']);
  assert.deepEqual(again.json.results[0].routeChanges, []);
});
