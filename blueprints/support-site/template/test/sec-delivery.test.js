// @ts-check
/**
 * Messages about an enquiry or order go only to addresses that came with it (SPEC §7). The danger: a stranger creates
 * the record of a person in advance, with that person's address and an own one.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CookieJar, loginAsAdmin, startTestApp } from './helpers.js';

const STRANGER = '15556666666';
const STRANGER_MAIL = 'mallory@evil.example';
const VICTIM = '15557777777';
const VICTIM_MAIL = 'victoria@victim.example';
const NOTE = 'Door code 4711';

/** @param {import('node:test').TestContext} t */
async function setUp(t) {
  /** @type {any[]} */
  const mails = [];
  const site = await startTestApp({
    clock: true,
    env: { TRUST_PROXY: '1', OWNER_WHATSAPP: '+4915123456789', WA_AUTOREPLY: 'all' },
    setup(app) {
      app.services.email = { enabled: () => true, send: async (/** @type {any} */ mail) => { mails.push(mail); } };
    },
  });
  t.after(site.close);
  const { db, services, jobs } = site.app;
  const { orders, customers, whatsapp } = services;
  let count = 0;
  const deliver = async () => {
    await jobs.runNow('notify.emails');
    await whatsapp.processOutbox();
  };
  /** Texts that were sent to a number or user id. @param {string} who */
  const phoneGot = (who) => db.all(
    "SELECT body FROM wa_messages WHERE direction = 'out' AND purpose = 'customer_update' AND status <> 'failed' "
      + 'AND (phone = ?1 OR wa_user_id = ?1) ORDER BY id', who,
  ).map((row) => row.body);
  /** @param {string} to */
  const mailGot = (to) => mails.filter((mail) => mail.to === to).map((mail) => mail.text);
  const admin = await loginAsAdmin(site);
  return {
    site, db, customers, orders, whatsapp, phoneGot, mailGot, deliver, mails,
    /** @param {string} method @param {string} path @param {any} [body] */
    api: (method, path, body) => site.request(method, `/admin/api/${path}`, { ...admin, body }),
    /** Somebody with a browser and an internet connection of their own. */
    browser() {
      const options = { cookieJar: new CookieJar(), headers: { 'x-forwarded-for': `203.0.113.${++count}` } };
      return {
        /** @param {Record<string, unknown>} body */
        async form(body) {
          const res = await site.request('POST', '/api/interest', {
            ...options, body: { name: 'Vic', kind: 'inquiry', consent: true, ...body },
          });
          assert.equal(res.status, 200, res.text);
          return res.json;
        },
        /** @param {...string} texts */
        async say(...texts) {
          for (const text of texts) {
            const res = await site.request('POST', '/api/chat/messages', { ...options, body: { text } });
            assert.equal(res.status, 200, res.text);
          }
        },
      };
    },
    /** @param {string} from @param {string} text */
    write: (from, text) => whatsapp.handleInbound({ from, text, providerId: `in${++count}` }),
    /** The owner moves an order on. @param {number} id @param {string} [note] @param {string} [status] */
    async progress(id, note = NOTE, status = 'ready') {
      orders.setStatus(id, status, { note, by: 'admin' });
      await deliver();
    },
    /** @param {string} code */
    byCode: (code) => /** @type {import('../src/orders.js').Order} */ (orders.getOrderByCode(code)),
    leads: () => /** @type {any[]} */ (db.all('SELECT * FROM interests ORDER BY id')),
    /** Nothing sent to the stranger may be about the order. @param {string} code */
    assertStrangerKnowsNothing(code) {
      const all = [...phoneGot(STRANGER), ...mailGot(STRANGER_MAIL)].join('\n');
      for (const secret of [code, NOTE]) assert.equal(all.includes(secret), false, all);
    },
  };
}

/** @param {any} row */
const contact = (row) => [row.contact_phone, row.contact_email, row.contact_wa_user_id, row.contact_bound];

