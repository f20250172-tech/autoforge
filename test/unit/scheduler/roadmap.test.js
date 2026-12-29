// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createFakeClock } from '../../../src/core/clock.js';
import { ConflictError, NotFoundError, ValidationError } from '../../../src/core/errors.js';
import { createBacklogStore } from '../../../src/scheduler/backlog.js';
import {
  buildInputOf,
  buildItem,
  changeOf,
  listRoadmaps,
  reasonOf,
  retryAfterMs,
  retryItem,
  roadmapStatus,
  startRoadmap,
  stopRoadmap,
} from '../../../src/scheduler/roadmap.js';
import { createTestDb } from '../../helpers/db.js';
import { installCapability, writeRoadmap } from '../../helpers/roadmap.js';
import { useTempDir } from '../../helpers/tmp.js';

/** @typedef {import('../../../src/types.js').Run} Run */

const HOUR = 3600_000;
const NOW = 1_800_000_000_000;

/** @param {import('node:test').TestContext} t @param {Parameters<typeof writeRoadmap>[1]} [options] */
function setup(t, options) {
  const root = useTempDir(t);
  writeRoadmap(root, options);
  const clock = createFakeClock(NOW);
  const db = createTestDb(clock);
  t.after(() => db.close());
  const backlog = createBacklogStore({ db, clock });
  /** @type {any[]} */
  const runs = [];
  const engine = {
    findRun: (/** @type {string} */ id) => runs.find((run) => run.id === id),
    createRun(/** @type {any} */ spec) {
      runs.push({
        id: `run_${runs.length + 1}`,
        status: 'queued',
        error: null,
        output: null,
        projectId: null,
        finishedAt: null,
        ...spec,
      });
      return runs.at(-1);
    },
  };
  const services = /** @type {import('../../../src/types.js').Services} */ (
    /** @type {any} */ ({ paths: { root }, clock, db, backlog, engine })
  );
  /** `one: waiting, two: building` @param {{ items: Array<{ key: string, state: string }> }} [status] */
  const states = (status = roadmapStatus(services, 'tools')) =>
    status.items.map(({ key, state }) => `${key}: ${state}`).join(', ');
  /** @param {string} key */
  const rowOf = (key) => backlog.list().find((item) => item.roadmap?.key === key);
  /** @param {string} key */
  const statusOf = (key) => roadmapStatus(services, 'tools').items.find((item) => item.key === key);
  return {
    root,
    clock,
    db,
    backlog,
    runs,
    services,
    states,
    rowOf,
    statusOf,
    install: (/** @type {string} */ name) => installCapability(db, name),
  };
}

/** @param {any} [more] a build that came to its end without an installed tool */
const ended = (more = {}) => ({
  status: 'succeeded',
  finishedAt: NOW,
  output: { status: 'unverified', verify: { failures: [{ check: 'tests', title: 'shows the date' }] } },
  ...more,
});

test('roadmaps are the folders with a roadmap.json; without any there are none', (t) => {
  const { root, services } = setup(t);
  writeRoadmap(root, { name: 'others', items: ['x'] });
  fs.mkdirSync(path.join(root, 'roadmaps', 'notes'));
  assert.deepEqual(
    listRoadmaps(services).map(({ name, items }) => [name, items.length]),
    [
      ['others', 1],
      ['tools', 3],
    ],
  );
  fs.rmSync(path.join(root, 'roadmaps'), { recursive: true });
  assert.deepEqual(listRoadmaps(services), []);
  assert.throws(() => roadmapStatus(services, 'tools'), NotFoundError);
});

