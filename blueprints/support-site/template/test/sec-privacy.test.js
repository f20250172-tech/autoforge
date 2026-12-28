// @ts-check
/** Deleting personal data finds earlier and additional details, also in the records of other people (SPEC §4, §13). */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loginAsAdmin } from './helpers.js';
import { startShop } from './fake-graph-api.js';

/** Every row of every table that matches. @param {any} db @param {RegExp} pattern @returns {string[]} */
function traces(db, pattern) {
  return db.all("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'kb_%' "
    + "AND name NOT LIKE 'sqlite_%'").flatMap((/** @type {any} */ { name }) => (
    db.all(`SELECT * FROM ${name}`).map((/** @type {any} */ row) => `${name}: ${JSON.stringify(row)}`)))
    .filter((/** @type {string} */ text) => pattern.test(text));
}

const ANN = { name: 'Annabel Quist', phone: '+15550100201', email: 'annabel@old.example' };

/** @param {any} s @param {number} id */
const details = (s, id) => s.customers.exportData(id).formerAndAdditionalDetails
  .map((/** @type {any} */ row) => `${row.kind} ${row.value}`).sort();

test('details that the admin corrected are exported, and deleted everywhere', async (t) => {
  const s = await startShop(t);
  await s.visitor().form({ ...ANN, kind: 'order', message: 'Ask for Quist at annabel@old.example' });
  const { id } = s.customers.getByPhone(ANN.phone);
  const res = await s.site.request('PATCH', `/admin/api/customers/${id}`, {
    ...await loginAsAdmin(s.site),
    body: { name: 'Annabel Miller', phone: '+15550100777', email: 'annabel@new.example' },
  });
  assert.equal(res.status, 200);
  assert.deepEqual(details(s, id), ['email annabel@old.example', 'name Annabel Quist', 'phone 15550100201']);
  s.customers.update(id, { name: 'Annabel Quist' });
  assert.deepEqual(details(s, id), ['email annabel@old.example', 'name Annabel Miller', 'phone 15550100201'],
    'a value that is valid again is no earlier one');

  s.customers.anonymize(id);
  assert.deepEqual(traces(s.db, /annabel|quist|miller|0100201|0100777|(?:old|new)\.example/i), []);
  assert.equal(s.count('customer_identities'), 0);
});

test('a second address from a later form is deleted, too', async (t) => {
  const s = await startShop(t);
  const web = s.visitor();
  await web.form(ANN);
  await web.form({ ...ANN, name: 'Anna Q', email: 'anna@second.example', message: 'write to anna@second.example' });
  const { id, notes } = s.customers.getByPhone(ANN.phone);
  assert.match(notes, /Also gave the e-mail address anna@second\.example\./);
  assert.deepEqual(details(s, id), ['email anna@second.example', 'name Anna Q']);
  assert.ok(traces(s.db, /second\.example/).length > 3);
  s.customers.anonymize(id);
  assert.deepEqual(traces(s.db, /second\.example|anna/i), []);
});

test('what a merged WhatsApp contact was called is remembered and deleted', async (t) => {
  const s = await startShop(t);
  await s.write('15550100201', 'Hello, Quisty here', 'Quisty Pie');
  const { orderCode } = (await s.visitor().form({ ...ANN, phone: undefined, kind: 'order' })).json;
  await s.write('15550100201', `Where is ${orderCode}?`, 'Quisty Pie');
  const { id, email } = s.customers.getByPhone(ANN.phone);
  assert.equal(email, ANN.email);
  assert.deepEqual(details(s, id), ['name Quisty Pie']);
  s.customers.anonymize(id);
  assert.deepEqual(traces(s.db, /quist|0100201/i), []);
});

test('an earlier number that belongs to somebody else now stays in that customer’s records', async (t) => {
  const s = await startShop(t);
  await s.visitor().form({ ...ANN, message: 'Call me at +15550100201' });
  const { id } = s.customers.getByPhone(ANN.phone);
  s.customers.update(id, { phone: '+15550100777' });
  const { orderCode } = (await s.visitor().form({
    name: 'Ben Ode', phone: ANN.phone, kind: 'order', message: 'Call me at +15550100201',
  })).json;
  const ben = s.customers.getByPhone(ANN.phone);
  assert.notEqual(ben.id, id);
  assert.ok(s.customers.exportData(id).whatsappMessages.every((/** @type {any} */ m) => !m.body.includes('Ben')));

  s.customers.anonymize(id);
  assert.equal(s.customers.get(ben.id).phone, '15550100201');
  assert.equal(s.orders.getOrderByCode(orderCode).details, 'Call me at +15550100201');
  assert.ok(s.outbox({ purpose: 'customer_update' })
    .some((m) => m.phone === '15550100201' && m.body.includes(orderCode)));
  const own = s.db.all('SELECT message FROM interests WHERE customer_id = ?', id);
  assert.deepEqual(own.map((/** @type {any} */ row) => row.message), ['Call me at [removed]']);
});

