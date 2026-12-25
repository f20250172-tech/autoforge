// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createProcessManager } from '../../../src/builder/processes.js';
import { systemClock } from '../../../src/core/clock.js';
import {
  CancelledError, ConfigError, ConflictError, ForgeError, NotFoundError, PolicyError,
} from '../../../src/core/errors.js';
import { makeTempDir, removeTempDir } from '../../helpers/tmp.js';

const SERVER = `
  const http = require('node:http');
  console.log('hello from', process.pid, process.cwd());
  const server = http.createServer((req, res) => {
    if (req.url === '/exit') { res.end('bye', () => process.exit(7)); return; }
    if (req.url === '/broken') { res.statusCode = 503; res.end(); return; }
    if (req.url === '/hang') return;
    res.statusCode = req.url === '/missing' ? 404 : 200;
    res.end(JSON.stringify({ pid: process.pid, cwd: process.cwd(), env: process.env }));
  });
  server.listen(Number(process.env.PORT ?? process.env.APP_PORT), process.env.HOST);
`;

/**
 * Projects with the given code as server.js. Everything still running is stopped before the directories go.
 * @param {import('node:test').TestContext} t
 * @param {Record<string, { code?: string, run?: any }>} specs
 * @param {{ portTimeoutMs?: number, healthTimeoutMs?: number }} [options]
 */
function setup(t, specs, options = {}) {
  const root = makeTempDir();
  /** @type {any[]} */
  const warnings = [];
  /** @type {any} */
  const logger = {
    debug() {}, info() {}, error() {},
    warn: (/** @type {string} */ message, /** @type {any} */ data) => warnings.push([message, data]),
  };
  /** @type {Map<string, any>} */
  const projects = new Map();
  for (const [id, { code = SERVER, run }] of Object.entries(specs)) {
    const dir = path.join(root, id);
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'server.js'), code);
    const defaults = { cmd: 'node', args: ['server.js'], portEnv: 'PORT', healthPath: '/' };
    projects.set(id, { id, name: id, dir, summary: run === null ? { run: null } : { run: { ...defaults, ...run } } });
  }
  const manager = createProcessManager({
    projects: { get: (id) => projects.get(id) }, logger, clock: systemClock, ...options,
  });
  t.after(async () => {
    await manager.stopAll();
    removeTempDir(root);
  });
  return { manager, warnings, root };
}

/** @param {string} url @returns {Promise<any>} */
const getJson = async (url) => (await fetch(url, { headers: { connection: 'close' } })).json();

