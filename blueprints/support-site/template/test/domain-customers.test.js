// @ts-check
import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeEmail, normalizePhoneFallback } from '../src/customers.js';
import { startTestApp } from './helpers.js';

const MINUTE = 60_000;

/** @param {import('node:test').TestContext} t @param {Record<string, string>} [env] */
async function setUp(t, env) {
  const site = await startTestApp({ clock: true, env });
  t.after(site.close);
  // Independent of the WhatsApp module; one test below covers the delegation.
  site.app.services.whatsapp = undefined;
  return { site, db: site.app.db, customers: site.app.services.customers, orders: site.app.services.orders };
}

/** @param {number} status @param {string[]} [fields] */
const fails = (status, fields) => (/** @type {any} */ err) => {
  assert.equal(err.status, status);
  if (fields) assert.deepEqual(Object.keys(err.fields), fields);
  return true;
};

test('e-mail addresses', () => {
  assert.equal(normalizeEmail('  Ann.Lee+x@Mail.Example.COM '), 'ann.lee+x@mail.example.com');
  assert.equal(normalizeEmail('info@müller.example'), 'info@müller.example');
  for (const bad of ['', 'a', 'a@b', '@b.example', 'a@@b.example', 'a b@c.example', 'a..b@c.example', '.a@c.example',
    'a@-c.example',
    'a@c.example.', 'a@c..example', 'a@b.example\nbcc:x@y.example', '<a@b.example>', `${'a'.repeat(65)}@b.example`,
    `a@${'b.'.repeat(140)}example`, null, 5]) {
    assert.equal(normalizeEmail(bad), null, String(bad));
  }
});

test('fallback phone normalisation', () => {
  /** @type {[any, string, string | null][]} */
  const cases = [
    ['+1 (555) 010-0200', '', '15550100200'], ['0044 20 7946 0000', '', '442079460000'],
      ['15550100200', '49', '15550100200'],
    ['020 7946 0000', '44', '442079460000'], ['5550100200', '1', '15550100200'], ['+4512345678', '45', '4512345678'],
    ['020 7946 0000', '', null], ['1234567', '', null], ['1234567890123456', '', null], ['555-CALL-NOW', '1', null],
    ['+', '', null], ['', '1', null], [15550100200, '', null], ['+1 555 010 0200 ext 5', '', null],
  ];
  for (const [raw, country, expected] of cases) assert.equal(normalizePhoneFallback(raw, country), expected,
    String(raw));
});

test('phone normalisation uses WA_DEFAULT_COUNTRY, or the WhatsApp service when it can do it', async (t) => {
  const { site, customers } = await setUp(t, { WA_DEFAULT_COUNTRY: '45' });
  assert.equal(customers.normalizePhone('12 34 56 78'), '4512345678');
  const customer = customers.upsertByContact({ phone: '12345678', source: 'admin' });
  assert.equal(customers.getByPhone('4512345678').id, customer.id, 'the stored form is not prefixed again');
  assert.equal(customers.getByPhone('+45 12345678').id, customer.id);
  assert.equal(customers.getByPhone('rubbish'), null);

  /** @type {any[]} */
  const calls = [];
  site.app.services.whatsapp = { normalizePhone: (/** @type {any[]} */ ...args) =>
    { calls.push(args); return '4999999999'; } };
  assert.equal(customers.normalizePhone('anything'), '4999999999');
  assert.deepEqual(calls, [['anything', '45']]);
  site.app.services.whatsapp = { normalizePhone() { throw new Error('bad number'); } };
  assert.equal(customers.normalizePhone('1'), null);
  site.app.services.whatsapp = { normalizePhone: () => null };
  assert.throws(() => customers.upsertByContact({ phone: '+15550100200' }), fails(400, ['phone']));
});

