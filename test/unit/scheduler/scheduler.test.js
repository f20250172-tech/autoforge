// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import { createScheduler, getConcurrency } from '../../../src/scheduler/scheduler.js';
import { createBacklogStore } from '../../../src/scheduler/backlog.js';
import { createEngine } from '../../../src/engine/engine.js';
import { createEventBus } from '../../../src/core/events.js';
import { createFakeClock } from '../../../src/core/clock.js';
import { createSettingsStore } from '../../../src/core/settings.js';
import { ForgeError, ValidationError } from '../../../src/core/errors.js';
import { createTestDb } from '../../helpers/db.js';

/** @typedef {import('../../../src/types.js').Run} Run */

const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];
/** Local time, as production windows are. @param {number} hour @param {number} [minute] */
const at = (hour, minute = 0) => new Date(2027, 0, 13, hour, minute).getTime();
const NINE_TO_THREE = { enabled: true, windows: [{ days: ALL_DAYS, start: '09:00', end: '15:00' }], concurrency: 1 };

function memoryLogger() {
  /** @type {Array<{ level: string, message: string, data: any }>} */
  const lines = [];
  /** @param {string} level @returns {(message: string, data?: any) => void} */
  const write = (level) => (message, data) => void lines.push({ level, message, data });
  /** @type {any} */
  const logger = { debug: write('debug'), info: write('info'), warn: write('warn'), error: write('error') };
  logger.child = () => logger;
  return { logger, errors: () => lines.filter((l) => l.level === 'error').map((l) => `${l.message}: ${l.data.error}`) };
}

/** @param {import('node:test').TestContext} t */
function base(t) {
  const clock = createFakeClock(at(10));
  const db = createTestDb(clock);
  const settings = createSettingsStore(db, clock);
  const backlog = createBacklogStore({ db, clock });
  const log = memoryLogger();
  return { t, clock, db, settings, backlog, ...log };
}

/** Scheduler around a stub engine that records calls and only changes state when the test says so. */
function stubbed(/** @type {import('node:test').TestContext} */ t, /** @type {any} */ overrides = {}) {
  const env = base(t);
  t.after(() => env.db.close());
  /** @type {any[]} */
  const calls = [];
  /** @type {Run[]} */
  const runs = [];
  const engine = {
    active: 0,
    recoverOrphans: (/** @type {any} */ options) => (calls.push(['recover', options]), 0),
    tick: (/** @type {any} */ { withinWindow }) => (calls.push(['tick', { withinWindow }]), 0),
    activeCount: () => engine.active,
    idle: async () => void calls.push(['idle']),
    findRun: (/** @type {string} */ id) => runs.find((r) => r.id === id),
    listRuns: (/** @type {any} */ { status, parentRunId, limit, offset = 0 }) =>
      runs.filter((r) => status.includes(r.status) && (!parentRunId || r.parentRunId === parentRunId))
        .slice(offset, offset + limit),
    createRun: (/** @type {any} */ spec) => {
      const id = `run_${runs.length + 1}`;
      const run = /** @type {any} */ ({ id, status: 'queued', error: null, backlogId: null, ...spec });
      runs.push(run);
      return run;
    },
    ...overrides.engine,
  };
  const triggers = { tick: () => (calls.push(['triggers']), []), ...overrides.triggers };
  /** @type {Array<{ fn: () => void, ms: number, cleared: boolean, unrefs: number, unref(): void }>} */
  const timers = [];
  const scheduler = createScheduler({
    ...env,
    engine: /** @type {any} */ (engine),
    triggers,
    setIntervalFn: (fn, ms) => {
      timers.push({ fn, ms, cleared: false, unrefs: 0, unref() { this.unrefs += 1; } });
      return timers.at(-1);
    },
    clearIntervalFn: (timer) => {
      timer.cleared = true;
    },
    ...overrides.deps,
  });
  return { ...env, engine, scheduler, runs, calls, timers };
}

