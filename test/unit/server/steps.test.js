// @ts-check
/** POST /api/projects/:id/steps and /check: the run they create, and everything they refuse. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { rawRequest, startWorld } from './helpers.js';

/** @param {'kept' | 'missing' | 'skipped'} state @returns {import('../../../src/types.js').ProjectSummary} */
const grown = (state) => ({
  growth: { features: [{ id: 'F1', title: 'Orders', description: '', statements: [], state, attempts: 1 }], tried: [], suggestions: [], unmet: [], locks: {} },
});
const GROWN = grown('missing');

test('a wish, and "missing", each create one build run for the project', async (t) => {
  const { api, services, addProject } = await startWorld(t);
  const wished = addProject({ 'a.txt': 'a' }, GROWN);
  const reply = await api('POST', `/api/projects/${wished.id}/steps`, { wish: '  Customers can cancel an order.\nAnd see it.  ' });
  assert.equal(reply.status, 200, reply.text);
  const { run } = reply.json;
  assert.deepEqual(run.input, { step: { project: wished.id, wish: 'Customers can cancel an order.\nAnd see it.' } });
  assert.deepEqual([run.kind, run.status, run.projectId, run.title], ['build', 'queued', wished.id, 'Shop Page: Customers can cancel an order.']);
  assert.deepEqual(services.engine.getRun(run.id).input, run.input);

  const missing = addProject({ 'a.txt': 'a' }, GROWN);
  const second = (await api('POST', `/api/projects/${missing.id}/steps`, { missing: true })).json.run;
  assert.deepEqual(second.input, { step: { project: missing.id, missing: true } });
  assert.equal(second.title, 'Shop Page: build what is missing');
});

test('a check creates a run', async (t) => {
  const { api, addProject } = await startWorld(t);
  const project = addProject({ 'a.txt': 'a' }, grown('kept'));
  const reply = await api('POST', `/api/projects/${project.id}/check`);
  assert.equal(reply.status, 200, reply.text);
  assert.deepEqual([reply.json.run.kind, reply.json.run.projectId, reply.json.run.input], ['build', project.id, { check: { project: project.id } }]);
  assert.equal((await api('POST', `/api/projects/${addProject({}, GROWN).id}/check`, { wish: 'x' })).status, 400);
});

test('a wrong body is refused with the field, and creates nothing', async (t) => {
  const { api, services, addProject } = await startWorld(t);
  const project = addProject({ 'a.txt': 'a' }, GROWN);
  /** @type {Array<[any, string]>} */
  const wrong = [
    [{}, 'wish'], [{ missing: false }, 'wish'], [{ wish: '' }, 'wish'], [{ wish: ' \n ' }, 'wish'], [{ wish: 5 }, 'wish'],
    [{ wish: 'a'.repeat(2_001) }, 'wish'], [{ wish: 'a', missing: true }, 'missing'], [{ missing: 'yes' }, 'missing'],
  ];
  for (const [body, field] of wrong) {
    const reply = await api('POST', `/api/projects/${project.id}/steps`, body);
    assert.equal(reply.status, 400, JSON.stringify(body).slice(0, 60));
    assert.match(reply.json.error.details.errors[0].path, new RegExp(`${field}$`), JSON.stringify(body).slice(0, 60));
  }
  // `yes` would skip the question to the person: it is for the command line only.
  assert.equal((await api('POST', `/api/projects/${project.id}/steps`, { wish: 'a', yes: true })).status, 400);
  assert.deepEqual(services.engine.listRuns(), []);
  // The limit counts what is left after trimming.
  const longest = await api('POST', `/api/projects/${project.id}/steps`, { wish: ` ${'a'.repeat(2_000)} ` });
  assert.equal(longest.status, 200, longest.text);
  assert.equal(longest.json.run.input.step.wish.length, 2_000);
});

