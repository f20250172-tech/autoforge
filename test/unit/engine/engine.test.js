// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { hostname } from 'node:os';
import { createEngine } from '../../../src/engine/engine.js';
import { createEventBus } from '../../../src/core/events.js';
import { createFakeClock } from '../../../src/core/clock.js';
import { createLogger } from '../../../src/core/log.js';
import { ConflictError, ForgeError, LlmUnavailableError, ValidationError } from '../../../src/core/errors.js';
import { createTestDb } from '../../helpers/db.js';

/** @param {import('node:test').TestContext} t @param {{ concurrency?: number }} [options] */
function setup(t, options = {}) {
  const clock = createFakeClock(1_800_000_000_000);
  const db = createTestDb(clock);
  const bus = createEventBus();
  /** @type {any} */
  const services = { marker: 'services' };
  const engine = createEngine({
    db,
    bus,
    clock,
    logger: createLogger({ scope: 'test', level: 'error' }),
    getServices: () => services,
    getConcurrency: () => options.concurrency ?? 1,
    sleepFn: async (ms) => {
      clock.advance(ms);
    },
  });
  t.after(async () => {
    await engine.shutdown();
    db.close();
  });
  return { engine, clock, db, bus };
}

test('steps are memoised: a re-entered handler does not repeat completed work', async (t) => {
  const { engine } = setup(t);
  let sideEffects = 0;
  let entries = 0;
  engine.registerKind('demo', async (ctx, input) => {
    entries++;
    const a = await ctx.step('a', () => {
      sideEffects++;
      return { n: input.n + 1, when: undefined };
    });
    const answer = await ctx.human('ok?', { kind: 'approval', title: 'Proceed?' });
    const b = await ctx.step('b', async () => a.n * 2);
    return { a, b, approved: answer.approved, services: ctx.services.marker };
  });
  const run = engine.createRun({ kind: 'demo', title: 'Demo', input: { n: 1 } });
  const paused = await engine.runToCompletion(run.id);
  assert.equal(paused.status, 'waiting_human');
  const [task] = engine.listHumanTasks({ status: 'pending' });
  assert.equal(task.title, 'Proceed?');
  assert.throws(() => engine.answerHumanTask(task.id, { yes: true }, 'test'), ValidationError);
  engine.answerHumanTask(task.id, { approved: true, comment: 'go' }, 'test');
  assert.throws(() => engine.answerHumanTask(task.id, { approved: true }, 'test'), ConflictError);
  const done = await engine.runToCompletion(run.id);
  assert.equal(done.status, 'succeeded');
  assert.deepEqual(done.output, { a: { n: 2 }, b: 4, approved: true, services: 'services' });
  assert.equal(sideEffects, 1);
  assert.equal(entries, 2);
  assert.equal(done.attempt, 2);
  const steps = engine.listSteps(run.id);
  assert.deepEqual(steps.map((s) => [s.key, s.status]), [['a', 'done'], ['b', 'done']]);
  assert.ok(engine.listEvents(run.id).some((e) => e.type === 'human'));
});

test('an exhausted LLM quota suspends the run and it resumes after the retry time', async (t) => {
  const { engine, clock } = setup(t);
  let calls = 0;
  engine.registerKind('quota', async (ctx) =>
    ctx.step('llm', () => {
      calls++;
      if (calls === 1) throw new LlmUnavailableError('no model', { retryAt: clock.now() + 60_000 });
      return 'answer';
    }),
  );
  const run = engine.createRun({ kind: 'quota', title: 'Quota' });
  const waiting = await engine.runToCompletion(run.id, { waitForTimers: false });
  assert.equal(waiting.status, 'waiting_quota');
  assert.equal(waiting.wakeAt, clock.now() + 60_000);
  assert.equal(engine.tick(), 0, 'not due yet');
  const done = await engine.runToCompletion(run.id);
  assert.equal(done.status, 'succeeded');
  assert.equal(done.output, 'answer');
  assert.equal(calls, 2);
});

