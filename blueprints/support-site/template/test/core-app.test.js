// @ts-check
/** Composition root, entry point and command line scripts. */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/app.js';
import { openDb } from '../src/db.js';
import { ConfigError } from '../src/util.js';
import {
  ADMIN, createCollectingLogger, FAST_COST, httpRequest, loginAsAdmin, minimalConfig, removeDir, startTestApp, tempDir, waitUntil,
} from './helpers.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('healthz reports the state, without authentication', async (t) => {
  const site = await startTestApp({ clock: true });
  t.after(site.close);
  site.app.services.whatsapp = undefined; // independent of whether that module is implemented yet
  site.clock.advance(90_500);
  const res = await site.request('GET', '/healthz');
  assert.equal(res.status, 200);
  const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.deepEqual(res.json, { ok: true, version, uptimeSec: 90, db: 'ok', whatsapp: 'unconfigured' });
  assert.equal(res.headers['cache-control'], 'no-store');
  site.app.services.whatsapp = { status: () => ({ state: 'ready' }) };
  assert.equal((await site.request('GET', '/healthz')).json.whatsapp, 'ready');
  site.app.services.whatsapp = { status() { throw new Error('x'); } };
  assert.equal((await site.request('GET', '/healthz')).json.whatsapp, 'error');
  site.app.db.close();
  const broken = await site.request('GET', '/healthz');
  assert.deepEqual([broken.status, broken.json.ok, broken.json.db], [503, false, 'error']);
});