test('pre-seeding with a victim’s e-mail address: the stranger’s phone hears nothing of the real order', async (t) => {
  const s = await setUp(t);
  await s.browser().form({ email: VICTIM_MAIL, phone: `+${STRANGER}` });
  await s.deliver();
  assert.equal(s.phoneGot(STRANGER).length, 1, 'the confirmation of the own form');
  const { orderCode } = await s.browser().form({ email: VICTIM_MAIL, kind: 'order' });
  const order = s.byCode(orderCode);
  assert.equal(s.customers.get(order.customer_id)?.phone, STRANGER, 'the trap is set');
  await s.progress(order.id);
  assert.equal(s.phoneGot(STRANGER).length, 1);
  s.assertStrangerKnowsNothing(orderCode);
  assert.match(s.mailGot(VICTIM_MAIL).join('\n'), /4711/);

  // The same through the command that the owner sends from the phone.
  await s.write('4915123456789', `status ${orderCode} confirmed ${NOTE}`);
  await s.deliver();
  assert.equal(s.orders.getOrder(order.id)?.status, 'confirmed');
  s.assertStrangerKnowsNothing(orderCode);
});

test('pre-seeding with a victim’s number: the stranger’s mailbox hears nothing of the real order', async (t) => {
  const s = await setUp(t);
  await s.browser().form({ phone: `+${VICTIM}`, email: STRANGER_MAIL });
  const { orderCode } = await s.browser().form({ phone: `+${VICTIM}`, kind: 'order' });
  await s.deliver();
  assert.equal(s.mailGot(STRANGER_MAIL).length, 1, 'the confirmation of the own form');
  await s.progress(s.byCode(orderCode).id);
  assert.equal(s.mailGot(STRANGER_MAIL).length, 1);
  s.assertStrangerKnowsNothing(orderCode);
  assert.match(s.phoneGot(VICTIM).join('\n'), /4711/);
});

test('a customer who types phone and e-mail gets every message on both ways', async (t) => {
  const s = await setUp(t);
  const { orderCode } = await s.browser().form({ phone: '+1 (555) 777-7777', email: 'Victoria@Victim.example',
    kind: 'order' });
  const order = s.byCode(orderCode);
  assert.deepEqual(contact(order), [VICTIM, VICTIM_MAIL, null, 1]);
  await s.progress(order.id);
  for (const got of [s.phoneGot(VICTIM), s.mailGot(VICTIM_MAIL)]) {
    assert.ok(got.some((text) => text.includes(orderCode)) && got.some((text) => text.includes(NOTE)));
  }
});

test('another spelling of the same number is the same number', async (t) => {
  const s = await setUp(t);
  await s.browser().form({ phone: '+5491123456789' });
  const { orderCode } = await s.browser().form({ phone: '+541123456789', kind: 'order' });
  await s.progress(s.byCode(orderCode).id);
  assert.match(s.phoneGot('5491123456789').join('\n'), /4711/);
});

test('at a shared computer the same form with other addresses is a request of its own', async (t) => {
  const s = await setUp(t);
  const shared = s.browser();
  const first = await shared.form({ email: VICTIM_MAIL, phone: `+${STRANGER}`, kind: 'order' });
  const again = await shared.form({ email: VICTIM_MAIL, phone: `+${STRANGER}`, kind: 'order' });
  assert.equal(again.orderCode, first.orderCode);
  const real = await shared.form({ email: VICTIM_MAIL, kind: 'order' });
  assert.notEqual(real.orderCode, first.orderCode);
  await s.progress(s.byCode(real.orderCode).id);
  s.assertStrangerKnowsNothing(real.orderCode);
});

test('a request made in the chat uses the addresses of this chat only, also after it became an order', async (t) => {
  const s = await setUp(t);
  await s.browser().form({ email: VICTIM_MAIL, phone: `+${STRANGER}`, offeringKey: 'table', kind: 'quote' });
  await s.browser().say('I want a quote for a table', `My e-mail is ${VICTIM_MAIL}`);
  const [seed, lead] = s.leads();
  assert.deepEqual([contact(seed), contact(lead)],
    [[STRANGER, VICTIM_MAIL, null, 1], [null, VICTIM_MAIL, null, 1]]);
  assert.equal(lead.customer_id, seed.customer_id);
  await s.deliver();
  assert.equal(s.phoneGot(STRANGER).length, 1, 'only for the own form');
  assert.equal(s.mailGot(VICTIM_MAIL).length, 2);

  const converted = await s.api('POST', `interests/${lead.id}/convert`, {});
  assert.deepEqual(contact(converted.json.order), contact(lead));
  assert.match(converted.json.notify.reason, /came without a phone number/);
  await s.progress(converted.json.order.id);
  s.assertStrangerKnowsNothing(converted.json.order.code);
  assert.match(s.mailGot(VICTIM_MAIL).join('\n'), /4711/);
});

