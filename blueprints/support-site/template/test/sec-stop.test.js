// @ts-check
/** "Stop" ends with "start" from the number itself or with the owner's decision, and with nothing else (SPEC §15). */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { START_NOTE } from '../src/api/public.js';
import { startShop } from './fake-graph-api.js';
import { loginAsAdmin } from './helpers.js';

const VERA = '15557777777';
const SECOND = '15557777772';
const DAY = 24 * 60 * 60 * 1000;

/** @param {import('node:test').TestContext} t @param {Record<string, string>} [env] */
async function setUp(t, env = {}) {
  const s = await startShop(t, { env: { WA_AUTOREPLY: 'all', ...env } });
  const admin = await loginAsAdmin(s.site);
  return {
    ...s,
    /** @param {string} method @param {string} path @param {any} [body] */
    api: (method, path, body) => s.site.request(method, `/admin/api/${path}`, { ...admin, body }),
    /** What a number got about its requests. @param {string} [phone] @returns {string[]} */
    updates: (phone = VERA) => s.outbox({ purpose: 'customer_update' })
      .filter((/** @type {any} */ m) => m.phone === phone && m.status !== 'failed').map((/** @type {any} */ m) => m.body),
    /** @param {number} id @param {string} status */
    async move(id, status) {
      s.orders.setStatus(id, status, { by: 'admin' });
      await s.drain();
    },
  };
}

test('forms and chats of strangers never end somebody’s "stop": 0 messages in 3 days', async (t) => {
  const s = await setUp(t);
  await s.visitor().form({ name: 'Vera', phone: `+${VERA}`, kind: 'order' });
  await s.write(VERA, 'stop');
  await s.drain();
  const before = s.updates().length;
  const stoppedAt = s.customers.getByPhone(`+${VERA}`).wa_opt_out_at;
  assert.ok(stoppedAt);
  for (let day = 0; day < 3; day++) {
    s.clock.advance(DAY);
    for (const kind of ['inquiry', 'order']) {
      assert.equal((await s.visitor().form({ name: 'Mallory', phone: `+${VERA}`, email: `m${day}@evil.example`, kind })).status, 200);
      assert.equal((await s.visitor().form({ name: 'Mallory', phone: `+${VERA}`, kind })).status, 200);
    }
    const chat = s.visitor();
    await chat.say('I want a quote for a table');
    await chat.say(`+${VERA}`);
    await s.drain();
  }
  await s.move(1, 'ready');
  assert.deepEqual([s.updates().length - before, s.customers.getByPhone(`+${VERA}`).wa_opt_out_at], [0, stoppedAt]);
});

test('somebody who stopped and orders again is not cut off: e-mail goes out, and "start" brings WhatsApp back', async (t) => {
  /** @type {any[]} */
  const mails = [];
  const s = await setUp(t);
  s.app.services.email = { enabled: () => true, send: async (/** @type {any} */ mail) => { mails.push(mail); } };
  await s.visitor().form({ name: 'Vera', phone: `+${VERA}` });
  await s.write(VERA, 'stop');
  const again = await s.visitor().form({ name: 'Vera', phone: `+${VERA}`, email: 'vera@x.example', kind: 'order' });
  await s.app.jobs.runNow('notify.emails');
  assert.equal(mails.filter((mail) => mail.to === 'vera@x.example').length, 1, 'the confirmation goes by e-mail');
  const order = s.orders.getOrderByCode(again.json.orderCode);
  assert.equal(order.contact_wa, 'stopped');
  const { notify } = (await s.api('GET', `orders/${order.id}`)).json;
  assert.match(notify.reason, /any more/);

  await s.write(VERA, 'start');
  assert.equal(s.orders.getOrder(order.id).contact_wa, 'agreed');
  await s.move(order.id, 'ready');
  assert.match(s.updates().at(-1) ?? '', /is ready/);
});