test('start and stop may be called twice; everything is closed afterwards', async () => {
  const site = await startTestApp();
  const { app } = site;
  const first = await app.start();
  assert.deepEqual(first, await app.start());
  assert.match(first.url, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.equal(app.publicUrl, `http://localhost:${first.port}`);
  assert.equal(await app.stop(), await app.stop());
  assert.equal(app.db.isOpen, false);
  await assert.rejects(site.request('GET', '/healthz'), /ECONNREFUSED/);
  await assert.rejects(app.start(), /was stopped/);
  await site.close();
  assert.equal(fs.existsSync(site.dataDir), false);
});

test('an app that was never started can be stopped; memory databases leave no files', async () => {
  const app = await createApp({ dataDir: ':memory:', config: minimalConfig(), passwordCost: FAST_COST, logger: createCollectingLogger([]) });
  assert.equal(app.dataDir, null);
  assert.deepEqual(app.takeGeneratedAdmin()?.username, 'admin');
  assert.equal(app.takeGeneratedAdmin(), null, 'the password is handed out once');
  await app.stop();
  await app.stop();
  assert.equal(app.db.isOpen, false);
});

test('data, admin account and address salt survive a restart', async (t) => {
  const dir = tempDir();
  t.after(() => removeDir(dir));
  const options = { dataDir: dir, config: minimalConfig(), env: { ADMIN_PASSWORD: ADMIN.password }, port: 0, passwordCost: FAST_COST, logger: createCollectingLogger([]) };
  const salts = [];
  for (let i = 0; i < 2; i++) {
    const app = await createApp(options);
    const { url } = await app.start();
    await loginAsAdmin({ request: (method, p, o) => httpRequest(url, method, p, o) });
    salts.push(app.settings.get('internal.ipSalt'));
    await app.stop();
  }
  assert.equal(salts[0], salts[1]);
  assert.match(salts[0], /^[\w-]{43}$/);
});

test('stop ends event streams and idle connections quickly, and lets a running request finish', async (t) => {
  /** @type {(() => void) | undefined} */
  let release;
  const site = await startTestApp({ setup: (app) => {
    app.router.get('/api/stream', (ctx) => { app.sse.subscribe(ctx.req, ctx.res, ['x']); });
    app.router.get('/api/slow', async () => {
      await new Promise((resolve) => { release = () => resolve(undefined); });
      return { rows: app.db.get('SELECT 1 AS one') };
    });
  } });
  t.after(site.close);
  const stream = await site.sse('/api/stream');
  const agent = new http.Agent({ keepAlive: true });
  t.after(() => agent.destroy());
  await new Promise((resolve, reject) => {
    http.get(`${site.url}/healthz`, { agent }, (res) => res.resume().on('end', () => resolve(undefined))).on('error', reject);
  });
  const { port } = new URL(site.url);
  const silent = net.connect(Number(port), '127.0.0.1');
  silent.on('error', () => {});
  await new Promise((resolve) => silent.once('connect', () => resolve(undefined)));
  t.after(() => silent.destroy());

  /** @type {Promise<string>} the busy connection asks for keep-alive as browsers do */
  const slow = new Promise((resolve, reject) => {
    http.get(`${site.url}/api/slow`, { agent }, (res) => {
      let text = '';
      res.setEncoding('utf8').on('data', (c) => { text += c; }).on('end', () => resolve(text));
    }).on('error', reject);
  });
  const finishSlow = await waitUntil(() => release, { what: 'the slow request to arrive' });
  const started = Date.now();
  const stopping = site.app.stop();
  await stream.waitForClose();
  finishSlow();
  assert.equal(await slow, '{"rows":{"one":1}}');
  await stopping;
  assert.ok(Date.now() - started < 2500, `took ${Date.now() - started} ms`);
  assert.deepEqual(site.errors(), []);
});

test('start and stop hooks run in order and their errors do not stop the app', async (t) => {
  /** @type {string[]} */
  const trace = [];
  const site = await startTestApp({ setup: (app) => {
    app.onStart(() => { throw new Error('WhatsApp is down'); });
    app.onStart(async () => { trace.push('start'); });
    app.onStop(() => { trace.push(`stop 1, db open: ${app.db.isOpen}`); });
    app.onStop(async () => { throw new Error('x'); });
    app.onStop(() => { trace.push('stop 2'); });
  } });
  t.after(site.close);
  await waitUntil(() => trace.length === 1);
  await site.app.stop();
  assert.deepEqual(trace, ['start', 'stop 2', 'stop 1, db open: true']);
  assert.deepEqual(site.errors().map((l) => l.message), ['A start-up step failed: WhatsApp is down', 'A shutdown step failed: x']);
});

test('stop cuts off a request that never finishes', async (t) => {
  let arrived = false;
  const site = await startTestApp({ stopGraceMs: 300, setup: (app) => app.router.get('/api/never', () => {
    arrived = true;
    return new Promise(() => {});
  }) });
  t.after(site.close);
  const lost = assert.rejects(site.request('GET', '/api/never'));
  await waitUntil(() => arrived);
  const started = Date.now();
  await site.app.stop();
  await lost;
  const took = Date.now() - started;
  assert.ok(took >= 250 && took < 3000, `took ${took} ms`);
  assert.equal(site.app.db.isOpen, false);
});

test('stop waits for asynchronous event listeners before closing the database', async (t) => {
  const site = await startTestApp({ setup: (app) => {
    app.bus.on('late', async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
      app.settings.set('internal.late', true);
      app.log.info('listener done');
    });
  } });
  t.after(site.close);
  site.app.bus.emit('late');
  await site.app.stop();
  assert.ok(site.logs.some((l) => l.message === 'listener done'));
  assert.deepEqual(site.errors(), []);
});

test('invalid settings and content are refused before anything is created', async (t) => {
  const dir = tempDir();
  t.after(() => removeDir(dir));
  const dataDir = path.join(dir, 'data');
  const base = { dataDir, config: minimalConfig(), logger: createCollectingLogger([]) };
  await assert.rejects(createApp({ ...base, env: { PORT: 'x' } }), (/** @type {any} */ e) => e instanceof ConfigError && /PORT/.test(e.message));
  await assert.rejects(createApp({ ...base, config: {} }), (/** @type {any} */ e) => e instanceof ConfigError && /business\.name/.test(e.message));
  await assert.rejects(createApp({ ...base, config: undefined, configFile: path.join(dir, 'none.json') }), /not found/);
  assert.equal(fs.existsSync(dataDir), false);
});

test('a used port is reported and the failed app can be stopped', async (t) => {
  const site = await startTestApp();
  t.after(site.close);
  const second = await createApp({
    dataDir: ':memory:', config: minimalConfig(), port: Number(new URL(site.url).port), passwordCost: FAST_COST, logger: createCollectingLogger([]),
  });
  await assert.rejects(second.start(), { code: 'EADDRINUSE' });
  await second.stop();
  assert.equal(second.db.isOpen, false);
});