test('a tick recovers, fires triggers, then starts runs; only the first recovery is forced', async (t) => {
  const { scheduler, calls } = stubbed(t);
  assert.equal(scheduler.status().lastTickAt, null);
  await scheduler.tickOnce();
  await scheduler.tickOnce();
  assert.deepEqual(calls, [
    ['recover', { force: true }], ['triggers'], ['tick', { withinWindow: true }],
    ['recover', undefined], ['triggers'], ['tick', { withinWindow: true }],
  ]);
  assert.equal(scheduler.status().lastTickAt, at(10));
});

test('a failed first recovery is forced again', async (t) => {
  /** @type {any[]} */
  const seen = [];
  const { scheduler } = stubbed(t, { engine: { recoverOrphans(/** @type {any} */ options) {
    seen.push(options);
    if (seen.length === 1) throw new ForgeError('database is locked');
    return 0;
  } } });
  for (let i = 0; i < 3; i++) await scheduler.tickOnce();
  assert.deepEqual(seen, [{ force: true }, { force: true }, undefined]);
});

test('production windows gate runs and the backlog, and settings apply at the next tick', async (t) => {
  const { scheduler, calls, clock, settings, backlog, runs } = stubbed(t);
  backlog.add({ title: 'a', input: {} });
  settings.set('production', NINE_TO_THREE);
  const lastTick = () => calls.filter(([name]) => name === 'tick').at(-1)[1].withinWindow;
  for (const [time, open] of /** @type {const} */ ([[at(8, 59), false], [at(15), false]])) {
    clock.set(time);
    await scheduler.tickOnce();
    assert.equal(lastTick(), open);
    assert.equal(runs.length, 0);
  }
  settings.set('production', { ...NINE_TO_THREE, enabled: false });
  await scheduler.tickOnce();
  assert.equal(lastTick(), true);
  assert.equal(runs.length, 1);
});

test('unusable windows count as closed, are logged once, and do not break status()', async (t) => {
  const { scheduler, calls, settings, backlog, runs, errors } = stubbed(t);
  backlog.add({ title: 'a', input: {} });
  settings.set('production', { enabled: true, windows: [{ days: [1], start: '9am', end: '15:00' }] });
  await scheduler.tickOnce();
  await scheduler.tickOnce();
  assert.deepEqual(calls.at(-1), ['tick', { withinWindow: false }]);
  assert.equal(runs.length, 0);
  const status = scheduler.status();
  assert.deepEqual([status.withinWindow, status.nextWindowStart, status.windowEndsAt], [false, null, null]);
  assert.equal(errors().length, 1);
  assert.match(errors()[0], /production window/);
});

test('ticks never overlap', async (t) => {
  /** @type {Array<() => void>} */
  const release = [];
  let entered = 0;
  const { scheduler, timers, calls } = stubbed(t, { triggers: { tick: () => {
    entered += 1;
    return new Promise((resolve) => release.push(() => resolve([])));
  } } });
  scheduler.start();
  while (entered === 0) await new Promise((r) => setImmediate(r));
  timers[0].fn();
  await scheduler.tickOnce();
  assert.equal(entered, 1, 'skipped while the first tick is running');
  const stopped = scheduler.stop();
  release[0]();
  await stopped;
  assert.deepEqual(calls.map(([name]) => name), ['recover', 'idle'], 'nothing is started after stop()');
  const next = scheduler.tickOnce();
  while (entered === 1) await new Promise((r) => setImmediate(r));
  release[1]();
  await next;
  assert.equal(calls.at(-1)[0], 'tick', 'a later tick works again');
});

test('start is idempotent, ticks at once, and can be repeated after stop', async (t) => {
  const { scheduler, timers, calls } = stubbed(t, { deps: { intervalMs: 123 } });
  scheduler.start();
  scheduler.start();
  assert.equal(timers[0].unrefs, 1);
  assert.deepEqual(timers.map((x) => x.ms), [123]);
  assert.equal(scheduler.status().running, true);
  await scheduler.stop();
  assert.equal(scheduler.status().running, false);
  assert.equal(timers[0].cleared, true);
  assert.equal(calls.at(-1)[0], 'idle');
  await scheduler.stop();
  scheduler.start();
  assert.equal(timers.length, 2);
  await scheduler.stop();
});

