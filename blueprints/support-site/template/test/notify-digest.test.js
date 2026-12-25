// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DAILY_KEY, DIGEST_KEY, renderDigest } from '../src/notify/digest.js';
import { createFakeClock, startTestApp } from './helpers.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const START = Date.UTC(2026, 0, 5, 10, 20);

/**
 * @param {import('node:test').TestContext} t
 * @param {{ settings?: Record<string, any>, at?: number, owner?: string }} [options]
 */
async function setUp(t, { settings = {}, at = START, owner = '+4915123456789' } = {}) {
  const clock = createFakeClock(at);
  const site = await startTestApp({
    clock, env: { PUBLIC_URL: 'https://shop.example', ...(owner ? { OWNER_WHATSAPP: owner } : {}) },
  });
  t.after(site.close);
  /** @type {any[]} */
  const sent = [];
  site.app.services.whatsapp = {
    enqueue: (/** @type {any} */ message) => sent.push(message) && { id: sent.length },
    status: () => ({ state: 'ready' }),
  };
  // Only the summaries matter here.
  site.app.settings.setMany({
    'notifications.owner.chatStarted': false, 'notifications.owner.interest': false, 'notifications.owner.order': false,
    'notifications.owner.handoff': false, ...settings,
  });
  let n = 0;
  return {
    site, clock,
    /** @param {string[]} types */
    emit(...types) {
      for (const type of types) {
        n++;
        site.app.bus.emit(type, {
          visitor: { id: `v${n}` }, conversation: { id: n }, message: { body: 'x' }, interest: { id: n },
          order: { id: n }, customer: null,
        });
      }
    },
    /** Run the job and return the texts it sent. */
    async run() {
      const result = await site.app.jobs.runNow('notify.digest');
      assert.equal(result.ok, true, JSON.stringify(result));
      return sent.splice(0).map((message) => {
        assert.equal(message.purpose, 'owner_alert');
        return message.text;
      });
    },
    alerts: () => sent.splice(0),
  };
}

test('renderDigest lists only what happened', () => {
  const none = { visitors: 0, chats: 0, interests: 0, orders: 0, handoffs: 0 };
  const options = { business: 'Shop', period: 'since 10:00', publicUrl: 'https://x.example' };
  assert.equal(renderDigest(none, options), null);
  assert.equal(renderDigest({ ...none, visitors: 3, orders: 1 }, { ...options, overflow: 2 }),
    'Shop: since 10:00\nNew visitors: 3\nNew orders: 1\nVisitors without an alert of their own: 2\n'
    + 'https://x.example/admin/#/overview');
});

test('digest: after the full hour, only with news, never twice', async (t) => {
  const s = await setUp(t);
  s.emit('visitor.new', 'visitor.new', 'chat.started', 'interest.created', 'order.created', 'chat.handoff');
  s.emit('wa.status');
  assert.deepEqual(await s.run(), [], 'the hour is not over');
  s.clock.set(Date.UTC(2026, 0, 5, 11, 1));
  const [text, ...others] = await s.run();
  assert.deepEqual(others, []);
  assert.match(text, /^Test Shop: since ./);
  assert.deepEqual(text.split('\n').slice(1), ['New visitors: 2', 'Chats started: 1', 'Asked for a person: 1',
    'New enquiries: 1', 'New orders: 1', 'https://shop.example/admin/#/overview']);
  assert.deepEqual(await s.run(), []);
  s.clock.advance(HOUR);
  assert.deepEqual(await s.run(), [], 'nothing happened');
  s.emit('order.created');
  s.clock.advance(HOUR);
  assert.match((await s.run())[0], /\nNew orders: 1\nhttps:/);
});

test('digest: continues at the same place after a restart', async (t) => {
  const first = await setUp(t);
  first.emit('visitor.new');
  first.clock.advance(HOUR);
  assert.equal((await first.run()).length, 1);
  first.emit('visitor.new', 'visitor.new');
  const boundary = first.site.app.settings.get(DIGEST_KEY, null);
  const events = first.site.app.db.all('SELECT * FROM event_log ORDER BY id');

  // A second app with the same records stands for the restarted one.
  const second = await setUp(t, { at: first.clock.now() + 5 * MINUTE });
  second.site.app.db.run('DELETE FROM event_log');
  for (const e of events) {
    second.site.app.db.run('INSERT INTO event_log (id, type, payload, ts) VALUES (?, ?, ?, ?)',
      e.id, e.type, e.payload, e.ts);
  }
  second.site.app.settings.set(DIGEST_KEY, boundary);
  assert.deepEqual(await second.run(), [], 'same hour');
  second.clock.advance(HOUR);
  assert.match((await second.run())[0], /\nNew visitors: 2\n/);
  assert.deepEqual(await second.run(), []);
});

