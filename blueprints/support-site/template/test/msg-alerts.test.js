// @ts-check
/** The alert budget of the owner (SPEC §7): what one source can cause at most, and what everybody gets at least. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ALERTS_PER_DAY, ALERTS_PER_SOURCE, ALERTS_PER_WINDOW, BUNDLE_MS, MESSAGES_PER_DAY, MESSAGES_PER_SOURCE,
} from '../src/notify/alerts.js';
import { MISUNDERSTOOD_PER_HOUR } from '../src/notify/index.js';
import { createApp } from '../src/app.js';
import { OWNER, SHOP_CONFIG, startFakeGraph, startShop } from './fake-graph-api.js';
import { ADMIN, createCollectingLogger, createFakeClock, FAST_COST, removeDir, tempDir } from './helpers.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** INV-A: an event is named within this time. */
const PROMISED_MS = 15 * MINUTE;
const BROWSER = 'Mozilla/5.0 Firefox/140.0';

/** @typedef {import('../src/app.js').App} App */

/**
 * People on different internet connections, without the detour over HTTP.
 * @param {App} app
 */
function crowd(app) {
  const { db, clock, services } = app;
  let people = 0;
  /** A new browser on this connection. @param {string} net */
  const visitor = (net) => {
    const id = `${net}-${++people}-${clock.now()}`;
    db.run('INSERT INTO visitors (id, first_seen, last_seen, ip_hash, ip_wide_hash) VALUES (?, 1, 1, ?, ?)',
      id, `${net}-${people}`, net);
    return id;
  };
  return {
    /** Ask for a person in a new chat. @param {string} net @returns {Promise<number>} number of the chat */
    async ask(net, text = 'talk to a person') {
      const { id } = services.chat.getOrCreateWebConversation({ id: visitor(net), customer_id: null });
      await services.chat.handleInbound({ conversationId: id, text });
      return id;
    },
    /** Order in the form. @param {string} net @param {string} [phone] @returns {{ id: number, code: string }} */
    order(net, phone = `1555${1_000_000 + people}`) {
      const contact = { name: 'Ann', phone, consent: true };
      const customer = services.customers.upsertByContact({ name: 'Ann', phone: `+${phone}`, source: 'web_form' },
        { trusted: false });
      const interest = services.orders.createInterest({
        customerId: customer.id, visitorId: visitor(net), kind: 'order', sourceChannel: 'web_form', contact,
      });
      return services.orders.createOrder({ customerId: customer.id, interestId: interest.id, title: 'x', contact });
    },
    /** Send the form with a question. @param {string} net @returns {number} number of the enquiry */
    enquire(net) {
      const phone = `1555${2_000_000 + people}`;
      const customer = services.customers.upsertByContact({ phone: `+${phone}`, source: 'web_form' }, { trusted: false });
      return services.orders.createInterest({
        customerId: customer.id, visitorId: visitor(net), kind: 'quote', sourceChannel: 'web_form',
        contact: { phone, consent: true },
      }).id;
    },
  };
}

/** What the owner got: time and text. @param {App} app @returns {{ at: number, body: string }[]} */
const ownerGot = (app) => /** @type {any[]} */ (app.db.all(
  "SELECT created_at AS at, body FROM wa_messages WHERE purpose = 'owner_alert' ORDER BY id"));
/** Single alerts, in contrast to bundles and summaries. @param {{ body: string }} message */
const isBundle = ({ body }) => /^\d+ (?:new|chat)/.test(body);

/** Whether a text names a record, in a long or a short line. @param {string} body @param {string} kind @param {any} what */
function names(body, kind, what) {
  if (kind === 'order') return body.includes(what);
  const page = kind === 'chat' ? 'inbox' : 'leads';
  const short = new RegExp(`${kind === 'chat' ? 'Chats' : 'New enquiries'} \\([^)]*\\): [^\\n]*#${what}(?!\\d)`);
  return new RegExp(`/${page}/${what}(?!\\d)`).test(body) || short.test(body);
}