test('a name never leads out of the folder, and a broken file is named', (t) => {
  const { root, services } = setup(t);
  writeRoadmap(path.join(root, 'elsewhere'));
  for (const name of ['../elsewhere/roadmaps/tools', '..', '.', '', 'nope'])
    assert.throws(() => roadmapStatus(services, name), NotFoundError, name);
  const file = path.join(root, 'roadmaps', 'tools', 'roadmap.json');
  const good = JSON.parse(fs.readFileSync(file, 'utf8'));
  for (const bad of [
    '{',
    JSON.stringify({ ...good, name: 'other' }),
    JSON.stringify({ ...good, items: ['../one'] }),
    JSON.stringify({ ...good, items: ['one', 'one'] }),
    JSON.stringify({ ...good, maxAttempts: 0 }),
  ]) {
    fs.writeFileSync(file, bad);
    assert.throws(
      () => listRoadmaps(services),
      (/** @type {Error} */ err) => err instanceof ValidationError && err.message.includes('roadmap.json'),
      bad,
    );
  }
  fs.writeFileSync(file, JSON.stringify(good));
  fs.writeFileSync(path.join(root, 'roadmaps', 'tools', 'two', 'item.json'), '{"manifest":{}}');
  assert.throws(() => startRoadmap(services, 'tools'), /two.item\.json/);
});

test('the build of an item names its kit and asks for no research', (t) => {
  const { services } = setup(t);
  assert.deepEqual(buildInputOf(services, 'tools', 'one'), {
    kind: 'capability',
    kit: 'tools/one',
    kitVersion: '1.0.0',
    name: 'one-tool',
    request: 'ONE: Finds one.',
    research: 'off',
  });
  assert.throws(() => buildInputOf(services, 'tools', 'four'), NotFoundError);
});

test('start adds what is missing in the order of the roadmap, and may be repeated', (t) => {
  const { services, backlog, install, states } = setup(t);
  assert.equal(states(), 'one: not started, two: not started, three: not started');
  install('two-tool');
  const status = startRoadmap(services, 'tools');
  assert.deepEqual([status.name, status.title, status.installed, status.total], ['tools', 'Tools of tools', 1, 3]);
  assert.equal(states(status), 'one: waiting, two: installed, three: waiting');
  assert.deepEqual(status.items[0], {
    key: 'one',
    title: 'ONE',
    state: 'waiting',
    attempts: 0,
    maxAttempts: 3,
    notBefore: null,
    runId: null,
    projectId: null,
    why: '',
  });
  const before = backlog.list();
  assert.deepEqual(
    before.map(({ title, kind, input }) => [title, kind, input]),
    ['one', 'three'].map((key) => [key.toUpperCase(), 'build', buildInputOf(services, 'tools', key)]),
  );
  startRoadmap(services, 'tools');
  assert.deepEqual(backlog.list(), before);
});

test('start leaves alone what is built, waits or was given up', (t) => {
  const { services, backlog, runs, rowOf, states } = setup(t);
  startRoadmap(services, 'tools');
  buildItem(services, 'tools', 'one');
  backlog.update(rowOf('two')?.id ?? '', { status: 'failed', note: 'No.', attempts: 3 });
  backlog.update(rowOf('three')?.id ?? '', { attempts: 1, notBefore: NOW + HOUR, note: 'Not yet.' });
  const before = backlog.list();
  assert.equal(states(startRoadmap(services, 'tools')), 'one: building, two: given up, three: waiting');
  assert.deepEqual(backlog.list(), before);
  assert.equal(runs.length, 1);
});

test('stop takes out what waits, what runs goes on, and start puts it back with its attempts', (t) => {
  const { services, backlog, runs, rowOf, statusOf, states } = setup(t);
  writeRoadmap(services.paths.root, { name: 'others', items: ['x'] });
  startRoadmap(services, 'others');
  const mine = backlog.add({ title: 'mine', input: {} });
  startRoadmap(services, 'tools');
  buildItem(services, 'tools', 'one');
  backlog.update(rowOf('two')?.id ?? '', { attempts: 1, notBefore: NOW + HOUR, note: 'Not yet.' });
  assert.equal(states(stopRoadmap(services, 'tools')), 'one: building, two: skipped, three: skipped');
  assert.equal(runs[0].status, 'queued');
  assert.match(statusOf('two')?.why ?? '', /stopped/i);
  assert.deepEqual(
    [backlog.get(mine.id)?.status, roadmapStatus(services, 'others').items[0].state],
    ['pending', 'waiting'],
  );

  assert.equal(states(startRoadmap(services, 'tools')), 'one: building, two: waiting, three: waiting');
  assert.deepEqual(
    [statusOf('two')?.attempts, statusOf('two')?.notBefore],
    [1, NOW + HOUR],
    'a stop is no way around the pause',
  );
});