test('a run that waits for model capacity can be asked again now; one that waits for a timer cannot be hurried', async (t) => {
  // From a real build: every free model had used up its day, the person added models that still answered, and the
  // run went on waiting until the next morning.
  const { engine, clock } = setup(t);
  let calls = 0;
  engine.registerKind('quota', async (ctx) => {
    await ctx.step('llm', () => {
      calls++;
      if (calls === 1) throw new LlmUnavailableError('no model', { retryAt: clock.now() + 3_600_000 });
      return 'answer';
    });
    await ctx.sleep('nap', 5000);
    return 'done';
  });
  const run = engine.createRun({ kind: 'quota', title: 'Quota' });
  assert.equal((await engine.runToCompletion(run.id, { waitForTimers: false })).status, 'waiting_quota');
  // Without "now" nothing changes: resume is for paused runs.
  assert.equal(engine.resumeRun(run.id).wakeAt, clock.now() + 3_600_000);
  assert.equal(engine.tick(), 0, 'not due yet');
  assert.equal(engine.resumeRun(run.id, { now: true }).wakeAt, clock.now());
  const napping = await engine.runToCompletion(run.id, { waitForTimers: false });
  assert.deepEqual([napping.status, calls], ['sleeping', 2], 'the model was asked again at once');
  // The other side: a timer is not model capacity.
  assert.equal(engine.resumeRun(run.id, { now: true }).wakeAt, napping.wakeAt);
  assert.equal((await engine.runToCompletion(run.id)).output, 'done');
});

test('durable timers keep their deadline across re-entries', async (t) => {
  const { engine, clock } = setup(t);
  const start = clock.now();
  engine.registerKind('timer', async (ctx) => {
    await ctx.sleep('nap', 5000);
    return clock.now() - start;
  });
  const run = engine.createRun({ kind: 'timer', title: 'Timer' });
  const sleeping = await engine.runToCompletion(run.id, { waitForTimers: false });
  assert.equal(sleeping.status, 'sleeping');
  assert.equal(sleeping.wakeAt, start + 5000);
  clock.advance(2000);
  await engine.runToCompletion(run.id, { waitForTimers: false });
  assert.equal(engine.getRun(run.id).wakeAt, start + 5000, 'deadline did not move');
  const done = await engine.runToCompletion(run.id);
  assert.equal(done.status, 'succeeded');
  assert.ok(/** @type {number} */ (done.output) >= 5000);
});

test('failed runs record the error and retry continues from completed steps', async (t) => {
  const { engine } = setup(t);
  let first = 0;
  let shouldFail = true;
  engine.registerKind('flaky', async (ctx) => {
    await ctx.step('first', () => ++first);
    await ctx.step('second', () => {
      if (shouldFail) throw new ForgeError('boom', { code: 'E_BOOM' });
      return 'ok';
    });
    return 'finished';
  });
  const run = engine.createRun({ kind: 'flaky', title: 'Flaky' });
  const failed = await engine.runToCompletion(run.id);
  assert.equal(failed.status, 'failed');
  assert.equal(failed.error?.code, 'E_BOOM');
  assert.throws(() => engine.retryRun(engine.createRun({ kind: 'flaky', title: 'x' }).id), ConflictError);
  shouldFail = false;
  engine.retryRun(run.id);
  const done = await engine.runToCompletion(run.id);
  assert.equal(done.status, 'succeeded');
  assert.equal(first, 1, 'the completed step was not repeated');
});

test('step retries re-run retryable failures in place', async (t) => {
  const { engine } = setup(t);
  let tries = 0;
  engine.registerKind('retry', async (ctx) =>
    ctx.step(
      'unstable',
      () => {
        tries++;
        if (tries < 3) throw new ForgeError('transient', { retryable: true });
        return tries;
      },
      { retries: 2 },
    ),
  );
  const done = await engine.runToCompletion(engine.createRun({ kind: 'retry', title: 'Retry' }).id);
  assert.equal(done.output, 3);
});

test('child runs: the parent waits for the child output; a failed child fails the parent', async (t) => {
  const { engine } = setup(t);
  engine.registerKind('child', async (_ctx, input) => {
    if (input.fail) throw new ForgeError('child broke');
    return { doubled: input.n * 2 };
  });
  engine.registerKind('parent', async (ctx, input) => {
    const out = await ctx.child('c1', { kind: 'child', title: 'Child', input });
    return out.doubled + 1;
  });
  const okRun = await engine.runToCompletion(engine.createRun({ kind: 'parent', title: 'P', input: { n: 4 } }).id);
  assert.equal(okRun.status, 'succeeded');
  assert.equal(okRun.output, 9);
  assert.equal(engine.listRuns({ parentRunId: okRun.id }).length, 1);
  const bad = await engine.runToCompletion(engine.createRun({ kind: 'parent', title: 'P2', input: { n: 1, fail: true } }).id);
  assert.equal(bad.status, 'failed');
  assert.equal(bad.error?.code, 'E_CHILD_FAILED');
});

