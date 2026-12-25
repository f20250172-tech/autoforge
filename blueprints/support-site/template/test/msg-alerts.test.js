// @ts-check
/** The three budgets for alerts to the owner, and the ceiling for confirmations to customers (SPEC §7). */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  CHAT_ALERT_PAUSE_MS, CHAT_ALERTS_PER_WINDOW, CONFIRMATIONS_PER_DAY, CONFIRMATIONS_PER_HOUR, HANDOFFS_PER_WINDOW,
  LEAD_ALERTS_PER_DAY,
} from '../src/notify/alerts.js';
import { MISUNDERSTOOD_PER_HOUR } from '../src/notify/index.js';
import { createApp } from '../src/app.js';
import { OWNER, SHOP_CONFIG, startShop } from './fake-graph-api.js';
import { ADMIN, createCollectingLogger, createFakeClock, FAST_COST, removeDir, tempDir } from './helpers.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** Texts the owner got since the last call. @param {Awaited<ReturnType<typeof startShop>>} s */
function reader(s) {
  let seen = 0;
  return () => {
    const rows = s.db.all(
      "SELECT id, body FROM wa_messages WHERE purpose = 'owner_alert' AND id > ? ORDER BY id", seen,
    );
    seen = rows.at(-1)?.id ?? seen;
    return rows.map((row) => String(row.body));
  };
}

/** @param {Awaited<ReturnType<typeof startShop>>} s */
const bundles = (s) => s.app.jobs.runNow('notify.bundles');

/** @param {Awaited<ReturnType<typeof startShop>>} s @param {string} [phone] @param {string} [by] */
const orderFrom = (s, phone = '+15550100200', by = 'system') => s.orders.createOrder({
  customerId: s.customers.upsertByContact({ name: 'Ann', phone, waOptIn: true, source: 'admin' }, { trusted: true }).id,
  title: 'Oak table', by,
});

test('wishes from chats cannot use up the alerts about orders and people who wait', async (t) => {
  const s = await startShop(t, { env: { TRUST_PROXY: '1' } });
  const news = reader(s);
  for (let i = 0; i < 60; i++) {
    await s.visitor().say(`I want to buy a table, my number is +1555030${1000 + i}`);
    s.clock.advance(3100);
  }
  const flood = news();
  assert.ok(flood.length <= CHAT_ALERTS_PER_WINDOW + 1, `${flood.length} alerts`);
  assert.equal(flood.filter((text) => /alerts about new chats are paused/.test(text)).length, 1);

  const customer = s.visitor({ 'user-agent': 'Mozilla/5.0 Firefox/140.0', 'x-forwarded-for': '203.0.113.9' });
  const { orderCode } = (await customer.form({ kind: 'order', phone: '+15559990000' })).json;
  await s.visitor().say('talk to a person');
  const heard = news().join('\n');
  assert.match(heard, new RegExp(`New order ${orderCode}`));
  assert.match(heard, /Someone wants a person/);
});

