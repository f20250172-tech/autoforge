// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openerFor } from '../../../src/cli/commands-start.js';
import { ConflictError } from '../../../src/core/errors.js';
import { acquireDaemonLock, readDaemonLock } from '../../../src/scheduler/lock.js';
import { useCli } from './helpers.js';

const LINK = 'http://127.0.0.1:4321/?token=abc_DEF-1';
const TIMEOUT = { timeout: 30_000 };

/** @param {{ start?: () => Promise<any>, stop?: () => Promise<void> }} [behaviour] */
function fakeServer(behaviour = {}) {
  /** @type {Array<any>} */
  const calls = [];
  /** @type {import('../../../src/cli/context.js').CliDeps['createServer']} */
  const createServer = (_app, options) => {
    calls.push(['create', options]);
    return {
      async start() {
        calls.push(['start']);
        return (await behaviour.start?.()) ?? { url: 'http://127.0.0.1:4321', port: 4321, token: 'abc', link: LINK };
      },
      async stop() {
        calls.push(['stop']);
        await behaviour.stop?.();
      },
    };
  };
  return { calls, createServer };
}

test('starts, prints the link, opens the browser, works on runs, and stops on a signal', TIMEOUT, async (t) => {
  const cli = useCli(t);
  const { calls, createServer } = fakeServer();
  const signals = new EventEmitter();
  /** @type {string[]} */
  const opened = [];
  const id = await cli.withApp(({ services }) => services.engine.createRun({ kind: 'unknown-kind', title: 'x' }).id);
  const lockFile = path.join(cli.home, 'forge.lock');
  const { code, out, err, listeners } = await cli.forge(['start', '--port', '4321'], {
    signals,
    deps: { createServer, openLink: async (link) => opened.push(link) > 0 },
    script: [[/Press Ctrl\+C/, () => {
      assert.equal(readDaemonLock(lockFile)?.alive, true);
      setTimeout(() => signals.emit('SIGTERM'), 200);
    }]],
  });
  assert.equal(code, 0, err);
  assert.ok(out.includes(LINK));
  assert.deepEqual(opened, [LINK]);
  assert.deepEqual(calls, [['create', { port: 4321 }], ['start'], ['stop']]);
  assert.equal(fs.existsSync(lockFile), false);
  assert.equal(listeners, 0);
  await cli.withApp(({ services }) => assert.equal(
    services.engine.getRun(id).status,
    'failed',
    'the scheduler was running',
  ));
});

test('--no-open, --json, and event triggers are connected', TIMEOUT, async (t) => {
  const cli = useCli(t);
  await cli.withApp(({ services }) => {
    services.workflows.save({
      id: 'on-failure', name: 'x', steps: [{ id: 'a', type: 'set', values: {} }],
      triggers: [{ type: 'event', event: 'run.status', where: { eq: ['{{ payload.status }}', 'failed'] } }],
    }, { enabled: true });
    services.engine.createRun({ kind: 'unknown-kind', title: 'x' });
  });
  const { createServer } = fakeServer();
  const signals = new EventEmitter();
  const { json, code } = await cli.forgeJson(['start', '--no-open'], {
    signals,
    deps: { createServer, openLink: async () => assert.fail('must not open') },
    script: [[/\}/, () => setTimeout(() => signals.emit('SIGINT'), 300)]],
  });
  assert.equal(code, 0);
  assert.equal(json.link, LINK);
  const runs = await cli.forgeJson(['runs']);
  assert.ok(runs.json.runs.some((/** @type {any} */ r) => r.workflowId === 'on-failure'));
});

test('a second daemon is refused with the process id of the first', async (t) => {
  const cli = useCli(t);
  const lock = acquireDaemonLock(path.join(cli.home, 'forge.lock'));
  try {
    const { calls, createServer } = fakeServer();
    const { code, err } = await cli.forge(['start'], { deps: { createServer } });
    assert.equal(code, 1);
    assert.match(err, new RegExp(`already running.*process ${process.pid} `));
    assert.deepEqual(calls, []);
  } finally {
    lock.release();
  }
});

test('when the port is taken, nothing is started and the lock is free again', async (t) => {
  const cli = useCli(t);
  const id = await cli.withApp(({ services }) => services.engine.createRun({ kind: 'unknown-kind', title: 'x' }).id);
  const { createServer } = fakeServer({
    start: async () => { throw new ConflictError('Port 4317 is already in use.'); },
  });
  const { code, err } = await cli.forge(['start'], { deps: { createServer } });
  assert.equal(code, 1);
  assert.match(err, /Port 4317 is already in use/);
  assert.equal(fs.existsSync(path.join(cli.home, 'forge.lock')), false);
  await cli.withApp(({ services }) => assert.equal(services.engine.getRun(id).status, 'queued'));
});