test('digest: only in digest mode, or when instant alerts overflowed', async (t) => {
  for (const mode of ['off', 'instant']) {
    const s = await setUp(t, { settings: { 'notifications.owner.newVisitor': mode } });
    s.emit('visitor.new', 'order.created');
    s.alerts();
    s.clock.advance(HOUR);
    assert.deepEqual(await s.run(), [], mode);
  }
  const s = await setUp(t, { settings: { 'notifications.owner.newVisitor': 'instant' } });
  s.emit('visitor.new', 'visitor.new', 'visitor.new');
  assert.equal(s.alerts().length, 1);
  s.clock.advance(HOUR);
  assert.match((await s.run())[0], /\nNew visitors: 3\nVisitors without an alert of their own: 2\n/);
  s.emit('visitor.new');
  assert.equal(s.alerts().length, 1);
  s.clock.advance(HOUR);
  assert.deepEqual(await s.run(), [], 'the overflow was reported');
});

test('digest: a missing owner number is no error, and old news are not reported later', async (t) => {
  const s = await setUp(t, { owner: '' });
  s.emit('visitor.new');
  s.clock.advance(HOUR);
  assert.deepEqual(await s.run(), []);
  s.site.app.settings.set('whatsapp.ownerNumber', '+4915123456789');
  s.clock.advance(HOUR);
  assert.deepEqual(await s.run(), []);
  assert.deepEqual(s.site.errors(), []);
});

test('digest: a clock that is set back repeats nothing and loses nothing', async (t) => {
  const s = await setUp(t);
  s.emit('visitor.new');
  s.clock.advance(HOUR);
  assert.equal((await s.run()).length, 1);
  s.emit('order.created');
  s.clock.advance(-5 * HOUR);
  assert.deepEqual(await s.run(), []);
  s.clock.advance(HOUR);
  const [text] = await s.run();
  assert.match(text, /since .+\nNew orders: 1\n/);
});

/** Local time, because the hour is meant in the owner's time zone. @param {number} day @param {number} hour */
const local = (day, hour, minute = 0) => new Date(2026, 0, day, hour, minute).getTime();

test('daily summary at the chosen hour', async (t) => {
  const s = await setUp(t, { at: local(5, 14), settings: { 'notifications.owner.newVisitor': 'off' } });
  s.emit('visitor.new');
  s.clock.set(local(6, 10));
  assert.deepEqual(await s.run(), [], 'off by default');

  s.site.app.settings.set('notifications.dailySummaryHour', 9);
  assert.deepEqual(await s.run(), [], 'switched on after nine: tomorrow');
  s.emit('order.created');
  s.clock.set(local(7, 8, 59));
  assert.deepEqual(await s.run(), []);
  s.clock.set(local(7, 9, 4));
  const [text, ...others] = await s.run();
  assert.deepEqual(others, []);
  assert.match(text, /^Test Shop: daily summary\nNew orders: 1\nhttps:/);
  assert.deepEqual(await s.run(), []);
  s.clock.set(local(7, 23));
  assert.deepEqual(await s.run(), []);
  s.clock.set(local(8, 9));
  assert.deepEqual(await s.run(), [], 'nothing happened');
  s.emit('visitor.new');
  s.clock.set(local(9, 15)); // the computer was off at nine
  assert.match((await s.run())[0], /New visitors: 1/);

  s.site.app.settings.set('notifications.dailySummaryHour', null);
  await s.run();
  assert.equal(s.site.app.settings.get(DAILY_KEY, null), null);
});

test('daily summary: the hour is checked when it is saved, and nonsense in the database means off', async (t) => {
  const s = await setUp(t);
  const { settings, db } = s.site.app;
  const key = 'notifications.dailySummaryHour';
  const shown = () => settings.publicView().notifications.dailySummaryHour;
  assert.deepEqual(shown(), { value: null, source: 'default', secret: false, isSet: false });
  assert.equal('dailySummaryHour' in settings.effective('notifications'), false);
  for (const value of [24, -1, 9.5, 'nine', '-1', true, {}, [9]]) {
    assert.throws(() => settings.set(key, value), { status: 400 }, JSON.stringify(value));
    db.run('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, 1)', key, JSON.stringify(value));
    await s.run();
    assert.equal(settings.get(DAILY_KEY, null), null, JSON.stringify(value));
    settings.set(key, null);
  }
  settings.set(key, '0');
  assert.deepEqual(shown(), { value: 0, source: 'admin', secret: false, isSet: true });
  assert.equal(settings.effective('notifications').dailySummaryHour, 0);
  settings.set(key, '');
  assert.equal(shown().value, null);
});
