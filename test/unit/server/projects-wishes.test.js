// @ts-check
/** The wishes of the request that were not built: build one, strike one, and the questions a project page needs to know. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { registerBuildKind } from '../../../src/builder/pipeline.js';
import { startWorld } from './helpers.js';

/** @type {import('../../../src/types.js').ProjectSummary} */
const WITH_WISHES = {
  growth: {
    features: [{ id: 'F1', title: 'Orders', description: '', statements: [], state: 'kept', attempts: 1 }], tried: [], suggestions: [], locks: {},
    unmet: [{ quote: 'a message on WhatsApp', why: 'x' }, { quote: 'print the orders', why: 'y' }],
  },
};

test('one wish of the request becomes a step or is struck, by its place in the list', async (t) => {
  const { api, addProject } = await startWorld(t);
  const built = addProject({ 'a.txt': 'a' }, WITH_WISHES);
  const step = await api('POST', `/api/projects/${built.id}/steps`, { unmet: 0 });
  assert.equal(step.status, 200, step.text);
  assert.deepEqual(step.json.run.input, { step: { project: built.id, unmet: 0, wish: 'a message on WhatsApp' } });
  assert.equal(step.json.run.title, 'Shop Page: a message on WhatsApp');

  const struck = addProject({ 'a.txt': 'a' }, WITH_WISHES);
  const strike = await api('POST', `/api/projects/${struck.id}/steps/strike`, { unmet: 1, quote: 'print the orders' });
  assert.equal(strike.status, 200, strike.text);
  assert.deepEqual([strike.json.run.kind, strike.json.run.projectId, strike.json.run.input], ['build', struck.id, { strike: { project: struck.id, unmet: 1, quote: 'print the orders' } }]);
  assert.equal(strike.json.run.title, 'Shop Page: not needed: print the orders');
  // One run at a time holds for both.
  for (const target of ['steps', 'steps/strike']) assert.equal((await api('POST', `/api/projects/${struck.id}/${target}`, { unmet: 0 })).status, 409);
});

test('"Not needed" from the page to the builder: the wish is gone, and summary, status and known issues are brought up to date', async (t) => {
  const { api, services, llm, addProject } = await startWorld(t);
  const { engine, projects } = services;
  const GREEN = { ok: true, checks: [{ name: 'tests', ok: true, skipped: false, exitCode: 0, timedOut: false, durationMs: 1, output: '' }], testsPassed: 1, testsFailed: 0, failures: [], score: 1, notes: [] };
  registerBuildKind(engine, /** @type {any} */ ({ checkProject: async () => GREEN, runStep: async () => assert.fail('nothing is built') }));
  const spec = { title: 'Shop', summary: 'A shop.', stack: 'node-web-service', users: [], features: [], dataModel: [], interfaces: [], nonGoals: [], assumptions: [], risks: [] };
  // The second wish holds a password and spaces at its ends: what the run keeps is masked, and still means this wish.
  const unmet = [{ quote: 'a message on WhatsApp', why: 'x' }, { quote: ' sign in, password: Qx7kP2vLm9Rt4Wz8 ', why: 'y' }];
  const { id } = addProject({ 'a.txt': 'a' }, /** @type {any} */ ({ growth: { ...WITH_WISHES.growth, features: [{ id: 'F1', number: 1, title: 'Orders', description: 'Orders.', statements: [{ id: 'F1.1', text: 'A visitor orders.', test: null }], state: 'kept', attempts: 1, files: { added: [], changed: [] } }], unmet }, spec, partial: 'two wishes', knownIssues: ['old'] }));
  const strike = async (/** @type {number} */ place) => {
    const { run } = (await api('POST', `/api/projects/${id}/steps/strike`, { unmet: place, quote: unmet[place].quote })).json;
    assert.doesNotMatch(JSON.stringify(run), /Qx7kP2vLm9Rt4Wz8/);
    return engine.runToCompletion(run.id);
  };
  const first = await strike(1);
  assert.equal(first.status, 'succeeded', JSON.stringify(first.error));
  const { output } = /** @type {any} */ (first);
  assert.match(output.struck.quote, /^\s*sign in/);
  const after = /** @type {any} */ (projects.get(id));
  assert.deepEqual([output.status, after.status, after.summary.growth.unmet.length], ['unverified', 'unverified', 1]);
  assert.match(after.summary.partial, /WhatsApp/);
  assert.equal(after.summary.knownIssues.some((/** @type {string} */ issue) => /old|sign in/.test(issue)), false);

  unmet.splice(1);
  const second = /** @type {any} */ (await strike(0));
  assert.deepEqual([second.output.struck, second.output.status], [{ quote: 'a message on WhatsApp' }, 'verified']);
  const done = /** @type {any} */ (projects.get(id));
  assert.deepEqual([done.status, done.summary.growth.unmet, done.summary.partial, done.summary.knownIssues.some((/** @type {string} */ issue) => /no feature/.test(issue))], ['verified', [], undefined, false]);
  assert.equal(llm.calls.length, 0, 'no model is asked');
});