/** @param {number} pid */
function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** @param {() => boolean} condition @param {string} what */
async function until(condition, what) {
  const deadline = Date.now() + 10_000;
  while (!condition()) {
    if (Date.now() > deadline) assert.fail(`timed out: ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

test('start, status, list, stop', async (t) => {
  const { manager, root } = setup(t, { app: { run: { env: { GREETING: 'hi', PORT: '1' } } } });
  assert.deepEqual(manager.status('app'), { running: false });
  const before = Date.now();
  const { port, url, pid } = await manager.start('app');
  assert.equal(url, `http://127.0.0.1:${port}`);
  const answer = await getJson(url);
  assert.equal(answer.pid, pid);
  assert.equal(answer.cwd, path.join(root, 'app'));
  assert.equal(answer.env.PORT, String(port), 'the chosen port wins over a PORT of the project');
  assert.equal(answer.env.HOST, '127.0.0.1');
  assert.equal(answer.env.GREETING, 'hi');

  const status = manager.status('app');
  assert.ok(status.startedAt && status.startedAt >= before);
  const { startedAt, recentOutput } = status;
  assert.deepEqual(status, { running: true, port, url, startedAt, recentOutput });
  assert.match(status.recentOutput ?? '', /hello from/);
  assert.deepEqual(manager.list(), [{ projectId: 'app', port, url, startedAt: status.startedAt }]);

  await Promise.all([manager.stop('app'), manager.stop('app')]);
  assert.equal(isAlive(answer.pid), false);
  assert.deepEqual(manager.status('app'), { running: false });
  assert.deepEqual(manager.list(), []);
  await manager.stop('app');
  await manager.stop('unknown');
  await manager.start('app');
});

test('secrets of AutoForge do not reach the project', async (t) => {
  process.env.FORGE_TEST_API_KEY = 'sk-secret';
  t.after(() => delete process.env.FORGE_TEST_API_KEY);
  const { manager } = setup(t, { app: {} });
  const { url } = await manager.start('app');
  assert.equal((await getJson(url)).env.FORGE_TEST_API_KEY, undefined);
});

test('the port variable and health path of the project are used; 4xx counts as healthy', async (t) => {
  const { manager } = setup(t, { app: { run: { portEnv: 'APP_PORT', healthPath: 'missing' } } });
  const { url, port } = await manager.start('app');
  assert.equal((await getJson(url)).env.APP_PORT, String(port));
});

test('a second start is refused, also while the first is in progress', async (t) => {
  const { manager } = setup(t, { app: {} });
  const first = manager.start('app');
  /** @param {string} text @returns {(err: any) => boolean} */
  const conflict = (text) => (err) => err instanceof ConflictError && err.message.includes(text);
  await assert.rejects(manager.start('app'), conflict('already starting'));
  assert.equal(manager.status('app').running, false);
  assert.deepEqual(manager.list(), []);
  const { url } = await first;
  await assert.rejects(manager.start('app'), conflict(url));
  assert.equal(manager.list().length, 1);
});

test('unknown projects, missing run commands and commands outside the allow-list are refused', async (t) => {
  const { manager } = setup(t, {
    none: { run: null },
    bash: { run: { cmd: 'bash', args: ['-c', 'echo hi'] } },
    local: { run: { cmd: './node' } },
    absolute: { run: { cmd: process.execPath } },
    badPort: { run: { portEnv: 'A=B' } },
  });
  await assert.rejects(manager.start('missing'), NotFoundError);
  await assert.rejects(manager.start('none'), ConfigError);
  await assert.rejects(manager.start('badPort'), ConfigError);
  for (const id of ['bash', 'local', 'absolute']) await assert.rejects(manager.start(id), PolicyError);
  assert.deepEqual(manager.status('bash'), { running: false });
});

test('a deleted project directory is reported and does not block the project', async (t) => {
  const { manager, root } = setup(t, { app: {} });
  fs.rmSync(path.join(root, 'app'), { recursive: true });
  await assert.rejects(manager.start('app'), ConfigError);
  assert.deepEqual(manager.status('app'), { running: false });
});

test('a crash on start is reported at once, with the output', async (t) => {
  const { manager } = setup(t, { app: { code: "console.error('no config file'); process.exit(3);" } });
  const started = Date.now();
  await assert.rejects(manager.start('app'), (/** @type {any} */ err) => {
    assert.ok(err instanceof ForgeError);
    assert.equal(err.code, 'E_PROCESS_START');
    assert.match(err.message, /exit code 3/);
    assert.match(err.message, /no config file/);
    assert.equal(err.details.exitCode, 3);
    return true;
  });
  assert.ok(Date.now() - started < 15_000, 'did not wait for the port timeout');
  assert.deepEqual(manager.status('app'), { running: false });
  await assert.rejects(manager.start('app'), /exit code 3/, 'can be tried again');
});

test('a server that never listens is stopped after the timeout', async (t) => {
  const code = "console.log('pid=' + process.pid); setInterval(() => {}, 1e6);";
  const { manager } = setup(t, { app: { code } }, { portTimeoutMs: 1500 });
  /** @type {any} */
  let error;
  await assert.rejects(manager.start('app'), (err) => ((error = err), true));
  assert.match(error.message, /Nothing accepted connections/);
  assert.equal(error.details.exitCode, null);
  assert.equal(isAlive(Number(/pid=(\d+)/.exec(error.message)?.[1])), false);
});

test('failing health checks stop the process', async (t) => {
  const run = { healthPath: '/broken' };
  const { manager } = setup(t, { broken: { run }, hang: { run: { healthPath: '/hang' } } }, { healthTimeoutMs: 700 });
  for (const [id, reason] of /** @type {const} */ ([['broken', /HTTP status 503/], ['hang', /no answer within/]])) {
    /** @type {any} */
    let error;
    await assert.rejects(manager.start(id), (err) => ((error = err), true));
    assert.match(error.message, reason);
    assert.equal(isAlive(Number(/hello from (\d+)/.exec(error.message)?.[1])), false);
  }
  assert.deepEqual(manager.list(), []);
});

test('a slow health check is polled until it succeeds, and never leaves this machine', async (t) => {
  const code = `
    const http = require('node:http');
    let n = 0;
    http.createServer((req, res) => { res.statusCode = ++n < 4 ? 500 : 200; res.end(String(n) + req.url); })
      .listen(process.env.PORT, process.env.HOST);`;
  const { manager } = setup(t, { app: { code, run: { healthPath: '//example.com/@x' } } });
  const { url } = await manager.start('app');
  assert.equal(await (await fetch(url)).text(), '5/');
});

test('a process that ends by itself leaves the table and can be started again', async (t) => {
  const { manager, warnings } = setup(t, { app: {} });
  const { url } = await manager.start('app');
  await fetch(`${url}/exit`);
  await until(() => manager.list().length === 0, 'the process ends');
  await manager.start('app'); // even while the old one is still being cleaned up
  assert.equal(manager.list().length, 1);
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0][1].code, 7);
  await manager.stop('app');
  assert.equal(warnings.length, 1, 'a requested stop is no warning');
});

