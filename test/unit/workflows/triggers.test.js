// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import { AuthError, ConfigError, NotFoundError, ValidationError } from '../../../src/core/errors.js';
import { createTriggerManager } from '../../../src/workflows/triggers.js';
import { START, createWorld } from './helpers.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const steps = [{ id: 'a', type: 'set', values: { v: 1 } }];

/** @param {import('node:test').TestContext} t */
function setup(t) {
  const world = createWorld(t);
  /** @type {Record<string, string>} */
  const stored = {};
  const secrets = {
    /** @param {string} name */
    get(name) {
      if (name === 'damaged') throw new ConfigError('cannot be decrypted');
      return stored[name];
    },
  };
  const triggers = createTriggerManager({ ...world, secrets });
  /** @param {string} id @param {any[]} list @param {Record<string, unknown>} [rest] */
  const add = (id, list, rest = {}) => world.workflows.save({ id, name: id, triggers: list, steps, ...rest });
  const state = () => world.db.all('SELECT workflow_id AS id, trigger_index AS i, next_fire_at AS next, last_fired_at AS last FROM trigger_state ORDER BY 1, 2');
  return { ...world, stored, triggers, add, state };
}

/* ── schedules ─────────────────────────────────────────────────────────────────────────────── */

test('a schedule fires at its time, once, with its input', (t) => {
  const w = setup(t);
  w.add('hourly', [{ type: 'manual' }, { type: 'schedule', cron: '30 * * * *', input: { a: 1 } }]);
  assert.deepEqual(w.triggers.tick(), [], 'a new trigger waits for its first time');
  assert.deepEqual(w.state(), [{ id: 'hourly', i: 1, next: START + 30 * MINUTE, last: null }]);
  w.clock.advance(30 * MINUTE - 1);
  assert.deepEqual(w.triggers.tick(), []);
  w.clock.advance(1);
  const [run, ...others] = w.triggers.tick();
  assert.equal(others.length, 0);
  assert.deepEqual([run.trigger, run.workflowId, run.input], ['schedule', 'hourly', { workflowId: 'hourly', input: { a: 1 } }]);
  assert.deepEqual(w.triggers.tick(), []);
  assert.deepEqual(w.state(), [{ id: 'hourly', i: 1, next: START + 90 * MINUTE, last: START + 30 * MINUTE }]);
});

test('periods missed while AutoForge was off fire once, not in a burst', (t) => {
  const w = setup(t);
  w.add('often', [{ type: 'schedule', cron: '* * * * *' }]);
  w.triggers.tick();
  w.clock.advance(5 * HOUR);
  const afterRestart = createTriggerManager({ ...w, secrets: { get: () => undefined } });
  assert.equal(afterRestart.tick().length, 1);
  assert.equal(afterRestart.tick().length, 0);
  w.clock.advance(MINUTE);
  assert.equal(afterRestart.tick().length, 1);
});

test('editing, disabling and removing a workflow never causes a fire for the past', (t) => {
  const w = setup(t);
  w.add('job', [{ type: 'schedule', cron: '0 13 * * *' }]);
  w.triggers.tick();
  w.clock.advance(2 * HOUR); // overdue
  w.add('job', [{ type: 'schedule', cron: '0 15 * * *' }]);
  assert.deepEqual(w.triggers.tick(), []);
  assert.equal(w.state()[0].next, START + 3 * HOUR);
  w.add('job', [{ type: 'schedule', cron: '0 15 * * *' }], { description: 'only text changed' });
  assert.equal(w.state().length, 1, 'an unrelated edit keeps the state');

  w.clock.advance(2 * HOUR); // overdue again
  w.workflows.setEnabled('job', false);
  assert.deepEqual(w.triggers.tick(), []);
  assert.deepEqual(w.state(), []);
  w.workflows.setEnabled('job', true);
  assert.deepEqual(w.triggers.tick(), []);
  assert.equal(w.state()[0].next, START + 27 * HOUR);

  w.db.run("INSERT INTO trigger_state (workflow_id, trigger_index, next_fire_at) VALUES ('job', 5, 1)");
  w.triggers.tick();
  assert.equal(w.state().length, 1, 'state of a trigger that does not exist is dropped');
  w.workflows.remove('job');
  assert.deepEqual(w.state(), []);
  assert.deepEqual(w.triggers.tick(), []);
});

