import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeClock, systemClock } from '../../../src/core/clock.js';

test('systemClock reports the current epoch milliseconds', () => {
  const before = Date.now();
  const now = systemClock.now();
  assert.ok(now >= before && now <= Date.now());
  assert.ok(Object.isFrozen(systemClock));
});

test('fake clock moves only when told to', () => {
  const clock = createFakeClock(1000);
  assert.equal(clock.now(), 1000);
  assert.equal(clock.now(), 1000);
  clock.advance(250);
  clock.advance(0);
  assert.equal(clock.now(), 1250);
  clock.set(10);
  assert.equal(clock.now(), 10);
});

test('fake clocks are independent and have a deterministic default start', () => {
  const a = createFakeClock();
  const b = createFakeClock();
  assert.equal(a.now(), b.now());
  a.advance(1);
  assert.equal(a.now(), b.now() + 1);
});

test('now() works detached from the clock object', () => {
  const clock = createFakeClock(5);
  const { now } = clock;
  clock.advance(5);
  assert.equal(now(), 10);
});

test('fake clock rejects values that would poison timestamps', () => {
  const clock = createFakeClock(0);
  for (const bad of [NaN, Infinity, '5', undefined, null]) {
    assert.throws(() => clock.set(/** @type {any} */ (bad)), { code: 'E_VALIDATION' });
    assert.throws(() => clock.advance(/** @type {any} */ (bad)), { code: 'E_VALIDATION' });
  }
  assert.throws(() => clock.advance(-1), /backwards/);
  assert.throws(() => createFakeClock(NaN), { code: 'E_VALIDATION' });
  assert.equal(clock.now(), 0);
});
