// @ts-check
/** The form without JavaScript (POST /interest) and the tracking page. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { minimalConfig, startTestApp } from './helpers.js';

const FORM = Object.freeze({
  kind: 'quote', offeringKey: 'table', message: 'Oak, please', quantity: '2', name: 'Ann Lee', phone: '+1 555 010 0200',
  email: 'ann@x.example', consent: 'yes', website: '',
});

/** @param {import('node:test').TestContext} t @param {Parameters<typeof startTestApp>[0]} [options] */
async function start(t, options = {}) {
  const site = await startTestApp({ clock: true, ...options });
  t.after(site.close);
  return {
    ...site,
    /** @param {Record<string, string>} [fields] @param {Record<string, string>} [headers] */
    submit: (fields = {}, headers = {}) => site.request('POST', '/interest', {
      body: new URLSearchParams({ ...FORM, ...fields }).toString(),
      headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers },
      cookieJar: site.jar,
    }),
    count: (/** @type {string} */ table) => site.app.db.get(`SELECT count(*) AS n FROM ${table}`)?.n,
  };
}

test('a quote without JavaScript is stored like one with it', async (t) => {
  const site = await start(t, {
    config: minimalConfig({ business: { name: 'Oak & Co', whatsappNumber: '15550001111' } }),
  });
  const res = await site.submit({ message: 'line 1\r\nline 2' });
  assert.equal(res.status, 200);
  assert.match(res.text, /Thank you, we have your request/);
  assert.match(res.text, /https:\/\/wa\.me\/15550001111\?text=Hi%20Oak%20%26%20Co/);
  assert.equal(res.headers['cache-control'], 'no-store');
  const { orders, customers, visitors } = site.app.services;
  const interest = orders.getInterest(1);
  assert.deepEqual(
    [interest.kind, interest.offering_name, interest.message, interest.quantity, interest.source_channel],
    ['quote', 'Tables', 'line 1\nline 2', 2, 'web_form'],
  );
  const customer = customers.get(interest.customer_id);
  assert.deepEqual([customer.name, customer.phone], ['Ann Lee', '15550100200']);
  assert.deepEqual([customer.wa_opt_in, interest.contact_consent], [0, 1], 'the consent is with the request');
  assert.equal(visitors.get(site.jar.get('vid')).customer_id, customer.id);
  assert.equal(site.count('orders'), 0);
});

test('an order gets its tracking code and the link works', async (t) => {
  const site = await start(t);
  const res = await site.submit({ kind: 'order', phone: '' });
  const link = /href="(\/track\?code=[A-Z2-9]{4}-[A-Z2-9]{4})"/.exec(res.text)?.[1];
  assert.ok(link);
  const track = await site.request('GET', link);
  assert.equal(track.status, 200);
  assert.match(track.text, /aria-current="step"/);
  assert.doesNotMatch(track.text, /Ann Lee|ann@x|Oak, please/);
});

