// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { acquireDaemonLock, readDaemonLock } from '../../../src/scheduler/lock.js';
import { ConfigError, ConflictError } from '../../../src/core/errors.js';
import { runCommand, startProcess } from '../../../src/core/proc.js';
import { useTempDir } from '../../helpers/tmp.js';

const LOCK_MODULE = new URL('../../../src/scheduler/lock.js', import.meta.url).href;
const HOUR = 3600_000;

/** @param {import('node:test').TestContext} t */
function setup(t) {
  const dir = useTempDir(t);
  const file = path.join(dir, 'forge.lock');
  return {
    dir,
    file,
    /** @param {unknown} content */
    write: (content) => fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content)),
    /** @param {Parameters<typeof acquireDaemonLock>[1]} [options] */
    acquire(options) {
      const lock = acquireDaemonLock(file, options);
      t.after(() => lock.release());
      return lock;
    },
    holder: () => readDaemonLock(file)?.pid,
  };
}

/** Pid of a process that has just ended. @param {string} cwd */
async function deadPid(cwd) {
  const result = await runCommand({ cmd: process.execPath, args: ['-p', 'process.pid'], cwd });
  return Number(result.stdout);
}

test('acquire writes who holds the lock; release removes it and can be repeated', (t) => {
  const { file, dir, acquire } = setup(t);
  assert.equal(readDaemonLock(file), null);
  const listeners = process.listenerCount('exit');
  const before = Date.now();
  const lock = acquire();
  const info = readDaemonLock(file);
  assert.ok(info && info.startedAt >= before && info.startedAt <= Date.now());
  assert.deepEqual(info, { pid: process.pid, host: os.hostname(), startedAt: info.startedAt, alive: true });
  assert.throws(() => acquire(), ConflictError, 'a second lock in the same process');
  lock.release();
  assert.deepEqual(fs.readdirSync(dir), []);
  const other = acquire();
  lock.release();
  assert.equal(readDaemonLock(file)?.pid, process.pid, 'releasing twice does not drop a newer lock');
  other.release();
  assert.equal(process.listenerCount('exit'), listeners);
});

test('a live holder is named in the conflict', (t) => {
  const { file, write, acquire } = setup(t);
  write({ pid: 4242, startedAt: Date.now(), host: os.hostname() });
  assert.throws(() => acquire({ isAlive: (pid) => pid === 4242 }), (/** @type {any} */ err) => {
    assert.ok(err instanceof ConflictError);
    assert.match(err.message, /process 4242 on /);
    assert.equal(err.details.pid, 4242);
    assert.ok(err.message.includes(file));
    return true;
  });
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).pid, 4242);
});

test('the lock of a dead process is replaced', async (t) => {
  const { dir, file, write, acquire, holder } = setup(t);
  const pid = await deadPid(dir);
  write({ pid, startedAt: Date.now(), host: os.hostname() });
  assert.equal(readDaemonLock(file)?.alive, false);
  acquire();
  assert.equal(holder(), process.pid);
  assert.deepEqual(fs.readdirSync(dir), ['forge.lock'], 'no temporary files left');
});

test('EPERM means the process exists', (t) => {
  const { file, write } = setup(t);
  write({ pid: 4242, startedAt: Date.now(), host: os.hostname() });
  const codes = ['EPERM', 'ESRCH'];
  t.mock.method(process, 'kill', () => {
    throw Object.assign(new Error('kill'), { code: codes.shift() });
  });
  assert.equal(readDaemonLock(file)?.alive, true);
  assert.equal(readDaemonLock(file)?.alive, false);
});

test('a lock from another host is stale only after 24 hours', (t) => {
  const { file, write, acquire, holder } = setup(t);
  const startedAt = Date.now();
  write({ pid: 4242, startedAt, host: 'other-machine' });
  const isAlive = () => assert.fail('a pid of another host says nothing here');
  assert.throws(() => acquire({ isAlive, now: () => startedAt + 24 * HOUR }), /process 4242 on other-machine/);
  assert.equal(readDaemonLock(file, { now: () => startedAt + 24 * HOUR })?.alive, true);
  acquire({ isAlive, now: () => startedAt + 24 * HOUR + 1 });
  assert.equal(holder(), process.pid);
});

