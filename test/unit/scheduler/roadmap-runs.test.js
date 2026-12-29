// @ts-check
/** The items of a roadmap in the scheduler, with the real engine and a stand-in for the builder. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createFakeClock } from '../../../src/core/clock.js';
import { ForgeError } from '../../../src/core/errors.js';
import { createEventBus } from '../../../src/core/events.js';
import { createSettingsStore } from '../../../src/core/settings.js';
import { createEngine } from '../../../src/engine/engine.js';
import { createBacklogStore } from '../../../src/scheduler/backlog.js';
import { buildItem, roadmapStatus, startRoadmap, stopRoadmap } from '../../../src/scheduler/roadmap.js';
import { createScheduler } from '../../../src/scheduler/scheduler.js';
import { createTestDbFile } from '../../helpers/db.js';
import { installCapability, writeRoadmap } from '../../helpers/roadmap.js';
import { useTempDir } from '../../helpers/tmp.js';

const HOUR = 3600_000;
const START = 1_800_000_000_000;
/** @type {any} */
const silent = { debug() {}, info() {}, warn() {}, error() {}, child: () => silent };

/**
 * One AutoForge process over the database in `root`. `build` stands in for the builder.
 * @param {string} root @param {ReturnType<typeof createFakeClock>} clock
 * @param {(ctx: any, input: any, install: (name: string) => void) => unknown} build
 * @param {{ knowsRoadmaps?: boolean }} [options] false: the scheduler was not told where the roadmaps are
 */
function openProcess(root, clock, build, { knowsRoadmaps = true } = {}) {
  const db = createTestDbFile(root, clock);
  const backlog = createBacklogStore({ db, clock });
  const settings = createSettingsStore(db, clock);
  const engine = createEngine({
    db,
    clock,
    logger: silent,
    bus: createEventBus(),
    getServices: () => /** @type {any} */ ({}),
    getConcurrency: () => 1,
  });
  engine.registerKind('build', (ctx, input) => build(ctx, input, (name) => installCapability(db, name)));
  const paths = /** @type {any} */ ({ root });
  const scheduler = createScheduler({
    engine,
    triggers: { tick: () => [] },
    backlog,
    settings,
    clock,
    logger: silent,
    ...(knowsRoadmaps ? { paths } : {}),
  });
  const services = /** @type {import('../../../src/types.js').Services} */ (
    /** @type {any} */ ({ paths, db, clock, backlog, engine })
  );
  return {
    db,
    backlog,
    engine,
    scheduler,
    services,
    /** An item is started in one tick, runs in the next one, and is looked at in the third. */
    async tick(times = 3) {
      for (let i = 0; i < times; i++) {
        await scheduler.tickOnce();
        await engine.idle();
      }
    },
    async close() {
      await scheduler.stop();
      await engine.shutdown();
      db.close();
    },
    /** `one: waiting 1, two: installed 1` with the attempts; what the backlog says, not what the status works out */
    rows: () =>
      backlog
        .list()
        .map((item) => `${item.roadmap?.key ?? item.title}: ${item.status} ${item.roadmap?.attempts ?? ''}`.trim())
        .join(', '),
    status: () => roadmapStatus(services, 'tools').items,
  };
}

/** @param {any} [more] what a build answers that has not installed anything */
const notInstalled = (more = {}) => ({
  projectId: 'prj',
  status: 'unverified',
  verify: { failures: [{ check: 'tests', title: 'shows the date' }] },
  ...more,
});

test('an item is done when its tool is installed, whatever the run says; the others get their turn', async (t) => {
  const root = useTempDir(t);
  writeRoadmap(root);
  const clock = createFakeClock(START);
  /** @type {string[]} */
  const built = [];
  const one = openProcess(root, clock, (_ctx, input, install) => {
    built.push(input.kit);
    if (input.name === 'one-tool') return notInstalled();
    install(input.name);
    if (input.name === 'two-tool') throw new ForgeError('It broke after the installation.');
    return notInstalled({ status: 'verified' });
  });
  startRoadmap(one.services, 'tools');
  await one.tick(9);
  assert.deepEqual(built, ['tools/one', 'tools/two', 'tools/three'], 'the first item holds up nobody');
  assert.equal(one.rows(), 'one: pending 1, two: done 1, three: done 1');
  assert.deepEqual(
    one.status().map(({ state }) => state),
    ['waiting', 'installed', 'installed'],
  );
  await one.close();
});

