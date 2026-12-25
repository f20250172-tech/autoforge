// @ts-check
/** A request follows the correction of the address it carries, whichever record it is on (SPEC §15). */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startShop } from './fake-graph-api.js';
import { loginAsAdmin } from './helpers.js';

const OLD = '15557777777';
const NEW = '15557777778';
const MAIL = 'ann@example.org';

/** Ann ordered with her number, and on another device with number and address: that order is on record #2.
 * @param {import('node:test').TestContext} t */
async function setUp(t) {
  const s = await startShop(t);
  /** @type {any[]} */
  const mails = [];
  /** Whether the mail server answers. */
  const server = { up: true };
  s.app.services.email = { enabled: () => true, send: async (/** @type {any} */ mail) => {
    if (!server.up) throw new Error('The mail server does not answer');
    mails.push(mail);
  } };
  const admin = await loginAsAdmin(s.site);
  /** @param {string} method @param {string} path @param {any} [body] */
  const api = (method, path, body) => s.site.request(method, `/admin/api/${path}`, { ...admin, body });
  await s.visitor().form({ name: 'Ann', phone: `+${OLD}` });
  const place = async () => s.orders.getOrderByCode(
    (await s.visitor().form({ name: 'Ann', phone: `+${OLD}`, email: MAIL, kind: 'order' })).json.orderCode);
  const order = await place();
  assert.equal(order.customer_id, 2);
  await s.drain();
  const got = (/** @type {string} */ phone) => s.outbox({ purpose: 'customer_update' })
    .filter((/** @type {any} */ m) => m.phone === phone).length;
  /** The question for a change, and the change with a yes to exactly what was listed. */
  const ask = async (/** @type {[string, string, any]} */ ...request) => {
    const asked = await api(...request);
    const listed = asked.json.error?.details?.requests?.map((/** @type {any} */ one) => one.key);
    return { asked, listed, yes: () => api(request[0], request[1], { ...request[2], follow: listed }) };
  };
  return { ...s, api, ask, order, place, mails, server, got, now: () => s.orders.getOrder(order.id) };
}