test('one schedule that cannot start neither stops the others nor is retried at every tick', (t) => {
  const w = setup(t);
  w.add('bad', [{ type: 'schedule', cron: '0 13 * * *' }]);
  w.add('good', [{ type: 'schedule', cron: '0 13 * * *' }]);
  w.triggers.tick();
  // As if the inputs had been tightened by an older version that did not check schedules.
  const definition = { ...w.workflows.get('bad')?.definition, inputs: { type: 'object', required: ['x'] } };
  w.db.run("UPDATE workflows SET definition = ? WHERE id = 'bad'", [JSON.stringify(definition)]);
  w.clock.advance(HOUR);
  assert.deepEqual(w.triggers.tick().map((r) => r.workflowId), ['good']);
  assert.deepEqual(w.triggers.tick(), []);
  const warnings = w.logger.lines.filter((/** @type {string} */ line) => line.startsWith('warn'));
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /"bad" could not start a run: Invalid input/);
});

test('upcoming lists the next fires in order without changing anything', (t) => {
  const w = setup(t);
  w.add('late', [{ type: 'schedule', cron: '0 18 * * *' }]);
  w.add('two', [{ type: 'schedule', cron: '0 14 * * *' }, { type: 'schedule', cron: '0 13 * * *' }]);
  w.workflows.save({ id: 'off', name: 'off', steps, triggers: [{ type: 'schedule', cron: '* * * * *' }] }, { enabled: false });
  const expected = [
    { workflowId: 'two', name: 'two', at: START + HOUR, cron: '0 13 * * *' },
    { workflowId: 'two', name: 'two', at: START + 2 * HOUR, cron: '0 14 * * *' },
    { workflowId: 'late', name: 'late', at: START + 6 * HOUR, cron: '0 18 * * *' },
  ];
  assert.deepEqual(w.triggers.upcoming(), expected);
  assert.deepEqual(w.state(), []);
  w.triggers.tick();
  assert.deepEqual(w.triggers.upcoming(2), expected.slice(0, 2));
});

/* ── webhooks ──────────────────────────────────────────────────────────────────────────────── */

/** @param {Record<string, any>} [headers] @param {unknown} [body] */
const request = (headers = {}, body = { n: 1 }) => ({ headers, body, rawBody: JSON.stringify(body) });

test('a webhook starts a run with its body and two harmless headers', (t) => {
  const w = setup(t);
  w.add('hook', [{ type: 'webhook', path: 'in/new' }]);
  const run = w.triggers.handleWebhook('hook', 'in/new', request({ 'content-type': 'application/json', 'User-Agent': 'curl', cookie: 'sid', authorization: 'x' }));
  assert.equal(run.trigger, 'webhook');
  assert.deepEqual(run.input, { workflowId: 'hook', input: { body: { n: 1 }, headers: { 'content-type': 'application/json', 'user-agent': 'curl' } } });
  assert.ok(w.triggers.handleWebhook('hook', '/in/new/', request()), 'outer slashes do not matter');
});

test('unknown and disabled webhooks are not found', (t) => {
  const w = setup(t);
  w.add('hook', [{ type: 'manual' }, { type: 'webhook', path: 'in' }]);
  assert.throws(() => w.triggers.handleWebhook('nope', 'in', request()), NotFoundError);
  assert.throws(() => w.triggers.handleWebhook('hook', 'other', request()), NotFoundError);
  assert.throws(() => w.triggers.handleWebhook('hook', '', request()), NotFoundError);
  w.workflows.setEnabled('hook', false);
  assert.throws(() => w.triggers.handleWebhook('hook', 'in', request()), NotFoundError);
});

test('a webhook with a secret accepts exactly that secret', (t) => {
  const w = setup(t);
  w.add('hook', [{ type: 'webhook', path: 'in', secretRef: 'hook.key' }, { type: 'webhook', path: 'dmg', secretRef: 'damaged' }]);
  /** @param {any} [value] @param {string} [path] */
  const call = (value, path = 'in') => w.triggers.handleWebhook('hook', path, request({ 'x-forge-secret': value }));
  assert.throws(() => call('anything'), AuthError, 'no secret stored');
  assert.throws(() => call(''), AuthError);
  assert.throws(() => call('undefined'), AuthError);
  w.stored['hook.key'] = 's3cret-é';
  for (const wrong of [undefined, '', 's3cret', 's3cret-éx', 'S3CRET-É', ['s3cret-é', 'x']]) assert.throws(() => call(wrong), AuthError);
  assert.equal(call('s3cret-é').trigger, 'webhook');
  assert.throws(() => call('x', 'dmg'), AuthError, 'an unreadable secret must not open the door');
  assert.equal(w.engine.listRuns().length, 1);
  assert.ok(!w.logger.lines.join('\n').includes('s3cret'));
});

