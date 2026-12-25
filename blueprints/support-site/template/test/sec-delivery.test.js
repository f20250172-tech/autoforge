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

test('a chat that is only linked to a customer sends nothing to addresses nobody typed there', async (t) => {
  const s = await setUp(t);
  const shared = s.browser();
  await shared.form({ email: VICTIM_MAIL, phone: `+${STRANGER}` });
  await s.deliver();
  const before = [s.phoneGot(STRANGER).length, s.mailGot(VICTIM_MAIL).length];
  await shared.say('I want a quote for a table');
  await s.deliver();
  assert.deepEqual(contact(s.leads()[1]), [null, null, null, 1]);
  assert.deepEqual([s.phoneGot(STRANGER).length, s.mailGot(VICTIM_MAIL).length], before);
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

test('an order the owner enters uses every address on the record', async (t) => {
  const s = await setUp(t);
  const { json } = await s.api('POST', 'orders', { title: 'Oak table', customer: {
    name: 'Ann', phone: `+${VICTIM}`, email: VICTIM_MAIL, waOptIn: true,
  } });
  assert.deepEqual(contact(json.order), [null, null, null, 0]);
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
    [0, true, VICTIM]);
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

test('a tracking code binds nothing when the number does not get onto the record', async (t) => {
  const s = await setUp(t);
  await s.browser().form({ email: VICTIM_MAIL, phone: `+${STRANGER}` });
  const { orderCode } = await s.browser().form({ email: VICTIM_MAIL, kind: 'order' });
  await s.write(VICTIM, `Where is ${orderCode}?`); // the record has the number of the stranger
  assert.deepEqual(contact(s.byCode(orderCode)), [null, VICTIM_MAIL, null, 1]);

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