test('tick runs by priority within the concurrency limit and wakes a parent when its child finishes', async (t) => {
  const { engine } = setup(t, { concurrency: 1 });
  /** @type {string[]} */
  const order = [];
  engine.registerKind('work', async (_ctx, input) => {
    order.push(input.name);
    return input.name;
  });
  engine.registerKind('parent', async (ctx) => ctx.child('c', { kind: 'work', title: 'child', input: { name: 'child' } }));
  engine.createRun({ kind: 'work', title: 'low', input: { name: 'low' }, priority: 0 });
  engine.createRun({ kind: 'work', title: 'high', input: { name: 'high' }, priority: 5 });
  assert.equal(engine.tick(), 1);
  await engine.idle();
  assert.equal(engine.tick(), 1);
  await engine.idle();
  assert.deepEqual(order, ['high', 'low']);
  assert.equal(engine.tick({ withinWindow: false }), 0);

  const parent = engine.createRun({ kind: 'parent', title: 'parent' });
  for (let i = 0; i < 4; i++) {
    engine.tick();
    await engine.idle();
  }
  assert.equal(engine.getRun(parent.id).status, 'succeeded');
  assert.equal(engine.getRun(parent.id).output, 'child');
});

test('outside the production window only runs flagged ignoreWindow are started', async (t) => {
  const { engine } = setup(t);
  engine.registerKind('work', async () => 'done');
  const normal = engine.createRun({ kind: 'work', title: 'normal' });
  const urgent = engine.createRun({ kind: 'work', title: 'urgent', ignoreWindow: true });
  assert.equal(engine.tick({ withinWindow: false }), 1);
  await engine.idle();
  assert.equal(engine.getRun(urgent.id).status, 'succeeded');
  assert.equal(engine.getRun(normal.id).status, 'queued');
});

test('cancel: queued runs stop at once, active runs abort, pending human tasks are cancelled', async (t) => {
  const { engine } = setup(t);
  /** @type {(value?: unknown) => void} */
  let release = () => {};
  engine.registerKind('long', async (ctx) => {
    await ctx.step('wait', () => new Promise((resolve, reject) => {
      release = resolve;
      ctx.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    }));
    return 'never';
  });
  engine.registerKind('ask', async (ctx) => ctx.human('q', { kind: 'choice', title: 'Pick', options: [{ value: 'a', label: 'A' }] }));

  const queued = engine.createRun({ kind: 'long', title: 'queued' });
  assert.equal(engine.cancelRun(queued.id).status, 'cancelled');

  const activeRun = engine.createRun({ kind: 'long', title: 'active' });
  engine.tick();
  await new Promise((r) => setImmediate(r));
  assert.equal(engine.getRun(activeRun.id).status, 'running');
  engine.cancelRun(activeRun.id);
  await engine.idle();
  assert.equal(engine.getRun(activeRun.id).status, 'cancelled');
  release();

  const asking = engine.createRun({ kind: 'ask', title: 'ask' });
  await engine.runToCompletion(asking.id);
  const [task] = engine.listHumanTasks({ runId: asking.id });
  assert.throws(() => engine.answerHumanTask(task.id, { value: 'zzz' }, 'test'), ValidationError);
  engine.cancelRun(asking.id);
  assert.equal(engine.getHumanTask(task.id).status, 'cancelled');
});

test('pause takes effect at the next step; resume continues; orphans are recovered', async (t) => {
  const { engine, clock, db } = setup(t);
  /** @type {(value?: unknown) => void} */
  let release = () => {};
  engine.registerKind('two', async (ctx) => {
    await ctx.step('one', () => new Promise((resolve) => {
      release = resolve;
    }));
    await ctx.step('two', () => 'second');
    return 'done';
  });
  const run = engine.createRun({ kind: 'two', title: 'two' });
  engine.tick();
  await new Promise((r) => setImmediate(r));
  engine.pauseRun(run.id);
  release('first');
  await engine.idle();
  assert.equal(engine.getRun(run.id).status, 'paused');
  assert.equal(engine.tick(), 0);
  engine.resumeRun(run.id);
  const done = await engine.runToCompletion(run.id);
  assert.equal(done.status, 'succeeded');

  const ghost = engine.createRun({ kind: 'two', title: 'ghost' });
  db.run("UPDATE runs SET status = 'running', locked_by = 'dead:1:x', heartbeat_at = ? WHERE id = ?", [clock.now(), ghost.id]);
  assert.equal(engine.recoverOrphans(), 0, 'fresh heartbeat: left alone');
  clock.advance(61_000);
  assert.equal(engine.recoverOrphans(), 1);
  assert.equal(engine.getRun(ghost.id).status, 'queued');
});