test('visitor addresses: header honoured only with TRUST_PROXY, stored form is a salted hash', async (t) => {
  /** @param {string} trust */
  const probe = async (trust) => {
    const site = await startTestApp({ env: { TRUST_PROXY: trust }, setup: (app) => app.router.get('/api/who', (ctx) => {
      assert.deepEqual(app.requestInfo(ctx.req), {
        ip: ctx.ip, secure: ctx.secure, ipHash: ctx.ipHash, ipWideHash: ctx.ipHash, // the same for an IPv4 address
      });
      return { ip: ctx.ip, secure: ctx.secure, hash: ctx.ipHash };
    }) });
    t.after(site.close);
    return (await site.request('GET', '/api/who', { headers: { 'x-forwarded-for': '203.0.113.5', 'x-forwarded-proto': 'https' } })).json;
  };
  const direct = await probe('0');
  const proxied = await probe('1');
  assert.deepEqual([direct.ip, direct.secure], ['127.0.0.1', false]);
  assert.deepEqual([proxied.ip, proxied.secure], ['203.0.113.5', true]);
  assert.match(proxied.hash, /^[0-9a-f]{32}$/);
});

test('core jobs are registered and work', async (t) => {
  const site = await startTestApp();
  t.after(site.close);
  for (const name of ['auth.cleanup', 'events.prune']) {
    assert.ok(site.app.jobs.names().includes(name));
    assert.equal((await site.app.jobs.runNow(name)).ok, true);
  }
});

test('tests have no network by default', async (t) => {
  const site = await startTestApp();
  t.after(site.close);
  await assert.rejects(site.app.fetch('http://127.0.0.1:1/'), /no network/);
  assert.throws(() => site.clock.advance(1), /real clock/);
});

/* ------------------------------------------------------------------------------------ child processes */

/** @param {Record<string, string>} env only these settings, none of the machine's own */
function cleanEnv(env) {
  const base = Object.fromEntries(Object.entries(process.env)
    .filter(([key]) => /^(path|systemroot|temp|tmp|tmpdir|home|userprofile|comspec|windir)$/i.test(key)));
  return { ...base, ...env };
}

/** @param {string[]} args @param {Record<string, string>} env @param {string} [input] */
function runScript(args, env, input) {
  return spawnSync(process.execPath, args, { cwd: ROOT, encoding: 'utf8', env: cleanEnv(env), input, timeout: 30_000 });
}

test('server.js: starts, shows the generated password once, stops on a signal', async (t) => {
  const dir = tempDir();
  t.after(() => removeDir(dir));
  // Started from another folder on purpose: a service manager does that too.
  const start = async () => {
    const child = spawn(process.execPath, [path.join(ROOT, 'server.js')], { cwd: dir, env: cleanEnv({ PORT: '0', DATA_DIR: path.join(dir, 'data') }) });
    t.after(() => child.kill('SIGKILL'));
    let output = '';
    child.stdout.on('data', (c) => { output += c; });
    child.stderr.on('data', (c) => { output += c; });
    const exited = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
    const url = await waitUntil(() => /Site:\s+(http:\S+)/.exec(output)?.[1], { timeoutMs: 15_000, what: `the start of the server: ${output}` });
    return { child, exited, url, output: () => output };
  };
  const first = await start();
  const password = /password:\s+(\S+)/.exec(first.output())?.[1] ?? '';
  assert.equal(first.output().split(password).length, 2, 'printed exactly once');
  assert.doesNotMatch(first.output(), /ExperimentalWarning/);
  await loginAsAdmin({ request: (m, p, o) => httpRequest(first.url, m, p, o) }, { password });
  first.child.kill('SIGTERM');
  const result = await first.exited;
  // Windows has no signals: the process is simply ended there.
  if (process.platform !== 'win32') assert.deepEqual(result, { code: 0, signal: null }, first.output());

  const second = await start();
  assert.doesNotMatch(second.output(), /password/);
  second.child.kill('SIGINT');
  if (process.platform !== 'win32') assert.deepEqual(await second.exited, { code: 0, signal: null });
  else await second.exited;
});

