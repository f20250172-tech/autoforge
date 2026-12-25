// @ts-check
/** Event bus, jobs and settings. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizeConfig } from '../src/config.js';
import { openDb } from '../src/db.js';
import { loadEnv } from '../src/env.js';
import { createEventBus, pruneEventLog } from '../src/events.js';
import { createJobs } from '../src/jobs.js';
import { migrate } from '../src/schema.js';
import { createSettings } from '../src/settings.js';
import { HttpError } from '../src/util.js';
import { createCollectingLogger, createFakeClock, minimalConfig } from './helpers.js';

/** @param {import('node:test').TestContext} t @param {Record<string, string>} [rawEnv] */
function setup(t, rawEnv = {}) {
  const db = openDb(':memory:');
  t.after(() => db.close());
  migrate(db);
  /** @type {import('./helpers.js').LogEntry[]} */
  const logs = [];
  const log = createCollectingLogger(logs);
  const clock = createFakeClock(1000);
  const bus = createEventBus({ log, clock, db });
  const env = loadEnv({ env: rawEnv, file: false });
  const config = normalizeConfig(minimalConfig({ notifications: { owner: { newVisitor: 'instant', order: false } } }));
  const settings = createSettings({ db, env, config, bus, clock });
  /** @type {string[]} */
  const changed = [];
  bus.on('settings.changed', ({ section }) => { changed.push(section); });
  return { db, logs, log, clock, bus, settings, changed };
}

/* ---------------------------------------------------------------------------------------------- events */

test('bus: listeners get payload and type, unsubscribe works, "*" sees everything', (t) => {
  const { bus } = setup(t);
  /** @type {any[]} */
  const seen = [];
  const off = bus.on('a', (payload, type) => { seen.push(['a', payload, type]); });
  bus.on('*', (_payload, type) => { seen.push(['*', type]); });
  bus.emit('a', { n: 1 });
  off();
  off();
  bus.emit('a');
  assert.deepEqual(seen, [['a', { n: 1 }, 'a'], ['*', 'a'], ['*', 'a']]);
});

test('bus: a failing listener stops neither the emitter nor the others', async (t) => {
  const { bus, logs } = setup(t);
  let calls = 0;
  bus.on('a', () => { throw new Error('sync'); });
  bus.on('a', async () => { throw new Error('async'); });
  bus.on('a', () => { calls++; });
  bus.emit('a', {});
  await bus.idle();
  assert.equal(calls, 1);
  assert.deepEqual(logs.map((l) => l.message), ['A listener for "a" failed: sync', 'A listener for "a" failed: async']);
});

test('bus: subscribing while an event is delivered does not loop', (t) => {
  const { bus } = setup(t);
  let calls = 0;
  bus.on('a', function again() { calls++; bus.on('a', again.bind(null)); });
  bus.emit('a');
  assert.equal(calls, 1);
});

test('bus: events are written to event_log without secrets and with a size limit', (t) => {
  const { bus, db, logs } = setup(t);
  /** @type {any} */
  const cyclic = { name: 'Ann', token: 'S3CR3T' };
  cyclic.self = cyclic;
  bus.emit('a', cyclic);
  bus.emit('b', { list: Array.from({ length: 5000 }, () => 'long text') });
  bus.emit('c', null);
  const rows = db.all('SELECT type, payload, ts FROM event_log ORDER BY id');
  assert.deepEqual(rows.map((r) => [r.type, r.ts]), [['a', 1000], ['b', 1000], ['c', 1000]]);
  assert.deepEqual(JSON.parse(rows[0].payload), { name: 'Ann', token: '[redacted]', self: '[circular]' });
  assert.equal(JSON.parse(rows[1].payload).truncated, true);
  assert.deepEqual(logs, []);
  db.close();
  bus.emit('d', {});
  assert.deepEqual(logs, [], 'a closed database is not an error during shutdown');
});

test('bus: the event log is pruned to the newest rows', (t) => {
  const { bus, db } = setup(t);
  for (let i = 0; i < 12; i++) bus.emit('e', { i });
  assert.equal(pruneEventLog(db, 5), 7);
  assert.deepEqual(db.all('SELECT payload FROM event_log ORDER BY id').map((r) => JSON.parse(r.payload).i), [7, 8, 9, 10, 11]);
  assert.equal(pruneEventLog(db, 5), 0);
  assert.equal(pruneEventLog(db), 0);
});

/* ------------------------------------------------------------------------------------------------ jobs */