test('a place that is not there, or holds another wish than the person saw, is refused and starts nothing', async (t) => {
  const { api, services, addProject } = await startWorld(t);
  const project = addProject({ 'a.txt': 'a' }, WITH_WISHES);
  const old = addProject({ 'a.txt': 'a' }, { growth: /** @type {any} */ ({ features: [] }) });
  for (const target of ['steps', 'steps/strike']) {
    for (const [id, body] of /** @type {const} */ ([[project.id, { unmet: 2 }], [project.id, { unmet: 0, quote: 'print the orders' }], [old.id, { unmet: 0 }]])) {
      const refused = await api('POST', `/api/projects/${id}/${target}`, body);
      assert.equal(refused.status, 409, `${target} ${JSON.stringify(body)}`);
      assert.match(refused.json.error.message, /have changed since/);
    }
    for (const unmet of [-1, 0.5, '0', null]) assert.equal((await api('POST', `/api/projects/${project.id}/${target}`, { unmet })).status, 400, `${target} ${unmet}`);
  }
  for (const body of [{ unmet: 0, wish: 'x' }, { unmet: 0, missing: true }, { wish: 'x', quote: 'x' }]) assert.equal((await api('POST', `/api/projects/${project.id}/steps`, body)).status, 400, JSON.stringify(body));
  assert.equal((await api('POST', `/api/projects/${project.id}/steps/strike`, {})).status, 400);
  assert.deepEqual(services.engine.listRuns(), []);
});

test('a project tells which questions its present run has asked, and none of an earlier run', async (t) => {
  const { api, services, addProject } = await startWorld(t);
  const project = addProject({ 'a.txt': 'a' }, WITH_WISHES);
  const questions = async () => (await api('GET', `/api/projects/${project.id}`)).json.questions;
  assert.deepEqual(await questions(), []);
  services.engine.registerKind('build', async (ctx) => {
    await ctx.human('step:statements', { kind: 'approval', title: 'Add this?' });
    await ctx.human('step:after-failure', { kind: 'choice', title: 'Try again?', options: [{ value: 'stop', label: 'Stop' }] });
    return {};
  });
  const { run } = (await api('POST', `/api/projects/${project.id}/steps`, { wish: 'x' })).json;
  await services.engine.runToCompletion(run.id);
  const [first] = await questions();
  assert.deepEqual([first.title, first.status, Object.keys(first).sort()], ['Add this?', 'pending', ['id', 'status', 'title']]);
  await api('POST', `/api/human-tasks/${first.id}/answer`, { answer: { approved: true } });
  assert.deepEqual((await questions()).map((/** @type {any} */ q) => q.status), ['answered']);
  await services.engine.runToCompletion(run.id);
  const second = (await questions()).find((/** @type {any} */ q) => q.status === 'pending');
  assert.equal(second.title, 'Try again?');
  await api('POST', `/api/human-tasks/${second.id}/answer`, { answer: { value: 'stop' } });
  await services.engine.runToCompletion(run.id);
  assert.deepEqual(await questions(), []);
});

test('a password in a wish is not kept in the run, and ordinary words stay as they are', async (t) => {
  const { api, services, addProject } = await startWorld(t);
  const secret = 'Tr0ub4dor-horse-staple';
  const { run } = (await api('POST', `/api/projects/${addProject({ 'a.txt': 'a' }, WITH_WISHES).id}/steps`, { wish: `The owner signs in with the password: ${secret}` })).json;
  assert.doesNotMatch(JSON.stringify(services.engine.getRun(run.id)), new RegExp(secret));
  assert.match(run.input.step.wish, /^The owner signs in with the password/);
  const own = (await api('POST', `/api/projects/${addProject({ 'a.txt': 'a' }, WITH_WISHES).id}/steps`, { wish: 'Send mails. password: hunter2' })).json.run;
  assert.doesNotMatch(JSON.stringify(services.engine.getRun(own.id)), /hunter2/, 'also one that looks like a word');
  const plain = 'The owner can change the password on a page. The password is required.';
  assert.equal((await api('POST', `/api/projects/${addProject({ 'a.txt': 'a' }, WITH_WISHES).id}/steps`, { wish: plain })).json.run.input.step.wish, plain);
});