/** Longest time in any window. @param {{ at: number }[]} messages @param {number} span */
const busiest = (messages, span) => Math.max(0, ...messages.map(({ at }, i) => (
  messages.slice(i).filter((later) => later.at < at + span).length)));

/** @param {App} app @param {number} ms @param {(minute: number) => unknown} [each] */
async function pass(app, ms, each = () => {}) {
  const clock = /** @type {import('./helpers.js').FakeClock} */ (app.clock);
  for (let t = 0; t < ms; t += MINUTE) {
    clock.advance(MINUTE);
    await each(t / MINUTE);
    await app.jobs.runNow('notify.bundles');
  }
}

/**
 * Three honest people on connections of their own: one orders, one sends the form, one asks for a person.
 * @param {App} app @param {string} label
 */
async function honest(app, label) {
  const people = crowd(app);
  const { code } = people.order(`honest-order-${label}`);
  return [
    { kind: 'order', what: app.services.orders.formatCode(code), at: app.clock.now() },
    { kind: 'interest', what: people.enquire(`honest-form-${label}`), at: app.clock.now() },
    { kind: 'chat', what: await people.ask(`honest-chat-${label}`, 'My order arrived damaged, I need a person'),
      at: app.clock.now() },
  ];
}
/** @param {App} app @param {Awaited<ReturnType<typeof honest>>} events */
function assertHeardInTime(app, events) {
  for (const { kind, what, at } of events) {
    const heard = ownerGot(app).find((message) => message.at >= at && names(message.body, kind, what));
    assert.ok(heard, `${kind} ${what} was never named`);
    assert.ok(heard.at - at <= PROMISED_MS, `${kind} ${what} after ${(heard.at - at) / MINUTE} minutes`);
  }
}

/* --------------------------------------------------------------------------- what everybody gets (INV-A) */