test('server.js: configuration errors and a used port end with a clear message, not a stack trace', async (t) => {
  const dir = tempDir();
  t.after(() => removeDir(dir));
  const bad = runScript(['server.js'], { PORT: 'eighty', DATA_DIR: dir });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /Could not start: Invalid settings:\n {2}- PORT must be a whole number/);
  assert.doesNotMatch(bad.stderr, /\n\s+at /);

  const blocker = net.createServer();
  await new Promise((resolve) => blocker.listen(0, '127.0.0.1', () => resolve(undefined)));
  t.after(() => blocker.close());
  const { port } = /** @type {net.AddressInfo} */ (blocker.address());
  const busy = runScript(['server.js'], { PORT: String(port), DATA_DIR: dir, ADMIN_PASSWORD: ADMIN.password });
  assert.equal(busy.status, 1);
  assert.match(busy.stderr, new RegExp(`Port ${port} is already in use`));
  assert.doesNotMatch(busy.stderr, /\n\s+at /);
});

test('set-admin-password.js: from an argument and from standard input', async (t) => {
  const dir = tempDir();
  t.after(() => removeDir(dir));
  const env = { DATA_DIR: dir };
  const script = path.join('scripts', 'set-admin-password.js');
  const created = runScript([script, '--new-site', 'first-password'], env);
  assert.equal(created.status, 0, created.stderr);
  assert.match(created.stdout, /^Admin user "admin" created\.\n[^]*\/admin\/#\/sign-in\/[\w-]{43}\n/);
  const hashOf = () => {
    const db = openDb(path.join(dir, 'site.db'));
    try {
      return db.get('SELECT password_hash FROM admin_users')?.password_hash;
    } finally {
      db.close();
    }
  };
  assert.ok(created.stdout.includes(`Changed the site in ${dir}\n`), created.stdout);
  const before = hashOf();
  const changed = runScript([script, '--username', 'admin'], env, 'second-password\r\n');
  assert.equal(changed.status, 0, changed.stderr);
  assert.match(changed.stdout, /changed; all its sessions were signed out/);
  assert.ok(changed.stdout.includes(`Changed the site in ${dir}\n`), 'the folder is always named');
  assert.notEqual(hashOf(), before);
  assert.ok(!changed.stdout.includes('second-password'));

  for (const [args, input, message] of /** @type {[string[], string, RegExp][]} */ ([
    [['short'], '', /at least 8/], [[], '', /Cancelled/], [['-u', 'nobody', 'long-enough-password'], '', /no admin user "nobody"/],
    [['-u', 'a b', 'long-enough-password'], '', /user name must be/], [['--nope'], '', /nope/],
  ])) {
    const res = runScript([script, ...args], env, input);
    assert.equal(res.status, 1, args.join(' '));
    assert.match(res.stderr, message);
    assert.doesNotMatch(res.stderr, /\n\s+at /);
  }
});

test('set-admin-password.js: without a site in DATA_DIR it says so and creates nothing', (t) => {
  const dir = tempDir();
  t.after(() => removeDir(dir));
  const script = path.join('scripts', 'set-admin-password.js');
  const missing = path.join(dir, 'data');
  // No file, an empty file, and the database of another program.
  const empty = path.join(dir, 'empty');
  fs.mkdirSync(empty);
  fs.writeFileSync(path.join(empty, 'site.db'), '');
  const foreign = path.join(dir, 'foreign');
  fs.mkdirSync(foreign);
  const db = openDb(path.join(foreign, 'site.db'));
  db.run('CREATE TABLE other (id INTEGER)');
  db.close();
  for (const folder of [missing, empty, foreign]) {
    const res = runScript([script, 'a-long-password'], { DATA_DIR: folder });
    assert.equal(res.status, 1, folder);
    assert.equal(res.stderr.trim(), `There is no site in ${folder}. Set DATA_DIR to the data folder of the site.`);
    assert.equal(res.stdout, '', 'no link that would not work');
  }
  assert.equal(fs.existsSync(missing), false);
  assert.equal(fs.statSync(path.join(empty, 'site.db')).size, 0);
});

test('smoke.js passes against the shipped configuration', () => {
  const res = runScript([path.join('scripts', 'smoke.js')], {});
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.match(res.stdout, /Smoke test passed/);
});
