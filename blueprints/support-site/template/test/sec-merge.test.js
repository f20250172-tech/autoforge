// @ts-check
/** Two records of one person: the owner sees them, merges them, or exports and deletes both (SPEC §4, §15). */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startShop } from './fake-graph-api.js';
import { loginAsAdmin } from './helpers.js';

const PHONE = '15557777777';
const MAIL = 'ann@example.org';

/** Ann ordered with her e-mail address, and on another device with address and number. @param {any} t */
async function setUp(t) {
  const s = await startShop(t);
  const admin = await loginAsAdmin(s.site);
  /** @param {string} method @param {string} path @param {any} [body] */
  const api = (method, path, body) => s.site.request(method, `/admin/api/${path}`, { ...admin, body });
  const laptop = s.visitor();
  const phone = s.visitor();
  await laptop.form({ name: 'Annabel Quist', phone: undefined, email: MAIL, kind: 'order' });
  const { orderCode } = (await phone.form({
    name: 'Annabel Quist', phone: `+${PHONE}`, email: MAIL, kind: 'order', message: 'Elm Street 3',
  })).json;
  return { ...s, api, laptop, phone, second: s.orders.getOrderByCode(orderCode) };
}

/** @param {any} db @param {RegExp} pattern */
const traces = (db, pattern) => db.all("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'kb_%'")
  .flatMap((/** @type {any} */ { name }) => db.all(`SELECT * FROM ${name}`)
    .map((/** @type {any} */ row) => `${name}: ${JSON.stringify(row)}`))
  .filter((/** @type {string} */ text) => pattern.test(text));

