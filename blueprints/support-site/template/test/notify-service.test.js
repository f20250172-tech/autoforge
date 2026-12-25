// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CHAT_ALERT_PAUSE_MS, CHAT_ALERTS_PER_WINDOW, EMAIL_ATTEMPTS, OWNER_ALERTS_PER_DAY } from '../src/notify/index.js';
import { SmtpError } from '../src/email/smtp.js';
import { startTestApp, waitUntil } from './helpers.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const OWNER = '+49 151 23456789';

const customer = {
  id: 3, name: 'Jane', phone: '15550100200', wa_user_id: null, email: null, wa_opt_in: 1, anonymized_at: null,
};
const conversation = { id: 12, channel: 'web', mode: 'ai', customer_id: null };
const order = { id: 9, code: 'ABCD2345', title: 'Oak table', amount: null, currency: 'USD', status: 'received' };
const interest = { id: 5, kind: 'quote', offering_name: 'Tables', message: 'For six' };
const question = { id: 1, direction: 'in', sender: 'visitor', body: 'Do you deliver?' };

/**
 * @param {import('node:test').TestContext} t
 * @param {{ settings?: Record<string, any>, env?: Record<string, string>, owner?: string }} [options]
 */
async function setUp(t, { settings = {}, env = {}, owner = OWNER } = {}) {
  const site = await startTestApp({
    clock: true, env: { PUBLIC_URL: 'https://shop.example', ...(owner ? { OWNER_WHATSAPP: owner } : {}), ...env },
  });
  t.after(site.close);
  /** @type {any[]} */
  const sent = [];
  const whatsapp = {
    enqueue: (/** @type {any} */ message) => sent.push(message) && { id: 1000 + sent.length, ...message },
    status: () => ({ state: 'ready' }),
  };
  site.app.services.whatsapp = whatsapp;
  site.app.services.customers = { get: (/** @type {number} */ id) => (id === 3 ? customer : null) };
  if (Object.keys(settings).length > 0) site.app.settings.setMany(settings);
  const { bus } = site.app;
  return {
    site, sent, whatsapp,
    emit: (/** @type {string} */ type, /** @type {any} */ payload) => bus.emit(type, payload),
    owner: () => sent.filter((m) => m.purpose === 'owner_alert'),
    customer: () => sent.filter((m) => m.purpose === 'customer_update'),
    /** What was sent since the last call. */
    take: () => sent.splice(0),
    visitor: (/** @type {string} */ id) => bus.emit('visitor.new', { visitor: { id, landing_path: '/' } }),
  };
}

/** Replaces the e-mail service. @param {import('./helpers.js').TestSite} site */
function fakeEmail(site) {
  const fake = {
    /** @type {any[]} */ sent: [],
    /** @type {((email: any) => void) | null} */ problem: null,
    on: true,
    enabled: () => fake.on,
    async send(/** @type {any} */ { signal: _, ...email }) {
      fake.problem?.(email);
      fake.sent.push(email);
    },
  };
  site.app.services.email = fake;
  site.app.settings.set('email.ownerEmail', 'owner@example.com');
  return fake;
}

