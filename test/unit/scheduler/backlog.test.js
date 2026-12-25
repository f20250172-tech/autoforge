// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import { createBacklogStore } from '../../../src/scheduler/backlog.js';
import { createFakeClock } from '../../../src/core/clock.js';
import { NotFoundError, ValidationError } from '../../../src/core/errors.js';
import { createTestDb } from '../../helpers/db.js';

/** @param {import('node:test').TestContext} t */
function setup(t) {
  const clock = createFakeClock(1_800_000_000_000);
  const db = createTestDb(clock);
  t.after(() => db.close());
  return { clock, db, backlog: createBacklogStore({ db, clock }) };
}

test('add stores an item with defaults and get reads it back', (t) => {
  const { backlog, clock } = setup(t);
  const item = backlog.add({ title: '  A shop ', input: { request: 'build "it"; DROP TABLE backlog' } });
  assert.deepEqual(backlog.get(item.id), {
    id: item.id, title: 'A shop', kind: 'build', input: { request: 'build "it"; DROP TABLE backlog' },
    status: 'pending', priority: 0, runId: null, note: '', createdAt: clock.now(), updatedAt: clock.now(),
  });
  assert.equal(backlog.add({ title: 'x', kind: 'research', input: {}, priority: -2 }).kind, 'research');
  assert.equal(backlog.get('nope'), undefined);
});

test('next is the highest priority, then the oldest pending item', (t) => {
  const { backlog, clock } = setup(t);
  assert.equal(backlog.next(), undefined);
  const titles = ['low 1', 'low 2', 'low 3', 'low 4', 'low 5']; // same millisecond: insertion order decides
  for (const title of titles) backlog.add({ title, input: {} });
  clock.advance(1);
  backlog.add({ title: 'high', input: {}, priority: 5 });
  clock.set(clock.now() - 1000);
  backlog.add({ title: 'high, older', input: {}, priority: 5 });
  const order = [];
  for (let item = backlog.next(); item; item = backlog.next()) {
    order.push(item.title);
    backlog.update(item.id, { status: 'done' });
  }
  assert.deepEqual(order, ['high, older', 'high', ...titles]);
  assert.deepEqual(backlog.list().map((i) => i.title), order, 'list uses the same order');
});

test('list filters by status', (t) => {
  const { backlog } = setup(t);
  const a = backlog.add({ title: 'a', input: {} });
  const b = backlog.add({ title: 'b', input: {} });
  backlog.add({ title: 'c', input: {} });
  backlog.update(a.id, { status: 'done' });
  backlog.update(b.id, { status: 'skipped' });
  assert.deepEqual(backlog.list({ status: ['done', 'skipped'] }).map((i) => i.title), ['a', 'b']);
  assert.equal(backlog.list({ status: [] }).length, 3);
});

test('update changes only what the patch names and can clear the run', (t) => {
  const { backlog, clock } = setup(t);
  const item = backlog.add({ title: 'a', input: { n: 1 }, priority: 3 });
  clock.advance(10);
  const linked = backlog.update(item.id, { runId: 'run_1', note: 'hi', title: undefined });
  assert.deepEqual(linked, { ...item, runId: 'run_1', note: 'hi', updatedAt: clock.now() });
  const changed = backlog.update(item.id, { runId: null, input: [1], title: 'b', priority: 0, status: 'failed' });
  assert.deepEqual(changed, { ...linked, runId: null, input: [1], title: 'b', priority: 0, status: 'failed' });
});

test('bad input is rejected and changes nothing', (t) => {
  const { backlog } = setup(t);
  /** @type {any} */
  const circular = {};
  circular.self = circular;
  for (const bad of [{ title: ' ' }, { title: 7 }, { title: 'x', kind: '' }, { title: 'x', priority: 1.5 },
    { title: 'x', priority: '1' }, { title: 'x', input: circular }, { title: 'x', input: () => 1 }]) {
    assert.throws(() => backlog.add(/** @type {any} */ (bad)), ValidationError);
  }
  assert.equal(backlog.list().length, 0);
  const item = backlog.add({ title: 'a', input: {} });
  assert.throws(() => backlog.update(item.id, { status: /** @type {any} */ ('later') }), ValidationError);
  assert.throws(() => backlog.update(item.id, { title: '' }), ValidationError);
  assert.deepEqual(backlog.get(item.id), item);
  assert.throws(() => backlog.update('nope', { note: 'x' }), NotFoundError);
});

test('remove deletes one item; an unknown id is an error', (t) => {
  const { backlog } = setup(t);
  const a = backlog.add({ title: 'a', input: {} });
  const b = backlog.add({ title: 'b', input: {} });
  backlog.remove(a.id);
  assert.deepEqual(backlog.list(), [b]);
  assert.throws(() => backlog.remove(a.id), NotFoundError);
});