test('upsertByContact creates, fills gaps and never loses a name', async (t) => {
  const { site, customers } = await setUp(t);
  const a = customers.upsertByContact({ name: '  Ann \n Lee ', phone: '+1 555 010 0200', source: 'web_form' });
  assert.deepEqual([a.name, a.phone, a.email, a.wa_opt_in, a.wa_opt_in_at, a.source],
    ['Ann Lee', '15550100200', null, 0, null, 'web_form']);
  site.clock.advance(MINUTE);
  const b = customers.upsertByContact({ name: '', phone: '15550100200', email: 'Ann@X.example', waOptIn: true,
    source: 'web_chat' }, { actingCustomerId: a.id });
  assert.deepEqual([b.id, b.name, b.email, b.wa_opt_in, b.wa_opt_in_at],
    [a.id, 'Ann Lee', 'ann@x.example', 0, null], 'typed consent counts for the request, not for the record');
  assert.equal(b.source, 'web_form');
  assert.equal(b.updated_at, site.clock.now());
  const c = customers.upsertByContact({ name: 'Somebody Else', email: 'ANN@x.example', waOptIn: false });
  assert.deepEqual([c.id, c.name], [a.id, 'Ann Lee']);
  assert.throws(() => customers.upsertByContact({ name: 'No contact' }), fails(400, ['phone', 'email']));
  assert.throws(() => customers.upsertByContact({ phone: 'abc' }), fails(400, ['phone']));
  assert.throws(() => customers.upsertByContact({ email: 'abc', phone: '+15550100200' }), fails(400, ['email']));
  assert.equal(customers.find().total, 1);
});