/** Every row of the table in SPEC §7 that is not about visitors: event, payload, expected messages, switches. */
const ROWS = /** @type {const} */ ([
  { type: 'chat.started', payload: { conversation, message: question }, related: { type: 'conversation', id: 12 },
    owner: 'notifications.owner.chatStarted', customer: null, text: /"Do you deliver\?"[^]*\/admin\/#\/inbox\/12$/ },
  { type: 'chat.handoff', payload: { conversation, reason: 'requested' }, related: { type: 'conversation', id: 12 },
    owner: 'notifications.owner.handoff', customer: null, text: /wants a person[^]*\/admin\/#\/inbox\/12$/ },
  { type: 'interest.created', payload: { interest, customer }, related: { type: 'interest', id: 5 },
    owner: 'notifications.owner.interest', customer: 'notifications.customer.interestConfirmation',
    text: /Jane\nPhone: \+15550100200\nAbout: Tables\n"For six"\n/ },
  { type: 'order.created', payload: { order, customer }, related: { type: 'order', id: 9 },
    owner: 'notifications.owner.order', customer: 'notifications.customer.orderUpdates', text: /New order ABCD-2345/ },
  { type: 'order.status',
    payload: { order: { ...order, status: 'ready' }, customer, previous: 'confirmed', note: 'Hi' },
    related: { type: 'order', id: 9 }, owner: null, customer: 'notifications.customer.orderUpdates', text: null },
]);

for (const row of ROWS) {
  test(`${row.type}: the right messages to the right people, once`, async (t) => {
    const s = await setUp(t);
    s.emit(row.type, row.payload);
    assert.equal(s.owner().length, row.owner ? 1 : 0);
    assert.equal(s.customer().length, row.customer ? 1 : 0);
    if (row.owner) {
      const { text, ...rest } = s.owner()[0];
      assert.deepEqual(rest, { to: OWNER, purpose: 'owner_alert', related: row.related });
      assert.match(text, /** @type {RegExp} */ (row.text));
    }
    if (row.customer) {
      const { text, ...rest } = s.customer()[0];
      assert.deepEqual(rest, { to: '15550100200', purpose: 'customer_update', related: row.related });
      if (row.type.startsWith('order')) assert.ok(text.endsWith('https://shop.example/track?code=ABCD-2345'));
    }
    s.take();
    s.emit(row.type, row.payload);
    assert.deepEqual(s.take(), [], 'the same event again');
    assert.deepEqual(s.site.errors(), []);
  });

  test(`${row.type}: switches, missing owner number and missing consent`, async (t) => {
    const off = await setUp(t, {
      settings: Object.fromEntries([row.owner, row.customer].filter((key) => key !== null).map((key) => [key, false])),
    });
    off.emit(row.type, row.payload);
    assert.deepEqual(off.take(), []);

    const nobody = await setUp(t, { owner: '' });
    nobody.emit(row.type, row.payload);
    assert.equal(nobody.owner().length, 0);
    assert.equal(nobody.customer().length, row.customer ? 1 : 0);
    assert.deepEqual(nobody.site.logs.filter((entry) => entry.level !== 'info' && entry.level !== 'debug'), []);

    if (!row.customer) return;
    for (const change of [{ wa_opt_in: 0 }, { phone: null }, { anonymized_at: 5 }]) {
      const s = await setUp(t);
      s.emit(row.type, { ...row.payload, customer: { ...customer, ...change } });
      assert.equal(s.customer().length, 0, JSON.stringify(change));
      assert.equal(s.owner().length, row.owner ? 1 : 0);
    }
    const byId = await setUp(t);
    byId.emit(row.type, { ...row.payload, customer: { ...customer, phone: null, wa_user_id: 'US.123' } });
    assert.equal(byId.customer()[0].userId, 'US.123');
    assert.equal(byId.customer()[0].to, undefined);
  });
}

test('order.status: notifyCustomer false is respected; going back and forth is news, repeating is not', async (t) => {
  const s = await setUp(t);
  /** @param {string} status @param {Record<string, any>} [more] */
  const change = (status, more = {}) => {
    const event = { order: { ...order, status }, customer, previous: 'x', note: '', notifyCustomer: true };
    s.emit('order.status', { ...event, ...more });
    return s.take().length;
  };
  assert.equal(change('ready', { notifyCustomer: false }), 0);
  assert.equal(change('ready'), 1);
  assert.equal(change('ready'), 0);
  assert.equal(change('ready', { note: 'Open until six' }), 1);
  assert.equal(change('in_progress'), 1);
  assert.equal(change('ready'), 1);
  assert.equal(change('cancelled'), 1);
});

test('the same event is recognised after a restart, unless the first message could not be delivered', async (t) => {
  const first = await setUp(t);
  first.emit('order.created', { order, customer });
  assert.equal(first.take().length, 2);
  const remembered = first.site.app.settings.get('internal.notify.sent', null);
  assert.doesNotMatch(JSON.stringify(remembered), /Jane|15550100200|Oak/);

  const second = await setUp(t);
  second.site.app.settings.set('internal.notify.sent', remembered);
  second.emit('order.created', { order, customer });
  assert.equal(second.take().length, 0);

  const third = await setUp(t);
  third.site.app.settings.set('internal.notify.sent', remembered);
  // Message 1002 was the one to the customer.
  third.site.app.db.run("INSERT INTO wa_messages (id, direction, phone, body, purpose, status, created_at, updated_at) "
    + "VALUES (1002, 'out', '15550100200', 'x', 'customer_update', 'failed', 1, 1)");
  third.emit('order.created', { order, customer });
  assert.deepEqual(third.take().map((m) => m.purpose), ['customer_update']);
});

test('a second hand-off later in the same conversation is a new alert', async (t) => {
  const s = await setUp(t);
  const payload = { conversation, reason: 'requested' };
  s.emit('chat.handoff', payload);
  s.emit('chat.handoff', payload);
  assert.equal(s.take().length, 1);
  s.site.clock.advance(5 * MINUTE);
  s.emit('chat.handoff', payload);
  assert.equal(s.take().length, 1);
});

test('chat alerts name the customer when the conversation belongs to one', async (t) => {
  const s = await setUp(t);
  s.emit('chat.started', { conversation: { ...conversation, customer_id: 3 }, message: question });
  assert.match(s.take()[0].text, /From: Jane, \+15550100200\n/);
});

test('human mode: one reminder per conversation in ten minutes', async (t) => {
  const s = await setUp(t);
  const human = { ...conversation, mode: 'human' };
  /** @param {number} id @param {Record<string, any>} [message] */
  const say = async (id, message = question) => {
    s.emit('chat.message', { conversation: { ...human, id }, message });
    await s.site.app.bus.idle();
    return s.take().length;
  };
  s.emit('chat.message', { conversation, message: question });
  await s.site.app.bus.idle();
  assert.equal(s.take().length, 0, 'the bot answers this one');
  assert.equal(await say(1, { ...question, direction: 'out', sender: 'admin' }), 0);
  assert.equal(await say(1), 1);
  assert.equal(await say(1), 0);
  assert.equal(await say(2), 1, 'another conversation');
  s.site.clock.advance(10 * MINUTE - 1);
  assert.equal(await say(1, { ...question, body: 'Hello?' }), 0);
  s.site.clock.advance(1);
  assert.equal(await say(1), 1);

  // The hand-off alert just told the owner; an answer to it a little later is worth a message.
  s.emit('chat.handoff', { conversation: { ...human, id: 3 }, reason: '' });
  assert.equal(s.take().length, 1);
  assert.equal(await say(3), 0);
  s.site.clock.advance(MINUTE);
  assert.equal(await say(3), 1);

  s.site.app.settings.set('notifications.owner.handoff', false);
  assert.equal(await say(4), 0);
});

test('human mode: the reminder also goes out by e-mail, as rarely', async (t) => {
  const s = await setUp(t, { owner: '' });
  const email = fakeEmail(s.site);
  const human = { ...conversation, mode: 'human' };
  for (const minutes of [0, 9, 10]) {
    s.emit('chat.message', { conversation: human, message: question });
    s.site.clock.advance(minutes === 0 ? 9 * MINUTE : MINUTE);
  }
  await waitUntil(() => email.sent.length === 2);
  await s.site.app.jobs.runNow('notify.emails');
  assert.deepEqual(email.sent.map(({ subject }) => subject),
    Array(2).fill('New message in chat #12, waiting for you – Test Shop'));
  assert.deepEqual(s.take(), []);
});

test('a burst of chats: the first alerts, one notice, then quiet until the pause is over; other news still arrive', async (t) => {
  const s = await setUp(t);
  /** @param {number} id */
  const start = (id) => s.emit('chat.started', { conversation: { ...conversation, id }, message: question });
  for (let id = 1; id <= CHAT_ALERTS_PER_WINDOW; id++) start(id);
  assert.equal(s.take().length, CHAT_ALERTS_PER_WINDOW);

  start(100);
  const [notice, ...rest] = s.take();
  assert.match(notice.text, /alerts about chats are paused for 30 minutes\. Nothing is lost: https:\/\/shop\.example\/admin\/#\/inbox$/);
  assert.equal(notice.purpose, 'owner_alert');
  assert.deepEqual(rest, []);
  for (let id = 101; id <= 140; id++) start(id);
  s.emit('chat.handoff', { conversation: { ...conversation, id: 3 }, reason: 'requested' });
  assert.deepEqual(s.take(), [], 'no further message while paused, not even a second notice');
  assert.equal(s.site.logs.filter((entry) => entry.level === 'warn').length > 0, true);

  // An order is no chat alert: it still reaches the owner.
  s.emit('order.created', { order, customer });
  assert.equal(s.owner().length, 1);
  s.take();

  s.site.clock.advance(CHAT_ALERT_PAUSE_MS - 1);
  start(200);
  assert.deepEqual(s.take(), []);
  s.site.clock.advance(1);
  start(201);
  assert.match(s.take()[0].text, /^New chat #201/);
  assert.deepEqual(s.site.errors(), []);
});

test('the pause for chat alerts survives a restart', async (t) => {
  const first = await setUp(t);
  for (let id = 1; id <= CHAT_ALERTS_PER_WINDOW + 1; id++) {
    first.emit('chat.started', { conversation: { ...conversation, id }, message: question });
  }
  assert.equal(first.take().length, CHAT_ALERTS_PER_WINDOW + 1);
  const saved = first.site.app.settings.get('internal.notify.flood', null);
  assert.equal(saved.chat.length, CHAT_ALERTS_PER_WINDOW);
  assert.ok(saved.chatPausedUntil > first.site.clock.now());
  assert.doesNotMatch(JSON.stringify(saved), /Jane|15550100200|deliver/, 'only times are stored');
});

test('no more than a fixed number of alerts in 24 hours, with one notice', async (t) => {
  const s = await setUp(t);
  for (let id = 1; id <= OWNER_ALERTS_PER_DAY; id++) {
    s.emit('order.created', { order: { ...order, id, code: `ABCD${String(2000 + id)}` }, customer: { ...customer, wa_opt_in: 0 } });
    s.site.clock.advance(MINUTE);
  }
  assert.equal(s.take().length, OWNER_ALERTS_PER_DAY);
  s.emit('order.created', { order: { ...order, id: 9001 }, customer: { ...customer, wa_opt_in: 0 } });
  s.emit('order.created', { order: { ...order, id: 9002 }, customer: { ...customer, wa_opt_in: 0 } });
  const held = s.take();
  assert.equal(held.length, 1);
  assert.match(held[0].text, /^More than 200 alerts were sent in 24 hours/);

  // A day after the first alerts the oldest ones no longer count.
  s.site.clock.advance(24 * HOUR - OWNER_ALERTS_PER_DAY * MINUTE + MINUTE);
  s.emit('order.created', { order: { ...order, id: 9003 }, customer: { ...customer, wa_opt_in: 0 } });
  assert.match(s.take()[0].text, /^New order/);
});

test('interest.created of kind order: silent for the form, whose order is announced, but not for a chat', async (t) => {
  const s = await setUp(t);
  s.emit('interest.created', { interest: { ...interest, kind: 'order', source_channel: 'web_form' }, customer });
  s.emit('interest.created', { interest: { ...interest, id: 6, kind: 'order' }, customer });
  assert.deepEqual(s.take(), []);
  for (const [id, channel] of [[7, 'web_chat'], [8, 'whatsapp']]) {
    s.emit('interest.created', { interest: { ...interest, id, kind: 'order', source_channel: channel }, customer });
    assert.deepEqual(s.take().map((m) => m.purpose), ['owner_alert', 'customer_update'], String(channel));
  }
});

test('visitor.new: off and digest send nothing at once', async (t) => {
  for (const mode of ['off', 'digest']) {
    const s = await setUp(t, { settings: { 'notifications.owner.newVisitor': mode } });
    s.visitor('a');
    assert.deepEqual(s.take(), []);
  }
});

test('visitor.new instant: once per visitor, at most one a minute and 30 a day, also after a restart', async (t) => {
  const settings = { 'notifications.owner.newVisitor': 'instant' };
  const s = await setUp(t, { settings });
  const saved = () => s.site.app.settings.get('internal.notify.visitors', null);
  s.visitor('a');
  assert.match(s.take()[0].text, /^New visitor on Test Shop\nPage: \//);
  s.site.clock.advance(MINUTE - 1);
  s.visitor('b');
  s.visitor('b');
  s.visitor('a');
  assert.equal(s.take().length, 0);
  assert.equal(saved().overflow, 1);
  s.site.clock.advance(1);
  s.visitor('b'); // too late for an alert of its own: it is in the digest already
  assert.equal(s.take().length, 0);

  for (let i = 0; i < 40; i++) {
    s.site.clock.advance(MINUTE);
    s.visitor(`c${i}`);
  }
  assert.equal(s.take().length, 29);
  assert.equal(saved().overflow, 12);

  const again = await setUp(t, { settings });
  again.site.clock.set(s.site.clock.now());
  again.site.app.settings.set('internal.notify.visitors', saved());
  again.visitor('new');
  assert.equal(again.take().length, 0);
  again.site.clock.advance(24 * HOUR);
  again.visitor('tomorrow');
  assert.equal(again.take().length, 1);
});

test('visitor.new instant without any way to reach the owner counts nothing', async (t) => {
  const s = await setUp(t, { owner: '', settings: { 'notifications.owner.newVisitor': 'instant' } });
  s.visitor('a');
  s.visitor('b');
  assert.equal(s.site.app.settings.get('internal.notify.visitors', null), null);
});

test('problems are logged and never reach the emitter or the other recipient', async (t) => {
  const s = await setUp(t);
  const { enqueue } = s.whatsapp;
  s.whatsapp.enqueue = (message) => {
    if (message.purpose === 'owner_alert') throw new Error('not a number');
    return enqueue(message);
  };
  s.emit('order.created', { order, customer });
  assert.deepEqual(s.take().map((m) => m.purpose), ['customer_update']);
  const warnings = s.site.logs.filter((entry) => entry.level === 'warn').map((entry) => entry.message);
  assert.ok(warnings.includes('A notification could not be queued: not a number'));
  s.whatsapp.enqueue = enqueue;
  s.emit('order.created', { order, customer });
  assert.deepEqual(s.take().map((m) => m.purpose), ['owner_alert'], 'only the one that failed is made up for');

  for (const type of ['visitor.new', 'chat.started', 'chat.message', 'chat.handoff', 'interest.created',
    'order.created', 'order.status']) {
    s.site.app.settings.set('notifications.owner.newVisitor', 'instant');
    for (const payload of [{}, { conversation: null }, { order: 5 }]) s.emit(type, payload);
  }
  await s.site.app.bus.idle();
  s.site.app.services.whatsapp = undefined;
  s.emit('order.created', { order: { ...order, id: 77 }, customer });
  assert.deepEqual(s.take(), []);
});

test('sendTest and preview', async (t) => {
  const s = await setUp(t);
  const { notify } = s.site.app.services;
  const row = await notify.sendTest();
  assert.equal(row.id, 1001);
  assert.deepEqual(s.take().map(({ to, purpose }) => [to, purpose]), [[OWNER, 'test']]);

  const both = notify.preview('order.created', { order, customer });
  assert.match(both.owner, /^New order ABCD-2345/);
  assert.match(both.customer, /track\?code=ABCD-2345$/);
  assert.deepEqual(Object.keys(notify.preview('order.status', { order })), ['customer']);
  assert.deepEqual(Object.keys(notify.preview('chat.handoff')), ['owner']);
  assert.deepEqual(notify.preview('nonsense', null), {});
  assert.deepEqual(s.take(), []);

  const nobody = await setUp(t, { owner: '' });
  await assert.rejects(nobody.site.app.services.notify.sendTest(), { status: 400 });
});

/* ------------------------------------------------------------------------------------------- e-mail */

test('e-mail mirrors owner alerts and customer messages', async (t) => {
  const s = await setUp(t, { owner: '' });
  const email = fakeEmail(s.site);
  const jane = { ...customer, id: 50, email: 'jane@example.org', wa_opt_in: 0 };
  s.emit('order.created', { order, customer: jane });
  s.emit('order.created', { order, customer: jane });
  await waitUntil(() => email.sent.length === 2);
  await s.site.app.jobs.runNow('notify.emails');
  assert.deepEqual(email.sent.map(({ to, subject }) => [to, subject]), [
    ['owner@example.com', 'New order ABCD-2345 – Test Shop'],
    ['jane@example.org', 'Your order ABCD-2345: Order received – Test Shop'],
  ]);
  assert.match(email.sent[1].text, /track\?code=ABCD-2345$/);
  assert.deepEqual(s.take(), [], 'no WhatsApp without number and consent');
  assert.equal(s.site.app.settings.get('internal.notify.emails', null), null);
});

test('e-mail: off means off', async (t) => {
  const s = await setUp(t);
  const email = fakeEmail(s.site);
  email.on = false;
  s.emit('order.created', { order, customer: { ...customer, email: 'jane@example.org' } });
  await s.site.app.jobs.runNow('notify.emails');
  assert.equal(email.sent.length, 0);
  assert.equal(s.site.app.settings.get('internal.notify.emails', null), null);
  assert.equal(s.take().length, 2);
});

test('e-mail: three attempts with pauses, stored between them', async (t) => {
  const s = await setUp(t, { owner: '' });
  const email = fakeEmail(s.site);
  let attempts = 0;
  email.problem = () => {
    attempts++;
    throw new SmtpError('451 try later', { code: 'E_REFUSED' });
  };
  const run = () => s.site.app.jobs.runNow('notify.emails');
  const queue = () => s.site.app.settings.get('internal.notify.emails', []);
  s.emit('chat.started', { conversation, message: question });
  await run();
  assert.equal(attempts, 1);
  assert.equal(queue().length, 1);
  s.site.clock.advance(MINUTE - 1);
  await run();
  assert.equal(attempts, 1);
  s.site.clock.advance(1);
  await run();
  assert.equal(attempts, 2);
  s.site.clock.advance(10 * MINUTE);
  await run();
  assert.equal(attempts, EMAIL_ATTEMPTS);
  assert.deepEqual(queue(), []);
  assert.match(s.site.errors()[0].message, /given up: 451 try later/);

  email.problem = () => {
    attempts++;
    throw new SmtpError('550 no such user', { code: 'E_REFUSED', permanent: true });
  };
  s.emit('chat.started', { conversation: { ...conversation, id: 13 }, message: question });
  await run();
  assert.equal(attempts, EMAIL_ATTEMPTS + 1);
  assert.deepEqual(queue(), []);
});

test('e-mail: survives a crash, expires after a day and respects anonymised customers', async (t) => {
  const s = await setUp(t, { owner: '' });
  const email = fakeEmail(s.site);
  const now = s.site.clock.now();
  const item = {
    to: 'old@example.org', customerId: null, subject: 's', text: 't', attempts: 1, createdAt: now, nextAt: now,
  };
  s.site.app.services.customers = {
    get: (/** @type {number} */ id) => ({ id, email: id === 1 ? null : 'new@example.org' }),
  };
  s.site.app.settings.set('internal.notify.emails', [
    { ...item, id: 'a' }, { ...item, id: 'b', customerId: 1 }, { ...item, id: 'c', customerId: 2 },
    { ...item, id: 'd', createdAt: now - 24 * HOUR }, 'garbage',
  ]);
  await s.site.app.jobs.runNow('notify.emails');
  assert.deepEqual(email.sent.map(({ to }) => to), ['old@example.org', 'new@example.org']);
  assert.equal(s.site.app.settings.get('internal.notify.emails', null), null);
});

test('e-mail: messages queued while one is being sent are neither lost nor sent twice', async (t) => {
  const s = await setUp(t, { owner: '' });
  const email = fakeEmail(s.site);
  let release = () => {};
  const { send } = email;
  email.send = async (message) => {
    await new Promise((resolve) => {
      release = () => resolve(undefined);
    });
    return send(message);
  };
  s.emit('chat.started', { conversation, message: question });
  s.emit('chat.started', { conversation: { ...conversation, id: 13 }, message: question });
  s.emit('chat.started', { conversation: { ...conversation, id: 14 }, message: question });
  await waitUntil(() => {
    release();
    return email.sent.length === 3;
  });
  await waitUntil(() => s.site.app.settings.get('internal.notify.emails', null) === null);
  assert.deepEqual(email.sent.map(({ subject }) => subject),
    ['New chat #12 – Test Shop', 'New chat #13 – Test Shop', 'New chat #14 – Test Shop']);
});

test('e-mail: a customer who is anonymised while the queue is being worked off leaves nothing in it', async (t) => {
  const s = await setUp(t, { owner: '' });
  const email = fakeEmail(s.site);
  const scrub = (/** @type {string} */ text) => text.replaceAll('Jane', '-');
  email.problem = () => {
    s.site.app.services.notify.forgetCustomer(customer.id, scrub);
    throw new SmtpError('451 try later', { code: 'E_REFUSED' });
  };
  s.emit('chat.started', { conversation, message: question });
  s.emit('order.created', { order, customer: { ...customer, email: 'jane@example.org' } });
  await s.site.app.jobs.runNow('notify.emails');
  const queue = s.site.app.settings.get('internal.notify.emails', []);
  assert.deepEqual(queue.map((/** @type {any} */ item) => [item.to, item.attempts]),
    [['owner@example.com', 1], ['owner@example.com', 1]]);
  assert.doesNotMatch(JSON.stringify(queue), /Jane/);
});

test('e-mail: stopping the site interrupts a hanging server and keeps the message for the next start', async (t) => {
  const s = await setUp(t, { owner: '' });
  const email = fakeEmail(s.site);
  /** @type {any} */
  let left;
  email.send = (/** @type {any} */ { signal }) => new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(new Error('cancelled')));
  });
  s.site.app.onStop(() => {
    left = s.site.app.settings.get('internal.notify.emails', null);
  });
  s.emit('chat.started', { conversation, message: question });
  const start = Date.now();
  await s.site.close();
  assert.ok(Date.now() - start < 3000);
  assert.equal(left.length, 1);
  assert.equal(left[0].attempts, 0);
  assert.deepEqual(s.site.errors(), []);
});
