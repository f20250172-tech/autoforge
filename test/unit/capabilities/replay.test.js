// @ts-check
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { createReplay, differencesOf, placeInSource } from '../../../src/capabilities/replay.js';
import { useTempDir } from '../../helpers/tmp.js';

const API = 'https://api.source.example/search';
/** @typedef {import('../../../src/types.js').ReplayExchange} ReplayExchange */

/** @param {Partial<ReplayExchange['request']>} [request] @param {Partial<ReplayExchange>} [more] @returns {ReplayExchange} */
const exchange = (request = {}, more = {}) => ({
  request: { url: API, query: { q: 'black holes', rows: '2' }, optional: ['fl'], ...request },
  response: { body: { docs: [1] } }, ...more,
});

/** @param {() => Promise<unknown>} run */
const errorOf = async (run) => run().then(() => assert.fail('it must be refused'), (/** @type {any} */ err) => err);

test('the right request is answered, whatever the order of its parameters and its headers are', async () => {
  const replay = createReplay([exchange({}, { response: { status: 201, headers: { 'x-a': '1' }, body: { docs: [1] } } })]);
  const answer = await replay.fetch(`${API}?rows=2&q=black+holes&fl=id`, { headers: { 'user-agent': 'me', accept: 'x/y' } });
  assert.deepEqual([answer.status, answer.headers.get('x-a'), await answer.json()], [201, '1', { docs: [1] }]);
  assert.deepEqual(replay.calls, [`GET ${API}?rows=2&q=black+holes&fl=id`]);
  assert.deepEqual([replay.problems, replay.unused()], [[], []]);
});

test('an address can be a text, a URL or a Request, and a body can be a text', async () => {
  const bare = exchange({ query: undefined });
  const replay = createReplay([bare, bare, exchange({ method: 'POST', query: undefined, body: { a: 1, b: [2] } })]);
  await replay.fetch(new URL(API));
  await replay.fetch(new Request(API));
  await replay.fetch(new Request(API, { method: 'POST', body: '{"b":[2],"a":1}' }));
  assert.deepEqual([replay.problems, replay.calls.length], [[], 3]);
});