test('stop also takes out an item whose attempt has just ended, before the scheduler has seen it', (t) => {
  const { services, backlog, runs, states } = setup(t, { items: ['one'] });
  buildItem(services, 'tools', 'one');
  Object.assign(runs[0], ended());
  assert.equal(states(), 'one: waiting');
  assert.equal(states(stopRoadmap(services, 'tools')), 'one: skipped');
  assert.equal(backlog.next(), undefined);
});

test('retry sets the attempts back and lets the item start at once', (t) => {
  const { services, backlog, rowOf, statusOf } = setup(t);
  startRoadmap(services, 'tools');
  backlog.update(rowOf('one')?.id ?? '', { status: 'failed', note: 'No.', attempts: 3 });
  backlog.update(rowOf('two')?.id ?? '', { attempts: 2, notBefore: NOW + HOUR, note: 'Not yet.' });
  for (const key of ['one', 'two']) {
    retryItem(services, 'tools', key);
    const { state, attempts, notBefore, why } = statusOf(key) ?? {};
    assert.deepEqual({ state, attempts, notBefore, why }, { state: 'waiting', attempts: 0, notBefore: null, why: '' });
  }
  backlog.remove(rowOf('three')?.id ?? '');
  retryItem(services, 'tools', 'three');
  assert.equal(statusOf('three')?.state, 'waiting', 'also one that was not in the queue');
});

test('nothing is tried again while it is built or when it is installed', (t) => {
  const { services, runs, install } = setup(t);
  buildItem(services, 'tools', 'one');
  install('two-tool');
  for (const act of [retryItem, buildItem]) {
    assert.throws(
      () => act(services, 'tools', 'one'),
      (/** @type {Error} */ err) => err instanceof ConflictError && /being built/.test(err.message),
    );
    assert.throws(
      () => act(services, 'tools', 'two'),
      (/** @type {Error} */ err) => err instanceof ConflictError && /installed/.test(err.message),
    );
    assert.throws(() => act(services, 'tools', 'four'), NotFoundError);
  }
  assert.equal(runs.length, 1);
});

test('build starts one item at once, also outside the production hours, and counts as an attempt', (t) => {
  const { services, backlog, rowOf, runs, statusOf, states } = setup(t);
  const run = buildItem(services, 'tools', 'two');
  assert.deepEqual(
    { ...runs[0] },
    {
      id: 'run_1',
      status: 'queued',
      error: null,
      output: null,
      projectId: null,
      finishedAt: null,
      kind: 'build',
      title: 'TWO',
      input: buildInputOf(services, 'tools', 'two'),
      backlogId: rowOf('two')?.id,
      trigger: 'cli',
      ignoreWindow: true,
    },
  );
  assert.deepEqual([run.id, statusOf('two')?.runId, statusOf('two')?.attempts], ['run_1', 'run_1', 1]);
  assert.equal(states(), 'one: not started, two: building, three: not started');

  startRoadmap(services, 'tools');
  backlog.update(rowOf('one')?.id ?? '', { status: 'failed', note: 'No.', attempts: 3 });
  buildItem(services, 'tools', 'one');
  assert.deepEqual([statusOf('one')?.state, statusOf('one')?.attempts], ['building', 4], 'one more attempt, not three');
  backlog.update(rowOf('three')?.id ?? '', { attempts: 1, notBefore: NOW + HOUR });
  buildItem(services, 'tools', 'three');
  assert.equal(statusOf('three')?.state, 'building', 'it does not wait for its time');
});