test('jobs: runNow returns the outcome and isolates errors', async (t) => {
  const { log, logs } = setup(t);
  const jobs = createJobs({ log });
  jobs.every('good', 1000, () => 42);
  jobs.every('sync error', 1000, () => { throw new Error('boom'); });
  jobs.every('async error', 1000, async () => { throw new Error('later'); });
  assert.deepEqual(await jobs.runNow('good'), { ok: true, value: 42 });
  assert.equal((await jobs.runNow('sync error')).ok, false);
  assert.equal((await jobs.runNow('sync error')).ok, false, 'can run again after a failure');
  assert.equal((await jobs.runNow('async error')).ok, false);
  assert.equal(logs.filter((l) => l.level === 'error').length, 3);
  assert.throws(() => jobs.runNow('nope'), /no job named "nope"/);
  assert.throws(() => jobs.every('good', 1000, () => {}), /already registered/);
  for (const ms of [0, -1, NaN, 2 ** 31]) assert.throws(() => jobs.every(`bad ${ms}`, ms, () => {}), RangeError);
  await jobs.stopAll();
});

test('jobs: never overlap; calls during a run share one follow-up run', async (t) => {
  const { log } = setup(t);
  const jobs = createJobs({ log });
  let active = 0;
  let most = 0;
  let runs = 0;
  /** @type {(() => void)[]} */
  const release = [];
  jobs.every('slow', 1000, async () => {
    runs++;
    most = Math.max(most, ++active);
    await new Promise((resolve) => { release.push(() => resolve(undefined)); });
    active--;
    return runs;
  });
  const first = jobs.runNow('slow');
  const second = jobs.runNow('slow');
  const third = jobs.runNow('slow');
  assert.equal(second, third);
  release[0]();
  assert.deepEqual(await first, { ok: true, value: 1 });
  while (release.length < 2) await new Promise((resolve) => setImmediate(resolve));
  release[1]();
  assert.deepEqual(await second, { ok: true, value: 2 });
  assert.deepEqual([runs, most], [2, 1]);
  await jobs.stopAll();
});

test('jobs: timers run only between start and stopAll, and ticks are skipped while running', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const { log } = setup(t);
  const jobs = createJobs({ log });
  let runs = 0;
  /** @type {AbortSignal | undefined} */
  let signal;
  let finish = () => {};
  jobs.every('tick', 100, async (context) => {
    runs++;
    signal = context.signal;
    await new Promise((resolve) => { finish = () => resolve(undefined); });
  });
  t.mock.timers.tick(1000);
  assert.equal(runs, 0, 'nothing runs before start()');
  jobs.start();
  jobs.start();
  t.mock.timers.tick(100);
  assert.equal(runs, 1);
  t.mock.timers.tick(500);
  assert.equal(runs, 1, 'still running, ticks are skipped');
  finish();
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(100);
  assert.equal(runs, 2);

  let stopped = false;
  const stopping = jobs.stopAll().then(() => { stopped = true; });
  assert.equal(signal?.aborted, true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(stopped, false, 'stopAll waits for running jobs');
  finish();
  await stopping;
  t.mock.timers.tick(1000);
  assert.equal(runs, 2);
  assert.equal((await jobs.runNow('tick')).ok, false, 'nothing starts after stopAll');
  assert.equal(runs, 2);
  await jobs.stopAll();
});

/* -------------------------------------------------------------------------------------------- settings */

test('settings: environment beats admin value beats default', (t) => {
  const { settings } = setup(t, { AI_MODEL: 'env-model', SMTP_HOST: 'mail.env.test' });
  assert.deepEqual(settings.effective('ai'), { baseUrl: '', apiKey: '', model: 'env-model' });
  settings.setMany({ 'ai.model': 'admin-model', 'ai.baseUrl': 'http://localhost:3001/v1/' });
  assert.deepEqual(settings.effective('ai'), { baseUrl: 'http://localhost:3001/v1', apiKey: '', model: 'env-model' });
  assert.equal(settings.get('ai.model'), 'admin-model');
  settings.set('ai.baseUrl', '');
  assert.equal(settings.effective('ai').baseUrl, '');
  assert.equal(settings.get('ai.baseUrl', 'none'), 'none');
  const whatsapp = settings.effective('whatsapp');
  assert.equal(whatsapp.driver, 'mock');
  assert.equal(whatsapp.cloudApiBase, 'https://graph.facebook.com');
  assert.throws(() => settings.effective(/** @type {any} */ ('nope')), /Unknown settings section/);
});