test('a failing part is logged once per cause and never stops the others', async (t) => {
  let message = 'broken cron';
  const { scheduler, backlog, runs, errors } = stubbed(t, {
    triggers: { tick: () => { if (message) throw new ForgeError(message); return []; } },
    engine: { tick: () => Promise.reject(new ForgeError('no engine')) },
  });
  backlog.add({ title: 'a', input: {} });
  await scheduler.tickOnce();
  await scheduler.tickOnce();
  assert.equal(runs.length, 1, 'the backlog was still fed');
  message = 'other';
  await scheduler.tickOnce();
  message = '';
  await scheduler.tickOnce();
  message = 'other';
  await scheduler.tickOnce();
  assert.deepEqual(errors().filter((e) => e.includes('triggers')), [
    'scheduler: firing triggers failed: broken cron',
    'scheduler: firing triggers failed: other',
    'scheduler: firing triggers failed: other',
  ]);
  assert.equal(errors().filter((e) => e.includes('no engine')).length, 1);
});

test('the backlog feeds one item at a time and records the outcome', async (t) => {
  const { scheduler, backlog, runs } = stubbed(t);
  const first = backlog.add({ title: 'first', input: { request: 'x' }, priority: 1 });
  const second = backlog.add({ title: 'second', kind: 'research', input: { question: 'y' } });
  const third = backlog.add({ title: 'third', input: {} });
  await scheduler.tickOnce();
  assert.equal(runs.length, 1);
  assert.deepEqual({ ...runs[0] }, {
    id: 'run_1', status: 'queued', error: null, kind: 'build', title: 'first', input: { request: 'x' },
    backlogId: first.id, trigger: 'backlog',
  });
  assert.deepEqual([backlog.get(first.id)?.status, backlog.get(first.id)?.runId], ['started', 'run_1']);

  const live = /** @type {const} */ (['queued', 'running', 'waiting_quota', 'sleeping']);
  for (const status of live) {
    runs[0].status = status;
    await scheduler.tickOnce();
    assert.equal(runs.length, 1, `not while the previous one is ${status}`);
  }
  runs[0].status = 'succeeded';
  await scheduler.tickOnce();
  assert.equal(backlog.get(first.id)?.status, 'done');
  assert.equal(runs[1].kind, 'research');

  runs[1].status = 'failed';
  runs[1].error = /** @type {any} */ ({ message: 'no tests passed' });
  await scheduler.tickOnce();
  assert.equal(backlog.get(second.id)?.status, 'failed');
  assert.match(backlog.get(second.id)?.note ?? '', /no tests passed/);

  runs[2].status = 'cancelled';
  await scheduler.tickOnce();
  assert.deepEqual([backlog.get(third.id)?.status, backlog.get(third.id)?.note], ['failed', 'The run was cancelled.']);
  assert.equal(runs.length, 3);
});

test('the backlog waits for other work, and for the run of a removed item', async (t) => {
  const { scheduler, backlog, runs, engine } = stubbed(t);
  const item = backlog.add({ title: 'a', input: {} });
  engine.active = 1;
  await scheduler.tickOnce();
  assert.equal(runs.length, 0, 'the engine is busy');
  engine.active = 0;
  const manual = engine.createRun({ kind: 'build', title: 'manual' });
  await scheduler.tickOnce();
  assert.equal(runs.length, 1, 'a run is queued');
  manual.status = 'waiting_human';
  await scheduler.tickOnce();
  assert.equal(runs.length, 2, 'a parked run of another origin does not block');
  runs[1].status = 'waiting_quota';
  backlog.remove(item.id);
  backlog.add({ title: 'b', input: {} });
  await scheduler.tickOnce();
  assert.equal(runs.length, 2);
  runs[1].status = 'succeeded';
  await scheduler.tickOnce();
  assert.equal(runs.length, 3);
});