test('two chats that give the same address never share a lead', async (t) => {
  const s = await setUp(t);
  await s.browser().form({ email: VICTIM_MAIL, phone: `+${STRANGER}` });
  const stranger = s.browser();
  await stranger.say('I want a quote for a table', VICTIM_MAIL);
  await s.browser().say('I want a quote for a table, 2 m of walnut', VICTIM_MAIL);
  await stranger.say(`+${STRANGER}`, 'I want a quote for a table');
  for (const lead of s.leads().filter((row) => row.message.includes('walnut'))) {
    assert.deepEqual(contact(lead), [null, VICTIM_MAIL, null, 1]);
  }
  assert.equal(s.leads().filter((row) => row.message.includes('walnut')).length, 1);
});

test('a chat uses what the same browser typed before, and nothing else that is on the customer’s record', async (t) => {
  const s = await setUp(t);
  const shared = s.browser();
  await shared.form({ email: VICTIM_MAIL });
  s.customers.update(1, { phone: `+${STRANGER}`, waOptIn: true });
  await s.deliver();
  const before = [s.phoneGot(STRANGER).length, s.mailGot(VICTIM_MAIL).length];
  await shared.say('I want a quote for a table');
  await s.deliver();
  assert.deepEqual(contact(s.leads()[1]), [null, VICTIM_MAIL, null, 1]);
  assert.deepEqual([s.phoneGot(STRANGER).length, s.mailGot(VICTIM_MAIL).length], [before[0], before[1] + 1]);
});

test('a request on WhatsApp is answered where it was written, not at an e-mail address on the record', async (t) => {
  const s = await setUp(t);
  await s.browser().form({ phone: `+${VICTIM}`, email: STRANGER_MAIL });
  await s.write(VICTIM, 'I want a quote for a table');
  const lead = s.leads()[1];
  assert.deepEqual(contact(lead), [VICTIM, null, null, 1]);
  const { order } = (await s.api('POST', `interests/${lead.id}/convert`, {})).json;
  await s.progress(order.id);
  s.assertStrangerKnowsNothing(order.code);
  assert.match(s.phoneGot(VICTIM).join('\n'), /4711/);
});

test('somebody without a visible number gets updates through the WhatsApp user id', async (t) => {
  const s = await setUp(t);
  await s.whatsapp.handleInbound(
    { userId: 'US.77', text: 'I want a quote for a table', name: 'Una', providerId: 'u1' },
  );
  const [lead] = s.leads();
  assert.deepEqual(contact(lead), [null, null, 'US.77', 1]);
  s.customers.update(lead.customer_id, { waOptIn: true });
  const { order, notify } = (await s.api('POST', `interests/${lead.id}/convert`, {})).json;
  assert.deepEqual([notify.whatsapp, notify.whatsappTo], [true, '']);
  await s.progress(order.id);
  assert.match(s.phoneGot('US.77').join('\n'), /4711/);
});

test('an order the owner enters is bound to the addresses the owner typed', async (t) => {
  const s = await setUp(t);
  const { json } = await s.api('POST', 'orders', { title: 'Oak table', customer: {
    name: 'Ann', phone: `+${VICTIM}`, email: VICTIM_MAIL, waOptIn: true,
  } });
  assert.deepEqual(contact(json.order), [VICTIM, VICTIM_MAIL, null, 1]);
  await s.progress(json.order.id);
  for (const got of [s.phoneGot(VICTIM), s.mailGot(VICTIM_MAIL)]) assert.match(got.join('\n'), /4711/);
});

