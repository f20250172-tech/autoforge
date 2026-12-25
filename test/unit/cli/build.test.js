// @ts-check
/** forge build with a scripted model and a tiny blueprint: inline, with gates, interrupted, and next to a daemon. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { createApp } from '../../../src/app.js';
import { LlmUnavailableError } from '../../../src/core/errors.js';
import { acquireDaemonLock } from '../../../src/scheduler/lock.js';
import { useCli, writeFile } from './helpers.js';

const REQUEST = 'A website for my bakery called Rosa Bakery.';
const BUILD = ['build', REQUEST, '--blueprint', 'mini-site'];
const TIMEOUT = { timeout: 60_000 };

/** @param {ReturnType<typeof useCli>} cli */
function answerConfig(cli) {
  cli.llm.on(
    { purpose: 'build.blueprint-config' },
    () => JSON.stringify({ business: { name: 'Rosa Bakery', phone: '+1 555 010 9999' } }),
  );
}

test('a build runs right here when no daemon is running', TIMEOUT, async (t) => {
  const cli = useCli(t);
  answerConfig(cli);
  const { code, out, err } = await cli.forge([...BUILD, '--name', 'Rosa']);
  assert.equal(code, 0, out + err);
  assert.match(out, /\[ 55%\] verify: running the blueprint checks/);
  assert.match(out, /Status: {3}verified - every check ran and passed, 1 tests passed/);
  assert.match(out, /run-project rosa/);
  assert.match(out, /FORGE_REPORT\.md/);
  assert.match(out, /business\.phone/, 'what is left to do is listed');
  assert.equal(out.split('mode: blueprint').length, 2, 'every event is printed once');

  const listed = await cli.forgeJson(['projects']);
  assert.equal(listed.json.projects[0].slug, 'rosa');
  const [run] = (await cli.forgeJson(['runs'])).json.runs;
  assert.equal(run.trigger, 'cli');
  assert.equal(run.title, 'Rosa');
});

test('--json prints only JSON, --config is passed on, --quiet only prints the result', TIMEOUT, async (t) => {
  const cli = useCli(t);
  answerConfig(cli);
  writeFile(path.join(cli.cwd, 'my config.json'), '\ufeff{"business":{"phone":"12345"}}');
  const { code, json } = await cli.forgeJson([
    ...BUILD,
    '--config',
    'my config.json',
    '--research',
    'off',
    '--priority',
    '3',
    '--outside-hours',
  ]);
  assert.equal(code, 0);
  assert.equal(json.run.status, 'succeeded');
  assert.deepEqual(json.run.input, {
    request: REQUEST,
    mode: 'blueprint',
    blueprint: 'mini-site',
    research: 'off',
    config: { business: { phone: '12345' } },
  });
  assert.equal(json.run.priority, 3);
  assert.equal(json.run.ignoreWindow, true);
  assert.equal(json.project.status, 'verified');
  const quiet = await cli.forge([...BUILD, '--quiet']);
  assert.match(quiet.out, /^Rosa Bakery\n {2}Status/);
});

test('a decision is asked for in the terminal and the build goes on', TIMEOUT, async (t) => {
  const cli = useCli(t);
  answerConfig(cli);
  const { code, out, err, unused } = await cli.forge([...BUILD, '--gate', 'release'], {
    tty: true,
    script: [
      [/Approve\? \(y\/n\): .*$/, 'perhaps'],
      [/type y or n[\s\S]*: .*$/, 'n'],
      [/What should change.*: .*$/, 'Use a warmer tone'],
    ],
  });
  assert.equal(unused, 0, out);
  assert.equal(code, 0, err);
  assert.match(out, /Your decision is needed: Release/);
  assert.match(out, /NOT verified/);
  const { json } = await cli.forgeJson(['runs', '--limit', '1']);
  await cli.withApp(({ services }) => {
    assert.deepEqual(
      services.engine.listHumanTasks({ runId: json.runs[0].id })[0].answer,
      { approved: false, comment: 'Use a warmer tone' },
    );
  });
});

