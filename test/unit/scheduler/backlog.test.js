// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createBacklogStore } from '../../../src/scheduler/backlog.js';
import { createFakeClock } from '../../../src/core/clock.js';
import { NotFoundError, ValidationError } from '../../../src/core/errors.js';
import { createTestDb, createTestDbFile } from '../../helpers/db.js';
import { installCapability } from '../../helpers/roadmap.js';
import { useTempDir } from '../../helpers/tmp.js';

/** @param {import('node:test').TestContext} t @param {string} [dir] for a database that a second connection can open */
function setup(t, dir) {
  const clock = createFakeClock(1_800_000_000_000);
  const db = dir ? createTestDbFile(dir, clock) : createTestDb(clock);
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

test('an item of a roadmap carries its attempts; an ordinary one does not', (t) => {
  const { backlog } = setup(t);
  const roadmap = { name: 'tools', key: 'one', maxAttempts: 3 };
  const item = backlog.add({ title: 'One', input: { name: 'one-tool' }, roadmap });
  assert.deepEqual(item.roadmap, { ...roadmap, attempts: 0, notBefore: null });
  const changed = backlog.update(item.id, { attempts: 2, notBefore: 5 });
  assert.deepEqual(changed.roadmap, { ...roadmap, attempts: 2, notBefore: 5 });
  assert.deepEqual(backlog.update(item.id, { note: 'x' }).roadmap, changed.roadmap, 'what is not named stays');
  assert.equal('roadmap' in backlog.add({ title: 'mine', input: {} }), false);
});

test('next passes over an item whose time has not come', (t) => {
  const { backlog, clock } = setup(t);
  const later = backlog.add({ title: 'later', input: {}, priority: 9 });
  const now = backlog.add({ title: 'now', input: {} });
  backlog.update(later.id, { notBefore: clock.now() + 1000 });
  assert.equal(backlog.next()?.id, now.id);
  clock.advance(1000);
  assert.equal(backlog.next()?.id, later.id);
});

test('begin starts a waiting item exactly once and links its run', (t) => {
  const { backlog, clock } = setup(t);
  const item = backlog.add({ title: 'a', input: {}, roadmap: { name: 'tools', key: 'a', maxAttempts: 3 } });
  backlog.update(item.id, { note: 'old', notBefore: clock.now() });
  /** @type {any} */
  let seen;
  const run = backlog.begin(item.id, (taken) => (seen = taken, /** @type {any} */ ({ id: 'run_1' })));
  assert.equal(run?.id, 'run_1');
  assert.equal(seen.id, item.id);
  const started = backlog.get(item.id);
  assert.deepEqual([started?.status, started?.runId, started?.note], ['started', 'run_1', '']);
  assert.deepEqual([started?.roadmap?.attempts, started?.roadmap?.notBefore], [1, null]);
  assert.equal(backlog.begin(item.id, () => assert.fail('a second run')), undefined);
});

test('when the run cannot be created, the item waits as before and has lost no attempt', (t) => {
  const { backlog } = setup(t);
  const item = backlog.add({ title: 'a', input: {}, roadmap: { name: 'tools', key: 'a', maxAttempts: 3 } });
  assert.throws(() => backlog.begin(item.id, () => { throw new ValidationError('no'); }), ValidationError);
  assert.deepEqual(backlog.get(item.id), item);
});

test('two processes that want the same item start it once', (t) => {
  const { backlog, db } = setup(t, useTempDir(t));
  const other = createTestDbFile(path.dirname(db.file));
  t.after(() => other.close());
  const second = createBacklogStore({ db: other, clock: createFakeClock() });
  const item = backlog.add({ title: 'a', input: {} });
  assert.equal(second.next()?.id, item.id, 'both have seen it waiting');
  assert.ok(backlog.begin(item.id, () => /** @type {any} */ ({ id: 'run_1' })));
  assert.equal(second.begin(item.id, () => assert.fail('a second run')), undefined);
  assert.equal(second.get(item.id)?.runId, 'run_1');
});

test('only a capability that is in use counts as installed', (t) => {
  const { backlog, db } = setup(t);
  assert.equal(backlog.isInstalled('one-tool'), false);
  installCapability(db, 'one-tool', 'disabled');
  assert.equal(backlog.isInstalled('one-tool'), false);
  installCapability(db, 'one-tool');
  assert.equal(backlog.isInstalled('one-tool'), true);
});

test('a tool is out of date when its own kit has a higher version, not when it came from elsewhere', (t) => {
  const { backlog, db } = setup(t);
  const kit = 'tools/one';
  const isUpToDate = (/** @type {string} */ version) => backlog.isInstalled('one-tool', { kit, version });
  assert.equal(isUpToDate('1.0.0'), false, 'there is none');
  installCapability(db, 'one-tool', 'active', { version: '1.9.0', kit });
  assert.deepEqual(['1.8.0', '1.9.0', '1.10.0', '2.0.0'].map(isUpToDate), [true, true, false, false]);
  installCapability(db, 'one-tool', 'superseded', { version: '1.10.0', kit });
  assert.equal(isUpToDate('1.10.0'), true, 'a person went back to the older one on purpose');
  installCapability(db, 'one-tool', 'active', { version: '1.9.0', kit: 'others/one' });
  assert.equal(isUpToDate('2.0.0'), true, 'another kit does not compare');
  installCapability(db, 'one-tool', 'active', { version: '1.9.0' });
  assert.equal(isUpToDate('2.0.0'), true, 'nor does a tool that a person installed');
});