test('the owner releases an order: it then uses the whole record, and the audit log says so', async (t) => {
  const s = await setUp(t);
  const ann = s.browser();
  await ann.form({ email: VICTIM_MAIL, phone: `+${VICTIM}` });
  const { orderCode } = await ann.form({ email: VICTIM_MAIL, kind: 'order' });
  const { id } = s.byCode(orderCode);
  await s.progress(id, 'first note');
  assert.doesNotMatch(s.phoneGot(VICTIM).join('\n'), /first note/);
  const { notify } = (await s.api('GET', `orders/${id}`)).json;
  assert.deepEqual(notify, { whatsapp: false, email: true, reason: 'This order came without a phone number.',
    whatsappTo: '', emailTo: VICTIM_MAIL, emailReason: '' });

  const path = `orders/${id}`;
  for (const wrong of [true, 0, 'false', null]) {
    const res = await s.api('PATCH', path, { contactBound: wrong });
    assert.equal(res.status, 400);
    assert.ok(res.json.error.fields.contactBound);
  }
  const { cookieJar } = await loginAsAdmin(s.site);
  const forged = await s.site.request('PATCH', `/admin/api/${path}`, { cookieJar, body: { contactBound: false } });
  assert.equal(forged.status, 403);
  await s.api('PATCH', path, { title: 'Tall table' });
  assert.equal(s.orders.getOrder(id)?.contact_bound, 1, 'other changes and failed ones release nothing');

  const released = (await s.api('PATCH', path, { contactBound: false })).json;
  assert.deepEqual([released.order.contact_bound, released.notify.whatsapp, released.notify.whatsappTo],
    [0, false, ''], 'the form agreed to messages about its own request only');
  await s.api('PATCH', `customers/${released.customer.id}`, { waOptIn: true });
  assert.equal((await s.api('GET', path)).json.notify.whatsappTo, VICTIM);
  await s.api('PATCH', path, { contactBound: false });
  assert.deepEqual(s.db.all("SELECT target FROM audit_log WHERE action = 'order.contact_released'")
    .map((row) => row.target), [`order:${id}`]);
  await s.progress(id, NOTE, 'confirmed');
  assert.match(s.phoneGot(VICTIM).join('\n'), /4711/);
});

test('the tracking code from WhatsApp brings the updates of this order there, and of no other', async (t) => {
  const s = await setUp(t);
  const ann = s.browser();
  const { orderCode } = await ann.form({ email: VICTIM_MAIL, kind: 'order' });
  const other = await ann.form({ email: VICTIM_MAIL, kind: 'order', message: 'one more' });
  await s.write(VICTIM, `Where is ${orderCode}?`);
  const order = s.byCode(orderCode);
  assert.deepEqual(contact(order), [VICTIM, VICTIM_MAIL, null, 1]);
  await s.progress(order.id);
  assert.match(s.phoneGot(VICTIM).join('\n'), /4711/);
  await s.progress(s.byCode(other.orderCode).id, 'about the other');
  assert.doesNotMatch(s.phoneGot(VICTIM).join('\n'), /about the other/);
  assert.match(s.mailGot(VICTIM_MAIL).join('\n'), /about the other/);
});

test('a tracking code from an unknown number changes neither the record nor what the stranger hears', async (t) => {
  const s = await setUp(t);
  await s.browser().form({ email: VICTIM_MAIL, phone: `+${STRANGER}` });
  const { orderCode } = await s.browser().form({ email: VICTIM_MAIL, kind: 'order' });
  await s.write(VICTIM, `Where is ${orderCode}?`); // the record has the number of the stranger
  assert.equal(s.customers.get(s.byCode(orderCode).customer_id)?.phone, STRANGER);

  // The stranger's own order in the victim's name says nothing about the one of the victim.
  const forged = await s.browser().form({ email: VICTIM_MAIL, kind: 'order', message: 'forged' });
  await s.write(STRANGER, `Where is ${forged.orderCode}?`);
  await s.progress(s.byCode(orderCode).id);
  s.assertStrangerKnowsNothing(orderCode);
});

test('a number that came with the order is not replaced by the one that sends the code', async (t) => {
  const s = await setUp(t);
  const { orderCode } = await s.browser().form({ phone: `+${VICTIM}`, kind: 'order' });
  await s.write(STRANGER, `Where is ${orderCode}?`);
  assert.deepEqual(contact(s.byCode(orderCode)), [VICTIM, null, null, 1]);
  await s.progress(s.byCode(orderCode).id);
  s.assertStrangerKnowsNothing(orderCode);
});