test('a run whose process was killed is recovered at once, one of a process that lives is not', async (t) => {
  const { engine, db, clock } = setup(t);
  engine.registerKind('two', async () => 'ok');
  const gone = spawnSync(process.execPath, ['-e', '0']).pid;
  const ids = [[hostname(), gone], [hostname(), process.ppid], ['other-computer', gone]].map(([host, pid]) => {
    const { id } = engine.createRun({ kind: 'two', title: 'x' });
    db.run("UPDATE runs SET status = 'running', locked_by = ?, heartbeat_at = ? WHERE id = ?",
      [`${host}:${pid}:ab12`, clock.now(), id]);
    return id;
  });
  assert.deepEqual(engine.listInterrupted(), [ids[0]]);
  assert.equal(engine.recoverOrphans(), 1);
  assert.deepEqual(ids.map((id) => engine.getRun(id).status), ['queued', 'running', 'running']);
  assert.deepEqual(engine.listInterrupted(), []);
});

test('unknown kinds fail clearly and invalid runs are rejected', async (t) => {
  const { engine } = setup(t);
  const run = await engine.runToCompletion(engine.createRun({ kind: 'nope', title: 'Nope' }).id);
  assert.equal(run.status, 'failed');
  assert.match(String(run.error?.message), /No handler/);
  assert.throws(() => engine.createRun({ kind: '', title: '' }), ValidationError);
});

test('retrying a run also retries the child it failed on, but not one that succeeded', async (t) => {
  const { engine } = setup(t);
  /** @type {string[]} */
  const executed = [];
  let failures = 2;
  engine.registerKind('child', async (ctx, name) => {
    await ctx.step('work', () => executed.push(`${name} work`));
    executed.push(name);
    if (name === 'second' && failures-- > 0) throw new ForgeError('no luck');
    return name;
  });
  engine.registerKind('parent', async (ctx) => [
    await ctx.child('one', { kind: 'child', title: 'one', input: 'first' }),
    await ctx.child('two', { kind: 'child', title: 'two', input: 'second' }),
  ]);
  const run = engine.createRun({ kind: 'parent', title: 'P' });
  assert.equal((await engine.runToCompletion(run.id)).status, 'failed');
  assert.equal(engine.retryRun(run.id).progress.retries, 1);
  assert.equal((await engine.runToCompletion(run.id)).status, 'failed', 'a second failure is reported, not retried without end');
  assert.equal(engine.retryRun(run.id).progress.retries, 2);
  const done = await engine.runToCompletion(run.id);
  assert.equal(done.status, 'succeeded');
  assert.deepEqual(done.output, ['first', 'second']);
  assert.deepEqual(executed, ['first work', 'first', 'second work', 'second', 'second', 'second']);

  // The same for a child that was cancelled together with its parent.
  engine.registerKind('stuck', async (ctx) => ctx.human('q', { kind: 'approval', title: 'ok?' }));
  engine.registerKind('waiting', async (ctx) => ctx.child('c', { kind: 'stuck', title: 'c' }));
  const waiting = engine.createRun({ kind: 'waiting', title: 'W' });
  await engine.runToCompletion(waiting.id);
  engine.cancelRun(waiting.id);
  engine.retryRun(waiting.id);
  await engine.runToCompletion(waiting.id);
  assert.deepEqual(engine.listRuns({ parentRunId: waiting.id }).map((r) => r.status), ['waiting_human']);
});

test('a run is not retried while another one works on its project; its own child runs and other projects are not in the way', async (t) => {
  const { engine } = setup(t);
  engine.registerKind('ask', async (ctx) => ctx.human('q', { kind: 'approval', title: 'ok?' }));
  engine.registerKind('parent', async (ctx) => ctx.child('c', { kind: 'ask', title: 'c' }));
  const start = async (/** @type {string} */ kind, /** @type {string | undefined} */ projectId) => {
    const { id } = engine.createRun({ kind, title: kind, projectId });
    await engine.runToCompletion(id);
    return id;
  };
  const old = await start('ask', 'prj_a');
  engine.cancelRun(old);
  const live = await start('ask', 'prj_a');
  assert.throws(() => engine.retryRun(old), (/** @type {any} */ err) => err instanceof ConflictError && err.details.runId === live);
  assert.equal(engine.getRun(old).status, 'cancelled', 'nothing was changed');
  engine.cancelRun(live);
  assert.equal(engine.retryRun(old).status, 'queued');

  // The honest side: a parent and its child are one piece of work, on the same project.
  const parent = await start('parent', 'prj_b');
  const [child] = engine.listRuns({ parentRunId: parent });
  assert.equal(child.projectId, 'prj_b');
  engine.cancelRun(parent);
  assert.equal(engine.retryRun(parent).status, 'queued');
  await engine.runToCompletion(parent);
  assert.equal(engine.getRun(child.id).status, 'waiting_human', 'the child was retried although its parent is live');
  // Runs without a project never stand in each other's way.
  const [one] = [await start('ask', undefined), await start('ask', undefined)];
  engine.cancelRun(one);
  assert.equal(engine.retryRun(one).status, 'queued');
});