test('2,000 requests for a person from one connection do not delay anybody else', async (t) => {
  const s = await startShop(t);
  const people = crowd(s.app);
  /** @type {Awaited<ReturnType<typeof honest>>} */
  const events = [];
  await pass(s.app, 100 * MINUTE, async (minute) => {
    for (let i = 0; i < 20; i++) await people.ask('flood');
    if (minute % 25 === 7) events.push(...await honest(s.app, String(minute)));
  });
  await pass(s.app, PROMISED_MS);
  assert.equal(events.length, 12);
  assertHeardInTime(s.app, events);
  const text = ownerGot(s.app).map(({ body }) => body).join('\n');
  assert.match(text, /And \d{2,} more from the same connection: https:\/\/oak\.example\/admin\/#\/overview/);
  // The storm costs the owner no more than any other single source.
  assert.ok(ownerGot(s.app).length <= MESSAGES_PER_SOURCE + events.length, String(ownerGot(s.app).length));
  assert.deepEqual(s.site.errors(), []);
});

test('721 orders in a day from one connection, with a closed 24-hour window: a real order is named at once', async (t) => {
  const graph = await startFakeGraph();
  t.after(graph.close);
  const s = await startShop(t, { fetch: globalThis.fetch, env: { ...graph.env, WA_CLOUD_TEMPLATE_OWNER: 'owner_alert' } });
  s.app.settings.set('notifications.customer.orderUpdates', false); // only the owner matters here, and it is faster
  const people = crowd(s.app);
  await pass(s.app, 24 * HOUR, (minute) => minute % 2 === 0 && people.order('flood'));
  const events = await honest(s.app, 'after');
  await pass(s.app, PROMISED_MS, (minute) => minute % 2 === 0 && people.order('flood'));
  assertHeardInTime(s.app, events);
  assert.ok(ownerGot(s.app).every(({ body }) => body.length <= 950), 'each message arrives in one piece');
  const flood = ownerGot(s.app).filter(({ at }) => at < events[0].at);
  assert.ok(busiest(flood, 24 * HOUR) <= MESSAGES_PER_SOURCE, String(flood.length));
});

test('600 orders from 600 networks of one /48 count as one connection', async (t) => {
  const s = await startShop(t, { env: { TRUST_PROXY: '1' } });
  s.app.settings.set('notifications.customer.orderUpdates', false);
  for (let net = 0; net < 600; net++) {
    const visitor = s.visitor({ 'user-agent': BROWSER, 'x-forwarded-for': `2001:db8:77:${(net + 1).toString(16)}::1` });
    assert.equal((await visitor.form({ kind: 'order', phone: `+1555020${1000 + net}` })).status, 200);
    s.clock.advance(1000);
  }
  const events = await honest(s.app, 'after');
  await pass(s.app, PROMISED_MS);
  assertHeardInTime(s.app, events);
  const singles = ownerGot(s.app).filter((message) => message.at < events[0].at && !isBundle(message));
  assert.equal(singles.length, ALERTS_PER_SOURCE);
});

test('many connections at once, short bundles, a restart in between: everybody is named in time', async (t) => {
  const dataDir = tempDir();
  t.after(() => removeDir(dataDir));
  const clock = createFakeClock();
  /** @param {(app: App) => Promise<void>} use */
  const run = async (use) => {
    const app = await createApp({
      dataDir, config: SHOP_CONFIG, clock, port: 0, host: '127.0.0.1', passwordCost: FAST_COST,
      logger: createCollectingLogger([]),
      env: { ADMIN_PASSWORD: ADMIN.password, OWNER_WHATSAPP: `+${OWNER}`, PUBLIC_URL: 'https://oak.example' },
    });
    app.services.whatsapp.ownerTextLength = () => 950;
    await app.start();
    try {
      await use(app);
    } finally {
      await app.stop();
    }
  };
  /** @type {Awaited<ReturnType<typeof honest>>} */
  let events = [];
  await run(async (app) => {
    const people = crowd(app);
    await pass(app, 30 * MINUTE, async () => {
      for (let net = 0; net < 40; net++) await people.ask(`flood-${net}`);
    });
    events = await honest(app, 'before the restart');
    await pass(app, MINUTE);
    const state = JSON.stringify(app.settings.get('internal.notify.flood', null));
    assert.doesNotMatch(state, /Ann|damaged|honest|flood/, 'only times, numbers and kinds of records');
  });
  await run(async (app) => {
    await pass(app, PROMISED_MS);
    assertHeardInTime(app, events);
    assert.ok(ownerGot(app).filter(isBundle).every(({ body }) => body.length <= 950));
  });
});

test('customers with earlier orders and chats on WhatsApp are first in the list, one entry per connection', async (t) => {
  const s = await startShop(t);
  const people = crowd(s.app);
  people.order('a', '15550100200');
  s.clock.advance(25 * HOUR);
  s.app.settings.set('internal.notify.flood', {
    singles: Array.from({ length: ALERTS_PER_WINDOW }, (_, i) => [s.clock.now(), 'order', 9000 + i, 0]),
    bundleAt: s.clock.now(),
  });
  for (let i = 0; i < 3; i++) await people.ask('b');
  await people.ask('c');
  const regular = people.order('d', '15550100200');
  await s.write('15550100300', 'talk to a person');
  s.clock.advance(BUNDLE_MS);
  await s.app.jobs.runNow('notify.bundles');
  const { body } = /** @type {any} */ (ownerGot(s.app).at(-1));
  const lines = body.split('\n').slice(1, 7).map((/** @type {string} */ line) => line.split(':')[0]);
  assert.deepEqual(lines, [`New order ${s.orders.formatCode(regular.code)}`, 'Chat #5 on WhatsApp', 'Chat #1', 'Chat #4',
    'Chat #2', 'Chat #3']);
  assert.match(body, /^1 new order, 5 chats are waiting for a person:/);
});

test('when not every line fits, codes and numbers are listed without a link of their own', async (t) => {
  const s = await startShop(t);
  s.whatsapp.ownerTextLength = () => 950;
  const people = crowd(s.app);
  const all = await Promise.all(Array.from({ length: 60 }, (_, i) => people.ask(`net-${i}`)));
  const { code } = people.order('buyer');
  s.clock.advance(BUNDLE_MS);
  await s.app.jobs.runNow('notify.bundles');
  const text = ownerGot(s.app).map(({ body }) => body).join('\n');
  for (const id of all) assert.ok(names(text, 'chat', id) || text.includes(`chat #${id}`), `chat ${id}`);
  assert.ok(text.includes(`New orders (https://oak.example/admin/#/orders): ${s.orders.formatCode(code)}\n`));
});

/* ----------------------------------------------------------------------------- what anybody can cause (INV-B) */

test('one connection: 12 alerts of its own in 24 hours whatever it does, the rest is counted once an hour', async (t) => {
  const s = await startShop(t);
  s.app.settings.set('notifications.customer.orderUpdates', false);
  const people = crowd(s.app);
  await pass(s.app, 24 * HOUR, async (minute) => {
    if (minute % 3 === 0) await people.ask('flood');
    if (minute % 5 === 0) people.order('flood');
    if (minute % 7 === 0) await people.ask('flood', 'hello');
  });
  const got = ownerGot(s.app);
  assert.equal(got.filter((message) => !isBundle(message)).length, ALERTS_PER_SOURCE);
  assert.ok(got.length <= MESSAGES_PER_SOURCE, String(got.length));
});

test('one connection that writes all day in a chat the team has answered: 12 reminders on time, then one an hour', async (t) => {
  const s = await startShop(t);
  const people = crowd(s.app);
  const id = await people.ask('flood');
  await s.chat.sendAdminMessage(id, 'Hello, how can I help?');
  const start = s.clock.now();
  /** @type {number[]} */
  let honest = [];
  await pass(s.app, 24 * HOUR, async (minute) => {
    if (minute % 2 === 0) await s.chat.handleInbound({ conversationId: id, text: `hey ${minute}` });
    if (minute === 600) {
      // Somebody else in the same hours: each reminder of theirs is on time.
      const other = await people.ask('honest');
      await s.chat.sendAdminMessage(other, 'Yes?');
      honest = [other];
    }
    if (minute > 600 && minute <= 660 && minute % 12 === 0) {
      await s.chat.handleInbound({ conversationId: honest[0], text: 'It is broken' });
    }
  });
  const got = ownerGot(s.app);
  const about = got.filter(({ body }) => names(body, 'chat', id));
  assert.ok(about.length <= MESSAGES_PER_SOURCE && MESSAGES_PER_SOURCE === 60, String(about.length));
  assert.ok(about.filter(({ at }) => at < start + 3 * HOUR).length >= ALERTS_PER_SOURCE, 'the first ones are on time');
  const later = about.filter(({ at }) => at > start + 4 * HOUR);
  assert.ok(later.length > 0 && busiest(later, HOUR) <= 2, 'about one an hour');
  assert.ok(got.filter(({ body }) => names(body, 'chat', honest[0])).length >= 6, 'the reminders about the other chat');
});

test('one source can do everything at once and stays within its number', async (t) => {
  const s = await startShop(t);
  s.app.settings.set('notifications.customer.orderUpdates', false);
  const people = crowd(s.app);
  /** @type {number[]} */
  const chats = [];
  for (let i = 0; i < 5; i++) {
    chats.push(await people.ask('flood'));
    await s.chat.sendAdminMessage(chats[i], 'Hello?');
  }
  await pass(s.app, 24 * HOUR, async (minute) => {
    if (minute % 11 === 0) people.order('flood');
    if (minute > 300) await s.chat.handleInbound({ conversationId: chats[minute % 5], text: `hey ${minute}` });
  });
  assert.ok(ownerGot(s.app).length <= MESSAGES_PER_SOURCE, String(ownerGot(s.app).length));
});

test('the whole site: 12 alerts in 10 minutes, a bundle every 10 minutes, and no more than 344 messages a day', async (t) => {
  const s = await startShop(t);
  const people = crowd(s.app);
  await pass(s.app, 25 * HOUR, async (minute) => {
    if (minute % 10 < 7) for (let i = 0; i < 2; i++) await people.ask(`net-${minute}-${i}`);
  });
  const got = ownerGot(s.app);
  const bundles = got.filter(isBundle);
  const singles = got.filter((message) => !isBundle(message));
  assert.ok(busiest(singles, 10 * MINUTE) <= ALERTS_PER_WINDOW);
  assert.ok(busiest(bundles, 10 * MINUTE) <= 1);
  assert.ok(busiest(singles, 24 * HOUR) <= ALERTS_PER_DAY);
  assert.ok(busiest(got, 24 * HOUR) <= MESSAGES_PER_DAY && MESSAGES_PER_DAY === 344, String(busiest(got, 24 * HOUR)));
});

test('chats that the assistant answers never take the room of an order or of somebody who waits', async (t) => {
  const s = await startShop(t);
  const people = crowd(s.app);
  for (let i = 0; i < 100; i++) await people.ask(`net-${i}`, 'hello');
  assert.equal(ownerGot(s.app).length, ALERTS_PER_WINDOW / 2);
  const events = await honest(s.app, 'x');
  assert.equal(ownerGot(s.app).length, ALERTS_PER_WINDOW / 2 + 3, 'each has an alert of its own at once');
  assertHeardInTime(s.app, events);
});

test('what the team enters counts for no connection: every order is named', async (t) => {
  const s = await startShop(t);
  const { id: customerId } = s.customers.upsertByContact({ phone: '+15550100200', source: 'admin' }, { trusted: true });
  const codes = Array.from({ length: 30 }, () => (
    s.orders.formatCode(s.orders.createOrder({ customerId, title: 'x', by: 'admin' }).code)));
  await pass(s.app, PROMISED_MS);
  const text = ownerGot(s.app).map(({ body }) => body).join('\n');
  for (const code of codes) assert.ok(text.includes(code), code);
});

/* ---------------------------------------------------------------------------------------- nothing is lost */

test('a chat leaves the bundle when the team answered it, not because its customer wrote again', async (t) => {
  const s = await startShop(t);
  const people = crowd(s.app);
  s.app.settings.set('internal.notify.flood', { bundleAt: s.clock.now(), singles: Array.from({ length: ALERTS_PER_WINDOW },
    (_, i) => [s.clock.now(), 'order', 9000 + i, 0]) });
  const [first, second, third] = [await people.ask('a'), await people.ask('b'), await people.ask('c')];
  await s.chat.sendAdminMessage(second, 'Hello!');
  await s.chat.handleInbound({ conversationId: first, text: 'ok thanks' });
  s.clock.advance(BUNDLE_MS);
  await s.app.jobs.runNow('notify.bundles');
  const { body } = /** @type {any} */ (ownerGot(s.app).at(-1));
  assert.deepEqual([first, second, third].map((id) => names(body, 'chat', id)), [true, false, true]);
  await s.app.jobs.runNow('notify.bundles');
  s.clock.advance(HOUR);
  await s.app.jobs.runNow('notify.bundles');
  assert.equal(ownerGot(s.app).filter(isBundle).length, 1, 'listed once');
});

test('an alert that no channel accepted comes with a bundle', async (t) => {
  const s = await startShop(t);
  const { enqueue } = s.whatsapp;
  s.whatsapp.enqueue = () => {
    throw new Error('broken');
  };
  const { code } = crowd(s.app).order('a');
  s.whatsapp.enqueue = enqueue;
  await pass(s.app, PROMISED_MS);
  assert.ok(ownerGot(s.app).some(({ body }) => body.includes(s.orders.formatCode(code))));
});

test('a clock that is set back or forward keeps no alert away', async (t) => {
  for (const hours of [-72, -2, 72]) {
    const s = await startShop(t);
    const people = crowd(s.app);
    for (let i = 0; i < 40; i++) await people.ask('flood');
    s.clock.set(s.clock.now() + hours * HOUR);
    const events = await honest(s.app, String(hours));
    await pass(s.app, PROMISED_MS);
    assertHeardInTime(s.app, events);
  }
});

/* ------------------------------------------------------------------------------------- the owner’s own phone */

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
