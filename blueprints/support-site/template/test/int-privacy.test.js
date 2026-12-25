// @ts-check
/** Export and anonymisation of a customer who used every part of the site (SPEC §9, §13). */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { OWNER, startShop } from './fake-graph-api.js';
import { waitUntil } from './helpers.js';

const ANN = '5491123456789'; // as WhatsApp reports it
const TYPED = '+54 11 2345 6789'; // as Ann types it
const MINUTE = 60_000;

/** Every value of every table that mentions the person. @param {any} db @param {RegExp} pattern @returns {string[]} */
function traces(db, pattern) {
  const tables = db.all("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'kb_%' "
    + "AND name NOT LIKE 'sqlite_%'").map((/** @type {any} */ row) => row.name);
  assert.ok(tables.length > 10);
  return tables.flatMap((/** @type {string} */ table) => db.all(`SELECT * FROM ${table}`)
    .map((/** @type {any} */ row) => `${table}: ${JSON.stringify(row)}`)
    .filter((/** @type {string} */ text) => pattern.test(text)));
}

test('export holds everything about one person; anonymising removes the person and keeps the business', async (t) => {
  const s = await startShop(t, { env: { SMTP_HOST: 'mail.invalid', OWNER_EMAIL: 'boss@oak.example' } });
  // No mail server: the e-mails stay in the queue.
  s.app.services.email = { enabled: () => true, send: async () => { throw new Error('unreachable'); } };
  const web = s.visitor();
  await web.visit();
  await web.say('I want to order a table');
  await web.say(`Annabel Quist, ${TYPED}`);
  s.clock.advance(MINUTE);
  const { orderCode } = (await web.form({
    kind: 'order', name: 'Annabel Quist', phone: TYPED, email: 'Annabel@Quist.example',
    message: 'Please ring Annabel at 011 2345-6789',
  })).json;
  await s.write(ANN, `Hi, Annabel here. Where is ${orderCode}?`, 'Annabel Q');
  await s.write(ANN, 'talk to a person');
  const customer = s.customers.getByPhone(TYPED);
  const order = s.orders.getOrderByCode(orderCode);
  s.orders.updateOrder(order.id, { title: 'Table for Annabel' });
  await s.write(OWNER, 'orders');
  await s.write(OWNER, 'leads');
  await s.write(OWNER, `status ${orderCode} ready Dear Annabel, come and get it`);
  await s.write(OWNER, 'reply 2 Hello Annabel, how can we help?');
  // Somebody else with a similar name, before and after.
  const other = s.visitor();
  const second = (await other.form({ kind: 'order', name: 'Annabel Other', phone: '+1 555 010 0999' })).json.orderCode;
  await other.say('This is Annabel Other speaking');
  await s.write(OWNER, 'orders');
  await s.app.jobs.runNow('notify.emails');
  s.customers.update(customer.id, { notes: 'Lives at Oak Street 5' });
  s.orders.setStatus(order.id, 'shipped'); // still queued when the customer goes, or simulated: both must be clean
  assert.equal(s.count('customers'), 2);

  const data = s.customers.exportData(customer.id);
  assert.deepEqual([data.visitors.length, data.conversations.length, data.interests.length, data.orders.length],
    [1, 2, 2, 1]);
  const exported = JSON.stringify(data);
  assert.ok(data.whatsappMessages.length >= 7);
  assert.match(exported, /Annabel here/);
  assert.match(exported, /come and get it/);
  assert.doesNotMatch(exported, /Annabel Other|0100999|Someone wants a person|New order/);
  assert.equal(s.customers.exportData(s.customers.getByPhone('+15550100999').id).whatsappMessages.length, 1);

  const before = { customers: s.count('customers'), orders: s.count('orders'), messages: s.count('messages') };
  s.customers.anonymize(customer.id);
  await s.whatsapp.processOutbox();
  await s.app.jobs.runNow('notify.emails');

  assert.deepEqual(traces(s.db, /quist|2345\D?6789|oak street/i), []);
  const left = traces(s.db, /annabel/i);
  assert.ok(left.length > 0 && left.every((text) => /Annabel Other/.test(text)), left.join('\n'));
  const after = { customers: s.count('customers'), orders: s.count('orders'), messages: s.count('messages') };
  assert.deepEqual(after, before);
  assert.equal(s.outbox().filter((m) => m.phone === 'anonymized' && m.status === 'queued').length, 0);

  const track = (await s.visitor().call('GET', `/api/orders/track?code=${orderCode}`));
  assert.deepEqual([track.status, track.json.status, track.json.events.length], [200, 'shipped', 3]);
  assert.doesNotMatch(track.text, /annabel/i);
  assert.equal((await other.call('GET', `/api/orders/track?code=${second}`)).json.title, 'Tables');
  assert.deepEqual([s.orders.getOrder(order.id).customer_id, s.orders.listEvents(order.id).length], [customer.id, 3]);

  // The person may come back and is a new customer; nothing of the old record returns.
  assert.equal((await s.write(ANN, 'Hello')).answered, false);
  await web.say('I want to order a desk');
  await web.say('annabel@quist.example');
  const fresh = s.customers.find({ q: 'quist' }).items;
  assert.equal(fresh.length, 1);
  assert.notEqual(fresh[0].id, customer.id);
  assert.deepEqual(s.customers.get(customer.id), {
    ...s.customers.get(customer.id), name: '', phone: null, email: null, wa_user_id: null, notes: '', wa_opt_in: 0,
  });
  s.orders.setStatus(order.id, 'delivered');
  assert.equal(s.outbox({ purpose: 'customer_update' }).filter((m) => m.status === 'queued').length, 0);
});

test('an answer the model is still writing does not bring back an anonymised customer', async (t) => {
  /** @type {(response: Response) => void} */
  let finish = () => {};
  let asked = false;
  const s = await startShop(t, {
    env: { AI_BASE_URL: 'http://ai.test/v1' },
    fetch: /** @type {any} */ (() => {
      asked = true;
      return new Promise((resolve) => { finish = resolve; });
    }),
  });
  await s.visitor().form({ phone: TYPED });
  const pending = s.write(ANN, 'Could you build a desk?');
  await waitUntil(() => asked);
  s.customers.anonymize(s.customers.getByPhone(TYPED).id);
  finish(new Response(JSON.stringify({ choices: [{ message: { content: 'Of course!' } }] })));
  await pending;
  await s.whatsapp.processOutbox();
  assert.deepEqual(traces(s.db, /23456789/), []);
  assert.equal(s.outbox({ purpose: 'chat_reply' }).length, 0);
  assert.equal(s.chat.listConversations({ status: 'open' }).total, 0);
  assert.deepEqual(s.site.errors(), []);
});

test('messages that went to an earlier number of the customer are found, too', async (t) => {
  const s = await startShop(t);
  const { orderCode } = (await s.visitor().form({ kind: 'order' })).json;
  const customer = s.customers.getByPhone('+15550100200');
  s.customers.update(customer.id, { phone: '+15550100777' });
  const { id } = s.orders.getOrderByCode(orderCode);
  s.orders.updateOrder(id, { contactBound: false }); // otherwise nothing goes to a number the order did not come with
  s.orders.setStatus(id, 'ready');
  const phones = s.customers.exportData(customer.id).whatsappMessages.map((/** @type {any} */ m) => m.phone);
  assert.deepEqual(phones, ['15550100200', '15550100777']);
  s.customers.anonymize(customer.id);
  assert.deepEqual(s.outbox({ purpose: 'customer_update' }).map((m) => m.phone), ['anonymized', 'anonymized']);
});