test('a run started by a person, not by the scheduler, is not suspended by a closed window', async (t) => {
  const { engine } = setup(t);
  engine.registerKind('work', async (ctx) => ctx.step('a', () => 'done'));
  const closedUntil = () => ({ at: null });
  const byPerson = engine.createRun({ kind: 'work', title: 'x' });
  assert.equal((await engine.runToCompletion(byPerson.id)).status, 'succeeded');
  const scheduled = engine.createRun({ kind: 'work', title: 'y' });
  engine.tick({ closedUntil });
  await engine.idle();
  assert.equal(engine.getRun(scheduled.id).status, 'sleeping');
  assert.equal(engine.tick({ withinWindow: false, closedUntil }), 0);
  engine.tick();
  await engine.idle();
  assert.equal(engine.getRun(scheduled.id).status, 'succeeded');
});

test('a step may contain steps: a suspended run goes on in the inner step where it stopped', async (t) => {
  const { engine, clock } = setup(t);
  /** @type {string[]} */
  const ran = [];
  engine.registerKind('nested', (ctx) => ctx.step('outer', async () => {
    ran.push('outer');
    const first = await ctx.step('outer:first', () => { ran.push('first'); return 1; });
    const second = await ctx.step('outer:second', () => {
      ran.push('second');
      if (ran.filter((name) => name === 'second').length === 1) throw new LlmUnavailableError('no model', { retryAt: clock.now() + 60_000 });
      return 2;
    });
    if (!ran.includes('paused')) {
      ran.push('paused');
      engine.pauseRun(ctx.runId);
    }
    const third = await ctx.step('outer:third', () => { ran.push('third'); return 3; });
    return { first, second, third };
  }));
  const run = engine.createRun({ kind: 'nested', title: 'Nested' });
  const states = () => Object.fromEntries(engine.listSteps(run.id).map((s) => [s.key, s.status]));

  const waiting = await engine.runToCompletion(run.id, { waitForTimers: false });
  assert.equal(waiting.status, 'waiting_quota');
  assert.deepEqual(states(), { outer: 'running', 'outer:first': 'done', 'outer:second': 'running' }, 'waiting is no failure of either');

  const paused = await engine.runToCompletion(run.id);
  assert.equal(paused.status, 'paused');
  assert.deepEqual(states(), { outer: 'running', 'outer:first': 'done', 'outer:second': 'done' });

  engine.resumeRun(run.id);
  const done = await engine.runToCompletion(run.id);
  assert.equal(done.status, 'succeeded', JSON.stringify(done.error));
  assert.deepEqual(done.output, { first: 1, second: 2, third: 3 });
  assert.deepEqual(ran, ['outer', 'first', 'second', 'outer', 'second', 'paused', 'outer', 'third']);
  assert.deepEqual(engine.listSteps(run.id).find((s) => s.key === 'outer')?.result, { first: 1, second: 2, third: 3 });
});

test('an error in an inner step fails both steps, and a retry repeats only what has failed', async (t) => {
  const { engine } = setup(t);
  /** @type {string[]} */
  const ran = [];
  let isBroken = true;
  engine.registerKind('nested', (ctx) => ctx.step('outer', async () => {
    await ctx.step('outer:first', () => void ran.push('first'));
    return ctx.step('outer:second', () => {
      ran.push('second');
      if (isBroken) throw new ForgeError('boom', { code: 'E_BOOM' });
      return 'whole';
    });
  }));
  const run = engine.createRun({ kind: 'nested', title: 'Nested' });
  const failed = await engine.runToCompletion(run.id);
  assert.deepEqual([failed.status, failed.error?.code], ['failed', 'E_BOOM']);
  assert.deepEqual(Object.fromEntries(engine.listSteps(run.id).map((s) => [s.key, s.status])),
    { outer: 'failed', 'outer:first': 'done', 'outer:second': 'failed' });
  isBroken = false;
  engine.retryRun(run.id);
  const done = await engine.runToCompletion(run.id);
  assert.deepEqual([done.status, done.output], ['succeeded', 'whole']);
  assert.deepEqual(ran, ['first', 'second', 'second']);
});