test('the status follows the run and the capability, not what the scheduler has written down', (t) => {
  const { services, clock, runs, statusOf, install } = setup(t, { items: ['one'], maxAttempts: 2, retryAfterHours: 6 });
  buildItem(services, 'tools', 'one');
  runs[0].projectId = 'prj_1';
  assert.deepEqual([statusOf('one')?.state, statusOf('one')?.projectId], ['building', 'prj_1']);
  Object.assign(runs[0], ended());
  clock.advance(HOUR);
  const waiting = statusOf('one');
  assert.deepEqual([waiting?.state, waiting?.notBefore, waiting?.runId], ['waiting', NOW + 6 * HOUR, 'run_1']);
  assert.match(waiting?.why ?? '', /shows the date/);
  install('one-tool');
  assert.deepEqual([statusOf('one')?.state, statusOf('one')?.why, statusOf('one')?.notBefore], ['installed', '', null]);
  assert.equal(roadmapStatus(services, 'tools').installed, 1);
});

test('a tool that was installed and is not in use any more is missing again', (t) => {
  const { services, db, backlog, rowOf, statusOf, install } = setup(t);
  startRoadmap(services, 'tools');
  install('one-tool');
  backlog.update(rowOf('one')?.id ?? '', { status: 'done', attempts: 3 });
  assert.equal(statusOf('one')?.state, 'installed');
  installCapability(db, 'one-tool', 'disabled');
  assert.equal(statusOf('one')?.state, 'not started');
  assert.match(statusOf('one')?.why ?? '', /not in use/);
  startRoadmap(services, 'tools');
  assert.deepEqual([statusOf('one')?.state, statusOf('one')?.attempts], ['waiting', 0]);
});

test('a kit with a higher version makes its tool missing again, and the old tool is named', (t) => {
  const { root, services, db, backlog, rowOf, statusOf, states } = setup(t);
  installCapability(db, 'one-tool', 'active', { kit: 'tools/one' });
  installCapability(db, 'two-tool');
  startRoadmap(services, 'tools');
  assert.equal(states(), 'one: installed, two: installed, three: waiting');
  assert.equal(rowOf('one'), undefined);

  writeRoadmap(root, { version: '1.1.0' });
  assert.equal(states(), 'one: not started, two: installed, three: waiting', 'the second came from elsewhere');
  assert.equal(
    statusOf('one')?.why, 'An older version of the tool is in use. Its kit is better now: version 1.1.0 can be built.',
  );
  startRoadmap(services, 'tools');
  assert.deepEqual([statusOf('one')?.state, statusOf('one')?.attempts], ['waiting', 0]);

  installCapability(db, 'one-tool', 'superseded', { kit: 'tools/one' });
  installCapability(db, 'one-tool', 'active', { kit: 'tools/one', version: '1.1.0' });
  assert.deepEqual([statusOf('one')?.state, statusOf('one')?.why], ['installed', '']);

  backlog.update(rowOf('one')?.id ?? '', { status: 'done', attempts: 2 });
  writeRoadmap(root, { version: '1.2.0' });
  assert.deepEqual([statusOf('one')?.state, statusOf('one')?.attempts], ['not started', 0], 'attempts count per version');
  startRoadmap(services, 'tools');
  assert.deepEqual([statusOf('one')?.state, statusOf('one')?.attempts], ['waiting', 0]);

  // "forge roadmap build" as well: its first attempt is the first of three, not the third.
  backlog.update(rowOf('one')?.id ?? '', { status: 'done', attempts: 2 });
  buildItem(services, 'tools', 'one');
  assert.deepEqual([statusOf('one')?.state, statusOf('one')?.attempts], ['building', 1]);
  assert.equal(/** @type {any} */ (rowOf('one')?.input).kitVersion, '1.2.0');
});