test('a build without a tool is tried again as a new run after the pause, and given up after the last attempt', async (t) => {
  const root = useTempDir(t);
  writeRoadmap(root, { items: ['one'], maxAttempts: 2, retryAfterHours: 5 });
  const clock = createFakeClock(START);
  const one = openProcess(root, clock, () => notInstalled());
  startRoadmap(one.services, 'tools');
  await one.tick();
  const [first] = one.status();
  assert.deepEqual([first.state, first.attempts, first.notBefore], ['waiting', 1, START + 5 * HOUR]);
  assert.equal(one.backlog.list()[0].note, 'A check did not pass: shows the date.');
  clock.advance(5 * HOUR - 1);
  await one.tick();
  assert.equal(one.engine.listRuns().length, 1, 'not before its time');
  clock.advance(1);
  await one.tick();
  const [second] = one.status();
  assert.equal(one.engine.listRuns().length, 2);
  assert.notEqual(second.runId, first.runId);
  assert.deepEqual(
    [second.state, second.attempts, second.why],
    ['given up', 2, 'A check did not pass: shows the date.'],
  );
  assert.equal(one.rows(), 'one: failed 2');
  clock.advance(100 * HOUR);
  await one.tick();
  assert.equal(one.engine.listRuns().length, 2, 'it stays given up');
  await one.close();
});

test('without the roadmap at hand the pause is twelve hours, counted from the end of the run', async (t) => {
  const root = useTempDir(t);
  writeRoadmap(root, { items: ['one'], retryAfterHours: 5 });
  const clock = createFakeClock(START);
  const one = openProcess(root, clock, () => notInstalled(), { knowsRoadmaps: false });
  startRoadmap(one.services, 'tools');
  await one.tick(2);
  clock.advance(3 * HOUR); // nobody was there when the run ended
  await one.tick(1);
  assert.equal(one.backlog.list()[0].roadmap?.notBefore, START + 12 * HOUR);
  await one.close();
});

test('the tool of an older kit does not end the build of the new one', async (t) => {
  const root = useTempDir(t);
  writeRoadmap(root, { items: ['one'], version: '1.1.0' });
  const clock = createFakeClock(START);
  let isGood = false;
  const one = openProcess(root, clock, (_ctx, { name, kit, kitVersion }) => {
    if (!isGood) return notInstalled();
    installCapability(one.db, name, 'superseded', { kit });
    installCapability(one.db, name, 'active', { kit, version: kitVersion });
    return notInstalled({ status: 'verified' });
  });
  installCapability(one.db, 'one-tool', 'active', { kit: 'tools/one' });
  startRoadmap(one.services, 'tools');
  await one.tick();
  assert.equal(one.rows(), 'one: pending 1', 'it is tried again after the pause');
  assert.ok(one.backlog.isInstalled('one-tool'), 'the old one stays in use');
  isGood = true;
  clock.advance(12 * HOUR);
  await one.tick();
  assert.equal(one.rows(), 'one: done 2');
  assert.equal(one.status()[0].state, 'installed');
  await one.close();
});

test('a build that a person cancels is not tried again', async (t) => {
  const root = useTempDir(t);
  writeRoadmap(root, { items: ['one', 'two'] });
  const clock = createFakeClock(START);
  const one = openProcess(root, clock, (ctx) => ctx.human('ok', { kind: 'approval', title: 'ok?' }));
  startRoadmap(one.services, 'tools');
  await one.tick();
  one.engine.cancelRun(one.status()[0].runId ?? '');
  await one.tick();
  assert.equal(one.rows(), 'one: skipped 1, two: started 1');
  clock.advance(100 * HOUR);
  await one.tick();
  assert.equal(one.rows(), 'one: skipped 1, two: started 1');
  await one.close();
});

test('a tool that came from elsewhere makes its item done without a build, also one that was given up or skipped', async (t) => {
  const root = useTempDir(t);
  writeRoadmap(root);
  const one = openProcess(root, createFakeClock(START), () => assert.fail('nothing is to be built'));
  startRoadmap(one.services, 'tools');
  const [first, second] = one.backlog.list();
  one.backlog.update(first.id, { status: 'failed', attempts: 3, note: 'No.' });
  one.backlog.update(second.id, { status: 'skipped' });
  for (const name of ['one-tool', 'two-tool', 'three-tool']) installCapability(one.db, name);
  await one.tick();
  assert.equal(one.rows(), 'one: done 3, two: done 0, three: done 0');
  assert.equal(one.engine.listRuns().length, 0);
  await one.close();
});