test('both records name each other, in the notes, on the page, in the search and in the export', async (t) => {
  const s = await setUp(t);
  assert.match(s.customers.get(1).notes, /Customer #2 gave the e-mail address of this customer; possibly the same/);
  assert.match(s.customers.get(2).notes, /Gave the e-mail address of customer #1; possibly the same person/);
  for (const [id, other] of [[1, 2], [2, 1]]) {
    const { json } = await s.api('GET', `customers/${id}`);
    assert.deepEqual(json.linked.map((/** @type {any} */ c) => [c.id, c.name]), [[other, 'Annabel Quist']]);
    const file = await s.api('GET', `customers/${id}/export`);
    assert.deepEqual(file.json.possiblySamePerson, [{ customerId: other }]);
  }
  for (const q of [MAIL, '555 777-7777']) {
    const { items } = (await s.api('GET', `customers?q=${encodeURIComponent(q)}`)).json;
    assert.deepEqual(items.map((/** @type {any} */ c) => c.id), q === MAIL ? [2, 1] : [2]);
  }
});

test('strangers cannot fill the notes of a customer', async (t) => {
  const s = await setUp(t);
  s.customers.update(1, { notes: 'Pays in cash' });
  for (let i = 0; i < 40; i++) s.customers.upsertByContact({ email: MAIL, phone: `+1555010${1000 + i}` });
  const { notes } = s.customers.get(1);
  assert.match(notes, /^Pays in cash\n/);
  assert.equal(notes.split('\n').length, 6);
  assert.equal(s.customers.linked(1).length, 41, 'the list on the page is complete');
});

test('merging moves everything to the record that is kept', async (t) => {
  const s = await setUp(t);
  await s.phone.say('Hello there');
  s.customers.update(2, { notes: `${s.customers.get(2).notes}\nLikes oak` });
  const third = s.customers.upsertByContact({ name: 'Eve', email: 'eve@x.example', phone: `+${PHONE}` });
  const res = await s.api('POST', 'customers/2/merge', { into: 1 });
  assert.equal(res.status, 200, res.text);
  const { customer } = res.json;
  assert.deepEqual([customer.id, customer.name, customer.phone, customer.email, customer.wa_opt_in],
    [1, 'Annabel Quist', PHONE, MAIL, 0]);
  assert.equal(s.orders.getOrder(s.second.id).contact_wa, 'agreed', 'her own order still reaches her');
  assert.match(customer.notes, /^Likes oak\n.* Customer #3 gave the phone number of this customer/);
  assert.doesNotMatch(customer.notes, /#1|#2/, 'the question about these two is answered');
  assert.equal(s.customers.get(2), null);
  for (const table of ['orders', 'interests']) {
    assert.equal(s.db.get(`SELECT COUNT(*) AS n FROM ${table} WHERE customer_id = 1`).n, 2, table);
  }
  assert.equal(s.db.get('SELECT COUNT(*) AS n FROM visitors WHERE customer_id = 1').n, 2);
  assert.equal(s.db.get('SELECT customer_id FROM conversations').customer_id, 1);
  assert.deepEqual(s.customers.linked(1).map((/** @type {any} */ c) => c.id), [third.id], 'other links stay');
  const log = s.db.get("SELECT target, detail FROM audit_log WHERE action = 'customer.merged'");
  assert.deepEqual([log.target, log.detail], ['customer:1', '{"from":2}']);

  s.customers.anonymize(1);
  s.customers.anonymize(third.id);
  assert.deepEqual(traces(s.db, /annabel|quist|7777777|ann@example/i), []);
});

test('a second number stays with the merged customer: it is found, may be written to, and can be deleted', async (t) => {
  const s = await setUp(t);
  s.customers.update(1, { phone: '+15550100300' });
  const { json } = await s.api('POST', 'customers/2/merge', { into: 1 });
  assert.equal(json.customer.phone, '15550100300');
  assert.equal(s.customers.getByPhone(`+${PHONE}`).id, 1);
  assert.equal(s.orders.getOrder(s.second.id).contact_wa, 'agreed', 'the consent for this number was on the other record');
  await s.visitor().form({ name: 'Annabel Quist', phone: `+${PHONE}`, email: undefined });
  assert.equal(s.customers.find().total, 1, 'no new duplicate');
  assert.equal((await s.api('GET', 'customers?q=7777777')).json.total, 1);

  // The owner decides whose number it is; an entry from a merge must not stand in the way.
  const bob = s.customers.upsertByContact({ name: 'Bob', email: 'bob@x.example' });
  assert.equal((await s.api('PATCH', `customers/${bob.id}`, { phone: `+${PHONE}` })).status, 200);
  assert.equal(s.customers.getByPhone(`+${PHONE}`).id, bob.id);
});

test('"stop" survives a merge for the number that said it', async (t) => {
  const s = await setUp(t);
  s.customers.update(1, { phone: '+15550100300', waOptIn: true });
  s.site.clock.advance(1000);
  s.customers.recordOptOut(2);
  s.customers.merge(2, 1);
  const { wa_opt_in: optIn, wa_opt_out_at: stopped } = s.customers.get(1);
  assert.deepEqual([optIn, stopped], [1, null], 'the number in the record never stopped');
  assert.deepEqual(s.customers.stopsOf(1).map((/** @type {any} */ stop) => stop.phone), [PHONE]);
  assert.equal(s.orders.getOrder(s.second.id).contact_wa, 'stopped');
});

test('the consent of one number is no consent for another one', async (t) => {
  const s = await setUp(t);
  s.customers.update(1, { phone: '+15550100300' });
  assert.equal(s.customers.get(1).wa_opt_in, 0);
  assert.equal(s.customers.merge(2, 1).wa_opt_in, 0);
});

test('merging is refused for deleted, missing and identical records, and without the CSRF token', async (t) => {
  const s = await setUp(t);
  assert.equal((await s.api('POST', 'customers/2/merge', { into: 2 })).status, 409);
  assert.equal((await s.api('POST', 'customers/2/merge', { into: 99 })).status, 404);
  assert.equal((await s.api('POST', 'customers/99/merge', { into: 1 })).status, 404);
  for (const into of [undefined, '1', 0, 1.5]) {
    assert.equal((await s.api('POST', 'customers/2/merge', { into })).status, 400, String(into));
  }
  const { cookieJar } = await loginAsAdmin(s.site);
  const forged = await s.site.request('POST', '/admin/api/customers/2/merge', { cookieJar, body: { into: 1 } });
  assert.equal(forged.status, 403);
  s.customers.anonymize(1);
  assert.equal((await s.api('POST', 'customers/2/merge', { into: 1 })).status, 409);
  assert.equal((await s.api('POST', 'customers/1/merge', { into: 2 })).status, 409);
  assert.equal(s.customers.get(2).name, 'Annabel Quist');
});

test('both records are deleted together', async (t) => {
  const s = await setUp(t);
  assert.equal((await s.api('DELETE', 'customers/1?together=2')).status, 200);
  assert.deepEqual(traces(s.db, /annabel|quist|7777777|ann@example/i), []);
  assert.deepEqual(s.db.all("SELECT target FROM audit_log WHERE action = 'customer.anonymized' ORDER BY id")
    .map((/** @type {any} */ row) => row.target), ['customer:2', 'customer:1']);
  assert.equal(s.count('customer_links'), 0);
});

test('deleting a record that a stranger prepared leaves the customer’s own order alone when the owner says so',
  async (t) => {
    const s = await setUp(t);
    assert.equal((await s.api('DELETE', 'customers/1?keep=2')).status, 200);
    const order = s.orders.getOrder(s.second.id);
    assert.deepEqual([order.contact_phone, order.contact_email, order.contact_name], [PHONE, MAIL, 'Annabel Quist']);
    assert.equal(s.customers.get(1).email, null);
  });

test('without a word about the other record the deleted person’s address is taken out of it', async (t) => {
  const s = await setUp(t);
  await s.api('DELETE', 'customers/1');
  const order = s.orders.getOrder(s.second.id);
  assert.deepEqual([order.contact_phone, order.contact_email], [PHONE, null]);
});

test('only linked records can be deleted along', async (t) => {
  const s = await setUp(t);
  const other = s.customers.upsertByContact({ name: 'Bob', email: 'bob@x.example' });
  for (const list of [String(other.id), 'x', '1']) {
    assert.equal((await s.api('DELETE', `customers/1?together=${list}`)).status, 400, list);
  }
  assert.equal(s.customers.get(1).name, 'Annabel Quist');
});

test('nothing is stored when no new customer may be created', async (t) => {
  const s = await setUp(t);
  const before = JSON.stringify([s.db.all('SELECT * FROM customers'), s.db.all('SELECT * FROM customer_links')]);
  for (const contact of [{ email: 'new@x.example' }, { email: MAIL, phone: '+15550100999' }]) {
    assert.equal(s.customers.upsertByContact(contact, { createNew: false }), null);
  }
  assert.equal(JSON.stringify([s.db.all('SELECT * FROM customers'), s.db.all('SELECT * FROM customer_links')]), before);
  assert.equal(s.customers.upsertByContact({ email: MAIL }, { createNew: false }).id, 1);
});

test('an e-mail that is still waiting follows the merge, so that a later deletion finds it', async (t) => {
  const s = await setUp(t);
  const { settings } = s.site.app;
  const waiting = () => /** @type {any[]} */ (settings.get('internal.notify.emails', []) ?? []);
  // As the queue stores an e-mail that could not be sent yet.
  settings.set('internal.notify.emails', [...waiting(), {
    id: 'm-merge', to: MAIL, customerId: 1, subject: 'About your order', text: 'Hello Annabel Quist',
    attempts: 0, createdAt: s.site.app.clock.now(), nextAt: s.site.app.clock.now() + 3_600_000, bound: true,
  }]);
  const mine = () => waiting().filter((mail) => mail.subject === 'About your order');
  assert.deepEqual(mine().map((mail) => mail.customerId), [1]);

  assert.equal((await s.api('POST', 'customers/1/merge', { into: 2 })).status, 200);
  assert.deepEqual(mine().map((mail) => mail.customerId), [2]);

  assert.equal((await s.api('DELETE', 'customers/2')).status, 200);
  assert.deepEqual(mine(), [], 'nothing is sent to a person who was deleted');
});

const OTHER = '15550100300';

for (const [from, into] of [[2, 1], [1, 2]]) {
  test(`merging #${from} into #${into}: the number that said stop stays stopped, the one that agreed is written to`,
    async (t) => {
      const s = await setUp(t);
      // Record 1 agreed with its own number; record 2 holds the number that says stop, a second later.
      s.customers.update(1, { phone: `+${OTHER}`, waOptIn: true });
      s.site.clock.advance(1000);
      s.customers.recordOptOut(2, { phone: PHONE });
      s.customers.merge(from, into);
      assert.deepEqual([PHONE, OTHER].map((phone) => s.customers.consentOf({ phone })), ['stopped', 'agreed']);
      assert.deepEqual(s.customers.stopsOf(into).map((/** @type {any} */ stop) => stop.phone), [PHONE]);
      const sent = [];
      for (const to of [PHONE, OTHER]) {
        const { id } = s.whatsapp.enqueue({ to: `+${to}`, text: 'Your order is ready', purpose: 'customer_update' });
        await s.whatsapp.processOutbox();
        sent.push(s.db.get('SELECT status FROM wa_messages WHERE id = ?', id)?.status);
      }
      assert.deepEqual(sent, ['failed', 'simulated'], 'the demo driver only simulates what it sends');
    });

  test(`merging #${from} into #${into}: an old "stop" does not silence a number that only agreed in the form`, async (t) => {
    const s = await setUp(t);
    s.customers.recordOptOut(2, { phone: PHONE });
    s.site.clock.advance(300 * 24 * 60 * 60 * 1000);
    const { orderCode } = (await s.visitor().form({ name: 'Annabel Quist', phone: `+${OTHER}`, kind: 'order' })).json;
    const third = s.customers.getByPhone(`+${OTHER}`).id;
    s.customers.merge(from === 2 ? 2 : third, from === 2 ? third : 2);
    assert.equal(s.orders.getOrderByCode(orderCode).contact_wa, 'agreed');
    assert.equal(s.customers.consentOf({ phone: OTHER }), 'none', 'the form agreed for that one order');
    assert.equal(s.orders.getOrder(s.second.id).contact_wa, 'stopped');
  });

  test(`merging #${from} into #${into}: "stop" and "start" from one number change that number only`, async (t) => {
    const s = await setUp(t);
    s.customers.update(1, { phone: `+${OTHER}`, waOptIn: true });
    s.customers.update(2, { waOptIn: true });
    s.customers.merge(from, into);
    const words = () => [PHONE, OTHER].map((phone) => s.customers.consentOf({ phone }));
    for (const [phone, whileStopped] of [[PHONE, ['stopped', 'agreed']], [OTHER, ['agreed', 'stopped']]]) {
      s.customers.recordOptOut(into, { phone });
      assert.deepEqual(words(), whileStopped);
      s.customers.update(into, { waOptIn: true }, { sender: { phone } });
      assert.deepEqual(words(), ['agreed', 'agreed']);
    }
    // "Start" from one number does not end the "stop" of the other one.
    s.customers.recordOptOut(into, { phone: PHONE });
    s.customers.recordOptOut(into, { phone: OTHER });
    s.customers.update(into, { waOptIn: true }, { sender: { phone: PHONE } });
    assert.deepEqual(words(), ['agreed', 'stopped']);
  });

  test(`merging #${from} into #${into}: each WhatsApp account stays with its number`, async (t) => {
    const s = await setUp(t);
    s.customers.update(1, { phone: `+${OTHER}` });
    s.customers.merge(from, into);
    // Both numbers write only now, so WhatsApp names their accounts after the merge.
    for (const [phone, waUserId] of [[PHONE, 'US.1'], [OTHER, 'US.2']]) {
      const { id } = s.customers.upsertByContact({ phone: `+${phone}`, waUserId, source: 'whatsapp' }, { trusted: true });
      assert.equal(id, into);
    }
    s.customers.update(into, { waOptIn: true });
    s.customers.recordOptOut(into, { phone: PHONE, userId: 'US.1' });
    const word = (/** @type {any} */ sender) => s.customers.consentOf(sender);
    assert.deepEqual([word({ phone: PHONE, userId: 'US.1' }), word({ userId: 'US.1' })], ['stopped', 'stopped']);
    assert.deepEqual([word({ phone: OTHER, userId: 'US.2' }), word({ userId: 'US.2' })], ['agreed', 'agreed']);
  });
}

test('a "stop" from a number that is on no record is kept, and touches no number on the record', async (t) => {
  const s = await setUp(t);
  s.customers.update(2, { waOptIn: true });
  s.customers.recordOptOut(2, { phone: OTHER });
  assert.deepEqual([PHONE, OTHER].map((phone) => s.customers.consentOf({ phone })), ['agreed', 'stopped']);
});

test('the owner’s "stop" and "switch on again" count for all numbers of the customer', async (t) => {
  const s = await setUp(t);
  s.customers.update(1, { phone: `+${OTHER}`, waOptIn: true });
  s.customers.merge(2, 1);
  const words = () => [PHONE, OTHER].map((phone) => s.customers.consentOf({ phone }));
  assert.equal((await s.api('PATCH', 'customers/1', { waStop: true })).status, 200);
  assert.deepEqual(words(), ['stopped', 'stopped']);
  assert.equal((await s.api('PATCH', 'customers/1', { waOptIn: true, clearStop: true })).status, 200);
  assert.deepEqual(words(), ['agreed', 'agreed']);
});

test('what both records know of a former number survives their merge', async (t) => {
  const s = await setUp(t);
  const FORMER = '15550100555';
  s.customers.recordOptOut(1, { phone: FORMER });
  s.db.run("INSERT INTO customer_identities (customer_id, kind, value, added_at) VALUES (2, 'phone', ?, 1)", FORMER);
  s.customers.merge(1, 2);
  assert.equal(s.customers.consentOf({ phone: FORMER }), 'stopped');
});