test('a person disappears from chats, chat states, enquiries and notes of other customers', async (t) => {
  const s = await startShop(t);
  await s.visitor().form(ANN);
  const ann = s.customers.getByPhone(ANN.phone);
  const bob = s.customers.upsertByContact({ name: 'Bob Will', email: 'bob@x.example', source: 'admin' });
  s.customers.update(bob.id, { notes: 'Pays in cash\nFriend of Annabel, +1 555 010 0201' });
  /** @param {string} state @param {string[]} bodies */
  const chat = (state, bodies) => {
    const { lastInsertRowid: id } = s.db.run("INSERT INTO conversations (channel, customer_id, state, created_at, "
      + "updated_at) VALUES ('web', ?, ?, 1, 1)", bob.id, JSON.stringify({ pendingInterest: { message: state } }));
    for (const body of bodies) {
      s.db.run("INSERT INTO messages (conversation_id, direction, sender, body, created_at) VALUES (?, 'in', "
        + "'visitor', ?, 1)", id, body);
    }
    return id;
  };
  // Both used one computer.
  const shared = chat('Annabel Quist, 555 010 0201 wants a table', [
    'I want to order a table', 'Annabel Quist, +1 555 010 0201', 'Annabel Quist again', 'annabel@old.example please',
  ]);
  const apart = chat('nothing', ['Greetings to Annabel Quist', 'Annabel is a nice name', 'My number is 1555010020']);
  s.orders.createInterest({ customerId: bob.id, kind: 'inquiry', message: 'The same table as Annabel Quist, '
    + 'annabel@old.example', sourceChannel: 'web_form' });
  const mine = s.orders.createOrder({ customerId: bob.id, title: 'Chair', details: 'Bring to Annabel Quist, 555 010 0201',
    by: 'admin' });

  s.customers.anonymize(ann.id);
  /** @param {number} id */
  const bodies = (id) => s.db.all('SELECT body FROM messages WHERE conversation_id = ? ORDER BY id', id)
    .map((/** @type {any} */ row) => row.body);
  assert.deepEqual(bodies(shared), ['I want to order a table', '[removed], [removed]', '[removed] again',
    '[removed] please']);
  assert.deepEqual(bodies(apart), ['Greetings to Annabel Quist', 'Annabel is a nice name', 'My number is 1555010020'],
    'without an address the name may be anybody’s');
  assert.equal(JSON.parse(s.db.get('SELECT state FROM conversations WHERE id = ?', shared).state)
    .pendingInterest.message, '[removed], [removed] wants a table');
  assert.equal(s.customers.get(bob.id).notes, 'Pays in cash\nFriend of [removed], [removed]');
  assert.equal(s.orders.getOrder(mine.id).details, 'Bring to [removed], [removed]');
  // Not only the last four digits: a random message id can contain those by chance.
  assert.deepEqual(traces(s.db, /010\D?0201|old\.example/i), []);
  assert.equal(s.customers.get(bob.id).name, 'Bob Will');
});

test('a namesake keeps the name', async (t) => {
  const s = await startShop(t);
  await s.visitor().form(ANN);
  const { id } = s.customers.getByPhone(ANN.phone);
  await s.visitor().form({ name: 'Annabel Quist', phone: '+15550100300', message: 'This is Annabel Quist' });
  s.customers.anonymize(id);
  const other = s.customers.getByPhone('+15550100300');
  assert.equal(other.name, 'Annabel Quist');
  const { message } = s.db.get('SELECT message FROM interests WHERE customer_id = ?', other.id);
  assert.equal(message, 'This is Annabel Quist');
});

test('a customer called like an ordinary phrase takes nothing out of other people’s records', async (t) => {
  const s = await startShop(t);
  const ann = s.visitor();
  const { orderCode } = (await ann.form({
    name: 'Ann Lee', phone: '+15550100300', kind: 'order', message: 'Please get back to me. Thank you very much',
  })).json;
  await ann.say('Thank you for the quick answer');
  const { id } = s.orders.getOrderByCode(orderCode);
  s.orders.setStatus(id, 'ready', { note: 'Thank you for your order', by: 'admin' });
  s.orders.updateInterest(1, { note: 'Thank you card goes with it' });
  const all = () => JSON.stringify(['orders', 'order_events', 'interests', 'messages', 'conversations', 'wa_messages']
    .map((table) => s.db.all(`SELECT * FROM ${table} WHERE id <= 6`)));
  const [before, tracking] = [all(), JSON.stringify(s.orders.publicTracking(orderCode))];
  for (const [i, name] of ['Custom order', 'Thank you', 'Get back', 'thank'].entries()) {
    const spam = s.customers.upsertByContact({ name, email: `spam${i}@evil.example` });
    s.customers.anonymize(spam.id);
  }
  assert.equal(all(), before);
  assert.equal(JSON.stringify(s.orders.publicTracking(orderCode)), tracking);
});

test('texts of the team and the site in other records lose an address of the person, but no words', async (t) => {
  const s = await startShop(t);
  const { id: spam } = s.customers.upsertByContact({ name: 'Custom order', email: 'spam@evil.example' });
  const { id: ann } = s.customers.upsertByContact({ name: 'Ann', email: 'ann@x.example' });
  const order = s.orders.createOrder({ customerId: ann, title: 'Custom order for spam@evil.example', by: 'admin' });
  s.orders.setStatus(order.id, 'ready', { note: 'Custom order, see spam@evil.example', by: 'admin' });
  s.customers.anonymize(spam);
  assert.equal(s.orders.getOrder(order.id).title, 'Custom order for [removed]');
  assert.equal(s.orders.listEvents(order.id)[1].note, 'Custom order, see [removed]');
});

test('somebody who goes on writing after the deletion is not called "[removed]"', async (t) => {
  const s = await startShop(t);
  const ann = s.visitor();
  await ann.say('I want a quote for a table');
  await ann.say('Annabel Quist, annabel@old.example');
  s.customers.anonymize(1);
  await ann.say('I want a quote for a table');
  await ann.say('anna@new.example');
  const rows = s.db.all('SELECT contact_name, contact_email FROM interests ORDER BY id DESC LIMIT 1');
  assert.doesNotMatch(JSON.stringify([rows, s.db.all('SELECT name FROM customers')]), /removed/);
});