test('only items of a roadmap are done because of a capability', async (t) => {
  const root = useTempDir(t);
  const one = openProcess(root, createFakeClock(START), () => 'ok');
  installCapability(one.db, 'mine');
  one.backlog.add({ title: 'mine', input: { name: 'mine' } });
  await one.tick();
  assert.equal(one.engine.listRuns().length, 1);
  await one.close();
});

test('a restart in the middle of an attempt goes on with it and counts it once', async (t) => {
  const root = useTempDir(t);
  writeRoadmap(root, { items: ['one', 'two'] });
  const clock = createFakeClock(START);
  const before = openProcess(
    root,
    clock,
    (ctx) => new Promise((_, reject) => ctx.signal.addEventListener('abort', () => reject(ctx.signal.reason))),
  );
  startRoadmap(before.services, 'tools');
  await before.scheduler.tickOnce();
  await before.scheduler.tickOnce();
  assert.equal(before.rows(), 'one: started 1, two: pending 0');
  await before.engine.shutdown();
  await before.close();

  const after = openProcess(root, clock, (_ctx, input, install) => install(input.name));
  assert.equal(after.rows(), 'one: started 1, two: pending 0');
  await after.tick(6);
  assert.equal(after.rows(), 'one: done 1, two: done 1');
  assert.equal(after.engine.listRuns().length, 2);
  await after.close();
});

test('two daemons that have seen the same waiting item start it once', async (t) => {
  const root = useTempDir(t);
  writeRoadmap(root, { items: ['one'] });
  const clock = createFakeClock(START);
  const first = openProcess(root, clock, (ctx) => ctx.human('ok', { kind: 'approval', title: 'ok?' }));
  startRoadmap(first.services, 'tools');
  const second = openProcess(root, clock, () => 'ok');
  const seen = second.backlog.next();
  await first.tick();
  second.backlog.next = () => seen; // looked just before the first one took it
  await second.tick();
  assert.equal(first.engine.listRuns().length, 1);
  assert.equal(first.rows(), 'one: started 1');
  await second.close();
  await first.close();
});

test('a person who tries the same run again takes the item with it; no second run begins meanwhile', async (t) => {
  const root = useTempDir(t);
  writeRoadmap(root, { items: ['one'] });
  const clock = createFakeClock(START);
  let works = false;
  const one = openProcess(root, clock, async (ctx, input, install) => {
    if (!works) throw new ForgeError('No model answered.');
    await ctx.human('ok', { kind: 'approval', title: 'ok?' });
    install(input.name);
  });
  startRoadmap(one.services, 'tools');
  await one.tick();
  assert.equal(one.rows(), 'one: pending 1');
  works = true;
  one.engine.retryRun(one.status()[0].runId ?? '');
  clock.advance(20 * HOUR);
  await one.tick();
  assert.equal(one.rows(), 'one: started 1');
  assert.equal(one.engine.listRuns().length, 1);
  one.engine.answerHumanTask(one.engine.listHumanTasks({ status: 'pending' })[0].id, { approved: true }, 'test');
  await one.tick();
  assert.equal(one.rows(), 'one: done 1');
  await one.close();
});

test('an item that a person starts from the command line runs in the scheduler of another process, and is followed there', async (t) => {
  const root = useTempDir(t);
  writeRoadmap(root, { items: ['one', 'two'] });
  const clock = createFakeClock(START);
  const daemon = openProcess(root, clock, () => notInstalled());
  const shell = openProcess(root, clock, () => 'never runs here');
  buildItem(shell.services, 'tools', 'two');
  await daemon.tick();
  assert.deepEqual(
    shell.status().map(({ state, attempts }) => [state, attempts]),
    [
      ['not started', 0],
      ['waiting', 1],
    ],
  );
  stopRoadmap(shell.services, 'tools');
  clock.advance(20 * HOUR);
  await daemon.tick();
  assert.equal(daemon.rows(), 'two: skipped 1');
  await shell.close();
  await daemon.close();
});