test('a wrong form comes back with everything that was typed and the messages', async (t) => {
  const site = await start(t);
  const evil = '"><img src=x onerror=alert(1)>';
  const res = await site.submit({
    name: 'A', email: evil, phone: '', message: `\n</textarea>${evil}`, kind: 'order', consent: '', quantity: '0',
  });
  assert.equal(res.status, 400);
  assert.doesNotMatch(res.text, /<img/);
  assert.match(res.text, /name="name"[^>]*value="A"[^>]*aria-describedby="error-name" aria-invalid="true"/);
  assert.match(res.text, /value="&quot;&gt;&lt;img src=x/);
  assert.match(res.text, /<textarea[^>]*>\n&#10;&lt;\/textarea&gt;/);
  assert.match(res.text, /value="order" checked/);
  assert.match(res.text, /<option value="table" selected>/);
  assert.match(res.text, /id="error-name" data-error-for="name">Enter your name/);
  assert.match(res.text, /id="error-email" data-error-for="email">Enter a valid e-mail/);
  assert.match(res.text, /id="error-consent" data-error-for="consent">Please agree/);
  assert.match(res.text, /id="error-phone" data-error-for="phone" hidden>/);
  for (const table of ['customers', 'interests', 'orders', 'visitors']) assert.equal(site.count(table), 0, table);
});

test('the page and POST /api/interest reject the same forms with the same messages', async (t) => {
  const site = await start(t);
  /** @type {Record<string, string>[]} */
  const cases = [{ name: ' ' }, { name: 'x'.repeat(81) }, { phone: '', email: '' }, { phone: '12' }, { email: 'a@b' },
    { kind: 'gift' }, { offeringKey: 'sofa' }, { message: 'x'.repeat(2001) }, { quantity: '1.5' },
    { quantity: '10000' }, { quantity: '-1' }, { consent: '' },
    { name: '', phone: 'abc', email: '@', consent: 'no', kind: '' }];
  for (const change of cases) {
    const fields = { ...FORM, ...change };
    const api = await site.request('POST', '/api/interest', { body: { ...fields, consent: fields.consent === 'yes' } });
    const page = await site.submit(change);
    assert.deepEqual([api.status, page.status], [400, 400], JSON.stringify(change));
    const messages = page.text.matchAll(/data-error-for="(\w+)">([^<]+)</g);
    const shown = Object.fromEntries([...messages].map((m) => [m[1], m[2]]));
    assert.deepEqual(shown, api.json.error.fields, JSON.stringify(change).slice(0, 80));
  }
});

test('honeypot, other sites, other content types and too many forms', async (t) => {
  const site = await start(t);
  const trap = await site.submit({ website: 'http://spam.example' });
  assert.equal(trap.status, 200);
  assert.match(trap.text, /Thank you/);
  assert.equal(site.count('customers'), 0);
  /** @type {Record<string, string>[]} */
  const foreign = [{ 'sec-fetch-site': 'cross-site' }, { origin: 'https://evil.example' }, { origin: 'null' }];
  for (const headers of foreign) {
    assert.equal((await site.submit({}, headers)).status, 403);
  }
  assert.equal((await site.submit({}, { 'content-type': 'text/plain' })).status, 415);
  assert.equal((await site.submit({ message: 'x'.repeat(70_000) })).status, 413);
  assert.equal(site.count('customers'), 0);
  // The honeypot counted as one; the API shares the counter.
  for (let i = 0; i < 3; i++) assert.equal((await site.submit()).status, 200);
  const api = await site.request('POST', '/api/interest', { body: { ...FORM, consent: true }, cookieJar: site.jar });
  assert.equal(api.status, 200);
  const refused = await site.submit({ message: 'still here' });
  assert.equal(refused.status, 429);
  assert.ok(refused.headers['retry-after']);
  assert.match(refused.text, /still here/);
  const back = await site.request('GET', '/interest');
  assert.deepEqual([back.status, back.headers.location], [303, '/#request']);
});

/* --------------------------------------------------------------------------------------------- tracking */

/** @param {Awaited<ReturnType<typeof start>>} site */
function createOrder({ app }) {
  const { orders, customers } = app.services;
  const customer = customers.upsertByContact({ name: 'Ann Lee', phone: '+15550100200' });
  return orders.createOrder({ customerId: customer.id, title: 'Oak table', details: 'private detail', by: 'admin',
    eta: Date.UTC(2023, 11, 24, 12) });
}

test('tracking: stages, notes, estimate, finished and cancelled orders', async (t) => {
  const site = await start(t);
  const { orders } = site.app.services;
  const order = createOrder(site);
  site.clock.advance(60_000);
  orders.setStatus(order.id, 'in_progress', { note: 'The top is glued.', by: 'admin' });
  orders.setStatus(order.id, 'in_progress', { note: 'internal remark', isPublic: false, by: 'admin' });
  const shown = `${order.code.slice(0, 4)}-${order.code.slice(4)}`;
  const res = await site.request('GET', `/track?code=${shown.toLowerCase()}`);
  assert.equal(res.status, 200);
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.match(res.text, /name="robots" content="noindex"/);
  assert.ok(res.text.includes(shown) && res.text.includes('Oak table') && res.text.includes('The top is glued.'));
  assert.doesNotMatch(res.text, /Ann|5550100200|private detail|internal remark/);
  assert.match(res.text, /December 24, 2023/);
  assert.deepEqual([...res.text.matchAll(/class="stage (stage-\w+)"/g)].map((m) => m[1]),
    ['stage-done', 'stage-done', 'stage-current', 'stage-open', 'stage-open', 'stage-open'],
    'skipped stages count as done');

  orders.setStatus(order.id, 'delivered', { by: 'admin' });
  const done = (await site.request('GET', `/track?code=${order.code}`)).text;
  assert.match(done, /badge-ok/);
  assert.doesNotMatch(done, /Expected:/);

  orders.setStatus(order.id, 'cancelled', { by: 'admin' });
  const cancelled = (await site.request('GET', `/track?code=${order.code}`)).text;
  assert.match(cancelled, /This order was cancelled/);
  assert.doesNotMatch(cancelled, /aria-current="step"|Expected:/);
});

test('tracking: empty, unknown and absurd codes, and the shared limit', async (t) => {
  const site = await start(t);
  assert.equal((await site.request('GET', '/track')).status, 200);
  assert.equal((await site.request('GET', '/track?code=%20')).status, 400);
  const unknown = await site.request('GET', '/track?code=abcd2345');
  assert.equal(unknown.status, 404);
  assert.match(unknown.text, /could not find an order with the code ABCD-2345/);
  assert.match(unknown.text, /value="abcd2345"/);
  for (const code of ['%00', '%ff', 'A'.repeat(3000), '%27%20OR%201%3D1--']) {
    assert.equal((await site.request('GET', `/track?code=${code}`)).status, 404, code);
  }
  for (let i = 0; i < 25; i++) await site.request('GET', '/api/orders/track?code=AAAA-AAAA');
  const refused = await site.request('GET', '/track?code=AAAA-AAAA');
  assert.equal(refused.status, 429);
  assert.match(refused.text, /Too many requests/);
  assert.equal((await site.request('GET', '/track')).status, 200, 'the empty form always works');
  assert.deepEqual(site.errors(), []);
});

test('without JavaScript the page with the code also says when the confirmation has to wait', async (t) => {
  const site = await start(t);
  const { notify } = site.app.services;
  const real = notify.isConfirmationWaiting;
  t.after(() => { notify.isConfirmationWaiting = real; });

  const prompt = (await site.submit({ kind: 'order', message: 'first' })).text;
  assert.match(prompt, /Your tracking code is/);
  assert.doesNotMatch(prompt, /may arrive later/);

  notify.isConfirmationWaiting = () => true;
  const held = (await site.submit({ kind: 'order', message: 'second' })).text;
  assert.match(held, /Your tracking code is/);
  assert.match(held, /Keep this code; the confirmation message may arrive later\./);
});