test('a waiting e-mail about a bound order does not follow the customer to another address', async (t) => {
  const s = await setUp(t);
  const { orderCode } = await s.browser().form({ email: VICTIM_MAIL, kind: 'order' });
  await s.deliver();
  const { customer_id: customerId, id } = s.byCode(orderCode);
  const { send } = s.site.app.services.email;
  s.site.app.services.email.send = async () => { throw new Error('offline'); };
  await s.progress(id);
  s.site.app.services.email.send = send;
  s.customers.update(customerId, { email: STRANGER_MAIL });
  s.site.clock.advance(11 * 60_000);
  await s.deliver();
  s.assertStrangerKnowsNothing(orderCode);
  assert.equal(s.site.app.settings.get('internal.notify.emails', null), null);
});

test('the export contains the addresses of a request, and anonymising removes them everywhere', async (t) => {
  const s = await setUp(t);
  const ann = s.browser();
  await ann.say('I want a quote for a table', `${VICTIM_MAIL} +${VICTIM}`);
  const { orderCode } = await ann.form({ phone: `+${VICTIM}`, email: VICTIM_MAIL, kind: 'order' });
  const { customer_id: id, id: orderId } = s.byCode(orderCode);
  const data = /** @type {any} */ (s.customers.exportData(id));
  assert.deepEqual(contact(data.orders[0]), [VICTIM, VICTIM_MAIL, null, 1]);
  assert.deepEqual(contact(data.interests[0]), [VICTIM, VICTIM_MAIL, null, 1]);
  // Somebody else typed Ann's address together with an own one.
  const other = await s.browser().form({ phone: `+${STRANGER}`, email: VICTIM_MAIL, kind: 'order' });
  assert.deepEqual(contact(s.byCode(other.orderCode)), [STRANGER, VICTIM_MAIL, null, 1]);

  s.customers.anonymize(id);
  assert.deepEqual(contact(s.orders.getOrder(orderId)).slice(0, 3), [null, null, null]);
  assert.deepEqual(contact(s.byCode(other.orderCode)), [STRANGER, null, null, 1]);
  for (const { name } of s.db.all("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE '%fts%'")) {
    const rows = JSON.stringify(s.db.all(`SELECT * FROM ${name}`));
    for (const secret of [VICTIM, VICTIM_MAIL]) assert.equal(rows.includes(secret), false, `${secret} in ${name}`);
  }
});

test('a returning customer who adds a second address on another device hears about the order on both', async (t) => {
  const s = await setUp(t);
  await s.browser().form({ name: 'Ann Lee', phone: `+${VICTIM}`, kind: 'order' });
  const { orderCode } = await s.browser().form({
    name: 'Ann Lee', phone: `+${VICTIM}`, email: VICTIM_MAIL, kind: 'order',
  });
  const order = s.byCode(orderCode);
  assert.equal(s.customers.get(order.customer_id)?.phone, null, 'another record holds the number');
  const { notify } = (await s.api('GET', `orders/${order.id}`)).json;
  assert.deepEqual([notify.whatsappTo, notify.emailTo, notify.reason, notify.emailReason],
    [VICTIM, VICTIM_MAIL, '', '']);
  await s.progress(order.id);
  assert.match(s.phoneGot(VICTIM).join('\n'), /4711/);
  assert.match(s.mailGot(VICTIM_MAIL).join('\n'), /4711/);
});

test('the same with the e-mail address known first', async (t) => {
  const s = await setUp(t);
  await s.browser().form({ name: 'Ann Lee', email: VICTIM_MAIL, kind: 'order' });
  const { orderCode } = await s.browser().form({
    name: 'Ann Lee', phone: `+${VICTIM}`, email: VICTIM_MAIL, kind: 'order',
  });
  const order = s.byCode(orderCode);
  const { notify } = (await s.api('GET', `orders/${order.id}`)).json;
  assert.deepEqual([notify.whatsappTo, notify.emailTo], [VICTIM, VICTIM_MAIL]);
  // The e-mail address sits on the first record, the order on the second: the mail must still leave.
  assert.equal(s.customers.get(order.customer_id)?.email, null);
  await s.progress(order.id);
  assert.match(s.mailGot(VICTIM_MAIL).join('\n'), /4711/);
  assert.match(s.phoneGot(VICTIM).join('\n'), /4711/);
});