test('after a reboot a reused pid does not keep the lock', (t) => {
  const { file, write } = setup(t);
  const isAlive = () => true;
  const lock = { pid: 4242, startedAt: Date.now(), host: os.hostname() };
  write({ ...lock, bootId: 'a', uptime: 50 });
  assert.equal(readDaemonLock(file, { isAlive, bootId: 'a', uptime: 10 })?.alive, true);
  assert.equal(readDaemonLock(file, { isAlive, bootId: 'b', uptime: 9000 })?.alive, false);
  write({ ...lock, uptime: 5000 });
  assert.equal(readDaemonLock(file, { isAlive, uptime: 5000 })?.alive, true);
  assert.equal(readDaemonLock(file, { isAlive, uptime: 30 })?.alive, false);
});

test('our own pid on a lock we do not hold is stale (restarted container)', (t) => {
  const { write, acquire } = setup(t);
  write({ pid: process.pid, startedAt: 1, host: os.hostname() });
  acquire();
  assert.throws(() => acquire(), ConflictError);
});

test('damaged lock files are no lock and are replaced', (t) => {
  for (const content of ['', '\0\0\0\0', '[]', 'null', '{"pid":0,"startedAt":1,"host":"x"}', '{"pid":-1}']) {
    const { file, write, acquire, holder } = setup(t);
    write(content);
    assert.equal(readDaemonLock(file), null);
    acquire({ isAlive: () => assert.fail('such a pid must not be probed') }).release();
    assert.equal(holder(), undefined);
  }
});

test('a guard file left by a crash does not block a takeover for ever', (t) => {
  const { file, write, acquire, holder } = setup(t);
  write({ pid: 4242, startedAt: 1, host: os.hostname() });
  fs.writeFileSync(`${file}.takeover`, '');
  const old = new Date(Date.now() - 60_000);
  fs.utimesSync(`${file}.takeover`, old, old);
  acquire({ isAlive: () => false });
  assert.equal(holder(), process.pid);
  assert.equal(fs.existsSync(`${file}.takeover`), false);
});

test('release leaves a lock that belongs to somebody else', (t) => {
  const { write, acquire, holder } = setup(t);
  const lock = acquire();
  write({ pid: 4242, startedAt: 1, host: os.hostname() });
  lock.release();
  assert.equal(holder(), 4242);
});

test('an unusable location is a ConfigError', (t) => {
  const { dir } = setup(t);
  fs.writeFileSync(path.join(dir, 'file'), '');
  assert.throws(() => acquireDaemonLock(path.join(dir, 'file', 'forge.lock')), ConfigError);
});

test('the lock disappears when the holder exits, and survives as stale when it is killed', async (t) => {
  const { dir, file } = setup(t);
  const code = `import { acquireDaemonLock } from ${JSON.stringify(LOCK_MODULE)}; acquireDaemonLock(process.argv[1]);`;
  const args = ['--input-type=module', '-e'];
  const quit = await runCommand({
    cmd: process.execPath, args: [...args, `${code} console.log('held'); process.exit(3);`, file], cwd: dir,
  });
  assert.equal(quit.code, 3, quit.output);
  assert.equal(quit.stdout.trim(), 'held');
  assert.equal(fs.existsSync(file), false);

  const daemon = startProcess({
    cmd: process.execPath, args: [...args, `${code} setInterval(() => {}, 1e6);`, file], cwd: dir,
  });
  const deadline = Date.now() + 15_000;
  while (!readDaemonLock(file) && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
  assert.equal(readDaemonLock(file)?.alive, true);
  assert.throws(() => acquireDaemonLock(file), ConflictError);
  await daemon.stop(0);
  assert.equal(readDaemonLock(file)?.alive, false);
  acquireDaemonLock(file).release();
});

test('of many processes finding the same stale lock exactly one gets it', { timeout: 60_000 }, async (t) => {
  const { dir, file, write } = setup(t);
  const code = `
    import { acquireDaemonLock } from ${JSON.stringify(LOCK_MODULE)};
    const [file, startAt] = process.argv.slice(1);
    while (Date.now() < Number(startAt));
    try { acquireDaemonLock(file); console.log('won'); setTimeout(() => process.exit(), 3000); }
    catch (err) { console.log(err.code); }`;
  const pid = await deadPid(dir);
  for (const content of [null, { pid, startedAt: 1, host: os.hostname() }]) {
    fs.rmSync(file, { force: true });
    if (content) write(content);
    const startAt = String(Date.now() + 1500);
    const results = await Promise.all(Array.from({ length: 8 }, () =>
      runCommand({ cmd: process.execPath, args: ['--input-type=module', '-e', code, file, startAt], cwd: dir })));
    const outcomes = results.map((r) => r.output.trim()).sort();
    assert.deepEqual(outcomes, [...Array(7).fill('E_CONFLICT'), 'won']);
  }
});