test('a webhook body that does not fit the inputs is refused', (t) => {
  const w = setup(t);
  w.add('hook', [{ type: 'webhook', path: 'in' }], { inputs: { type: 'object', properties: { body: { type: 'object', required: ['id'] } } } });
  assert.throws(() => w.triggers.handleWebhook('hook', 'in', request()), ValidationError);
});

/* ── events ────────────────────────────────────────────────────────────────────────────────── */

test('an event starts the workflows that ask for it', (t) => {
  const w = setup(t);
  w.add('exact', [{ type: 'event', event: 'order.new', where: { gt: ['{{ payload.total }}', 10] } }]);
  w.add('prefix', [{ type: 'event', event: 'order.*' }]);
  w.workflows.save({ id: 'off', name: 'off', steps, triggers: [{ type: 'event', event: '*' }] }, { enabled: false });
  const detach = w.triggers.attach();
  w.bus.emit('order.new', { total: 50 });
  w.bus.emit('order.new', { total: 5 });
  w.bus.emit('orders', { total: 50 });
  const runs = w.engine.listRuns();
  assert.deepEqual(runs.map((r) => r.workflowId).sort(), ['exact', 'prefix', 'prefix']);
  const exact = runs.find((r) => r.workflowId === 'exact');
  assert.equal(exact?.trigger, 'event');
  assert.deepEqual(exact?.input, { workflowId: 'exact', input: { event: 'order.new', payload: { total: 50 } } });
  detach();
  w.bus.emit('order.new', { total: 50 });
  assert.equal(w.engine.listRuns().length, 3);
  assert.deepEqual(w.listenerErrors, []);
});

test('a workflow does not react to its own runs or their children', async (t) => {
  const w = setup(t);
  w.engine.registerKind('research', async () => ({ answerMd: 'x' }));
  w.add('watcher', [{ type: 'event', event: 'run.*' }], { steps: [{ id: 'r', type: 'research', question: 'q' }] });
  w.triggers.attach();
  w.bus.emit('run.status', { workflowId: 'watcher' });
  assert.equal(w.engine.listRuns().length, 0);
  const run = w.workflows.start('watcher');
  await w.engine.runToCompletion(run.id);
  assert.equal(w.engine.getRun(run.id).status, 'succeeded');
  assert.equal(w.engine.listRuns({ workflowId: 'watcher' }).length, 1);
  assert.deepEqual(w.listenerErrors, []);
});

test('two workflows that watch all runs do not trigger each other for ever', async (t) => {
  const w = setup(t);
  const onFinish = { type: 'event', event: 'run.status', where: { eq: ['{{ payload.status }}', 'succeeded'] } };
  w.add('ping', [onFinish]);
  w.add('pong', [onFinish]);
  w.engine.registerKind('other', async () => 1);
  w.triggers.attach();
  await w.engine.runToCompletion(w.engine.createRun({ kind: 'other', title: 'cause' }).id);
  for (let i = 0; i < 20 && w.engine.tick() > 0; i++) await w.engine.idle();
  // cause → ping → pong, and cause → pong → ping; every chain ends before a workflow repeats.
  assert.deepEqual(w.engine.listRuns({ kind: 'workflow' }).map((r) => r.workflowId).sort(), ['ping', 'ping', 'pong', 'pong']);
  assert.equal(w.engine.listRuns({ status: ['queued'] }).length, 0);
  assert.deepEqual(w.listenerErrors, []);
});

test('an event that cannot start its workflow is logged and does not disturb the sender', (t) => {
  const w = setup(t);
  w.add('strict', [{ type: 'event', event: 'x' }], { inputs: { type: 'object', required: ['name'] } });
  w.add('fine', [{ type: 'event', event: 'x' }]);
  w.triggers.attach();
  w.bus.emit('x', {});
  assert.deepEqual(w.engine.listRuns().map((r) => r.workflowId), ['fine']);
  assert.ok(w.logger.lines.some((/** @type {string} */ line) => /^warn: .*"strict"/.test(line)));
  assert.deepEqual(w.listenerErrors, []);
});
