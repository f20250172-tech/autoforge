// @ts-check
/** Nobody gets into another person's customer record by typing that person's address (SPEC §4, §9). */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CookieJar, loginAsAdmin, startTestApp } from './helpers.js';

const VICTIM = { name: 'Victoria Victim', email: 'victoria@victim.example' };
const STRANGER = '15556666666';

/** @param {import('node:test').TestContext} t */
async function setUp(t) {
  /** @type {any[]} */
  const mails = [];
  const site = await startTestApp({
    clock: true,
    env: { TRUST_PROXY: '1' },
    setup(app) {
      app.services.email = { enabled: () => true, send: async (/** @type {any} */ mail) => { mails.push(mail); } };
    },
  });
  t.after(site.close);
  const { db, services, jobs } = site.app;
  let address = 0;
  /** A browser with its own cookies and address. */
  const browser = () => {
    const cookieJar = new CookieJar();
    const headers = { 'x-forwarded-for': `203.0.113.${++address}` };
    return {
      visitor: () => services.visitors.get(cookieJar.get('vid')),
      /** @param {Record<string, unknown>} body */
      form: async (body) => {
        const res = await site.request('POST', '/api/interest', {
          cookieJar, headers, body: { name: 'Mallory', kind: 'inquiry', consent: true, ...body },
        });
        assert.equal(res.status, 200, res.text);
        return res.json;
      },
    };
  };
  /** @param {string} code */
  const customerOf = (code) => services.customers.get(services.orders.getOrderByCode(code).customer_id);
  return { site, db, mails, services, customers: services.customers, browser, customerOf,
    /** The owner moves an order on, and everything is delivered. @param {string} code @param {string} note */
    async progress(code, note) {
      services.orders.setStatus(services.orders.getOrderByCode(code).id, 'ready', { note, by: 'admin' });
      await jobs.runNow('notify.emails');
      await services.whatsapp.processOutbox();
    },
    /** @param {string} phone */
    sentTo: (phone) => db.all('SELECT body FROM wa_messages WHERE phone = ?', phone)
      .map((row) => row.body).join('\n') };
}

/** A record without the note that somebody else typed one of its addresses. @param {any} customer */
const withoutNotes = ({ notes: _notes, updated_at: _at, ...rest }) => rest;

test('a stranger who types a customer’s e-mail and an own number gets no message meant for the customer', async (t) => {
  const { browser, customers, customerOf, progress, sentTo } = await setUp(t);
  const { orderCode } = await browser().form({ ...VICTIM, kind: 'order' });
  const before = customerOf(orderCode);
  await browser().form({ email: VICTIM.email, phone: `+${STRANGER}` });
  assert.deepEqual(withoutNotes(customers.get(before.id)), withoutNotes(before));

  const own = customers.getByPhone(`+${STRANGER}`);
  assert.deepEqual([own.name, own.email, own.wa_opt_in], ['Mallory', null, 1]);
  assert.match(own.notes,
    new RegExp(`Gave the e-mail address of customer #${before.id}; possibly the same person\\.$`));
  assert.doesNotMatch(own.notes, /victim/i);

  await progress(orderCode, 'Door code 4711');
  assert.match(sentTo(STRANGER), /^Hi Mallory, /);
  assert.doesNotMatch(sentTo(STRANGER), /4711|Victoria/);
});

test('a stranger who types a customer’s number and an own e-mail address gets no message either', async (t) => {
  const { browser, customers, customerOf, progress, mails } = await setUp(t);
  const { orderCode } = await browser().form({ name: 'Victoria', phone: '+15557777777', kind: 'order' });
  const before = customerOf(orderCode);
  await browser().form({ phone: '+15557777777', email: 'mallory@evil.example' });
  const { wa_opt_in_at: _at, ...rest } = withoutNotes(customers.get(before.id));
  assert.deepEqual({ ...rest, wa_opt_in_at: before.wa_opt_in_at }, withoutNotes(before));
  await progress(orderCode, 'Door code 4711');
  assert.ok(mails.length > 0);
  assert.doesNotMatch(JSON.stringify(mails), /4711|Victoria/);
});

test('typing the known address first does not make the stranger the customer afterwards', async (t) => {
  const { browser, customers, customerOf } = await setUp(t);
  const { orderCode } = await browser().form({ ...VICTIM, kind: 'order' });
  const { id } = customerOf(orderCode);
  const stranger = browser();
  await stranger.form({ email: VICTIM.email });
  assert.equal(stranger.visitor().customer_id, null, 'an unproved browser is not linked');
  await stranger.form({ email: VICTIM.email, phone: `+${STRANGER}` });
  assert.equal(customers.get(id).phone, null);
  assert.equal(stranger.visitor().customer_id, customers.getByPhone(`+${STRANGER}`).id);

  // The same holds for a caller that took over the link by itself, as a chat may do.
  customers.upsertByContact({ email: VICTIM.email });
  customers.upsertByContact({ email: VICTIM.email, phone: '+15558888888' }, { actingCustomerId: id });
  assert.equal(customers.get(id).phone, null);
});