test('what becomes of an item: every outcome of its run', () => {
  /** @param {any} [more] @returns {any} */
  const item = (more = {}) => ({
    status: 'started',
    roadmap: { attempts: 1, maxAttempts: 3, notBefore: null },
    ...more,
  });
  const about = { installed: false, retryAfterMs: 12 * HOUR, now: NOW + HOUR };
  /** @param {any} run @param {any} [more] */
  const change = (run, more = {}) => changeOf(item(more), { ...about, run });
  const later = NOW + 12 * HOUR;

  for (const status of ['queued', 'running', 'waiting_human', 'waiting_quota', 'sleeping', 'paused'])
    assert.equal(change({ status }), null, status);
  assert.deepEqual(change(ended()), {
    status: 'pending',
    note: reasonOf(/** @type {any} */ (ended())),
    notBefore: later,
  });
  assert.deepEqual(change({ status: 'failed', finishedAt: NOW, error: { message: 'No model answered.' } }), {
    status: 'pending',
    note: 'No model answered.',
    notBefore: later,
  });
  assert.equal(change(undefined)?.notBefore, about.now + 12 * HOUR, 'a run that is gone has no time of its own');
  const last = { roadmap: { attempts: 3, maxAttempts: 3, notBefore: null } };
  assert.deepEqual(change(ended(), last), { status: 'failed', note: reasonOf(/** @type {any} */ (ended())) });
  assert.deepEqual(change({ status: 'cancelled' }), { status: 'skipped', note: 'A person cancelled its build.' });

  for (const status of ['pending', 'failed', 'skipped']) {
    assert.equal(change(ended(), { status }), null, `${status} stays`);
    assert.deepEqual(
      change({ status: 'running' }, { status }),
      { status: 'started', note: '', notBefore: null },
      'a person tried the same run again',
    );
  }
  for (const status of ['pending', 'started', 'failed', 'skipped']) {
    assert.deepEqual(changeOf(item({ status }), { ...about, run: undefined, installed: true }), {
      status: 'done',
      note: '',
      notBefore: null,
    });
  }
  assert.equal(changeOf(item({ status: 'done' }), { ...about, run: undefined, installed: true }), null);
});

test('the reason is the first thing that is open, in one plain sentence', () => {
  /** @param {any} run */
  const reason = (run) => reasonOf(run);
  assert.equal(reason(undefined), 'The run of its build no longer exists.');
  assert.equal(
    reason({ status: 'failed', error: { message: 'The model router has no route.\n    at x.js:1\nMore.' } }),
    'The model router has no route.',
  );
  assert.equal(reason({ status: 'failed', error: null }), 'The build failed without a message.');
  assert.equal(reason(ended()), 'A check did not pass: shows the date.');
  assert.equal(
    reason(
      ended({ output: { status: 'verified', verify: { failures: [] }, notReviewed: 'no second model was free' } }),
    ),
    'No second model has checked the code: no second model was free.',
  );
  assert.equal(
    reason(
      ended({ output: { status: 'unverified', verify: { failures: [] }, releaseRefused: { at: 1, comment: 'x' } } }),
    ),
    'You did not approve the release.',
  );
  const capability = {
    name: 'one-tool',
    version: '1.0.0',
    installed: false,
    why: 'The tool could not be installed: version 1.0.0 is there already. Remove it first.',
  };
  assert.equal(
    reason(ended({ output: { status: 'unverified', verify: { failures: [] }, notReviewed: 'nobody was free', capability } })),
    'The tool could not be installed: version 1.0.0 is there already.',
    'what stopped the installation comes before a missing review',
  );
  assert.equal(
    reason(ended({ output: { status: 'unverified', verify: { failures: [{ title: 'shows the date' }] }, capability } })),
    'A check did not pass: shows the date.',
  );
  assert.equal(
    reason(ended({ output: null })),
    'The build ended, but the tool was not installed. The report of the project says why.',
  );
  const long = reason({ status: 'failed', error: { message: 'word '.repeat(200) } });
  assert.ok(long.length <= 240 && long.endsWith('…'), long);
});

test('the pause between two attempts comes from the roadmap; one that cannot be read stops nothing', (t) => {
  const { root } = setup(t, { retryAfterHours: 2 });
  assert.equal(retryAfterMs(root, 'tools'), 2 * HOUR);
  assert.equal(retryAfterMs(root, 'gone'), 12 * HOUR);
});
