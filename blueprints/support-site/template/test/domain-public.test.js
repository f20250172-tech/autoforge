// @ts-check
import assert from 'node:assert/strict';
import test from 'node:test';
import { SAME_FORM_MS } from '../src/api/public.js';
import { minimalConfig, startTestApp } from './helpers.js';

const config = minimalConfig({
  business: { name: 'Oak & Co', whatsappNumber: '+1 555 000 1111', email: 'private@oak.example' },
  offerings: [{ key: 'table', name: 'Tables', priceFrom: 100 }],
});
const FORM = Object.freeze({
  name: 'Ann Lee', phone: '+1 555 010 0200', email: 'Ann@X.example', offeringKey: 'table', kind: 'quote',
    message: 'Oak, please',
  quantity: 2, consent: true, website: '',
});

/** @param {import('node:test').TestContext} t @param {any} [options] */
async function setUp(t, options = {}) {
  const site = await startTestApp({ config, clock: true, env: { PUBLIC_URL: 'https://oak.example/shop/' },
    ...options });
  t.after(site.close);
  /** @type {{ type: string, payload: any }[]} */
  const events = [];
  // Other modules emit more (deliveries, chats); only what this API causes matters here.
  for (const type of ['visitor.new', 'interest.created', 'order.created']) {
    site.app.bus.on(type, (payload) => void events.push({ type, payload }));
  }
  /** @param {any} [body] */
  const send = (body = {}) => site.request('POST', '/api/interest',
    { body: { ...FORM, ...body }, cookieJar: site.jar });
  const count = (/** @type {string} */ table) => site.app.db.get(`SELECT count(*) AS n FROM ${table}`)?.n;
  return { site, events, send, count };
}

test('GET /api/site returns public fields only', async (t) => {
  const { site } = await setUp(t);
  const res = await site.request('GET', '/api/site');
  assert.equal(res.status, 200);
  assert.deepEqual(Object.keys(res.json).sort(), [
    'assistantName', 'businessName', 'chatEnabled', 'greeting', 'offerings', 'quickReplies', 'whatsappLink',
  ]);
  assert.deepEqual(res.json.offerings, [{ key: 'table', name: 'Tables' }]);
  assert.equal(new URL(res.json.whatsappLink).pathname, '/15550001111');
  assert.equal(res.headers['set-cookie'], undefined);
  const plain = await setUp(t, { config: minimalConfig() });
  assert.equal((await plain.site.request('GET', '/api/site')).json.whatsappLink, null);
});

test('a quote request creates customer and lead, links the visitor and fires one event', async (t) => {
  const { site, events, send, count } = await setUp(t);
  const res = await send();
  assert.equal(res.status, 200);
  assert.deepEqual(Object.keys(res.json), ['ok', 'interestId', 'whatsappLink', 'whatsappNote']);
  const { orders, customers, visitors } = site.app.services;
  const interest = orders.getInterest(res.json.interestId);
  const customer = customers.get(interest.customer_id);
  assert.deepEqual([customer.name, customer.phone, customer.email, customer.wa_opt_in, customer.source],
    ['Ann Lee', '15550100200', 'ann@x.example', 0, 'web_form']);
  assert.deepEqual([interest.contact_consent, interest.contact_wa], [1, 'agreed'], 'the consent is with the request');
  assert.deepEqual([interest.kind, interest.offering_name, interest.message, interest.quantity,
    interest.source_channel],
    ['quote', 'Tables', 'Oak, please', 2, 'web_form']);
  assert.equal(interest.visitor_id, site.jar.get('vid'));
  assert.equal(visitors.get(site.jar.get('vid')).customer_id, customer.id);
  assert.deepEqual(events, [{ type: 'interest.created', payload: { interest, customer } }]);
  assert.equal(count('orders'), 0);
});