test('what a form agrees to counts for that request, not for the record', async (t) => {
  const s = await setUp(t);
  const { json } = await s.visitor().form({ name: 'Ann', phone: `+${VERA}`, kind: 'order' });
  await s.drain();
  assert.equal(s.updates().length, 1, 'the honest customer gets the confirmation');
  const customer = s.customers.getByPhone(`+${VERA}`);
  assert.deepEqual([customer.wa_opt_in, s.orders.getOrderByCode(json.orderCode).contact_consent], [0, 1]);
  await s.move(1, 'ready');
  assert.equal(s.updates().length, 2, 'and the updates');
  const { items } = (await s.api('GET', 'customers')).json;
  assert.equal(items[0].request_consent, 1);
});

test('the success page says how to undo a "stop", the same for everybody, and only where WhatsApp works', async (t) => {
  const s = await setUp(t);
  await s.visitor().form({ name: 'Vera', phone: `+${VERA}` });
  await s.write(VERA, 'stop');
  /** @param {any} answer */
  const shape = ({ interestId: _id, ...rest }) => rest;
  const stopped = (await s.visitor().form({ name: 'Eve', phone: `+${VERA}` })).json;
  const unknown = (await s.visitor().form({ name: 'Eve', phone: '+15550100999' })).json;
  assert.deepEqual(shape(stopped), shape(unknown), 'nobody learns whether a number asked to stop');
  assert.equal(stopped.whatsappNote, START_NOTE);
  assert.equal((await s.visitor().form({ phone: '', email: 'e@x.example' })).json.whatsappNote, undefined);
  const page = async (/** @type {any} */ site) => (await site.request('POST', '/interest', {
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ name: 'Eve', phone: '+15550100998', kind: 'inquiry', consent: 'yes' }).toString(),
  })).text;
  assert.ok((await page(s.site)).includes(START_NOTE));
  const plain = await setUp(t, { WHATSAPP_DRIVER: 'callmebot', CALLMEBOT_API_KEY: 'x' });
  assert.equal((await page(plain.site)).includes(START_NOTE), false);
});

test('only a deliberate click of the owner ends a "stop", and the log keeps it', async (t) => {
  const s = await setUp(t);
  const { json } = await s.visitor().form({ name: 'Vera', phone: `+${VERA}`, kind: 'order' });
  await s.write(VERA, 'stop');
  const { stops } = (await s.api('GET', 'customers/1')).json;
  assert.deepEqual(stops, [{ phone: VERA, at: s.clock.now() }]);
  // Not by the way: entering an order with the box ticked, or saving the page.
  const entered = await s.api('POST', 'orders', { title: 'Shelf', confirmCustomerId: 1,
    customer: { name: 'Vera', phone: `+${VERA}`, waOptIn: true } });
  assert.equal(entered.json.notify.whatsapp, false, entered.text);
  const asked = await s.api('PATCH', 'customers/1', { waOptIn: true });
  assert.deepEqual([asked.status, asked.json.error.code], [409, 'stopped']);
  assert.equal(s.orders.getOrderByCode(json.orderCode).contact_wa, 'stopped');

  const cleared = await s.api('PATCH', 'customers/1', { waOptIn: true, clearStop: true });
  assert.equal(cleared.status, 200, cleared.text);
  assert.equal(s.orders.getOrderByCode(json.orderCode).contact_wa, 'agreed');
  assert.deepEqual(s.db.all("SELECT target FROM audit_log WHERE action = 'customer.stop_cleared'"),
    [{ target: 'customer:1' }]);
  // The owner notes a "stop" that somebody said on the telephone, also when only a request had consent.
  assert.equal((await s.api('PATCH', 'customers/1', { waStop: true })).status, 200);
  assert.equal(s.orders.getOrderByCode(json.orderCode).contact_wa, 'stopped');
});

test('giving a customer a number that stopped, with the consent box ticked, asks as well', async (t) => {
  const s = await setUp(t);
  await s.visitor().form({ name: 'Vera', phone: `+${VERA}` });
  await s.write(VERA, 'stop');
  s.customers.update(1, { phone: '' });
  const bob = s.customers.upsertByContact({ name: 'Bob', email: 'bob@x.example' });
  for (const phone of [`+${VERA}`, '+1 555 777-7777']) {
    const res = await s.api('PATCH', `customers/${bob.id}`, { phone, waOptIn: true });
    assert.deepEqual([res.status, res.json.error.code], [409, 'stopped']);
  }
  await s.api('PATCH', `customers/${bob.id}`, { phone: `+${VERA}` });
  assert.ok(s.customers.get(bob.id).wa_opt_out_at);
});

