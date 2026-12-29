/** The routes of the research bot: how far a research is, and where it searches. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { rawRequest, startWorld } from './helpers.js';

/** A tool as AutoForge installs it after it has built it. @param {any} services */
function installSearch({ db }) {
  const offers = { role: 'research.search', goodFor: ['general'], hosts: ['moss.example'], contract: 'x', limits: { perDay: 9 } };
  const manifest = { name: 'moss', title: 'Moss search', kind: 'tool', tools: [{ name: 'search', offers }] };
  db.run(
    `INSERT INTO capabilities (name, version, kind, dir, manifest, status, origin, installed_at)
     VALUES ('moss', '1.0.0', 'tool', '', ?, 'active', '{"projectId":"prj_1"}', 0)`,
    [JSON.stringify(manifest)],
  );
}

test('the tools of the research bot are listed, and one that rests can be woken', async (t) => {
  const { api, services, port } = await startWorld(t);
  const before = (await api('GET', '/api/research/tools')).json;
  assert.equal(before.webEnabled, true);
  assert.deepEqual(before.sources.map((/** @type {any} */ s) => s.from), ['own', 'own', 'own']);

  installSearch(services);
  const until = services.clock.now() + 600_000;
  services.db.run(
    `INSERT INTO research_sources (tool, rest_until, failures, last_error, calls) VALUES ('cap.moss.search', ?, 3, 'It fell over.', 7)`,
    [until],
  );
  const moss = async () => (await api('GET', '/api/research/tools')).json.sources.at(-1);
  const resting = await moss();
  assert.deepEqual([resting.title, resting.from, resting.state, resting.restUntil, resting.canWake, resting.lastError],
    ['Moss search', 'built', 'resting', until, true, 'It fell over.']);

  // As every request that changes something, it needs the sign-in and must come from the dashboard itself.
  const path = '/api/research/tools/cap.moss.search/wake';
  assert.equal((await rawRequest(port, { method: 'POST', path })).status, 401);
  assert.equal((await rawRequest(port, { path: '/api/research/tools' })).status, 401);
  assert.equal((await moss()).state, 'resting');

  const woken = await api('POST', path);
  assert.deepEqual([woken.status, woken.json.source.state, woken.json.source.calls], [200, 'ready', 7]);
  assert.equal((await moss()).state, 'ready');
  assert.equal((await api('POST', '/api/research/tools/cap.gone.search/wake')).status, 404);

  services.db.run(`UPDATE research_sources SET calls_today = 9, day = ? WHERE tool = 'cap.moss.search'`,
    [new Date(services.clock.now()).toISOString().slice(0, 10)]);
  const refused = await api('POST', path);
  assert.equal(refused.status, 409);
  assert.match(refused.json.error.message, /only 9 times a day/);
});

test('a deep research tells how far it is in numbers, the other depths do not', async (t) => {
  const { api, services } = await startWorld(t);
  const { engine } = services;
  const ask = async (/** @type {any} */ input) => (await api('POST', '/api/research/ask', { question: 'What is moss?', ...input })).json.run.id;
  const deep = await ask({ depth: 'deep', size: 'small' });
  const { json } = await api('GET', `/api/research/runs/${deep}`);
  assert.equal(json.run.id, deep);
  assert.deepEqual(json.progress, { pagesRead: 0, points: null, calls: { used: 0, most: 15 } });
  assert.equal((await api('GET', `/api/research/runs/${await ask({ depth: 'quick' })}`)).json.progress, null);
  assert.equal((await api('GET', `/api/research/runs/${await ask({})}`)).json.progress, null);

  // One that cannot be researched like this still opens, with the reason why it failed.
  const wrong = engine.createRun({ kind: 'research', title: 'x', input: { question: 'x', depth: 'deep', size: 'huge' } });
  assert.equal((await api('GET', `/api/research/runs/${wrong.id}`)).status, 200);

  assert.equal((await api('GET', '/api/research/runs/run_gone')).status, 404);
  const build = engine.createRun({ kind: 'build', title: 'x', input: { request: 'a shop page' } });
  assert.equal((await api('GET', `/api/research/runs/${build.id}`)).status, 404);
});