test('the code of an order that a stranger placed in a customer’s name links no WhatsApp number', async (t) => {
  const { browser, services, customers, customerOf, progress, sentTo } = await setUp(t);
  const { orderCode } = await browser().form({ ...VICTIM, kind: 'order' });
  const forged = await browser().form({ email: VICTIM.email, kind: 'order' });
  const before = customerOf(orderCode);
  assert.equal(customerOf(forged.orderCode).id, before.id, 'nothing new was given, so it is an order of this customer');
  await services.whatsapp.handleInbound({ from: STRANGER, text: `Where is ${forged.orderCode}?`, providerId: 'x1' });
  assert.deepEqual(customers.get(before.id), before);
  assert.notEqual(customers.getByPhone(`+${STRANGER}`)?.id, before.id);
  await progress(orderCode, 'secret note');
  assert.doesNotMatch(sentTo(STRANGER), /secret note/);
});

test('the code of a customer’s own order still links the WhatsApp number', async (t) => {
  const { browser, services, customerOf } = await setUp(t);
  const ann = browser();
  const { orderCode } = await ann.form({ name: 'Ann Lee', email: 'ann@x.example', kind: 'order' });
  await ann.form({ name: 'Ann Lee', email: 'ann@x.example', message: 'One more thing' });
  await services.whatsapp.handleInbound({ from: '15550100200', text: `Where is ${orderCode}?`, providerId: 'x1' });
  assert.deepEqual([customerOf(orderCode).phone, customerOf(orderCode).wa_opt_in], ['15550100200', 1]);
});

test('a customer in the own browser adds a number; a colleague’s details do not take the browser over', async (t) => {
  const { browser, customers } = await setUp(t);
  const ann = browser();
  await ann.form({ name: 'Ann Lee', email: 'ann@x.example' });
  const { customer_id: id } = ann.visitor();
  await ann.form({ name: 'Ann Lee', email: 'ann@x.example', phone: '+15550100200' });
  const { phone, wa_opt_in: optIn } = customers.get(id);
  assert.deepEqual([phone, optIn, customers.find().total], ['15550100200', 1, 1]);
  await ann.form({ name: 'Bob Ode', email: 'bob@x.example' });
  assert.deepEqual([customers.find().total, ann.visitor().customer_id], [2, id]);
});

test('input without proof changes only the consent for the number that was typed, never the name', async (t) => {
  const { customers, site } = await setUp(t);
  const { id } = customers.upsertByContact({ phone: '+15550100200', email: 'ann@x.example' });
  site.clock.advance(1000);
  const byMail = customers.upsertByContact({ name: 'Ann', email: 'ann@x.example', waOptIn: true });
  assert.deepEqual([byMail.id, byMail.name, byMail.wa_opt_in], [id, '', 0], 'no number was typed');
  const byPhone = customers.upsertByContact({ name: 'Eve', phone: '+15550100200', waOptIn: true });
  assert.deepEqual([byPhone.id, byPhone.name, byPhone.wa_opt_in], [id, '', 1]);
});

test('addresses of two customers in one anonymous form change neither and create nobody', async (t) => {
  const { customers } = await setUp(t);
  const ann = customers.upsertByContact({ name: 'Ann', phone: '+15550100200' });
  const bob = customers.upsertByContact({ name: 'Bob', email: 'bob@x.example' });
  const found = customers.upsertByContact({ name: 'Eve', phone: '+15550100200', email: 'bob@x.example' });
  assert.equal(found.id, ann.id);
  assert.deepEqual([customers.get(ann.id), customers.get(bob.id), customers.find().total], [ann, bob, 2]);
});

test('a WhatsApp message proves its number, but not an e-mail address in its text', async (t) => {
  const { customers } = await setUp(t);
  const ann = customers.upsertByContact({ name: 'Ann', email: 'ann@x.example' });
  const sender = customers.upsertByContact(
    { phone: `+${STRANGER}`, email: 'ann@x.example', source: 'whatsapp' }, { trusted: true },
  );
  assert.notEqual(sender.id, ann.id);
  assert.deepEqual(withoutNotes(customers.get(ann.id)), withoutNotes(ann));
  const known = customers.upsertByContact(
    { phone: `+${STRANGER}`, waUserId: 'US.1', source: 'whatsapp' }, { trusted: true },
  );
  assert.deepEqual([known.id, known.wa_user_id], [sender.id, 'US.1']);
});

test('the admin may complete a customer by entering an order', async (t) => {
  const { site, customers } = await setUp(t);
  const ann = customers.upsertByContact({ name: 'Ann', email: 'ann@x.example' });
  const res = await site.request('POST', '/admin/api/orders', {
    ...await loginAsAdmin(site),
    body: { title: 'Table', customer: { name: 'Ann', email: 'ann@x.example', phone: '+15550100200' } },
  });
  assert.equal(res.status, 200, res.text);
  assert.equal(customers.get(ann.id).phone, '15550100200');
});
