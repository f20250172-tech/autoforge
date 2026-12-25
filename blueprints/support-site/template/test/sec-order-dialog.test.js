// @ts-check
/** The owner sees where each address came from; a number proved on WhatsApp proves nothing about the e-mail address. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startShop } from './fake-graph-api.js';
import { loginAsAdmin } from './helpers.js';

const STRANGER = '15556666666';
const MAIL = 'vera@victim.example';

/** @param {import('node:test').TestContext} t */
async function setUp(t) {
  const s = await startShop(t, { env: { WA_AUTOREPLY: 'all' } });
  const admin = await loginAsAdmin(s.site);
  /** @param {string} method @param {string} path @param {any} [body] */
  const api = (method, path, body) => s.site.request(method, `/admin/api/${path}`, { ...admin, body });
  const record = async (id = 1) => {
    const { addresses, mixed } = (await api('GET', `customers/${id}`)).json;
    return { mixed, addresses: addresses.map((/** @type {any} */ a) => [a.kind, a.origin, a.at, a.preselected]) };
  };
  return { ...s, api, record };
}

test('a number that a stranger proved next to a typed e-mail address: both named, none chosen, and a warning', async (t) => {
  const s = await setUp(t);
  const typedAt = s.clock.now();
  const { json } = await s.visitor().form({ name: 'Vera Victim', phone: '', email: MAIL, kind: 'order' });
  s.clock.advance(60_000);
  await s.write(STRANGER, `Where is ${json.orderCode}?`);
  assert.deepEqual(await s.record(), { mixed: true, addresses: [
    ['phone', 'whatsapp', s.clock.now(), false], ['email', 'web_form', typedAt, false]] });
  // Without a choice there is no order, not one that nobody hears about.
  const missing = await s.api('POST', 'orders', { customerId: 1, title: 'Oak table for Elm Street 3' });
  assert.deepEqual([missing.status, missing.json.error.code], [409, 'choose_addresses']);
  assert.equal(s.count('orders'), 1, 'only the one from the form');
  // The owner may also choose that nobody hears about it.
  const { order } = (await s.api('POST', 'orders', { customerId: 1, title: 'Oak table for Elm Street 3', sendTo: {} })).json;
  await s.drain();
  assert.deepEqual([order.contact_phone, order.contact_email, order.contact_wa_user_id], [null, null, null]);
  assert.equal(s.outbox().some((/** @type {any} */ m) => m.phone === STRANGER && /Oak table/.test(m.body)), false);
});

test('what the owner entered or used before is chosen already', async (t) => {
  const s = await setUp(t);
  await s.api('POST', 'orders', { title: 'Shelf', customer: { name: 'Bob', phone: '+15550100300', email: 'bob@x.example' } });
  assert.deepEqual((await s.record()).addresses.map((/** @type {any} */ a) => [a[1], a[3]]), [['owner', true], ['owner', true]]);
  assert.equal((await s.record()).mixed, false);
  // A program that sends no choice gets what needs none.
  const again = await s.api('POST', 'orders', { title: 'Second shelf', customerId: 1 });
  assert.deepEqual([again.status, again.json.order.contact_phone, again.json.order.contact_email],
    [200, '15550100300', 'bob@x.example']);

  await s.visitor().form({ name: 'Ann', phone: '+15550100400', email: 'ann@x.example' });
  assert.deepEqual((await s.record(2)).addresses.map((/** @type {any} */ a) => a[3]), [false, false]);
  await s.api('POST', 'orders', { title: 'Desk', customerId: 2, waOptIn: true,
    sendTo: { phone: '15550100400', email: '' } });
  assert.deepEqual((await s.record(2)).addresses.map((/** @type {any} */ a) => a[3]), [true, false]);
  assert.equal((await s.record(2)).mixed, true, 'one the owner used, the other only typed');
  await s.drain();
  assert.ok(s.outbox().some((/** @type {any} */ m) => m.phone === '15550100400' && /Desk/.test(m.body)),
    'the consent that the owner noted counts for this order');
});

test('orders of visitors and converted leads choose nothing for the owner', async (t) => {
  const s = await setUp(t);
  await s.visitor().form({ name: 'Eve', phone: `+${STRANGER}`, email: MAIL, kind: 'order' });
  const lead = await s.visitor().form({ name: 'Eve', phone: `+${STRANGER}`, email: MAIL });
  assert.equal((await s.api('POST', `interests/${lead.json.interestId}/convert`, {})).status, 200);
  assert.deepEqual((await s.record()).addresses.map((/** @type {any} */ a) => a[3]), [false, false]);
});

test('an account that got a number since it was shown is shown again', async (t) => {
  const s = await setUp(t);
  s.customers.upsertByContact({ name: 'Cy', waUserId: 'US.77', source: 'whatsapp' }, { trusted: true });
  const sendTo = { phone: '', email: '', whatsappAccount: true };
  const first = await s.api('POST', 'orders', { customerId: 1, title: 'Desk', sendTo });
  assert.equal(first.json.order.contact_wa_user_id, 'US.77');
  assert.equal((await s.api('GET', 'customers/1')).json.addresses[0].value, '', 'the id stays on the server');
  s.customers.update(1, { phone: '+15550100300' });
  const changed = await s.api('POST', 'orders', { customerId: 1, title: 'Desk', sendTo });
  assert.deepEqual([changed.status, changed.json.error.code], [409, 'contact_changed']);
});