test('a "stop" stays with its number when the owner corrects it, and is there again when the number comes back',
  async (t) => {
    const s = await setUp(t);
    await s.visitor().form({ name: 'Vera', phone: `+${VERA}` });
    await s.write(VERA, 'stop');
    s.customers.update(1, { phone: '+15550100300', waOptIn: true });
    assert.equal(s.customers.consentOf({ phone: '15550100300' }), 'agreed');
    const { json } = await s.visitor().form({ name: 'Eve', phone: `+${VERA}`, kind: 'order' });
    assert.equal(s.orders.getOrderByCode(json.orderCode).contact_wa, 'stopped');
    assert.ok(s.customers.getByPhone(`+${VERA}`).wa_opt_out_at, 'shown on the record that has the number now');
    await s.write(VERA, 'start');
    assert.equal(s.orders.getOrderByCode(json.orderCode).contact_wa, 'agreed');
  });

/** Vera has two records and stopped the first number; the owner merges them. @param {any} t */
async function merged(t) {
  const s = await setUp(t);
  const { json } = await s.visitor().form({ name: 'Vera', phone: `+${VERA}`, kind: 'order' });
  await s.visitor().form({ name: 'Vera', phone: `+${SECOND}`, kind: 'order' });
  await s.write(SECOND, 'Hello');
  s.customers.update(2, { waOptIn: true });
  s.clock.advance(1000);
  await s.write(VERA, 'stop');
  s.clock.advance(1000);
  s.customers.update(2, { waOptIn: false });
  s.customers.update(2, { waOptIn: true }); // agreed again after the "stop" of the other number
  assert.equal((await s.api('POST', 'customers/1/merge', { into: 2 })).status, 200);
  const first = () => s.orders.getOrderByCode(json.orderCode);
  const second = () => s.orders.getOrder(2);
  return { ...s, first, second };
}

test('after a merge each number keeps its own word, and "start" from the second number works', async (t) => {
  const s = await merged(t);
  assert.deepEqual([s.first().contact_wa, s.second().contact_wa], ['stopped', 'agreed']);
  assert.deepEqual((await s.api('GET', 'customers/2')).json.stops.map((/** @type {any} */ one) => one.phone), [VERA]);
  await s.visitor().form({ name: 'Eve', phone: `+${VERA}`, email: 'eve@evil.example' });
  assert.equal(s.first().contact_wa, 'stopped');
  await s.write(VERA, 'start');
  assert.deepEqual([s.first().contact_wa, s.first().contact_consent], ['agreed', 1]);
  await s.drain();
  const before = s.updates().length;
  await s.move(s.first().id, 'ready');
  assert.equal(s.updates().length, before + 1);
});

test('"stop" from one number of a merged customer leaves the other one alone', async (t) => {
  const s = await merged(t);
  await s.write(VERA, 'start');
  s.customers.recordOptOut(2, { phone: SECOND });
  assert.deepEqual([s.first().contact_wa, s.second().contact_wa], ['agreed', 'stopped']);
});

test('a "stop" in the website chat, which has no number, also ends updates to a number typed there', async (t) => {
  const s = await setUp(t);
  await s.visitor().form({ name: 'Vera', phone: `+${VERA}` });
  s.customers.upsertByContact({ phone: `+${SECOND}`, waUserId: 'US.9' }, { trusted: true });
  const chat = { customerId: 1, title: 'Desk', contact: { phone: '15550100777', consent: true } };
  const order = s.orders.createOrder(chat);
  s.db.run("INSERT INTO customer_identities (customer_id, kind, value, added_at) VALUES (1, 'phone', '15550100777', 1)");
  // "Stop" from another number is not the word of this one.
  s.customers.recordOptOut(1, { phone: VERA });
  assert.equal(s.orders.getOrder(order.id).contact_wa, 'agreed');
  s.customers.recordOptOut(1);
  assert.equal(s.orders.getOrder(order.id).contact_wa, 'none');
  // It says nothing about the number itself, which may be somebody else's.
  assert.equal(s.customers.consentOf({ phone: '15550100777' }), 'none');
  assert.equal(s.orders.createOrder(chat).contact_wa, 'agreed');
});