test('settings: an explicit environment value equal to the default still wins', (t) => {
  const { settings } = setup(t, { WHATSAPP_DRIVER: 'mock' });
  settings.set('whatsapp.driver', 'cloud');
  assert.equal(settings.effective('whatsapp').driver, 'mock');
});

test('settings: e-mail types and the TLS default that follows the port', (t) => {
  const { settings } = setup(t);
  assert.deepEqual([settings.effective('email').port, settings.effective('email').secure], [587, false]);
  settings.set('email.port', 465);
  assert.deepEqual([settings.effective('email').port, settings.effective('email').secure], [465, true]);
  settings.set('email.secure', false);
  assert.equal(settings.effective('email').secure, false);
});

test('settings: notifications start from the site configuration', (t) => {
  const { settings } = setup(t);
  assert.deepEqual(settings.effective('notifications'), {
    owner: { newVisitor: 'instant', chatStarted: true, interest: true, order: false, handoff: true },
    customer: { interestConfirmation: true, orderUpdates: true },
  });
  settings.setMany({ 'notifications.owner.newVisitor': 'off', 'notifications.owner.order': true });
  assert.equal(settings.effective('notifications').owner.newVisitor, 'off');
  assert.equal(settings.effective('notifications').owner.order, true);
});

test('settings: invalid values change nothing and name each field', (t) => {
  const { settings, changed, db } = setup(t);
  assert.throws(() => settings.setMany({
    'ai.model': 'fine', 'ai.baseUrl': 'nonsense', 'whatsapp.driver': 'fax', 'ai.basUrl': 'x', 'notifications.owner.order': 'yes',
    'email.host': { a: 1 }, constructor: 'x', 'internal.bad key': 1,
  }), (/** @type {any} */ err) => {
    assert.ok(err instanceof HttpError);
    assert.equal(err.status, 400);
    assert.deepEqual(Object.keys(err.fields ?? {}).sort(), [
      'ai.basUrl', 'ai.baseUrl', 'constructor', 'email.host', 'internal.bad key', 'notifications.owner.order', 'whatsapp.driver',
    ]);
    return true;
  });
  assert.equal(db.get('SELECT COUNT(*) AS n FROM settings')?.n, 0);
  assert.deepEqual(changed, []);
});

test('settings: one event per changed section, none without a change or for internal values', (t) => {
  const { settings, changed } = setup(t);
  settings.setMany({ 'ai.model': 'a', 'ai.apiKey': 'k', 'email.host': 'mail.test' });
  assert.deepEqual(changed, ['ai', 'email']);
  settings.setMany({ 'ai.model': 'a' });
  settings.set('internal.digest.lastSent', { at: 5 });
  assert.deepEqual(changed, ['ai', 'email']);
  assert.deepEqual(settings.get('internal.digest.lastSent'), { at: 5 });
});

test('settings: publicView masks secrets, tells the source, and a returned mask keeps the secret', (t) => {
  const { settings } = setup(t, { WA_CLOUD_ACCESS_TOKEN: 'EAAG-very-secret-token' });
  settings.set('ai.apiKey', 'sk-abcdef123456');
  settings.set('internal.ipSalt', 'salty');
  const view = settings.publicView();
  assert.deepEqual(view.ai.apiKey, { value: '••••3456', source: 'admin', secret: true, isSet: true });
  assert.deepEqual(view.whatsapp.cloudAccessToken, { value: '••••oken', source: 'environment', secret: true, isSet: true });
  assert.deepEqual(view.whatsapp.cloudAppSecret, { value: '', source: 'default', secret: true, isSet: false });
  assert.deepEqual(view.notifications['owner.newVisitor'], { value: 'instant', source: 'default', secret: false, isSet: true });
  const text = JSON.stringify(view);
  for (const secret of ['abcdef', 'very-secret', 'salty']) assert.ok(!text.includes(secret));
  settings.set('ai.apiKey', view.ai.apiKey.value);
  assert.equal(settings.effective('ai').apiKey, 'sk-abcdef123456');
});

test('settings: a stored value that is no longer valid falls back to the default', (t) => {
  const { settings, db } = setup(t);
  db.run("INSERT INTO settings (key, value, updated_at) VALUES ('whatsapp.driver', '\"pigeon\"', 1), ('email.port', '[1]', 1)");
  assert.equal(settings.effective('whatsapp').driver, 'mock');
  assert.equal(settings.effective('email').port, 587);
});
