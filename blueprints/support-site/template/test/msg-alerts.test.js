// @ts-check
/** The three budgets for alerts to the owner (SPEC §7). */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  CHAT_ALERT_PAUSE_MS, CHAT_ALERTS_PER_DAY, CHAT_ALERTS_PER_WINDOW, CHAT_MESSAGES_PER_DAY, createAlertBudgets,
  HANDOFF_MESSAGES_PER_DAY, HANDOFFS_PER_DAY, HANDOFFS_PER_WINDOW, LEAD_ALERTS_PER_DAY, LEAD_MESSAGES_PER_DAY,
} from '../src/notify/alerts.js';
import { MISUNDERSTOOD_PER_HOUR } from '../src/notify/index.js';
import { createApp } from '../src/app.js';
import { OWNER, SHOP_CONFIG, startFakeGraph, startShop } from './fake-graph-api.js';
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

/* ------------------------------------------------------------------------------- a whole day of attack */

/**
 * The budgets alone, with a fast clock and without a site.
 * @param {number} [room]
 */
function budgetsAlone(room = 950) {
  const clock = createFakeClock();
  /** @type {any} */
  let state = null;
  /** @type {{ at: number, text: string }[]} */
  const sent = [];
  const send = (/** @type {{ text: string }} */ { text }) => sent.push({ at: clock.now(), text }) > 0;
  /** Conversations wait for ever; other queries find nothing. */
  const db = { get: () => undefined, all: () => [] };
  const app = /** @type {any} */ ({
    clock, db, log: createCollectingLogger([]), publicUrl: 'https://oak.example',
    settings: { get: () => state, set: (/** @type {string} */ _, /** @type {any} */ value) => {
      state = value;
    } },
  });
  const budgets = createAlertBudgets(app, { send, wanted: () => true, onListed: () => {}, room: () => room });
  return { clock, sent, budgets, alert: () => send({ text: 'single' }) };
}

/** Most messages in any 24 hours. @param {{ at: number }[]} sent */
const busiestDay = (sent) => Math.max(0, ...sent.map(({ at }, i) => (
  sent.slice(i).filter((later) => later.at < at + 24 * HOUR).length)));

test('hard bounds: whatever pattern somebody chooses, a day never has more messages than each budget allows', () => {
  // Seconds between two events, minutes of activity and minutes of silence, again and again for two days.
  const patterns = [[48, 60, 0], [300, 60, 0], [30, 30, 180], [30, 120, 181], [60, 10, 20], [30, 12, 30]];
  for (const [every, active, silent] of patterns) {
    const runs = { chat: budgetsAlone(), handoff: budgetsAlone(), lead: budgetsAlone() };
    for (const [name, { clock, budgets, alert }] of Object.entries(runs)) {
      const start = clock.now();
      let id = 0;
      let next = start;
      while (clock.now() < start + 48 * HOUR) {
        const minute = (clock.now() - start) / MINUTE;
        if (minute % (active + silent) < active && clock.now() >= next) {
          id++;
          next = clock.now() + every * 1000;
          if (name === 'chat') budgets.chat(alert, { lead: id });
          else if (name === 'handoff') budgets.handoff(id, alert);
          else budgets.lead('order', id, alert);
        }
        budgets.run();
        clock.advance(30_000);
      }
    }
    const pattern = `${every} s, ${active}/${silent} min`;
    const count = { chat: busiestDay(runs.chat.sent), handoff: busiestDay(runs.handoff.sent),
      lead: busiestDay(runs.lead.sent) };
    assert.ok(count.chat <= CHAT_MESSAGES_PER_DAY, `chats: ${count.chat} (${pattern})`);
    assert.ok(count.handoff <= HANDOFF_MESSAGES_PER_DAY, `hand-offs: ${count.handoff} (${pattern})`);
    assert.ok(count.lead <= LEAD_MESSAGES_PER_DAY, `orders: ${count.lead} (${pattern})`);
  }
});

test('while a flood lasts the bundles come less often, and after three quiet hours at once again', () => {
  const { clock, sent, budgets, alert } = budgetsAlone();
  const start = clock.now();
  for (let i = 0; i < HANDOFFS_PER_WINDOW; i++) budgets.handoff(10_000 + i, alert);
  sent.length = 0;
  for (let id = 1; clock.now() < start + 5 * HOUR; id++) {
    for (let k = 0; k < 13; k++) budgets.handoff(id * 100 + k, alert);
    clock.advance(MINUTE);
  }
  const bundles = sent.filter(({ text }) => text !== 'single').map(({ at }) => (at - start) / MINUTE);
  assert.deepEqual(bundles, [0, 10, 20, 30, 60, 90, 120, 180, 240]);
  assert.match(sent.filter(({ text }) => text !== 'single').at(-1)?.text ?? '', /at most one message every 60 minutes/);
  const singles = sent.filter(({ text }) => text === 'single').length;
  assert.ok(singles + HANDOFFS_PER_WINDOW <= HANDOFFS_PER_DAY, String(singles));
});

