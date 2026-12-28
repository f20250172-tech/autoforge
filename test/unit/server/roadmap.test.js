// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { installCapability, writeRoadmap } from '../../helpers/roadmap.js';
import { rawRequest, startWorld } from './helpers.js';

/** A server whose roadmaps are in a folder of the test. @param {import('node:test').TestContext} t */
async function start(t) {
  const world = await startWorld(t);
  world.services.paths.root = path.join(world.home, 'install');
  writeRoadmap(world.services.paths.root);
  return world;
}

/** @param {any} roadmap */
const states = (roadmap) => roadmap.items.map((/** @type {any} */ item) => item.state);

test('roadmaps can be read, started, stopped and tried again', async (t) => {
  const { api, services } = await start(t);
  installCapability(services.db, 'three-tool');
  const { roadmaps } = (await api('GET', '/api/roadmaps')).json;
  assert.deepEqual([roadmaps.length, roadmaps[0].name, roadmaps[0].installed, roadmaps[0].total], [1, 'tools', 1, 3]);
  assert.deepEqual((await api('GET', '/api/roadmaps/tools')).json, { roadmap: roadmaps[0] });
  assert.equal(services.backlog.list().length, 0, 'reading changes nothing');

  assert.deepEqual(states((await api('POST', '/api/roadmaps/tools/start')).json.roadmap), [
    'waiting',
    'waiting',
    'installed',
  ]);
  assert.deepEqual(states((await api('POST', '/api/roadmaps/tools/start', {})).json.roadmap), [
    'waiting',
    'waiting',
    'installed',
  ]);
  assert.equal(services.backlog.list().length, 2);
  assert.deepEqual(states((await api('POST', '/api/roadmaps/tools/stop')).json.roadmap), [
    'skipped',
    'skipped',
    'installed',
  ]);
  assert.deepEqual(states((await api('POST', '/api/roadmaps/tools/items/two/retry')).json.roadmap), [
    'skipped',
    'waiting',
    'installed',
  ]);

  assert.equal((await api('POST', '/api/roadmaps/tools/items/three/retry')).status, 409, 'it is installed');
  for (const target of [
    '/api/roadmaps/nope/start',
    '/api/roadmaps/tools/items/nope/retry',
    '/api/roadmaps/..%2Ftools/start',
  ]) {
    assert.equal((await api('POST', target)).status, 404, target);
  }
  assert.equal((await api('GET', '/api/roadmaps/tools/start')).status, 404, 'a link cannot start anything');
});

test('the routes are protected like all others', async (t) => {
  const { port, token, services } = await start(t);
  const auth = { Authorization: `Bearer ${token}` };
  for (const [method, target] of [
    ['GET', '/api/roadmaps'],
    ['GET', '/api/roadmaps/tools'],
    ['POST', '/api/roadmaps/tools/start'],
    ['POST', '/api/roadmaps/tools/stop'],
    ['POST', '/api/roadmaps/tools/items/one/retry'],
  ]) {
    assert.equal((await rawRequest(port, { method, path: target })).status, 401, target);
    assert.equal(
      (await rawRequest(port, { method, path: target, headers: { ...auth, Host: 'evil.example' } })).status,
      403,
      target,
    );
  }
  const foreign = await rawRequest(port, {
    method: 'POST',
    path: '/api/roadmaps/tools/start',
    headers: { ...auth, Origin: 'http://evil.example' },
  });
  assert.equal(foreign.status, 403);
  assert.equal(services.backlog.list().length, 0);
});

test('an installation without roadmaps has an empty list', async (t) => {
  const { api, services, home } = await start(t);
  services.paths.root = path.join(home, 'elsewhere');
  assert.deepEqual((await api('GET', '/api/roadmaps')).json, { roadmaps: [] });
});

test('nobody can name a kit in an ordinary build request', async (t) => {
  const { api, services } = await start(t);
  const request = 'A tool that renames photos';
  const kit = 'tools/one';
  for (const [target, body] of /** @type {Array<[string, any]>} */ ([
    ['/api/runs', { kind: 'build', input: { request, kind: 'capability', kit } }],
    ['/api/backlog', { request, kit }],
    ['/api/backlog', { request, roadmap: { name: 'tools', key: 'one' } }],
  ])) {
    const reply = await api('POST', target, body);
    assert.equal(reply.status, 400, target);
    assert.match(reply.json.error.message, /kit|roadmap/);
  }
  const { item } = (await api('POST', '/api/backlog', { request })).json;
  assert.equal((await api('PATCH', `/api/backlog/${item.id}`, { input: { request, kit } })).status, 400);
  assert.equal(services.engine.listRuns().length, 0);
  assert.equal(
    (await api('POST', '/api/runs', { kind: 'build', input: { request, kind: 'capability' } })).status,
    200,
    'without a kit it is fine',
  );
});