test('a backlog run that needs a person does not hold up the next item', async (t) => {
  const { scheduler, backlog, runs, engine } = stubbed(t);
  for (const title of ['a', 'b', 'c', 'd']) backlog.add({ title, input: {} });
  await scheduler.tickOnce();
  runs[0].status = 'waiting_human';
  await scheduler.tickOnce();
  assert.deepEqual(runs.map((r) => r.title), ['a', 'b']);
  runs[1].status = 'paused';
  await scheduler.tickOnce();
  assert.deepEqual(runs.map((r) => r.title), ['a', 'b', 'c']);

  // A run that sleeps until its child is done waits for whatever the child waits for.
  runs[2].status = 'sleeping';
  const child = engine.createRun({ title: 'child of c', status: 'waiting_quota', parentRunId: runs[2].id });
  await scheduler.tickOnce();
  assert.equal(runs.length, 4, 'the child goes on by itself');
  child.status = 'waiting_human';
  await scheduler.tickOnce();
  assert.equal(runs.at(-1)?.title, 'd');
});

test('live backlog runs are found behind more than one page of parked runs', async (t) => {
  const { scheduler, backlog, runs, engine } = stubbed(t);
  // Oldest first in this stub, so the run that matters is on the third page.
  for (let i = 0; i < 1000; i++) engine.createRun({ title: 'parked', status: 'waiting_human' });
  engine.createRun({ title: 'from backlog', status: 'waiting_quota', backlogId: 'gone' });
  backlog.add({ title: 'a', input: {} });
  await scheduler.tickOnce();
  assert.equal(runs.length, 1001);
  assert.equal(scheduler.status().waitingHuman, 1000);
});

test('an interruption while starting an item neither loses nor repeats it', async (t) => {
  const { scheduler, backlog, runs, engine } = stubbed(t);
  const item = backlog.add({ title: 'a', input: {} });
  backlog.update(item.id, { status: 'started' }); // died before the run was created
  await scheduler.tickOnce();
  assert.equal(runs.length, 1);
  assert.equal(backlog.get(item.id)?.runId, 'run_1');

  backlog.update(item.id, { runId: null }); // died before the run was linked
  await scheduler.tickOnce();
  assert.equal(runs.length, 1);
  assert.equal(backlog.get(item.id)?.runId, 'run_1');

  const create = engine.createRun;
  const second = backlog.add({ title: 'b', input: {} });
  runs[0].status = 'succeeded';
  engine.createRun = () => { throw new ForgeError('disk full'); };
  await scheduler.tickOnce();
  engine.createRun = create;
  await scheduler.tickOnce();
  assert.deepEqual([backlog.get(second.id)?.status, backlog.get(second.id)?.runId], ['started', 'run_2']);
});

test('an item whose run cannot be created fails instead of blocking the rest', async (t) => {
  const { scheduler, backlog, runs, engine } = stubbed(t);
  const create = engine.createRun;
  engine.createRun = (/** @type {any} */ spec) => {
    if (spec.title === 'bad') throw new ValidationError('no such thing');
    return create(spec);
  };
  const bad = backlog.add({ title: 'bad', input: {} });
  backlog.add({ title: 'good', input: {} });
  await scheduler.tickOnce();
  await scheduler.tickOnce();
  assert.equal(backlog.get(bad.id)?.status, 'failed');
  assert.match(backlog.get(bad.id)?.note ?? '', /no such thing/);
  assert.deepEqual(runs.map((r) => r.title), ['good']);
});

test('items follow runs that disappear or are retried by a person', async (t) => {
  const { scheduler, backlog, runs } = stubbed(t);
  const item = backlog.add({ title: 'a', input: {} });
  await scheduler.tickOnce();
  const [run] = runs;
  runs.length = 0;
  await scheduler.tickOnce();
  assert.deepEqual([backlog.get(item.id)?.status, backlog.get(item.id)?.note], ['failed', 'The run no longer exists.']);
  runs.push(run);
  await scheduler.tickOnce();
  assert.deepEqual([backlog.get(item.id)?.status, backlog.get(item.id)?.note], ['started', '']);
  run.status = 'failed';
  await scheduler.tickOnce();
  assert.equal(backlog.get(item.id)?.status, 'failed');
  run.status = 'succeeded';
  await scheduler.tickOnce();
  assert.deepEqual([backlog.get(item.id)?.status, backlog.get(item.id)?.note], ['done', '']);
});