test('every hand-off reaches the owner: the first ones one by one, the others together with links', async (t) => {
  const s = await startShop(t, { env: { TRUST_PROXY: '1' } });
  s.app.settings.set('notifications.owner.chatStarted', false);
  const news = reader(s);
  const ask = async (/** @type {number} */ i) => {
    const visitor = s.visitor({ 'user-agent': 'Mozilla/5.0 Firefox/140.0', 'x-forwarded-for': `203.0.113.${i}` });
    await visitor.say('talk to a person');
    return visitor;
  };
  for (let i = 1; i <= HANDOFFS_PER_WINDOW; i++) await ask(i);
  assert.equal(news().filter((text) => /^Someone wants a person/.test(text)).length, HANDOFFS_PER_WINDOW);

  await ask(13);
  const [first, ...rest] = news();
  assert.match(first, /^1 chat is waiting for a person: .*\n[^]*#13: https:\/\/oak\.example\/admin\/#\/inbox\/13/);
  assert.deepEqual(rest, []);
  const fourteen = await ask(14);
  await ask(15);
  await ask(16);
  assert.deepEqual(news(), [], 'at most one bundle in ten minutes');
  assert.doesNotMatch(JSON.stringify(s.app.settings.get('internal.notify.flood', null)), /Ann|555|person/);

  // Somebody answers one of them in the meantime; that one waits no longer.
  await s.chat.sendAdminMessage(15, 'Hello!');
  s.clock.advance(10 * MINUTE);
  await bundles(s);
  const [second, ...none] = news();
  assert.match(second, /^2 chats are waiting for a person/);
  assert.match(second, /inbox\/14\n.*inbox\/16/);
  assert.doesNotMatch(second, /inbox\/15/);
  assert.deepEqual(none, []);

  await fourteen.say('Hello?');
  assert.deepEqual(news(), [], 'the list was the reminder');
  s.clock.advance(10 * MINUTE);
  await fourteen.say('Hello??');
  assert.match(news()[0], /^New message in chat #14, waiting for you/);
  assert.deepEqual(s.site.errors(), []);
});

test('one conversation counts once, however often its visitor writes', async (t) => {
  const s = await startShop(t);
  s.app.settings.set('notifications.owner.chatStarted', false);
  const news = reader(s);
  const v = s.visitor();
  await v.say('talk to a person');
  s.clock.advance(MINUTE);
  await v.say('Hello?');
  assert.equal(news().length, 2, 'the hand-off and a reminder');
  assert.equal(s.app.settings.get('internal.notify.flood', null).handoffs.length, 1);
});

test('when the pause ends, one message lists who still waits', async (t) => {
  const s = await startShop(t, { env: { TRUST_PROXY: '1' } });
  const news = reader(s);
  for (let i = 1; i <= CHAT_ALERTS_PER_WINDOW + 2; i++) {
    const visitor = s.visitor({ 'user-agent': 'Mozilla/5.0 Firefox/140.0', 'x-forwarded-for': `203.0.113.${i}` });
    await visitor.say(i <= 2 ? 'talk to a person' : 'hello');
  }
  assert.equal(news().filter((text) => /are paused for 30 minutes/.test(text)).length, 1);
  s.clock.advance(CHAT_ALERT_PAUSE_MS - 1);
  await bundles(s);
  assert.deepEqual(news(), []);
  s.clock.advance(1);
  await bundles(s);
  const [list, ...rest] = news();
  assert.match(list, /^2 chats are still waiting for a person[^]*#1: .*inbox\/1\n#2: .*inbox\/2$/);
  assert.deepEqual(rest, []);
  await bundles(s);
  assert.deepEqual(news(), [], 'once');
});

test('a restart loses neither the pause nor the people and orders that wait for a bundle', async (t) => {
  const dataDir = tempDir();
  t.after(() => removeDir(dataDir));
  const clock = createFakeClock();
  /** @param {(app: import('../src/app.js').App) => void | Promise<void>} use @returns {Promise<string[]>} new alerts */
  const run = async (use) => {
    const app = await createApp({
      dataDir, config: SHOP_CONFIG, clock, port: 0, host: '127.0.0.1', passwordCost: FAST_COST,
      logger: createCollectingLogger([]),
      env: { ADMIN_PASSWORD: ADMIN.password, OWNER_WHATSAPP: `+${OWNER}`, PUBLIC_URL: 'https://oak.example' },
    });
    const last = app.db.get('SELECT coalesce(max(id), 0) AS id FROM wa_messages')?.id ?? 0;
    await app.start();
    try {
      await use(app);
      return app.db.all("SELECT body FROM wa_messages WHERE purpose = 'owner_alert' AND id > ? ORDER BY id", last)
        .map((row) => String(row.body));
    } finally {
      await app.stop();
    }
  };
  await run(async (app) => {
    const { chat, customers, orders } = app.services;
    for (let i = 0; i < HANDOFFS_PER_WINDOW + 3; i++) {
      app.db.run("INSERT INTO visitors (id, first_seen, last_seen) VALUES (?, 1, 1)", `v${i}`);
      const { id } = chat.getOrCreateWebConversation({ id: `v${i}`, customer_id: null });
      await chat.handleInbound({ conversationId: id, text: 'talk to a person' });
    }
    const state = app.settings.get('internal.notify.flood', null);
    assert.equal(state.waiting.length, 2, 'the first of the three was sent as a bundle of its own');
    app.settings.set('internal.notify.flood', {
      ...state, leads: Array(LEAD_ALERTS_PER_DAY).fill(clock.now()), heldSentAt: clock.now(),
    });
    const { id } = customers.upsertByContact({ phone: '+15550100200', source: 'admin' });
    orders.createOrder({ customerId: id, title: 'x' });
  });
  clock.advance(10 * MINUTE);
  const [waiting, ...none] = await run(async (app) => void await app.jobs.runNow('notify.bundles'));
  assert.match(waiting, /^2 chats are waiting for a person[^]*#14: [^]*#15: /);
  assert.deepEqual(none, []);
  clock.advance(HOUR);
  const later = await run(async (app) => void await app.jobs.runNow('notify.bundles'));
  assert.equal(later.filter((text) => /^15 chats are still waiting/.test(text)).length, 1, 'the end of the pause');
  assert.equal(later.filter((text) => /^1 more order or enquiry:\nNew order /.test(text)).length, 1);
});

test('orders beyond the daily allowance come together once an hour, with code and link', async (t) => {
  const s = await startShop(t);
  const now = s.clock.now();
  s.app.settings.set('internal.notify.flood', { leads: Array(LEAD_ALERTS_PER_DAY - 1).fill(now) });
  const news = reader(s);
  orderFrom(s);
  assert.match(news()[0], /^New order /, 'the last one with an alert of its own');
  const first = orderFrom(s);
  assert.ok(news()[0].includes(`${s.orders.formatCode(first.code)}: https://oak.example/admin/#/orders/${first.id}`));
  const held = [orderFrom(s), orderFrom(s)];
  await s.visitor().form({ kind: 'quote', phone: '+15559990001' });
  s.clock.advance(HOUR - 1);
  await bundles(s);
  assert.deepEqual(news(), []);
  s.clock.advance(1);
  await bundles(s);
  const [bundle, ...rest] = news();
  assert.deepEqual(rest, []);
  assert.match(bundle, /^3 more orders and enquiries/);
  for (const { id, code } of held) {
    assert.ok(bundle.includes(`${s.orders.formatCode(code)}: https://oak.example/admin/#/orders/${id}`));
  }
  assert.match(bundle, /New enquiry #1: https:\/\/oak\.example\/admin\/#\/leads\/1/);
  s.clock.advance(HOUR);
  await bundles(s);
  assert.deepEqual(news(), []);
});

test('a bundle that is too long for one message goes on in the next one', async (t) => {
  const s = await startShop(t);
  const now = s.clock.now();
  s.app.settings.set('internal.notify.flood', { leads: Array(LEAD_ALERTS_PER_DAY).fill(now), heldSentAt: now });
  const orders = Array.from({ length: 90 }, () => orderFrom(s));
  const news = reader(s);
  let text = '';
  for (let i = 0; i < 4; i++) {
    s.clock.advance(HOUR);
    await bundles(s);
    const got = news();
    assert.ok(got.every((message) => message.length <= 4096));
    text += got.join('\n');
  }
  for (const { code } of orders) assert.equal(text.split(s.orders.formatCode(code)).length, 2, 'listed exactly once');
});

test('confirmations to customers have a ceiling for the whole site; status updates have none', async (t) => {
  const s = await startShop(t);
  const updates = () => s.count("wa_messages WHERE purpose = 'customer_update'");
  const orders = [];
  for (let i = 0; i < CONFIRMATIONS_PER_HOUR + 5; i++) orders.push(orderFrom(s, `+1555020${1000 + i}`));
  assert.equal(updates(), CONFIRMATIONS_PER_HOUR);
  assert.equal(s.site.logs.filter((entry) => /confirmation to a customer was held back/.test(entry.message)).length, 5);
  s.orders.setStatus(orders.at(-1)?.id ?? 0, 'ready');
  assert.equal(updates(), CONFIRMATIONS_PER_HOUR + 1, 'an update about an order');
  orderFrom(s, '+15550209999', 'admin');
  assert.equal(updates(), CONFIRMATIONS_PER_HOUR + 2, 'an order the team entered itself');

  const news = reader(s);
  news();
  s.clock.advance(HOUR);
  await s.app.jobs.runNow('notify.digest');
  assert.match(news().join('\n'), /Confirmations to customers held back, because there were too many: 5/);
  s.clock.advance(HOUR);
  await s.app.jobs.runNow('notify.digest');
  assert.doesNotMatch(news().join('\n'), /held back/, 'reported once');

  s.app.settings.set('internal.notify.confirmations', {
    times: Array(CONFIRMATIONS_PER_DAY).fill(s.clock.now() - 2 * HOUR), held: 0,
  });
  const before = updates();
  orderFrom(s, '+15550300000');
  assert.equal(updates(), before, 'the limit of the day');
});

test('held-back confirmations are reported although summaries are off', async (t) => {
  const s = await startShop(t);
  s.app.settings.set('notifications.owner.newVisitor', 'off');
  s.app.settings.set('internal.notify.confirmations', { times: [], held: 3 });
  s.clock.advance(HOUR);
  const news = reader(s);
  await s.app.jobs.runNow('notify.digest');
  assert.match(news()[0], /held back, because there were too many: 3/);
});

test('an away message on the owner’s own phone does not start an endless exchange', async (t) => {
  const s = await startShop(t);
  for (let i = 0; i < 30; i++) {
    await s.write(OWNER, 'I am driving and will answer later.');
    s.clock.advance(6000);
  }
  assert.equal(s.alerts().length, MISUNDERSTOOD_PER_HOUR);
  await s.write(OWNER, 'orders');
  assert.equal(s.alerts().at(-1), 'There are no open orders.', 'commands still work');
});