test('an order request also creates the order with tracking and WhatsApp links', async (t) => {
  const { site, events, send } = await setUp(t);
  const res = await send({ kind: 'order' });
  assert.match(res.json.orderCode, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  assert.equal(res.json.trackUrl, `https://oak.example/shop/track?code=${res.json.orderCode}`);
  const link = new URL(res.json.whatsappLink);
  assert.equal(link.origin + link.pathname, 'https://wa.me/15550001111');
  assert.equal(link.searchParams.get('text'),
    `Hi Oak & Co! I just placed the order ${res.json.orderCode} on your website.`);
  assert.deepEqual(events.map((e) => e.type), ['interest.created', 'order.created']);
  const { order } = events[1].payload;
  assert.deepEqual([order.title, order.details, order.interest_id],
    ['Tables', 'Quantity: 2\nOak, please', res.json.interestId]);
  assert.equal(site.app.services.orders.getInterest(res.json.interestId).status, 'converted');

  const code = res.json.orderCode.replace('-', '').toLowerCase();
  const track = await site.request('GET', `/api/orders/track?code=${code}`);
  assert.deepEqual([track.status, track.json.code, track.json.title, track.json.stageIndex],
    [200, res.json.orderCode, 'Tables', 0]);
  assert.doesNotMatch(track.text, /Ann|5550100200|Oak, please/);
  assert.deepEqual(site.errors(), []);
});

test('the same form sent again is answered like the first time and stored once', async (t) => {
  const { site, events, send, count } = await setUp(t);
  const first = await send({ kind: 'order' });
  const again = await send({ kind: 'order' });
  assert.equal(again.status, 200);
  assert.deepEqual(again.json, first.json, 'same code and links, so a retry after a lost answer shows the right page');
  assert.deepEqual([count('interests'), count('orders'), count('customers')], [1, 1, 1]);
  assert.deepEqual(events.filter((e) => e.type !== 'visitor.new').map((e) => e.type), ['interest.created', 'order.created']);

  // Anything different is a new request: another text, another kind, another visitor, or later.
  assert.notEqual((await send({ kind: 'order', message: 'Two of them, please' })).json.orderCode, first.json.orderCode);
  assert.equal((await send({ kind: 'quote' })).json.orderCode, undefined);
  const other = await site.request('POST', '/api/interest', { body: { ...FORM, kind: 'order' } });
  assert.notEqual(other.json.orderCode, first.json.orderCode);
  assert.deepEqual([count('interests'), count('orders'), count('customers')], [4, 3, 1]);
  site.clock.advance(SAME_FORM_MS + 1);
  assert.notEqual((await send({ kind: 'order' })).json.orderCode, first.json.orderCode);
  assert.deepEqual([count('interests'), count('orders')], [5, 4]);
});

test('contact by e-mail only gives no WhatsApp consent and does not touch that of an earlier request', async (t) => {
  const { site, send } = await setUp(t, { config: minimalConfig() });
  const first = await send({ phone: '', offeringKey: null, quantity: '', message: undefined, kind: 'order' });
  assert.equal(first.status, 200);
  assert.equal(first.json.whatsappLink, undefined);
  const { customers, orders } = site.app.services;
  const { customer_id: id, order_id: orderId } = orders.getInterest(first.json.interestId);
  assert.equal(customers.get(id).wa_opt_in, 0);
  assert.equal(orders.getOrder(orderId).title, 'Custom order');
  const withPhone = await send();
  await send({ phone: null });
  assert.deepEqual([customers.find().total, orders.getInterest(withPhone.json.interestId).contact_wa], [1, 'agreed']);
});

test('every invalid field is named and nothing is stored', async (t) => {
  const { site, send, count } = await setUp(t);
  /** @type {[any, string[]][]} */
  const cases = [
    [{ name: 'A' }, ['name']], [{ name: 'x'.repeat(81) }, ['name']], [{ name: { a: 1 } }, ['name']],
      [{ name: ' \u0000\n ' }, ['name']],
    [{ phone: '', email: ' ' }, ['phone', 'email']], [{ phone: '12', email: '' }, ['phone']],
      [{ phone: 15550100200 }, ['phone']],
    [{ phone: ['+15550100200'] }, ['phone']], [{ email: 'a@b' }, ['email']], [{ kind: 'gift' }, ['kind']],
      [{ kind: undefined }, ['kind']],
    [{ kind: ['order'] }, ['kind']], [{ offeringKey: 'sofa' }, ['offeringKey']],
      [{ offeringKey: ['table'] }, ['offeringKey']],
    [{ message: 'x'.repeat(2001) }, ['message']], [{ message: 7 }, ['message']],
    [{ quantity: 0 }, ['quantity']], [{ quantity: 10_000 }, ['quantity']], [{ quantity: 1.5 }, ['quantity']],
      [{ quantity: [3] }, ['quantity']],
    [{ consent: false }, ['consent']], [{ consent: 'true' }, ['consent']], [{ consent: undefined }, ['consent']],
    [{ name: '', kind: '', consent: null }, ['name', 'kind', 'consent']],
  ];
  for (const [body, fields] of cases) {
    const res = await send(body);
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.equal(res.json.error.code, 'validation');
    assert.deepEqual(Object.keys(res.json.error.fields), fields, JSON.stringify(body));
  }
  for (const table of ['customers', 'interests', 'orders', 'visitors']) assert.equal(count(table), 0, table);
  const edge = await send({ name: 'x'.repeat(80), message: '\u{1F600}'.repeat(2000), quantity: '9999' });
  assert.equal(edge.status, 200, 'validation errors do not use up the form limit');
  const huge = await site.request('POST', '/api/interest', { body: { ...FORM, message: 'x'.repeat(70_000) } });
  assert.equal(huge.status, 413);
  assert.equal((await site.request('POST', '/api/interest',
    { body: 'name=x', headers: { 'content-type': 'text/plain' } })).status, 415);
});

test('the honeypot answers like a success and stores nothing', async (t) => {
  const { site, events, send, count } = await setUp(t);
  for (const website of ['http://spam.example', 1, true]) {
    const res = await send({ website });
    assert.deepEqual([res.status, res.json], [200, { ok: true, interestId: 1 }]);
    assert.equal(res.headers['set-cookie'], undefined);
  }
  for (const table of ['customers', 'interests', 'orders', 'visitors']) assert.equal(count(table), 0, table);
  assert.deepEqual(events, []);
  assert.equal((await site.request('GET', '/healthz')).status, 200);
});

test('the form accepts 5 submissions in 10 minutes and 30 attempts', async (t) => {
  const { site, send, count } = await setUp(t);
  for (let i = 0; i < 5; i++) assert.equal((await send({ message: `Request ${i}` })).status, 200);
  const refused = await send({ message: 'One more' });
  assert.deepEqual([refused.status, refused.headers['retry-after']], [429, '600']);
  assert.equal(count('interests'), 5);
  site.clock.advance(10 * 60_000);
  assert.equal((await send()).status, 200);
  for (let i = 0; i < 29; i++) assert.equal((await send({ consent: false })).status, 400);
  assert.equal((await send({ consent: false })).status, 429);
});

test('per-visitor limit holds when the address changes', async (t) => {
  const { site } = await setUp(t, { env: { TRUST_PROXY: '1' } });
  const send = (/** @type {number} */ i, /** @type {any} */ cookieJar) => site.request('POST', '/api/interest', {
    body: FORM, cookieJar, headers: { 'x-forwarded-for': `203.0.113.${i}` },
  });
  await site.request('POST', '/api/visit', { body: { path: '/' }, cookieJar: site.jar });
  for (let i = 0; i < 5; i++) assert.equal((await send(i, site.jar)).status, 200);
  assert.equal((await send(9, site.jar)).status, 429);
  assert.equal((await send(10, undefined)).status, 200);
});

test('tracking: missing, malformed and unknown codes, and the limit of 30 per minute', async (t) => {
  const { site } = await setUp(t);
  const track = (/** @type {string} */ query) => site.request('GET', `/api/orders/track${query}`);
  const missing = await track('');
  assert.deepEqual([missing.status, Object.keys(missing.json.error.fields)], [400, ['code']]);
  for (const code of ['AAAA-AAAA', 'x', '%27%20OR%201%3D1', '%00', 'A'.repeat(3000)]) {
    const res = await track(`?code=${code}`);
    assert.deepEqual([res.status, res.json.error.code], [404, 'not_found'], code);
  }
  for (let i = 0; i < 24; i++) await track('?code=AAAA-AAAA');
  assert.equal((await track('?code=AAAA-AAAA')).status, 429);
  site.clock.advance(60_000);
  assert.equal((await track('?code=AAAA-AAAA')).status, 404);
});

test('a number without country code is refused, also when a customer happens to have these digits', async (t) => {
  const { site, send, count } = await setUp(t);
  // A customer whose stored digits look like a North American number typed without +1.
  site.app.services.customers.upsertByContact({ name: 'Mei', phone: '+60 45550100', source: 'admin' }, { trusted: true });
  assert.equal(site.app.services.customers.getByPhone('6045550100')?.name, 'Mei', 'internal lookups still find it');
  const refused = await send({ phone: '(604) 555-0100', email: '' });
  assert.equal(refused.status, 400);
  assert.match(refused.json.error.fields.phone, /country code/);
  const unknown = await send({ phone: '(604) 555-0199', email: '' });
  assert.deepEqual([unknown.status, unknown.json.error.fields.phone], [400, refused.json.error.fields.phone],
    'the answer does not tell whether a number is on file');
  assert.equal(count('interests'), 0);
  assert.equal((await send({ phone: '+1 604 555 0100', email: '' })).status, 200);
  assert.equal(site.app.services.customers.getByPhone('+16045550100')?.name, 'Ann Lee');
});

test('a number with "tel:" or an extension is refused with a message that says so', async (t) => {
  const { send } = await setUp(t);
  for (const phone of ['tel:+15550100200', '+1 555 010 0200 ext. 5']) {
    const res = await send({ phone, email: '' });
    assert.equal(res.status, 400, phone);
    assert.match(res.json.error.fields.phone, /without "tel:" and without an extension/, phone);
  }
  assert.match((await send({ phone: '12', email: '' })).json.error.fields.phone, /including the country code/);
});

test('the stored fingerprint of an address is the same for one IPv6 network and differs between networks', async (t) => {
  const { site } = await setUp(t, { env: { TRUST_PROXY: '1', PUBLIC_URL: 'https://oak.example' } });
  /** @param {string} ip */
  const visit = async (ip) => {
    const res = await site.request('POST', '/api/visit', {
      body: { path: '/' }, headers: { 'x-forwarded-for': ip, 'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) Firefox/140.0' },
    });
    assert.equal(res.status, 200, res.text);
    return site.app.db.get('SELECT ip_hash FROM visitors ORDER BY rowid DESC LIMIT 1')?.ip_hash;
  };
  const first = await visit('2001:db8:1:2::10');
  assert.match(String(first), /^[0-9a-f]{32}$/);
  assert.equal(await visit('2001:db8:1:2:aaaa:bbbb:cccc:dddd'), first, 'one customer owns the whole /64');
  assert.notEqual(await visit('2001:db8:1:3::10'), first);
  assert.notEqual(await visit('203.0.113.9'), await visit('203.0.113.10'));
});

test('when the confirmation of an order has to wait, the answer with the code says so', async (t) => {
  let waiting = false;
  const { site, send } = await setUp(t);
  const real = site.app.services.notify.isConfirmationWaiting;
  site.app.services.notify.isConfirmationWaiting = (/** @type {number} */ id) => waiting && Number.isInteger(id);
  t.after(() => { site.app.services.notify.isConfirmationWaiting = real; });

  const sent = (await send({ kind: 'order', message: 'first' })).json;
  assert.match(sent.orderCode, /^[0-9A-Z]{4}-[0-9A-Z]{4}$/);
  assert.equal('confirmationNote' in sent, false, 'nothing is said while the confirmation goes out at once');

  waiting = true;
  const held = (await send({ kind: 'order', message: 'second' })).json;
  assert.equal(held.confirmationNote, 'Keep this code; the confirmation message may arrive later.');
  // The same form again within ten minutes is the same order: the note is still true.
  assert.equal((await send({ kind: 'order', message: 'second' })).json.confirmationNote, held.confirmationNote);
  // An enquiry has no code to keep.
  assert.equal('confirmationNote' in (await send({ kind: 'inquiry', message: 'a question' })).json, false);
});