test('ordering again from a second device and then sending the code on WhatsApp brings the updates there', async (t) => {
  const s = await setUp(t);
  await s.browser().form({ name: 'Ann Lee', email: VICTIM_MAIL, kind: 'order' });
  // Another browser, the same address and nothing new: the order joins her record, which now counts as "typed by
  // somebody without proof", so no number may be attached to the RECORD any more.
  const { orderCode } = await s.browser().form({ name: 'Ann Lee', email: VICTIM_MAIL, kind: 'order' });
  const order = s.byCode(orderCode);
  await s.write(VICTIM, `Where is ${orderCode}?`);
  assert.equal(s.customers.get(order.customer_id)?.phone, null, 'the record is not changed');
  assert.equal(s.byCode(orderCode).contact_phone, VICTIM, 'but this one order answers the sender of its code');
  await s.progress(order.id);
  assert.match(s.phoneGot(VICTIM).join('\n'), /4711/);
  assert.match(s.mailGot(VICTIM_MAIL).join('\n'), /4711/);

  // Her other order was not proved from WhatsApp and stays as it came.
  const first = /** @type {any[]} */ (s.db.all('SELECT * FROM orders ORDER BY id'))[0];
  assert.equal(first.contact_phone, null);
});

test('a returning customer who gives a known address and a new number in the chat is reached at both', async (t) => {
  const s = await setUp(t);
  await s.browser().form({ name: 'Ann Lee', email: VICTIM_MAIL });
  await s.browser().say('I want a quote for a table', `Ann Lee, ${VICTIM_MAIL}, +${VICTIM}`);
  const lead = s.leads().at(-1);
  assert.deepEqual([lead.source_channel, lead.contact_phone, lead.contact_email, lead.contact_bound],
    ['web_chat', VICTIM, VICTIM_MAIL, 1]);
  await s.deliver();
  assert.ok(s.mailGot(VICTIM_MAIL).length >= 1, 'the confirmation reaches the address she typed');
});

test('nobody who asked to stop is written to, whichever record holds the number', async (t) => {
  const s = await setUp(t);
  await s.browser().form({ phone: '+5491123456789' });
  const { orderCode } = await s.browser().form({ phone: '+541123456789', email: VICTIM_MAIL, kind: 'order' });
  const { id } = s.byCode(orderCode);
  assert.equal(s.byCode(orderCode).contact_wa, 'agreed');
  await s.write('5491123456789', 'stop');
  assert.equal(s.byCode(orderCode).contact_wa, 'stopped');
  const { notify } = (await s.api('GET', `orders/${id}`)).json;
  assert.deepEqual([notify.whatsapp, notify.email], [false, true]);
  assert.match(notify.reason, /not agreed/);
  await s.progress(id);
  assert.doesNotMatch(s.phoneGot('541123456789').join('\n'), /4711/);
  // Whoever types the number into a form is not its owner. The number itself switches the updates on again.
  await s.browser().form({ phone: '+541123456789', email: 'second@victim.example' });
  assert.equal(s.byCode(orderCode).contact_wa, 'stopped');
  await s.write('5491123456789', 'start');
  assert.equal(s.byCode(orderCode).contact_wa, 'agreed');
});

test('a number without any consent gets nothing', async (t) => {
  const s = await setUp(t);
  const { id } = s.customers.upsertByContact({ name: 'Ann', email: VICTIM_MAIL });
  const order = s.orders.createOrder({ customerId: id, title: 'T', contact: { phone: VICTIM, email: VICTIM_MAIL } });
  const notify = async () => (await s.api('GET', `orders/${order.id}`)).json.notify;
  assert.deepEqual([(await notify()).whatsapp, (await notify()).email], [false, true]);
  const agreed = s.orders.createOrder({ customerId: id, title: 'T', contact: { phone: VICTIM, consent: true } });
  assert.deepEqual([agreed.contact_consent, agreed.contact_wa], [1, 'agreed']);
});

test('when the owner corrects an address, the orders that came with it follow', async (t) => {
  const s = await setUp(t);
  const { orderCode } = await s.browser().form({ phone: `+${STRANGER}`, email: VICTIM_MAIL, kind: 'order' });
  const order = s.byCode(orderCode);
  await s.api('PATCH', `customers/${order.customer_id}`, { phone: `+${VICTIM}` });
  await s.progress(order.id);
  assert.match(s.phoneGot(VICTIM).join('\n'), /4711/);
  assert.doesNotMatch(s.phoneGot(STRANGER).join('\n'), /4711/, 'the old number may belong to somebody else');
  await s.api('PATCH', `customers/${order.customer_id}`, { phone: '' });
  assert.deepEqual(contact(s.byCode(orderCode)), [null, VICTIM_MAIL, null, 1]);
});