test('one visitor who asks for a person every 48 seconds cannot flood the phone; nobody is lost', async (t) => {
  const s = await startShop(t);
  s.app.settings.set('notifications.owner.chatStarted', false);
  const news = reader(s);
  for (let i = 0; i < 6 * 75; i++) {
    assert.equal((await s.visitor().post('talk to a person')).status, 200);
    s.clock.advance(48_000);
    if (i % 5 === 0) await bundles(s);
  }
  // A customer on WhatsApp among them comes first in the list.
  await s.visitor().form({ kind: 'quote' });
  const { conversationId: id } = await s.write('15550100200', 'talk to a person');
  s.clock.advance(HOUR);
  await bundles(s);
  const heard = news();
  assert.ok(heard.length <= HANDOFF_MESSAGES_PER_DAY, `${heard.length} messages in six hours`);
  assert.match(heard.at(-1) ?? '', new RegExp(`minutes\\.\\n#${id} on WhatsApp: `));
  const named = new Set(heard.flatMap((text) => [...text.matchAll(/inbox\/(\d+)/g)].map(([, n]) => Number(n))));
  const later = new Set(s.app.settings.get('internal.notify.flood', null).waiting);
  for (let chat = 1; chat <= 450; chat++) assert.ok(named.has(chat) || later.has(chat), `chat ${chat}`);
});

/* ----------------------------------------------------------------------------------- nothing is lost */

test('a wish with a number, noted in a chat during a pause, is in the list at its end', async (t) => {
  const s = await startShop(t, { env: { TRUST_PROXY: '1' } });
  s.app.settings.set('notifications.owner.newVisitor', 'off');
  for (let i = 0; i <= CHAT_ALERTS_PER_WINDOW; i++) await s.visitor().say('hello');
  const news = reader(s);
  news();
  const customer = (/** @type {number} */ i) => s.visitor(
    { 'user-agent': 'Mozilla/5.0 Firefox/140.0', 'x-forwarded-for': `203.0.113.${i}` });
  await customer(1).say('I want to order 20 tables, my number is +15559998877');
  await customer(2).say('I want to order a desk, my number is +15559998866');
  await customer(3).say('talk to a person');
  s.orders.updateInterest(2, { status: 'contacted' });
  assert.equal(news().length, 1, 'the hand-off');
  s.clock.advance(CHAT_ALERT_PAUSE_MS);
  await bundles(s);
  const [list, ...rest] = news();
  assert.match(list, /^1 new enquiry from a chat, 1 chat is still waiting for a person: /);
  assert.match(list, /\nNew enquiry #1: https:\/\/oak\.example\/admin\/#\/leads\/1\n#16: /);
  assert.deepEqual(rest, []);
  s.clock.advance(HOUR);
  await bundles(s);
  assert.deepEqual(news(), [], 'once');
});

test('in the long pause after 200 alerts in a day such wishes come with the hourly list', async (t) => {
  const s = await startShop(t);
  s.app.settings.set('internal.notify.flood', {
    chat: Array.from({ length: CHAT_ALERTS_PER_DAY }, () => s.clock.now() - HOUR),
  });
  const news = reader(s);
  await s.visitor().say('I want to order 20 tables, my number is +15559998877');
  await bundles(s);
  const texts = news();
  assert.match(texts[0], /are paused for 23 hours/);
  assert.match(texts[1], /^1 more order or enquiry:\nNew enquiry #1: /);
  assert.equal(texts.length, 2);
});

test('bundles are as long as what arrives in one piece: outside the 24-hour window everybody is named', async (t) => {
  const graph = await startFakeGraph();
  t.after(graph.close);
  const s = await startShop(t, {
    fetch: globalThis.fetch, env: { ...graph.env, WA_CLOUD_TEMPLATE_OWNER: 'owner_alert', TRUST_PROXY: '1' },
  });
  s.app.settings.set('notifications.owner.chatStarted', false);
  for (let i = 1; i <= 40; i++) {
    await s.visitor({ 'user-agent': 'Mozilla/5.0 Firefox/140.0', 'x-forwarded-for': `203.0.113.${i}` })
      .say('talk to a person');
  }
  const now = s.clock.now();
  const flood = s.app.settings.get('internal.notify.flood', null);
  const leads = Array(LEAD_ALERTS_PER_DAY).fill(now);
  s.app.settings.set('internal.notify.flood', { ...flood, leads, heldSentAt: now });
  const orders = Array.from({ length: 30 }, () => orderFrom(s));
  for (let i = 0; i < 20; i++) {
    s.clock.advance(10 * MINUTE);
    await bundles(s);
    await s.drain();
  }
  const texts = graph.messages().map((m) => String(m.template.components[0].parameters[0].text));
  assert.ok(texts.every((text) => text.length <= 950 && !text.startsWith('#')), 'each list is one message');
  const all = `${texts.join('\n')}\n`;
  for (let id = 1; id <= 40; id++) assert.match(all, new RegExp(`inbox/${id}\\s`), `chat ${id}`);
  for (const { code } of orders) assert.ok(all.includes(s.orders.formatCode(code)));
  assert.deepEqual(s.site.errors(), []);
});

test('a clock that is set back does not keep the alerts about new chats off', async (t) => {
  for (const hours of [2, 72]) {
    const s = await startShop(t);
    for (let i = 0; i <= CHAT_ALERTS_PER_WINDOW; i++) await s.visitor().say('hello');
    const news = reader(s);
    news();
    s.clock.set(s.clock.now() - hours * HOUR);
    await s.visitor().say('hello');
    assert.match(news()[0], /^New chat #/, `${hours} hours`);
  }
});

test('pictures and voice messages from the owner’s phone are not answered without end either', async (t) => {
  const s = await startShop(t);
  for (let i = 0; i < 30; i++) {
    await s.whatsapp.handleInbound({ from: OWNER, text: '', kind: 'audio', providerId: `a${i}` });
    s.clock.advance(6000);
  }
  assert.equal(s.alerts().length, MISUNDERSTOOD_PER_HOUR);
  await s.write(OWNER, 'orders');
  assert.equal(s.alerts().at(-1), 'There are no open orders.');
});