test('only one run at a time works on a project, and the answer names it', async (t) => {
  const { api, services, addProject } = await startWorld(t);
  const project = addProject({ 'a.txt': 'a' }, GROWN);
  const { id: runId } = (await api('POST', `/api/projects/${project.id}/check`)).json.run;
  for (const status of ['queued', 'running', 'paused', 'sleeping', 'waiting_human', 'waiting_quota']) {
    services.db.run('UPDATE runs SET status = ? WHERE id = ?', [status, runId]);
    for (const [target, body] of /** @type {const} */ ([['steps', { wish: 'x' }], ['check', {}]])) {
      const refused = await api('POST', `/api/projects/${project.id}/${target}`, body);
      assert.equal(refused.status, 409, `${target} while ${status}`);
      assert.equal(refused.json.error.details.runId, runId);
      assert.match(refused.json.error.message, /still being worked on/);
    }
  }
  assert.equal(services.engine.listRuns().length, 1);
  const other = addProject({ 'a.txt': 'a' }, GROWN);
  assert.equal((await api('POST', `/api/projects/${other.id}/steps`, { wish: 'x' })).status, 200, 'another project is free');
  services.db.run("UPDATE runs SET status = 'failed' WHERE id = ?", [runId]);
  assert.equal((await api('POST', `/api/projects/${project.id}/steps`, { wish: 'x' })).status, 200);
});

test('"missing" is refused when everything is there, and works for a skipped feature', async (t) => {
  const { api, addProject } = await startWorld(t);
  const complete = addProject({ 'a.txt': 'a' }, grown('kept'));
  const refused = await api('POST', `/api/projects/${complete.id}/steps`, { missing: true });
  assert.equal(refused.status, 409);
  assert.match(refused.json.error.message, /Nothing is missing/);
  assert.equal((await api('POST', `/api/projects/${complete.id}/steps`, { wish: 'x' })).status, 200);
  assert.equal((await api('POST', `/api/projects/${addProject({ 'a.txt': 'a' }, grown('skipped')).id}/steps`, { missing: true })).status, 200);
});

test('two requests at the same moment start one run', async (t) => {
  const { api, services, addProject } = await startWorld(t);
  const project = addProject({ 'a.txt': 'a' }, GROWN);
  const replies = await Promise.all([1, 2, 3].map(() => api('POST', `/api/projects/${project.id}/steps`, { wish: 'x' })));
  assert.deepEqual(replies.map((r) => r.status).sort(), [200, 409, 409]);
  assert.equal(services.engine.listRuns().length, 1);
});

test('unknown, deleted, vanished and one-piece projects are refused with their reason', async (t) => {
  const { api, services, addProject } = await startWorld(t);
  const step = (/** @type {string} */ id) => api('POST', `/api/projects/${id}/steps`, { wish: 'x' });
  const check = (/** @type {string} */ id) => api('POST', `/api/projects/${id}/check`);
  for (const call of [step, check]) {
    assert.equal((await call('nope')).status, 404);
    const deleted = addProject({ 'a.txt': 'a' }, GROWN);
    services.projects.archive(deleted.id);
    const refused = await call(deleted.id);
    assert.equal(refused.status, 409);
    assert.match(refused.json.error.message, /was deleted/);
    const gone = addProject({ 'a.txt': 'a' }, GROWN);
    fs.rmSync(gone.dir, { recursive: true });
    assert.equal((await call(gone.id)).status, 404);
  }
  for (const call of [step, check]) {
    const onePiece = await call(addProject({ 'a.txt': 'a' }).id);
    assert.equal(onePiece.status, 409);
    assert.match(onePiece.json.error.message, /built in one piece/);
  }
  assert.deepEqual(services.engine.listRuns(), []);
});

test('the routes need a session and refuse other sites', async (t) => {
  const { port, token, services, addProject } = await startWorld(t);
  const project = addProject({ 'a.txt': 'a' }, GROWN);
  for (const target of ['steps', 'check']) {
    const request = { method: 'POST', path: `/api/projects/${project.id}/${target}`, body: target === 'steps' ? '{"wish":"x"}' : '{}' };
    const type = { 'Content-Type': 'application/json' };
    assert.equal((await rawRequest(port, { ...request, headers: type })).status, 401);
    assert.equal((await rawRequest(port, { ...request, headers: { ...type, Authorization: `Bearer ${token}`, Origin: 'https://evil.example' } })).status, 403);
  }
  assert.deepEqual(services.engine.listRuns(), []);
});