test('a build that is working in another window is not taken over', async (t) => {
  const cli = useCli(t);
  const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  t.after(() => other.kill('SIGKILL'));
  /** @param {number | undefined} pid */
  const occupy = (pid) => cli.withApp(({ services }) => {
    const { id } = services.engine.createRun({ kind: 'unknown-kind', title: 'Long build' });
    services.db.run(
      "UPDATE runs SET status = 'running', heartbeat_at = ?, locked_by = ? WHERE id = ?",
      [Date.now(), `${os.hostname()}:${pid}:0badcafe`, id],
    );
  });
  await occupy(other.pid);
  const { createServer } = fakeServer();
  const { code, err } = await cli.forge(['start'], { deps: { createServer } });
  assert.equal(code, 1);
  assert.match(err, new RegExp(`"Long build" is being worked on in another window \\(process ${other.pid}\\)`));

  const gone = new Promise((resolve) => other.once('exit', resolve));
  other.kill('SIGKILL');
  await gone;
  const signals = new EventEmitter();
  const restarted = await cli.forge(
    ['start'],
    { signals, deps: { createServer }, script: [[/Press Ctrl/, () => signals.emit('SIGINT')]] },
  );
  assert.equal(restarted.code, 0, 'the leftover of a dead process does not block the start');
});

test('stopping has a time limit; active work returns to the queue; the second signal ends at '
  + 'once', TIMEOUT, async (t) => {
  const cli = useCli(t);
  const id = await cli.withApp(({ services }) => services.engine.createRun({
    kind: 'build', title: 'x', input: { request: 'A site for me', blueprint: 'mini-site' },
  }).id);
  const signals = new EventEmitter();
  cli.llm.on({ purpose: 'build.blueprint-config' }, (request) => new Promise((_, reject) => {
    request.signal?.addEventListener(
      'abort',
      () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })),
    );
    setImmediate(() => signals.emit('SIGINT'));
  }));
  /** @type {() => void} */
  let release = () => {};
  const { createServer } = fakeServer({ stop: () => new Promise((resolve) => { release = resolve; }) });
  /** @type {number[]} */
  const exits = [];
  const { code, err } = await cli.forge(['start'], {
    signals,
    deps: { createServer, shutdownMs: 300, exit: (exitCode) => exits.push(exitCode) },
    script: [[/Stopping/, () => signals.emit('SIGINT')]],
  });
  assert.equal(code, 0);
  assert.deepEqual(exits, [130]);
  assert.match(err, /Not everything could be ended in time/);
  assert.equal(fs.existsSync(path.join(cli.home, 'forge.lock')), false);
  release();
  await cli.withApp(({ services }) => assert.equal(services.engine.getRun(id).status, 'queued'));
});

test('opening the browser per platform, and never with a link a shell could misread', () => {
  const env = { DISPLAY: ':0' };
  assert.deepEqual(
    openerFor(LINK, { platform: 'win32', env: {}, hasSetsid: false }),
    { cmd: 'cmd', args: ['/d', '/c', 'start', '', LINK] },
  );
  assert.deepEqual(openerFor(LINK, { platform: 'darwin', env: {}, hasSetsid: false }), { cmd: 'open', args: [LINK] });
  assert.equal(openerFor(LINK, { platform: 'linux', env, hasSetsid: true })?.args.at(-1), LINK);
  assert.deepEqual(openerFor(LINK, { platform: 'linux', env, hasSetsid: false }), { cmd: 'xdg-open', args: [LINK] });
  assert.equal(openerFor(LINK, { platform: 'linux', env: {}, hasSetsid: true }), null, 'no screen');
  assert.ok(openerFor('http://[::1]:4317/?token=a', { platform: 'win32', env: {}, hasSetsid: false }));
  for (const bad of [
    'http://x/&calc',
    'http://x/?a=%PATH%',
    'http://x/"',
    'file:///etc/passwd',
    'http://x/a b',
    'http://x/|x',
    'http://x/^a',
  ]) {
    assert.equal(openerFor(bad, { platform: 'win32', env: {}, hasSetsid: false }), null, bad);
  }
});