test('a tracking code from a second number that stopped does not silence the first one', async (t) => {
  const s = await merged(t);
  await s.write(VERA, `Where is ${s.orders.formatCode(s.first().code)}?`);
  assert.deepEqual([s.first().contact_wa, s.second().contact_wa], ['stopped', 'agreed']);
});

test('stop and start sent on WhatsApp count for the number they came from, also for a merged customer', async (t) => {
  const s = await merged(t);
  const words = () => [s.first().contact_wa, s.second().contact_wa];
  assert.deepEqual(words(), ['stopped', 'agreed'], 'as the merge left it');
  await s.write(VERA, 'start');
  assert.deepEqual(words(), ['agreed', 'agreed']);
  await s.write(SECOND, 'stop');
  assert.deepEqual(words(), ['agreed', 'stopped'], 'the other number is still written to');
  await s.write(VERA, 'stop');
  await s.write(SECOND, 'start');
  assert.deepEqual(words(), ['stopped', 'agreed']);
  // Saying it twice from the same number is answered once and changes nothing else.
  await s.write(VERA, 'stop');
  assert.deepEqual(words(), ['stopped', 'agreed']);
});


/* An account of which WhatsApp shows no number: nobody can tell which number of the customer it belongs to. */

test('stop and start from an account without a number count for the whole customer, after a merge in either direction',
  async (t) => {
    for (const intoNumber of [true, false]) {
      const s = await setUp(t);
      const { json } = await s.visitor().form({ name: 'Vera', phone: `+${VERA}`, kind: 'order' });
      let sent = 0;
      const write = async (/** @type {string} */ text) => {
        await s.whatsapp.handleInbound({ from: null, userId: 'US.4711', text, name: 'Vera', providerId: `u${++sent}` });
        await s.drain();
        return s.db.get("SELECT body FROM messages WHERE direction = 'out' ORDER BY id DESC LIMIT 1")?.body;
      };
      await write('Hello, I ordered a table');
      const id = (/** @type {string} */ sql) => Number(s.db.get(`SELECT id FROM customers WHERE ${sql}`)?.id);
      const [account, number] = [id("wa_user_id = 'US.4711'"), id(`phone = '${VERA}'`)];
      const [from, into] = intoNumber ? [account, number] : [number, account];
      assert.equal((await s.api('POST', `customers/${from}/merge`, { into })).status, 200);
      const order = () => s.orders.getOrderByCode(json.orderCode);
      assert.equal(order().contact_wa, 'agreed');

      assert.match(await write('stop'), /will not send you any more updates/);
      assert.equal(order().contact_wa, 'stopped');
      const before = s.updates().length;
      await s.move(order().id, 'ready');
      assert.equal(s.updates().length, before, 'what was said is true');

      assert.match(await write('start'), /will send you updates here again/);
      assert.equal(order().contact_wa, 'agreed');
      const { id: next } = s.orders.createOrder({ customerId: into, title: 'Desk', contact: { phone: VERA, consent: true } });
      await s.move(next, 'ready');
      assert.ok(s.updates().length > before, 'and the updates are back');
    }
  });

test('an account whose number WhatsApp showed once goes on speaking for that number only', async (t) => {
  const s = await merged(t);
  await s.write(VERA, 'start');
  const as = (/** @type {string | null} */ from, /** @type {string} */ text) => (
    s.whatsapp.handleInbound({ from, userId: 'US.2', text, providerId: `n${text}${from}` }));
  await as(SECOND, 'Hello');
  await as(null, 'stop');
  assert.deepEqual([s.first().contact_wa, s.second().contact_wa], ['agreed', 'stopped']);
});