test('releasing an order never takes away the way it had', async (t) => {
  const s = await setUp(t);
  await s.browser().form({ phone: `+${VICTIM}` });
  const { orderCode } = await s.browser().form({ phone: `+${VICTIM}`, email: VICTIM_MAIL, kind: 'order' });
  const { json } = await s.api('PATCH', `orders/${s.byCode(orderCode).id}`, { contactBound: false });
  assert.deepEqual([json.notify.whatsappTo, json.notify.emailTo, json.released], [VICTIM, VICTIM_MAIL, null]);
});

test('details typed by the owner that lead to a prepared record: first a question, nothing stored or sent', async (t) => {
  const s = await setUp(t);
  await s.browser().form({ email: VICTIM_MAIL, phone: `+${STRANGER}` });
  await s.deliver();
  const body = { title: 'Oak table', customer: { name: 'Victoria Victim', email: VICTIM_MAIL, phone: '' } };
  const state = () => JSON.stringify(['customers', 'orders', 'wa_messages', 'customer_identities', 'customer_links']
    .map((table) => s.db.all(`SELECT * FROM ${table}`)));
  const before = state();
  const asked = await s.api('POST', 'orders', body);
  assert.deepEqual([asked.status, asked.json.error.code], [409, 'customer_exists']);
  assert.match(asked.json.error.message, new RegExp(`customer #1 .*also has \\+${STRANGER}`));
  const [match] = asked.json.error.details.matches;
  assert.deepEqual([match.id, match.phone, match.unconfirmed, match.further],
    [1, STRANGER, ['phone', 'email'], [`+${STRANGER}`]]);
  assert.equal(state(), before);
  assert.equal((await s.api('POST', 'orders', { ...body, confirmCustomerId: 99 })).status, 409, 'another record');

  const { json } = await s.api('POST', 'orders', { ...body, confirmCustomerId: 1 });
  assert.deepEqual(contact(json.order), [null, VICTIM_MAIL, null, 1]);
  assert.equal(json.order.contact_name, 'Victoria Victim');
  await s.progress(json.order.id);
  assert.equal(s.phoneGot(STRANGER).length, 1);
  s.assertStrangerKnowsNothing(json.order.code);
  assert.match(s.mailGot(VICTIM_MAIL).join('\n'), /4711/);
});

test('the other way round, with the number typed by the owner', async (t) => {
  const s = await setUp(t);
  await s.browser().form({ phone: `+${VICTIM}`, email: STRANGER_MAIL });
  await s.deliver();
  const body = { title: 'T', customer: { name: 'Victoria', phone: `+${VICTIM}`, waOptIn: true } };
  assert.equal((await s.api('POST', 'orders', body)).status, 409);
  const { order } = (await s.api('POST', 'orders', { ...body, confirmCustomerId: 1 })).json;
  await s.progress(order.id);
  s.assertStrangerKnowsNothing(order.code);
  assert.match(s.phoneGot(VICTIM).join('\n'), /4711/);
});

test('a known customer whose record says no more than what the owner typed raises no question', async (t) => {
  const s = await setUp(t);
  await s.browser().form({ phone: `+${VICTIM}`, email: VICTIM_MAIL });
  const res = await s.api('POST', 'orders', { title: 'T', customer: {
    name: 'Victoria', phone: `+${VICTIM}`, email: VICTIM_MAIL.toUpperCase(),
  } });
  assert.equal(res.status, 200, res.text);
  assert.deepEqual(s.customers.unconfirmed(s.customers.get(1)), [], 'what the owner enters is confirmed');
});

