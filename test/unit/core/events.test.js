import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createEventBus } from '../../../src/core/events.js';

/** Topics from `topics` that a subscription to `pattern` receives. */
function received(pattern, topics) {
  const bus = createEventBus();
  const seen = [];
  bus.on(pattern, (topic) => seen.push(topic));
  for (const topic of topics) bus.emit(topic, {});
  return seen;
}

test('patterns: exact, prefix and everything', () => {
  const topics = ['run', 'run.status', 'run.status.x', 'runner.status', 'project.run.status'];
  assert.deepEqual(received('run.status', topics), ['run.status']);
  assert.deepEqual(received('run', topics), ['run']);
  assert.deepEqual(received('run.*', topics), ['run.status', 'run.status.x']);
  assert.deepEqual(received('run.status.*', topics), ['run.status.x']);
  assert.deepEqual(received('*', topics), topics);
});

test('patterns that could never match are refused', () => {
  const bus = createEventBus();
  for (const bad of ['', '.*', 'run*', '*.status', 'run.*.x', '**', undefined, null, 5]) {
    assert.throws(() => bus.on(/** @type {any} */ (bad), () => {}), { code: 'E_VALIDATION' }, String(bad));
  }
  assert.throws(() => bus.on('run', /** @type {any} */ (undefined)), { code: 'E_VALIDATION' });
});

test('delivery is synchronous, in subscription order, with topic and payload', () => {
  const bus = createEventBus();
  const calls = [];
  bus.on('*', (topic, payload) => calls.push(['first', topic, payload]));
  bus.on('a', (topic, payload) => calls.push(['second', topic, payload]));
  const payload = { n: 1 };
  bus.emit('a', payload);
  assert.deepEqual(calls, [['first', 'a', payload], ['second', 'a', payload]]);
  assert.equal(calls[0][2], payload);
});

test('unsubscribe is idempotent and touches only its own subscription', () => {
  const bus = createEventBus();
  let count = 0;
  const listener = () => { count += 1; };
  const offFirst = bus.on('a', listener);
  bus.on('a', listener);
  bus.emit('a', {});
  assert.equal(count, 2);
  offFirst();
  offFirst();
  bus.emit('a', {});
  assert.equal(count, 3);
});

test('a throwing listener is reported and the others still run', () => {
  const errors = [];
  const bus = createEventBus({ onError: (err, topic) => errors.push([err, topic]) });
  const boom = new Error('boom');
  let reached = false;
  bus.on('a', () => { throw boom; });
  bus.on('a', () => { reached = true; });
  bus.emit('a', {});
  assert.ok(reached);
  assert.deepEqual(errors, [[boom, 'a']]);
});

test('a rejecting async listener is reported instead of crashing the process', async () => {
  const errors = [];
  const bus = createEventBus({ onError: (err, topic) => errors.push([err, topic]) });
  const boom = new Error('async boom');
  bus.on('a', async () => { throw boom; });
  bus.emit('a', {});
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(errors, [[boom, 'a']]);
});

test('errors go to console.error by default, also when onError itself throws', (t) => {
  const logged = t.mock.method(console, 'error', () => {});
  const listenerError = new Error('listener');
  const plain = createEventBus();
  plain.on('a', () => { throw listenerError; });
  plain.emit('a', {});
  assert.equal(logged.mock.callCount(), 1);
  assert.match(logged.mock.calls[0].arguments[0], /"a"/);
  assert.equal(logged.mock.calls[0].arguments[1], listenerError);

  const reporterError = new Error('reporter');
  const bad = createEventBus({ onError: () => { throw reporterError; } });
  bad.on('a', () => { throw listenerError; });
  bad.emit('a', {});
  assert.deepEqual(logged.mock.calls.slice(1).map((call) => call.arguments[1]), [listenerError, reporterError]);
});

test('listeners may emit: the nested event is delivered completely first', () => {
  const bus = createEventBus();
  const seen = [];
  bus.on('*', (topic) => {
    seen.push(`1:${topic}`);
    if (topic === 'outer') bus.emit('inner', {});
  });
  bus.on('*', (topic) => seen.push(`2:${topic}`));
  bus.emit('outer', {});
  assert.deepEqual(seen, ['1:outer', '1:inner', '2:inner', '2:outer']);
});

test('subscribing and unsubscribing during delivery', () => {
  const bus = createEventBus();
  const seen = [];
  let offLater = () => {};
  const offSelf = bus.on('a', () => {
    seen.push('once');
    offSelf();
    offLater();
    bus.on('a', () => seen.push('added'));
  });
  offLater = bus.on('a', () => seen.push('removed before its turn'));
  bus.on('a', () => seen.push('last'));
  bus.emit('a', {});
  assert.deepEqual(seen, ['once', 'last']);
  bus.emit('a', {});
  assert.deepEqual(seen, ['once', 'last', 'last', 'added']);
});

test('buses are independent and emitting without listeners is fine', () => {
  const a = createEventBus();
  const b = createEventBus();
  a.on('*', () => assert.fail('wrong bus'));
  b.emit('x', {});
});