test('status reports windows and counts', async (t) => {
  const { scheduler, settings, clock, engine, backlog } = stubbed(t);
  engine.active = 2;
  for (const status of ['queued', 'queued', 'queued', 'waiting_human', 'waiting_quota', 'waiting_quota', 'failed']) {
    engine.createRun({ title: status, status });
  }
  backlog.add({ title: 'a', input: {} });
  assert.deepEqual(scheduler.status(), {
    running: false, withinWindow: true, nextWindowStart: null, windowEndsAt: null, activeRuns: 2, queuedRuns: 3,
    waitingHuman: 1, waitingQuota: 2, pendingBacklog: 1, lastTickAt: null,
  });
  settings.set('production', NINE_TO_THREE);
  const tomorrow = new Date(2027, 0, 14, 9).getTime();
  let status = scheduler.status();
  assert.deepEqual([status.withinWindow, status.nextWindowStart, status.windowEndsAt], [true, tomorrow, at(15)]);
  clock.set(at(7));
  status = scheduler.status();
  assert.deepEqual([status.withinWindow, status.nextWindowStart, status.windowEndsAt], [false, at(9), null]);
});

test('getConcurrency is a whole number of at least one, whatever is stored', (t) => {
  const { settings } = stubbed(t);
  assert.equal(getConcurrency(settings), 1);
  for (const [stored, expected] of [[3, 3], [2.9, 2], [0, 1], [-4, 1], ['5', 1], [null, 1], [{}, 1]]) {
    settings.set('production', { concurrency: stored });
    assert.equal(getConcurrency(settings), expected, JSON.stringify(stored));
  }
  settings.set('production', 'nonsense');
  assert.equal(getConcurrency(settings), 1);
});

test('integration: the real engine, windows, ignoreWindow, recovery and the backlog', async (t) => {
  const { clock, db, settings, backlog, logger, errors } = base(t);
  const engine = createEngine({
    db, clock, logger, bus: createEventBus(), getServices: () => /** @type {any} */ ({}),
    getConcurrency: () => getConcurrency(settings),
  });
  const scheduler = createScheduler({ engine, triggers: { tick: () => [] }, backlog, settings, clock, logger });
  t.after(async () => {
    await scheduler.stop();
    await engine.shutdown();
    db.close();
  });
  /** @type {string[]} */
  const executed = [];
  engine.registerKind('build', async (ctx, input) => {
    executed.push(input.name);
    if (input.ask) await ctx.human('ok', { kind: 'approval', title: 'ok?' });
    if (input.fail) throw new ForgeError('it broke');
    return 'ok';
  });
  const tick = async () => {
    await scheduler.tickOnce();
    await engine.idle();
  };

  settings.set('production', NINE_TO_THREE);
  clock.set(at(8));
  const orphan = engine.createRun({ kind: 'build', title: 'orphan', input: { name: 'orphan' } });
  db.run("UPDATE runs SET status = 'running', heartbeat_at = ? WHERE id = ?", [clock.now(), orphan.id]);
  const urgent = engine.createRun({ kind: 'build', title: 'urgent', input: { name: 'urgent' }, ignoreWindow: true });
  const a = backlog.add({ title: 'a', input: { name: 'a', ask: true } });
  const b = backlog.add({ title: 'b', input: { name: 'b', fail: true } });
  await tick();
  assert.deepEqual(executed, ['urgent'], 'only the run that ignores windows');
  assert.equal(engine.getRun(urgent.id).status, 'succeeded');
  assert.equal(engine.getRun(orphan.id).status, 'queued', 'recovered despite its fresh heartbeat');

  clock.set(at(9));
  for (let i = 0; i < 5; i++) await tick();
  assert.deepEqual(executed, ['urgent', 'orphan', 'a', 'b'], 'b does not wait for the person who has to answer a');
  assert.equal(scheduler.status().waitingHuman, 1);
  assert.equal(engine.getRun(backlog.get(a.id)?.runId ?? '').trigger, 'backlog');

  engine.answerHumanTask(engine.listHumanTasks({ status: 'pending' })[0].id, { approved: true }, 'test');
  for (let i = 0; i < 5; i++) await tick();
  assert.deepEqual(executed, ['urgent', 'orphan', 'a', 'b', 'a']);
  assert.equal(backlog.get(a.id)?.status, 'done');
  assert.deepEqual([backlog.get(b.id)?.status, backlog.get(b.id)?.note], ['failed', 'The run failed: it broke']);
  assert.deepEqual(errors(), []);
});