test('correcting a number asks about the open requests on other records and changes them after a yes', async (t) => {
  const s = await setUp(t);
  const { asked, yes } = await s.ask('PATCH', 'customers/1', { phone: `+${NEW}` });
  assert.deepEqual([asked.status, asked.json.error.code], [409, 'requests_elsewhere']);
  assert.match(asked.json.error.message, /^1 order of customer #2 also uses the old number\. Change it, too\?$/);
  assert.deepEqual(asked.json.error.details.requests.map((/** @type {any} */ r) => [r.type, r.id, r.customer_id]),
    [['order', s.order.id, 2]]);
  assert.equal(s.customers.get(1).phone, OLD, 'nothing was stored before the answer');

  assert.equal((await yes()).status, 200);
  assert.equal(s.now().contact_phone, NEW);
  const before = [s.got(OLD), s.got(NEW)];
  s.orders.setStatus(s.order.id, 'ready', { note: 'code 4711', by: 'admin' });
  await s.drain();
  assert.deepEqual([s.got(OLD) - before[0], s.got(NEW) - before[1]], [0, 1]);
});

test('an order that arrives while the owner reads the question is not changed by the yes: asked again', async (t) => {
  const s = await setUp(t);
  const first = await s.ask('PATCH', 'customers/1', { phone: `+${NEW}` });
  // The old number is Bob's by now.
  const { orderCode } = (await s.visitor().form({ name: 'Bob', phone: `+${OLD}`, email: 'bob@x.example', kind: 'order' })).json;
  const bobs = () => s.orders.getOrderByCode(orderCode);
  const again = await first.yes();
  assert.deepEqual([again.status, again.json.error.code], [409, 'requests_elsewhere']);
  assert.match(again.json.error.message, /^The list has changed\. 2 orders /);
  assert.deepEqual(again.json.error.details.requests.map((/** @type {any} */ r) => r.id), [s.order.id, bobs().id]);
  assert.deepEqual([s.customers.get(1).phone, s.now().contact_phone, bobs().contact_phone], [OLD, OLD, OLD]);
  // A yes to nothing in particular is no answer, and a no is one whatever the list is.
  for (const follow of [true, 'order:2:phone', [2]]) {
    assert.equal((await s.api('PATCH', 'customers/1', { phone: `+${NEW}`, follow })).status, 400, String(follow));
  }
  assert.equal((await s.api('PATCH', 'customers/1', { phone: `+${NEW}`, follow: false })).status, 200);
  assert.deepEqual([s.customers.get(1).phone, s.now().contact_phone, bobs().contact_phone], [NEW, OLD, OLD]);
});

test('a merge changes no request that was not listed: it is asked again, and a yes to the new list works', async (t) => {
  const s = await setUp(t);
  await s.api('PATCH', 'customers/1', { phone: `+${NEW}`, follow: false });
  const first = await s.ask('POST', 'customers/2/merge', { into: 1 });
  // Another order of the time before the correction: the clock has not moved.
  const other = s.orders.createOrder({ customerId: 2, title: 'Chair', contact: { phone: OLD } });
  const again = await first.yes();
  assert.equal(again.status, 409, again.text);
  assert.ok(s.customers.get(2));
  assert.equal((await (await s.ask('POST', 'customers/2/merge', { into: 1 })).yes()).status, 200);
  assert.deepEqual([s.now().contact_phone, s.orders.getOrder(other.id).contact_phone], [NEW, NEW]);
});

test('a no leaves somebody else’s order alone, and finished orders are not asked about', async (t) => {
  const s = await setUp(t);
  assert.equal((await s.api('PATCH', 'customers/1', { phone: `+${NEW}`, follow: false })).status, 200);
  assert.equal(s.now().contact_phone, OLD);
  const other = await setUp(t);
  other.orders.setStatus(other.order.id, 'cancelled', { by: 'admin' });
  assert.equal((await other.api('PATCH', 'customers/1', { phone: `+${NEW}` })).status, 200);
});

test('a removed address is taken out of the open requests of other records as well', async (t) => {
  const s = await setUp(t);
  const { asked, yes } = await s.ask('PATCH', 'customers/1', { phone: '' });
  assert.equal(asked.status, 409, asked.text);
  assert.equal((await yes()).status, 200);
  assert.deepEqual([s.now().contact_phone, s.now().contact_email], [null, MAIL]);
});

test('merging asks the same about addresses that the remaining record gave up earlier', async (t) => {
  const s = await setUp(t);
  s.clock.advance(1000);
  await s.api('PATCH', 'customers/1', { phone: `+${NEW}`, follow: false });
  s.clock.advance(1000);
  const later = await s.place(); // typed after the correction: Ann uses that number again
  const { asked, yes } = await s.ask('POST', 'customers/2/merge', { into: 1 });
  assert.deepEqual([asked.status, asked.json.error.code], [409, 'requests_elsewhere']);
  assert.deepEqual(asked.json.error.details.requests.map((/** @type {any} */ r) => r.id), [s.order.id]);
  assert.ok(s.customers.get(2), 'nothing happened before the answer');
  assert.equal((await yes()).status, 200);
  assert.deepEqual([s.now().customer_id, s.now().contact_phone], [1, NEW]);
  assert.equal(s.orders.getOrder(later.id).contact_phone, OLD);
});

test('an e-mail that waits for a deleted person is not sent, also when the order is on a linked record', async (t) => {
  const s = await setUp(t);
  s.server.up = false;
  const second = (await s.visitor().form({ name: 'Ann', phone: '+15550100555', email: MAIL, kind: 'order' })).json;
  assert.ok(second.orderCode);
  await s.app.jobs.runNow('notify.emails');
  const sent = s.mails.length;
  // Record 2 has the address; the new order is on record 3.
  assert.equal((await s.api('DELETE', 'customers/2')).status, 200);
  s.server.up = true;
  s.clock.advance(3_600_000);
  await s.app.jobs.runNow('notify.emails');
  assert.deepEqual(s.mails.slice(sent).filter((mail) => mail.to === MAIL), []);
  assert.equal(JSON.stringify(s.app.settings.get('internal.notify.emails', [])).includes(MAIL), false);
});

test('an e-mail that waits for a record the owner keeps is sent', async (t) => {
  const s = await setUp(t);
  s.server.up = false;
  await s.visitor().form({ name: 'Ann', phone: '+15550100555', email: MAIL, kind: 'order' });
  await s.app.jobs.runNow('notify.emails');
  const sent = s.mails.length;
  assert.equal((await s.api('DELETE', 'customers/2?keep=3')).status, 200);
  s.server.up = true;
  s.clock.advance(3_600_000);
  await s.app.jobs.runNow('notify.emails');
  assert.equal(s.mails.slice(sent).filter((mail) => mail.to === MAIL).length, 1);
});