test('merge rules: phone, then WhatsApp user id, then e-mail; conflicts leave a note', async (t) => {
  const { customers } = await setUp(t);
  const phone = customers.upsertByContact({ name: 'P', phone: '+15550100201' });
  const user = customers.upsertByContact({ name: 'U', waUserId: 'US.123' });
  const mail = customers.upsertByContact({ name: 'E', email: 'e@x.example' });
  assert.equal(new Set([phone.id, user.id, mail.id]).size, 3);

  const trusted = { trusted: true };
  const all = customers.upsertByContact({ phone: '+15550100201', waUserId: 'US.123', email: 'e@x.example' }, trusted);
  assert.deepEqual([all.id, all.email, all.wa_user_id], [phone.id, null, null]);
  assert.match(all.notes, new RegExp(`WhatsApp user id of customer #${user.id};`));
  assert.match(all.notes, new RegExp(`e-mail address of customer #${mail.id};`));
  assert.doesNotMatch(all.notes, /e@x/);
  const repeat = customers.upsertByContact({ phone: '+15550100201', waUserId: 'US.123', email: 'e@x.example' }, trusted);
  assert.equal(repeat.notes, all.notes, 'noted once');
  const { notes, ...rest } = customers.get(mail.id);
  assert.deepEqual({ ...rest, notes: '' }, mail);
  assert.match(notes, /Customer #1 gave the e-mail address of this customer; possibly the same person\.$/);
  assert.equal(customers.upsertByContact({ waUserId: 'US.123', email: 'e@x.example' }).id, user.id);

  const filled = customers.upsertByContact(
    { email: 'e@x.example', phone: '+15550100202', waOptIn: true, source: 'admin' }, trusted);
  assert.deepEqual([filled.id, filled.phone, filled.wa_opt_in], [mail.id, '15550100202', 1]);
});

test('another number of the acting customer is noted, never replaces the known one, and brings no consent', async (t) => {
  const { customers } = await setUp(t);
  const ann = customers.upsertByContact({ name: 'V', phone: '+15550100200', email: 'v@x.example' });
  const acting = { actingCustomerId: ann.id };
  const after = customers.upsertByContact({ phone: '+15550666666', email: 'v@x.example', waOptIn: true }, acting);
  assert.deepEqual([after.id, after.phone, after.wa_opt_in], [ann.id, '15550100200', 0]);
  assert.match(after.notes, /Also gave the phone number 15550666666\./);
  for (let i = 0; i < 300; i++) {
    customers.upsertByContact({ phone: `+1555${String(i).padStart(7, '0')}`, email: 'v@x.example' }, acting);
  }
  assert.ok(customers.get(ann.id).notes.length <= 4000);
});

test('find and update', async (t) => {
  const { customers } = await setUp(t);
  const ann = customers.upsertByContact({ name: 'Ann', phone: '+15550100200', waOptIn: true });
  const bob = customers.upsertByContact({ name: 'Bob_1', email: 'bob@x.example' });
  assert.deepEqual(customers.find({ q: 'b_' }).items.map((/** @type {any} */ c) => c.id), [bob.id]);
  assert.deepEqual(customers.find({ q: '(555) 010' }).items.map((/** @type {any} */ c) => c.id), [ann.id]);
  assert.deepEqual([customers.find({ limit: 1 }).items[0].id, customers.find({ limit: 1 }).total], [bob.id, 2]);

  const next = customers.update(ann.id, { name: 'Ann B', notes: 'VIP\nnice', email: 'ANN@x.example', id: 9,
    wa_opt_in: 0 });
  assert.deepEqual([next.id, next.name, next.notes, next.email, next.wa_opt_in, next.wa_opt_in_at],
    [ann.id, 'Ann B', 'VIP\nnice', 'ann@x.example', 0, null]);
  assert.equal(customers.update(ann.id, { waOptIn: true }).wa_opt_in, 1);
  const without = customers.update(ann.id, { phone: '' });
  assert.deepEqual([without.phone, without.wa_opt_in], [null, 0]);
  assert.throws(() => customers.update(ann.id, { email: 'bob@x.example' }), fails(409, ['email']));
  assert.throws(() => customers.update(ann.id, { email: 'nope' }), fails(400, ['email']));
  assert.throws(() => customers.update(ann.id, { waOptIn: 'yes' }), fails(400, ['waOptIn']));
  assert.throws(() => customers.update(404, {}), fails(404));
  assert.equal(customers.get('1 OR 1=1'), null);
});

/** A customer with something in every table. @param {Awaited<ReturnType<typeof setUp>>} env */
function populate({ site, db, customers, orders }) {
  const { bus, services } = site.app;
  const now = () => site.clock.now();
  const step = () => site.clock.advance(MINUTE);
  db.run("INSERT INTO visitors (id, first_seen, last_seen, visits, ua, ip_hash) "
    + "VALUES ('v1', 1, 1, 0, 'Firefox', 'h1')");
  services.visitors.recordVisit({ id: 'v1' }, { path: '/', referrer: 'https://s.example/' });
  step();
  const chat = db.run("INSERT INTO conversations (channel, visitor_id, state, created_at, updated_at) "
    + "VALUES ('web', 'v1', ?, 1, 1)",
    JSON.stringify({ pending: { summary: 'Ann Marie wants oak' } })).lastInsertRowid;
  const message = db.run('INSERT INTO messages (conversation_id, direction, sender, body, created_at) '
    + 'VALUES (?, ?, ?, ?, ?)',
    chat, 'in', 'visitor', 'I am ann marie, call (555) 010-0200 or ANN@x.example', now()).lastInsertRowid;
  bus.emit('chat.message', { conversation: { id: chat },
    message: { id: message, conversation_id: chat, body: 'Ann here' } });
  step();
  const customer = customers.upsertByContact({
    name: 'Ann Marie', phone: '+15550100200', email: 'ann@x.example', waUserId: 'US.77', waOptIn: true,
  });
  services.visitors.linkCustomer('v1', customer.id);
  customers.update(customer.id, { notes: 'likes oak' });
  const interest = orders.createInterest({
    customerId: customer.id, visitorId: 'v1', kind: 'order', offeringKey: 'table', message: 'For Marie',
      sourceChannel: 'web_form',
  });
  step();
  const order = orders.createOrder({ customerId: customer.id, interestId: interest.id, title: 'Tables',
    details: 'Ring 555 010 0200', amount: 9 });
  step();
  orders.setStatus(order.id, 'confirmed', { note: 'Dear Ann, thanks' });
  step();
  const wa = (/** @type {any} */ row) => {
    const all = {
      direction: 'out', phone: '15550100200', body: 'x', purpose: 'customer_update', status: 'sent', created_at: now(),
        updated_at: now(), ...row,
    };
    const keys = Object.keys(all);
    return db.run(`INSERT INTO wa_messages (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`,
      .../** @type {any[]} */ (Object.values(all))).lastInsertRowid;
  };
  const ids = {
    queued: wa({ body: 'Hi Ann, order confirmed', status: 'queued', next_attempt_at: 5 }),
    byUser: wa({ phone: null, wa_user_id: 'US.77', direction: 'in', purpose: 'inbound', status: 'received',
      body: 'thanks' }),
    copy: wa({ direction: 'in', purpose: 'inbound', status: 'received', conversation_id: chat, body: 'same text' }),
    alert: wa({ phone: '4999', purpose: 'owner_alert', related_type: 'order', related_id: order.id,
      body: 'New order from Ann Marie +15550100200',
      template: JSON.stringify({ text: 'Ann Marie' }) }),
    other: wa({ phone: '15550100999', body: 'Ann Marie and Will are great' }),
  };
  db.run("INSERT INTO messages (conversation_id, direction, sender, body, created_at) "
    + "VALUES (?, 'in', 'customer', 'same text', ?)", chat, now());
  return { customer, order, interest, chat, ids };
}

test('timeline merges every source newest first, without duplicates', async (t) => {
  const env = await setUp(t);
  const { customer, order, chat } = populate(env);
  const entries = env.customers.timeline(customer.id);
  assert.deepEqual(entries.map((/** @type {any} */ e) => e.type), [
    'message', 'whatsapp', 'whatsapp', 'order_event', 'order_event', 'order', 'interest', 'message', 'page_view',
  ]);
  for (const [i, entry] of entries.entries()) {
    assert.deepEqual(Object.keys(entry), ['type', 'at', 'title', 'detail', 'ref']);
    assert.equal(typeof entry.at, 'number');
    assert.ok(typeof entry.title === 'string' && typeof entry.detail === 'string' && Number.isInteger(entry.ref.id));
    if (i > 0) assert.ok(entries[i - 1].at >= entry.at);
  }
  assert.deepEqual([entries[3].title, entries[3].detail, entries[3].ref],
    [`Order ${order.code.slice(0, 4)}-${order.code.slice(4)}: Confirmed`, 'Dear Ann, thanks',
      { type: 'order', id: order.id }]);
  assert.deepEqual(entries[0].ref, { type: 'conversation', id: chat });
  assert.deepEqual(env.customers.timeline(customer.id, { limit: 3 }), entries.slice(0, 3));
  assert.deepEqual(env.customers.timeline(12345), []);
});

test('exportData holds everything about one customer and nothing about others', async (t) => {
  const env = await setUp(t);
  const { customer } = populate(env);
  const other = env.customers.upsertByContact({ name: 'Other', email: 'other@x.example' });
  env.orders.createOrder({ customerId: other.id, title: 'Secret chair' });
  const data = env.customers.exportData(customer.id);
  assert.deepEqual(data.customer, customer.id && env.customers.get(customer.id));
  assert.deepEqual([data.visitors.length, data.pageViews.length, data.conversations[0].messages.length,
    data.interests.length,
    data.orders[0].events.length, data.whatsappMessages.length], [1, 1, 2, 1, 2, 3]);
  assert.doesNotMatch(JSON.stringify(data), /Secret|other@|Will are/);
  assert.equal(env.customers.exportData(999), null);
});

test('anonymize removes the person everywhere and keeps the business records', async (t) => {
  const env = await setUp(t);
  const { site, db, customers, orders } = env;
  const { customer, order, chat, ids } = populate(env);
  const neighbour = customers.upsertByContact({ name: 'Ann Other', phone: '+15550100300', email: 'ann2@x.example' });
  orders.createOrder({ customerId: neighbour.id, title: 'Chair for Ann' });
  db.run("INSERT INTO audit_log (action, target, detail, ts) VALUES ('customer.update', ?, ?, 1)",
    `customer:${customer.id}`, JSON.stringify({ name: 'Ann Marie', email: 'ann@x.example' }));

  site.clock.advance(MINUTE);
  const gone = customers.anonymize(customer.id);
  assert.deepEqual(
    [gone.id, gone.name, gone.phone, gone.wa_user_id, gone.email, gone.notes, gone.wa_opt_in, gone.anonymized_at],
    [customer.id, '', null, null, null, '', 0, site.clock.now()],
  );

  // Only the unrelated message of another recipient may still contain the name.
  const tables = ['customers', 'visitors', 'page_views', 'conversations', 'messages', 'interests', 'orders',
    'order_events',
    'event_log', 'audit_log'];
  const mine = /ann marie|marie|ann@x\.example|555\D{0,2}010\D?0200|US\.77|likes oak/i;
  for (const table of tables) {
    for (const row of db.all(`SELECT * FROM ${table}`)) assert.doesNotMatch(JSON.stringify(row), mine, table);
  }
  const wa = new Map(db.all('SELECT * FROM wa_messages').map((r) => [r.id, r]));
  assert.deepEqual([wa.get(ids.queued)?.phone, wa.get(ids.queued)?.status, wa.get(ids.queued)?.next_attempt_at],
    ['anonymized', 'failed', null]);
  assert.deepEqual([wa.get(ids.byUser)?.phone, wa.get(ids.byUser)?.wa_user_id], [null, 'anonymized']);
  assert.equal(wa.get(ids.alert)?.phone, '4999');
  assert.equal(wa.get(ids.alert)?.body, 'New order from [removed] [removed]');
  assert.doesNotMatch(String(wa.get(ids.alert)?.template), mine);
  assert.equal(wa.get(ids.other)?.body, 'Ann Marie and Will are great');

  const kept = orders.getOrder(order.id);
  assert.deepEqual([kept.code, kept.title, kept.amount, kept.status, kept.customer_id],
    [order.code, 'Tables', 9, 'confirmed', customer.id]);
  assert.equal(orders.publicTracking(order.code).statusLabel, 'Confirmed');
  assert.equal(db.get('SELECT state FROM conversations WHERE id = ?', chat)?.state,
    '{"pending":{"summary":"[removed] wants oak"}}');
  assert.equal(site.app.services.visitors.get('v1').customer_id, null);
  assert.deepEqual(customers.get(neighbour.id), neighbour);
  assert.match(JSON.stringify(db.all("SELECT payload FROM event_log WHERE type = 'order.created'")), /Chair for Ann/);

  assert.deepEqual(customers.anonymize(customer.id), gone);
  assert.throws(() => customers.update(customer.id, { name: 'Ann' }), fails(409));
  assert.notEqual(customers.upsertByContact({ phone: '+15550100200' }).id, customer.id);
  assert.throws(() => customers.anonymize(999), fails(404));
  assert.deepEqual(site.errors(), []);
});

test('a WhatsApp conversation that was never linked is found by its number and loses it', async (t) => {
  const { db, customers } = await setUp(t);
  const customer = customers.upsertByContact({ name: 'Ann', phone: '+15550100200' });
  const chat = db.run("INSERT INTO conversations (channel, wa_phone, created_at, updated_at) "
    + "VALUES ('whatsapp', '15550100200', 1, 1), ('whatsapp', '15550100999', 1, 1)").lastInsertRowid - 1;
  db.run("INSERT INTO messages (conversation_id, direction, sender, body, created_at) "
    + "VALUES (?, 'in', 'customer', 'Ann here', 5), (?, 'in', 'customer', 'Ann too', 6)", chat, chat + 1);
  assert.deepEqual(customers.timeline(customer.id).map((/** @type {any} */ e) => e.detail), ['Ann here']);
  customers.anonymize(customer.id);
  const phones = db.all('SELECT wa_phone FROM conversations ORDER BY id').map((r) => r.wa_phone);
  assert.deepEqual(phones, [null, '15550100999']);
  assert.deepEqual(db.all('SELECT body FROM messages ORDER BY id').map((r) => r.body), ['[removed] here', 'Ann too']);
});

test('anonymize copes with regular-expression characters and very short names', async (t) => {
  const { db, customers, orders } = await setUp(t);
  const odd = customers.upsertByContact({ name: 'A* (B) $', email: 'a+b@x.example' });
  const order = orders.createOrder({ customerId: odd.id, title: 'Table',
    details: 'for A* (B) $, a+b@x.example, 12345678 and a cat' });
  customers.anonymize(odd.id);
  assert.equal(orders.getOrder(order.id).details, 'for [removed], [removed], 12345678 and a cat');
  assert.ok(db.all('SELECT payload FROM event_log').every((r) => JSON.parse(r.payload)));
});