test('a run that is still going when the window closes sleeps until the next one', async (t) => {
  const { clock, db, settings, backlog, logger } = base(t);
  const engine = createEngine({
    db, clock, logger, bus: createEventBus(), getServices: () => /** @type {any} */ ({}), getConcurrency: () => 2,
  });
  const scheduler = createScheduler({ engine, triggers: { tick: () => [] }, backlog, settings, clock, logger });
  t.after(async () => {
    await scheduler.stop();
    await engine.shutdown();
    db.close();
  });
  /** @type {string[]} */
  const steps = [];
  engine.registerKind('long', async (ctx, name) => {
    for (let i = 1; i <= 3; i++) {
      await ctx.step(`s${i}`, () => {
        steps.push(`${name}${i}`);
        if (name === 'normal') clock.advance(40 * 60_000);
      });
    }
    return 'done';
  });
  const tick = async () => {
    await scheduler.tickOnce();
    await engine.idle();
  };
  settings.set('production', NINE_TO_THREE);
  clock.set(at(14, 30));
  const run = engine.createRun({ kind: 'long', title: 'normal', input: 'normal' });
  await tick();
  assert.deepEqual(steps, ['normal1'], 'no step is started after 15:00');
  const asleep = engine.getRun(run.id);
  const nextStart = new Date(2027, 0, 14, 9).getTime();
  assert.deepEqual([asleep.status, asleep.wakeAt], ['sleeping', nextStart]);
  assert.match(asleep.waitReason ?? '', /production hours/);

  const urgent = engine.createRun({ kind: 'long', title: 'urgent', input: 'urgent', ignoreWindow: true });
  await tick();
  assert.equal(engine.getRun(urgent.id).status, 'succeeded', 'a run that ignores the window goes on');
  assert.equal(engine.getRun(run.id).status, 'sleeping');

  clock.set(nextStart);
  await tick();
  assert.equal(engine.getRun(run.id).status, 'succeeded', 'it continues by itself');
  assert.deepEqual(steps, ['normal1', 'urgent1', 'urgent2', 'urgent3', 'normal2', 'normal3']);

  // Changed hours count at once: the run does not sleep on until a time that no longer means anything.
  clock.set(new Date(2027, 0, 14, 14, 30).getTime());
  const second = engine.createRun({ kind: 'long', title: 'normal', input: 'normal' });
  await tick();
  assert.equal(engine.getRun(second.id).status, 'sleeping');
  settings.set('production', { ...NINE_TO_THREE, enabled: false });
  await tick();
  assert.equal(engine.getRun(second.id).status, 'succeeded');
});

test('the real interval does not keep the process alive', async (t) => {
  const deps = { setIntervalFn: undefined, clearIntervalFn: undefined, intervalMs: 5 };
  const { scheduler, calls } = stubbed(t, { deps });
  const activeTimers = () => process.getActiveResourcesInfo().filter((r) => r === 'Timeout').length;
  const before = activeTimers();
  scheduler.start();
  assert.equal(activeTimers(), before, 'the interval is unref-ed');
  const deadline = Date.now() + 5000;
  while (calls.filter(([name]) => name === 'tick').length < 3 && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 5));
  }
  await scheduler.stop();
  const count = calls.length;
  await new Promise((r) => setTimeout(r, 30));
  assert.ok(count >= 9);
  assert.equal(calls.length, count, 'no ticks after stop()');
});
