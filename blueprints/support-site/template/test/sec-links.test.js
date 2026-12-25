// @ts-check
/** "Possibly the same person": strangers can add to the list, but never hide the real second record in it. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LINKED_SHOWN } from '../src/api/admin-customers.js';
import { MAX_AUTO_LINKS } from '../src/customers.js';
import { startShop } from './fake-graph-api.js';
import { loginAsAdmin } from './helpers.js';

const MAIL = 'vera@victim.example';
const DAY = 24 * 60 * 60 * 1000;

/** @param {import('node:test').TestContext} t */
async function setUp(t) {
  const s = await startShop(t);
  /** @param {string} method @param {string} path @param {any} [body] a session lasts 12 hours, this test some days */
  const api = async (method, path, body) => (
    s.site.request(method, `/admin/api/${path}`, { ...await loginAsAdmin(s.site), body }));
  await s.visitor().form({ name: 'Vera', phone: '', email: MAIL, kind: 'order' });
  /** Records of a stranger that name Vera's address with an invented number. @param {number} count */
  const spam = (count) => Array.from({ length: count }, (_, i) => s.customers.upsertByContact(
    { name: `Bot ${i}`, email: MAIL, phone: `+1555020${1000 + i}`, source: 'web_form' }).id);
  return { ...s, api, spam };
}

test('behind 60 records of a stranger the real second record is shown first and deleted along', async (t) => {
  const s = await setUp(t);
  const bots = s.spam(60);
  await s.visitor().form({ name: 'Vera', phone: '+15557777777', email: MAIL });
  const real = bots.length + 2;
  const page = (await s.api('GET', 'customers/1')).json;
  assert.deepEqual([page.linked.length, page.linked[0].id, page.linkCount], [LINKED_SHOWN, real, { total: 61, unlisted: 0 }]);

  const res = await s.api('DELETE', `customers/1?together=${real}&rest=strip&total=61`);
  assert.equal(res.status, 200, res.text);
  assert.ok(s.customers.get(real).anonymized_at);
  assert.equal(s.customers.get(bots[0]).anonymized_at, null);
});

test('one choice covers all records that are not named, and a list that has grown is shown again', async (t) => {
  const s = await setUp(t);
  const bots = s.spam(15);
  const kept = bots[14]; // beyond what the page shows: any linked record can be named
  s.spam(16);
  const grown = await s.api('DELETE', `customers/1?keep=${kept}&rest=together&total=15`);
  assert.deepEqual([grown.status, grown.json.error.code], [409, 'links_changed']);
  assert.equal(s.customers.get(1).anonymized_at, null);
  assert.equal((await s.api('DELETE', `customers/1?keep=${kept}&rest=together&total=16`)).status, 200);
  assert.deepEqual(s.db.all('SELECT id FROM customers WHERE anonymized_at IS NULL'), [{ id: kept }]);
  assert.equal((await s.api('DELETE', `customers/${kept}?rest=everything`)).status, 400);
});

test('each link says why and since when, and counts at most once a day', async (t) => {
  const s = await setUp(t);
  const anna = await s.visitor().form({ name: 'Anna', phone: '+15557777771', email: '' });
  assert.equal(anna.status, 200);
  const at = s.clock.now();
  const both = { name: 'Eve', phone: '+15557777771', email: MAIL };
  for (let i = 0; i < 3; i++) await s.visitor().form(both);
  const link = async () => (await s.api('GET', 'customers/1')).json.linked[0].link;
  assert.deepEqual(await link(), { how: 'both', source: 'web_form', times: 1, created_at: at, last_at: at });
  s.clock.advance(DAY);
  await s.visitor().form(both);
  assert.deepEqual(await link(), { how: 'both', source: 'web_form', times: 2, created_at: at, last_at: at + DAY });
  assert.equal(s.count('customer_links'), 1);
  const made = s.customers.upsertByContact({ name: 'V', phone: '+15550100777', email: MAIL, source: 'web_chat' });
  assert.deepEqual([s.customers.linked(made.id)[0].link.how, s.customers.linked(made.id)[0].link.source], ['new', 'web_chat']);
});

test('forms that name two existing customers link at most 20 per record; the second record of a customer always',
  async (t) => {
    const s = await setUp(t);
    for (let i = 0; i < MAX_AUTO_LINKS + 5; i++) {
      s.customers.upsertByContact({ name: `Real ${i}`, phone: `+1555030${1000 + i}`, source: 'admin' });
      s.customers.upsertByContact({ name: 'Eve', phone: `+1555030${1000 + i}`, email: MAIL, source: 'web_form' });
    }
    assert.deepEqual(s.customers.linkCount(1), { total: MAX_AUTO_LINKS, unlisted: 5 });
    assert.equal((await s.api('GET', 'customers/1')).json.linkCount.unlisted, 5);
    // Vera on a new device.
    await s.visitor().form({ name: 'Vera', phone: '+15557777777', email: MAIL });
    const vera = s.customers.getByPhone('+15557777777');
    assert.equal(s.customers.linked(1)[0].id, vera.id);
    assert.equal(s.customers.linkCount(1).total, MAX_AUTO_LINKS + 1);
  });