test('without a terminal the open decision is explained; approve --wait finishes the build', TIMEOUT, async (t) => {
  const cli = useCli(t);
  answerConfig(cli);
  const first = await cli.forge([...BUILD, '--gate', 'release']);
  assert.equal(first.code, 1);
  const [, taskId] = /forge approve (task_\w+)/.exec(first.out) ?? [];
  assert.ok(taskId, first.out);
  const inbox = await cli.forge(['inbox']);
  assert.match(inbox.out, new RegExp(`Release[\\s\\S]*approve ${taskId} --reject`));
  const wrong = await cli.forge(['answer', taskId, '--choice', 'yes']);
  assert.equal(wrong.code, 2);
  const done = await cli.forge(['approve', taskId, '--comment', 'fine', '--wait']);
  assert.equal(done.code, 0, done.out + done.err);
  assert.match(done.out, /verified - every check/);
  assert.match((await cli.forge(['approve', taskId])).err, /already answered/);
});

test('waiting for model quota is explained and the build continues by itself', TIMEOUT, async (t) => {
  const cli = useCli(t);
  answerConfig(cli);
  cli.llm.fail(
    { purpose: 'build.blueprint-config' },
    new LlmUnavailableError('all models are resting', { retryAt: Date.now() + 1_500 }),
    1,
  );
  const { code, out } = await cli.forge(BUILD);
  assert.equal(code, 0, out);
  assert.equal(out.match(/No free model capacity right now \(all models are resting\)\. Continuing at/g)?.length, 1);
});

test('Ctrl+C leaves the build queued, whether it waits or works', TIMEOUT, async (t) => {
  const cli = useCli(t);
  const signals = new EventEmitter();
  cli.llm.fail(
    { purpose: 'build.blueprint-config' },
    new LlmUnavailableError('resting', { retryAt: Date.now() + 3_600_000 }),
    1,
  );
  const waiting = await cli.forge(
    BUILD,
    { signals, script: [[/No free model capacity/, () => signals.emit('SIGINT')]] },
  );
  assert.equal(waiting.code, 130);
  assert.match(waiting.err, /nothing is lost.*forge start/);
  assert.equal(waiting.listeners, 0);

  // A model call that only ends when it is aborted.
  cli.llm.reset();
  cli.llm.on({ purpose: 'build.blueprint-config' }, (request) => new Promise((_, reject) => {
    request.signal?.addEventListener(
      'abort',
      () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })),
    );
    setImmediate(() => signals.emit('SIGINT'));
  }));
  const working = await cli.forge(BUILD, { signals });
  assert.equal(working.code, 130, working.out + working.err);
  assert.equal(cli.llm.calls.length, 1, 'the run is not started a second time');
  const { json } = await cli.forgeJson(['runs']);
  assert.deepEqual(
    json.runs.map((/** @type {any} */ r) => [r.status, r.pauseRequested]),
    [['queued', false], ['waiting_quota', false]],
  );

  cli.llm.reset();
  answerConfig(cli);
  const resumed = await cli.forge(['resume', json.runs[0].id, '--wait']);
  assert.equal(resumed.code, 0, resumed.out + resumed.err);
});

test('a failed build exits with 1 and can be retried', TIMEOUT, async (t) => {
  const cli = useCli(t);
  const { code, out } = await cli.forge(BUILD); // the scripted model has no answer
  assert.equal(code, 1);
  assert.match(out, /It did not work: MockLlm/);
  const [, id] = /forge retry (run_\w+) --wait/.exec(out) ?? [];
  answerConfig(cli);
  assert.equal((await cli.forge(['retry', id, '--wait'])).code, 0);
});