test('stop during start cancels it', async (t) => {
  const { manager } = setup(t, { app: { code: 'setInterval(() => {}, 1e6);' }, early: {} });
  const starting = assert.rejects(manager.start('app'), CancelledError);
  await new Promise((r) => setTimeout(r, 300));
  await manager.stop('app');
  assert.deepEqual(manager.status('app'), { running: false });
  await starting;
  const early = assert.rejects(manager.start('early'), CancelledError);
  await manager.stop('early'); // before anything was spawned
  await early;
  assert.deepEqual(manager.status('early'), { running: false });
});

test('stopAll stops running and starting projects with their child processes', async (t) => {
  const parent = `
    const { spawn } = require('node:child_process');
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1e6)'], { stdio: 'ignore' });
    require('node:http').createServer((req, res) => res.end(JSON.stringify({ pids: [process.pid, child.pid] })))
      .listen(process.env.PORT, process.env.HOST);`;
  const { manager } = setup(t, { a: { code: parent }, b: {}, c: { code: 'setInterval(() => {}, 1e6);' } });
  const [a, b] = await Promise.all([manager.start('a'), manager.start('b')]);
  assert.notEqual(a.port, b.port);
  const { pids } = await getJson(a.url);
  const { pid } = await getJson(b.url);
  const starting = assert.rejects(manager.start('c'), CancelledError);
  await manager.stopAll();
  await starting;
  assert.deepEqual(manager.list(), []);
  await until(() => ![...pids, pid].some(isAliveNotZombie), 'all processes are gone');
  await manager.stopAll();
});

/** An orphaned grandchild stays visible as a zombie until init reaps it. @param {number} pid */
function isAliveNotZombie(pid) {
  if (process.platform === 'linux') {
    try {
      return !/\) Z /.test(fs.readFileSync(`/proc/${pid}/stat`, 'utf8'));
    } catch {
      return false;
    }
  }
  return isAlive(pid);
}

test('without a health path an open port is enough', async (t) => {
  const { manager } = setup(t, { app: { run: { healthPath: undefined, portEnv: undefined } } });
  const { port } = await manager.start('app');
  await new Promise((resolve, reject) => {
    http.get({ port, agent: false }, (response) => resolve(response.resume())).on('error', reject);
  });
});