test('an order for a customer from the list goes to the addresses the owner saw', async (t) => {
  const s = await setUp(t);
  await s.browser().form({ email: VICTIM_MAIL, phone: `+${STRANGER}` });
  const shown = (await s.api('GET', 'customers/1')).json;
  assert.deepEqual(shown.unconfirmed, ['phone', 'email']);
  const sendTo = { phone: STRANGER, email: VICTIM_MAIL };
  const all = await s.api('POST', 'orders', { title: 'T', customerId: 1, sendTo });
  assert.deepEqual(contact(all.json.order), [STRANGER, VICTIM_MAIL, null, 1]);
  const some = await s.api('POST', 'orders', { title: 'T', customerId: 1, sendTo: { ...sendTo, phone: '' } });
  assert.deepEqual(contact(some.json.order), [null, VICTIM_MAIL, null, 1]);
  assert.equal(some.json.order.contact_name, 'Vic');

  s.customers.update(1, { phone: `+${VICTIM}` });
  const changed = await s.api('POST', 'orders', { title: 'T', customerId: 1, sendTo });
  assert.deepEqual([changed.status, changed.json.error.code], [409, 'contact_changed']);
  assert.equal(s.orders.listOrders().total, 2);
  assert.deepEqual((await s.api('GET', 'customers/1')).json.unconfirmed, ['email']);
  assert.equal((await s.api('POST', 'orders', { title: 'T', customerId: 1, sendTo: 'x' })).status, 400);
});

test('a number counts as confirmed once somebody wrote from it', async (t) => {
  const s = await setUp(t);
  await s.browser().form({ phone: `+${VICTIM}` });
  assert.deepEqual(s.customers.unconfirmed(s.customers.get(1)), ['phone']);
  await s.write(VICTIM, 'Hello');
  assert.deepEqual(s.customers.unconfirmed(s.customers.get(1)), []);
});

test('the name of the real person never gets into a record that a stranger prepared', async (t) => {
  const s = await setUp(t);
  const stranger = s.browser();
  await stranger.say('I want a quote for a table', `${VICTIM_MAIL} +${STRANGER}`);
  assert.equal(s.customers.get(1)?.name, '');
  await s.browser().form({ name: 'Victoria Victim', email: VICTIM_MAIL, kind: 'order' });
  assert.equal(s.customers.get(1)?.name, '');
  await s.browser().form({ name: 'Whoever', phone: `+${STRANGER}` });
  await s.deliver();
  assert.doesNotMatch(s.phoneGot(STRANGER).join('\n'), /Victoria/);
});

test('the name typed with a request is kept when the record has another one', async (t) => {
  const s = await setUp(t);
  const shared = s.browser();
  await shared.form({ name: 'Peter Miller', email: 'home@miller.example', kind: 'order' });
  const { orderCode } = await shared.form({ name: 'Anna Miller', email: 'home@miller.example', kind: 'order' });
  const { json } = await s.api('GET', `orders/${s.byCode(orderCode).id}`);
  assert.deepEqual([json.customer.name, json.order.contact_name], ['Peter Miller', 'Anna Miller']);
  assert.equal((await s.api('GET', `interests/${json.order.interest_id}`)).json.interest.contact_name, 'Anna Miller');
  assert.equal((await s.api('GET', 'orders?q=anna')).json.total, 1);
  assert.equal((await s.api('GET', 'interests?q=anna')).json.total, 1);
  assert.deepEqual((await s.api('GET', 'customers?q=anna')).json.items.map((/** @type {any} */ c) => c.id), [1]);
  assert.match((await s.api('GET', 'export/orders.csv')).text, /Requested by[^]*Anna Miller/);
  assert.match((await s.api('GET', 'overview')).text, /created for Anna Miller/);
  assert.match(JSON.stringify(s.customers.exportData(1)), /Anna Miller/);
  s.customers.anonymize(1);
  for (const { name } of s.db.all("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE '%fts%'")) {
    assert.doesNotMatch(JSON.stringify(s.db.all(`SELECT * FROM ${name}`)), /Anna|Peter|Miller/, name);
  }
});

test('the code of an order sent from WhatsApp brings its updates there, also when strangers know the customer', async (t) => {
  const s = await setUp(t);
  await s.browser().form({ email: VICTIM_MAIL, kind: 'order' });
  const { orderCode } = await s.browser().form({ email: VICTIM_MAIL, kind: 'order', message: 'from the laptop' });
  const { id, customer_id: customerId } = s.byCode(orderCode);
  s.orders.addSender(id, { phone: `+${VICTIM}`, userId: null });
  assert.deepEqual([contact(s.byCode(orderCode)), s.byCode(orderCode).contact_wa],
    [[VICTIM, VICTIM_MAIL, null, 1], 'agreed']);
  assert.equal(s.customers.get(customerId)?.phone, null, 'the record of the customer does not change');
  assert.deepEqual(contact(s.orders.getOrder(1)), [null, VICTIM_MAIL, null, 1], 'nor does another order');
});