test('next to a daemon the build is queued there and followed through the database', TIMEOUT, async (t) => {
  const cli = useCli(t);
  answerConfig(cli);
  await cli.withApp(() => {}); // creates the database
  // The daemon is played by a second app in this process; the lock makes the command leave the work to it.
  const lock = acquireDaemonLock(path.join(cli.home, 'forge.lock'));
  const daemon = await createApp({
    root: cli.root,
    home: cli.home,
    env: cli.env,
    llm: cli.llm,
    loadCapabilities: false,
    logToConsole: false,
  });
  try {
    const queued = await cli.forge([...BUILD, '--no-wait']);
    assert.equal(queued.code, 0);
    assert.match(queued.out, /AutoForge is running and will work on it/);
    const followed = cli.forge([...BUILD, '--name', 'Second']);
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal(cli.llm.calls.length, 0, 'the command itself does not work on the run');
    for (;;) {
      daemon.services.engine.tick();
      await daemon.services.engine.idle();
      if (daemon.services.engine.listRuns({ status: ['queued'] }).length === 0) break;
    }
    const { code, out } = await followed;
    assert.equal(code, 0, out);
    assert.match(out, /AutoForge is already running/);
    assert.match(out, /mode: blueprint/);
    assert.match(out, /verified - every check/);
  } finally {
    await daemon.close();
    lock.release();
  }
});

test('outside the production hours the command says what it waits for', TIMEOUT, async (t) => {
  const cli = useCli(t);
  const day = (new Date().getDay() + 3) % 7;
  await cli.withApp(({ services }) => services.settings.set(
    'production',
    { enabled: true, windows: [{ days: [day], start: '09:00', end: '10:00' }], concurrency: 1 },
  ));
  const lock = acquireDaemonLock(path.join(cli.home, 'forge.lock'));
  const signals = new EventEmitter();
  try {
    const { code, err } = await cli.forge(
      BUILD,
      { signals, script: [[/Waiting for the production hours\. They begin at/, () => signals.emit('SIGTERM')]] },
    );
    assert.equal(code, 130);
    assert.match(err, /Stopped watching/);
  } finally {
    lock.release();
  }
});

test('demo explains itself and uses the support-site blueprint', TIMEOUT, async (t) => {
  const cli = useCli(t);
  const missing = await cli.forge(['demo']);
  assert.equal(missing.code, 1);
  assert.match(missing.out, /imaginary candle studio/);
  assert.match(missing.err, /no blueprint "support-site".*Installed: mini-site/);
  fs.cpSync(
    path.join(cli.root, 'blueprints', 'mini-site'),
    path.join(cli.root, 'blueprints', 'support-site'),
    { recursive: true },
  );
  const file = path.join(cli.root, 'blueprints', 'support-site', 'blueprint.json');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('"mini-site"', '"support-site"'));
  const { json } = await cli.forgeJson(['demo', '--no-wait']);
  assert.equal(json.run.input.blueprint, 'support-site');
  assert.match(
    json.run.input.request,
    /customer-support chat[\s\S]*WhatsApp[\s\S]*progress of their order[\s\S]*database/,
  );
});

test('bad build requests are refused before anything is queued', async (t) => {
  const cli = useCli(t);
  /** @type {Array<[string[], number, RegExp]>} */
  const cases = [
    [['build'], 2, /Missing <request>/],
    [['build', 'x'], 2, /too short/],
    [['build', 'y'.repeat(20_001)], 2, /too long/],
    [['build', REQUEST, '--blueprint', 'mini-sit'], 1, /Did you mean "mini-site"/],
    [['build', REQUEST, '--blueprint', 'mini-site', '--mode', 'scratch'], 2, /contradict/],
    [['build', REQUEST, '--blueprint', 'mini-site', '--kind', 'workflow'], 2, /always builds an app/],
    [['build', REQUEST, '--config', 'missing.json'], 1, /does not exist/],
    [['build', REQUEST, '--gate', 'deploy'], 2, /spec, plan, release/],
  ];
  for (const [argv, expected, message] of cases) {
    const { code, err } = await cli.forge(argv);
    assert.equal(code, expected, err);
    assert.match(err, message);
  }
  writeFile(path.join(cli.cwd, 'list.json'), '[1]');
  assert.match((await cli.forge(['build', REQUEST, '--config', 'list.json'])).err, /must be a JSON object/);
  assert.deepEqual((await cli.forgeJson(['runs'])).json.runs, []);
});