test('a wrong request is refused with everything that is wrong about it', async () => {
  const replay = createReplay([exchange()]);
  const error = await errorOf(() => replay.fetch('https://api.source.example/v2/query?q=black+holes&limit=2&q=x', { method: 'post' }));
  assert.equal(error.name, 'WrongRequest');
  assert.deepEqual(replay.problems, [error.message]);
  for (const part of [
    'POST https://api.source.example/v2/query', 'the method must be GET, not POST', 'the path must be /search, not /v2/query',
    'the parameter "q" is sent 2 times', 'the parameter "rows" is missing (here it must be "2")',
    'the parameter "limit" is not known to this source',
  ]) assert.ok(error.message.includes(part), `${part} in ${error.message}`);
  assert.deepEqual(replay.unused().length, 1, 'the right request was still not made');

  const other = await errorOf(() => replay.fetch('https://other.example/search?q=R&D&rows=2'));
  assert.match(other.message, /the server must be https:\/\/api\.source\.example, not https:\/\/other\.example/);
  assert.match(other.message, /the parameter "q" must be "black holes", not "R"/);
  assert.match((await errorOf(() => replay.fetch('/search'))).message, /complete address that starts with https:\/\//);
});

test('bodies are compared by their values', async () => {
  const replay = createReplay([exchange({ method: 'POST', query: undefined, body: { query: 'x', size: 2 } })]);
  const post = (/** @type {string} */ body) => () => replay.fetch(API, { method: 'POST', body });
  assert.match((await errorOf(post('{"query":"y","size":2}'))).message, /the body\.query must be "x", not "y"/);
  assert.match((await errorOf(post('no json'))).message, /the body must be \{"query":"x","size":2\}, not "no json"/);
  assert.equal((await post('{"size":2,"query":"x"}')()).status, 200);
  const none = createReplay([exchange({ query: undefined })]);
  assert.match((await errorOf(() => none.fetch(API, { method: 'POST', body: 'a' }))).message, /must have no body/);
});

test('the nearest request that is still open is the one to compare with, and equal ones are answered in order', async () => {
  const failing = exchange({}, { response: { status: 500, body: 'down' }, times: 2 });
  const replay = createReplay([exchange({ url: `${API}/other` }), failing, exchange()]);
  const url = `${API}?q=black+holes&rows=2`;
  const states = [];
  for (let i = 0; i < 3; i++) states.push((await replay.fetch(url)).status);
  assert.deepEqual(states, [500, 500, 200]);
  assert.match((await errorOf(() => replay.fetch(`${API}/othr?q=black+holes&rows=2`))).message, /the path must be \/search\/other/);
  await replay.fetch(`${API}/other?q=black+holes&rows=2`);
  assert.match((await errorOf(() => replay.fetch(url))).message, /one more request than needed/);
});

test('a request that may be made several times has to be made at least once', async () => {
  const replay = createReplay([exchange({}, { times: 3 })]);
  assert.equal(replay.unused().length, 1);
  await replay.fetch(`${API}?q=black+holes&rows=2`);
  assert.deepEqual(replay.unused(), []);
});

test('answers without a body', async () => {
  const replay = createReplay([exchange({}, { response: { status: 204, body: '' } })]);
  assert.equal((await replay.fetch(`${API}?q=black+holes&rows=2`)).status, 204);
});

test('kept-back answers stay unknown: no value, no address and no path in a failure', async () => {
  const secret = exchange({
    url: 'https://api.source.example/pypi/tidalpower/json', method: 'POST', query: { q: 'déjà vu', rows: '7' }, body: { term: 'harbour' },
  });
  const replay = createReplay([secret], { reveal: false });
  /** @type {Array<[string, RequestInit | undefined]>} */
  const wrong = [
    ['https://api.source.example/pypi/tidalpower?q=other&harbour=1', undefined],
    ['https://elsewhere.example/pypi/tidalpower/json?rows=7&rows=7', { method: 'POST', body: '{"term":"harbours"}' }],
    ['déjà vu', undefined],
  ];
  for (const [url, init] of wrong) await errorOf(() => replay.fetch(url, init));
  await replay.fetch('https://api.source.example/pypi/tidalpower/json?q=déjà vu&rows=7', { method: 'POST', body: '{"term":"harbour"}' });
  await errorOf(() => replay.fetch('https://api.source.example/pypi/tidalpower/json'));
  assert.equal(replay.problems.length, 4);
  const said = replay.problems.join('\n');
  assert.doesNotMatch(said, /tidalpower|pypi|harbour|déjà|d%C3|"7"|other=|elsewhere|api\.source/);
  for (const part of [
    'the method must be POST, not GET', 'the path is another one', 'the server is another one', 'the parameter "rows" is missing',
    'the parameter "q" does not have the value that belongs to the input', 'a parameter is sent that is not known to this source',
    'the body does not have the values', 'complete address', 'one more request than needed',
  ]) assert.ok(said.includes(part), `${part} in ${said}`);
});

test('a failure begins with the place in src/ that made the request', async (t) => {
  const [real, cwd] = [globalThis.fetch, process.cwd()];
  t.after(() => {
    globalThis.fetch = real;
    process.chdir(cwd);
  });
  // The project itself lies below a folder named src, and the request goes through a helper outside src/.
  const root = path.join(useTempDir(t), 'src', 'my project');
  for (const dir of ['src', 'lib']) fs.mkdirSync(path.join(root, dir), { recursive: true });
  fs.writeFileSync(path.join(root, 'package.json'), '{"type":"module"}');
  fs.copyFileSync(new URL('../../../src/capabilities/replay.js', import.meta.url), path.join(root, 'lib', 'replay.js'));
  fs.writeFileSync(path.join(root, 'lib', 'http.js'), 'export async function getJson(url) { await null; return (await fetch(url)).json(); }');
  fs.writeFileSync(path.join(root, 'src', 'find.js'), `import { getJson } from '../lib/http.js';\n\nexport async function find() {\n  return await getJson('${API}');\n}\n`);
  const load = (/** @type {string} */ file) => import(pathToFileURL(path.join(root, file)).href);
  process.chdir(root);
  for (const { createReplay: create } of [await load('lib/replay.js'), { createReplay }]) {
    const replay = create([exchange()]);
    globalThis.fetch = replay.fetch;
    await assert.rejects((await load('src/find.js')).find());
    assert.match(replay.problems[0], /^src\/find\.js:4: GET /);
  }
});

test('places in a stack of Windows', () => {
  const stack = 'Error\n    at fetch (file:///C:/my%20work/lib/replay.js:3:1)\n    at async find (C:\\my work\\src\\deep\\find.js:12:7)';
  assert.equal(placeInSource(stack, 'C:\\my work'), 'src/deep/find.js:12');
  assert.equal(placeInSource('Error\n    at file:///C:/my%20work/src/x.js:7:1', 'C:\\my work'), 'src/x.js:7');
  assert.equal(placeInSource('Error\n    at C:\\my work\\index.js:1:1', 'C:\\my work'), '');
});

test('differences of two results', () => {
  const want = { results: [{ title: 'A', url: 'u' }, { title: 'B', url: 'v' }], total: 2 };
  assert.deepEqual(differencesOf(want, { total: 2, results: [{ url: 'u', title: 'A' }, { title: 'B', url: 'v' }] }), []);
  assert.deepEqual(differencesOf(want, { results: [{ title: 'A' }, { title: 'x', url: 'v', date: 1 }], total: '2' }), [
    { at: 'result.results[0].url', want: '"u"', got: 'nothing' },
    { at: 'result.results[1].title', want: '"B"', got: '"x"' },
    { at: 'result.results[1].date', want: 'nothing', got: '1' },
    { at: 'result.total', want: '2', got: '"2"' },
  ]);
  assert.deepEqual(differencesOf(want.results, []), [{ at: 'result', want: '2 entries', got: '0 entries' }]);
  assert.deepEqual(differencesOf([], null), [{ at: 'result', want: '[]', got: 'null' }]);
  assert.deepEqual(differencesOf([1], { 0: 1 }), [{ at: 'result', want: '[1]', got: '{"0":1}' }]);
});

test('long texts are shown from the place where they part', () => {
  const same = 'word '.repeat(100);
  const [{ want, got }] = differencesOf(`${same}left`, `${same}right`);
  assert.deepEqual([want, got], ['…"word word word word word word left"', '…"word word word word word word right"']);
  const [short] = differencesOf('a'.repeat(500), 'b');
  assert.ok(short.want.length < 200 && short.want.endsWith('…'));
});
