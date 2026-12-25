// @ts-check
// Leads, orders and customers against the real services.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loginAsAdmin, startTestApp, waitUntil } from './helpers.js';

const BROWSER = { 'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) Firefox/140.0' };
const FORM = Object.freeze({
  name: 'Ann Lee', phone: '+1 555 010 0200', email: 'ann@example.com', kind: 'quote', offeringKey: 'table',
  message: 'Oak, please', quantity: 2, consent: true,
});

/** @param {import('node:test').TestContext} t @param {Parameters<typeof startTestApp>[0]} [options] */
async function setUp(t, options = {}) {
  const site = await startTestApp({ clock: true, ...options });
  t.after(site.close);
  const admin = await loginAsAdmin(site);
  /** @param {string} method @param {string} path @param {any} [body] */
  const api = (method, path, body) => site.request(method, `/admin/api/${path}`, { ...admin, body });
  /** @param {any} [body] */
  const submit = async (body = {}) => {
    const res = await site.request('POST', '/api/interest', {
      body: { ...FORM, ...body }, cookieJar: site.jar, headers: BROWSER,
    });
    assert.equal(res.status, 200, res.text);
    return res.json;
  };
  const lastAudit = () => {
    const row = site.app.db.get('SELECT action, target, detail FROM audit_log ORDER BY id DESC LIMIT 1');
    return row && { ...row, detail: JSON.parse(row.detail) };
  };
  return { site, admin, api, submit, lastAudit };
}

test('leads: list, filter, search, details and editing', async (t) => {
  const { site, api, submit, lastAudit } = await setUp(t);
  await submit();
  await submit({ name: 'Bob', phone: '', email: 'bob@example.com', message: 'Just a question', kind: 'inquiry' });
  const list = (await api('GET', 'interests')).json;
  assert.deepEqual([list.total, list.items[0].customer_name], [2, 'Bob']);
  assert.equal(JSON.stringify(list).includes(String(site.jar.get('vid'))), false);
  assert.equal((await api('GET', 'interests?q=0100200')).json.total, 1);
  assert.equal((await api('GET', 'interests?status=lost')).json.total, 0);
  assert.equal((await api('GET', 'interests?status=bogus')).status, 400);

  const detail = (await api('GET', 'interests/1')).json;
  assert.deepEqual([detail.interest.quantity, detail.customer.name, detail.notify.whatsapp], [2, 'Ann Lee', true]);
  assert.equal('visitor_id' in detail.interest, false);
  const changed = await api('PATCH', 'interests/1', { status: 'contacted', note: 'Called her\nback on Monday' });
  assert.deepEqual([changed.json.interest.status, changed.json.interest.note],
    ['contacted', 'Called her\nback on Monday']);
  assert.deepEqual(lastAudit(), {
    action: 'interest.updated', target: 'interest:1', detail: { fields: ['status', 'note'], status: 'contacted' },
  });
  for (const body of [{ status: 'x' }, { status: null }, { note: 5 }, { note: 'x'.repeat(4001) }]) {
    assert.equal((await api('PATCH', 'interests/1', body)).status, 400, JSON.stringify(body).slice(0, 40));
  }
});

test('converting a lead creates one order, with sensible defaults', async (t) => {
  const { api, submit, lastAudit } = await setUp(t);
  await submit();
  await submit({ name: 'Bob', phone: '', email: 'bob@example.com' });
  const res = await api('POST', 'interests/1/convert');
  assert.equal(res.status, 200, res.text);
  assert.match(res.json.order.code, /^\w{4}-\w{4}$/);
  assert.deepEqual([res.json.order.title, res.json.order.details, res.json.order.status],
    ['Tables', 'Quantity: 2\nOak, please', 'received']);
  assert.ok(res.json.trackingUrl.endsWith(`/track?code=${res.json.order.code}`));
  assert.equal(lastAudit()?.action, 'interest.converted');
  assert.equal((await api('POST', 'interests/1/convert', {})).status, 409, 'a double click');
  const lead = (await api('GET', 'interests/1')).json.interest;
  assert.deepEqual([lead.status, lead.order_code], ['converted', res.json.order.code]);

  const eta = 1_700_600_000_000;
  const own = await api('POST', 'interests/2/convert', { title: 'Round table', details: '', amount: 450.5, eta });
  assert.deepEqual([own.json.order.title, own.json.order.details, own.json.order.amount, own.json.order.eta],
    ['Round table', '', 450.5, eta]);
  const bad = await api('POST', 'interests/2/convert', { title: ' ', amount: -1, eta: 'soon' });
  assert.deepEqual(Object.keys(bad.json.error.fields).sort(), ['amount', 'eta', 'title']);
});

test('orders: created for an existing or a new customer', async (t) => {
  const { site, api, submit } = await setUp(t);
  await submit();
  const forAnn = await api('POST', 'orders', { customerId: 1, title: 'Shelf', amount: 0, sendTo: {} });
  assert.equal(forAnn.status, 200, forAnn.text);
  assert.deepEqual([forAnn.json.customer.name, forAnn.json.order.amount], ['Ann Lee', 0]);
  const phoned = await api('POST', 'orders', {
    title: 'Desk', customer: { name: 'Cem', phone: '+49 151 23456789', waOptIn: true },
  });
  assert.deepEqual([phoned.json.customer.phone, phoned.json.customer.wa_opt_in, phoned.json.customer.source],
    ['4915123456789', 1, 'admin']);

  const customers = () => site.app.db.get('SELECT COUNT(*) AS n FROM customers')?.n;
  assert.equal(customers(), 2);
  /** @type {[any, string][]} */
  const wrong = [
    [{ title: 'x' }, 'customerId'], [{ title: 'x', customerId: '1' }, 'customerId'],
    [{ title: 'x', customerId: 99 }, 'customerId'], [{ customerId: 1 }, 'title'],
    [{ title: 'x', customer: [] }, 'customer'], [{ title: 'x', customer: { name: 'No contact' } }, 'phone'],
    [{ title: 'x', customer: { name: 'D', phone: '12' } }, 'phone'],
    [{ title: 'x', customer: { name: 'D', email: 'd@example.com', waOptIn: true } }, 'waOptIn'],
    [{ title: 'x', amount: '5', customer: { name: 'New', email: 'new@example.com' } }, 'amount'],
  ];
  for (const [body, field] of wrong) {
    const res = await api('POST', 'orders', body);
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.ok(res.json.error.fields[field], `${JSON.stringify(body)} → ${res.text}`);
  }
  assert.equal(customers(), 2, 'a wrong order leaves no customer behind');
});

test('order list: codes with dash, stage filter, search, paging', async (t) => {
  const { api, submit } = await setUp(t);
  await submit();
  for (let i = 1; i <= 3; i++) await api('POST', 'orders', { customerId: 1, title: `Piece ${i}`, sendTo: {} });
  await api('POST', 'orders/2/status', { status: 'confirmed', notifyCustomer: false });
  const list = (await api('GET', 'orders?limit=2')).json;
  assert.deepEqual([list.total, list.items.length, list.items[0].title], [3, 2, 'Piece 3']);
  assert.match(list.items[0].code, /^\w{4}-\w{4}$/);
  assert.equal(list.items[0].status_label, 'Order received');
  assert.equal((await api('GET', 'orders?status=confirmed')).json.items[0].id, 2);
  assert.equal((await api('GET', `orders?q=${list.items[0].code.toLowerCase()}`)).json.total, 1);
  assert.equal((await api('GET', 'orders?status=nope')).status, 400);
  assert.equal((await api('GET', 'orders?limit=5000')).json.items.length, 3);
});

test('an order moves on, the history grows and the customer is told', async (t) => {
  const { site, api, submit, lastAudit } = await setUp(t);
  await submit();
  await api('POST', 'interests/1/convert');
  const { json } = await api('POST', 'orders/1/status', {
    status: 'confirmed', note: 'Starting on Monday', notifyCustomer: true,
  });
  assert.equal(json.order.status_label, 'Confirmed');
  assert.deepEqual(json.events.map((/** @type {any} */ e) => [e.status, e.note, e.created_by]),
    [['received', '', 'admin'], ['confirmed', 'Starting on Monday', 'admin']]);
  assert.ok(json.stages[1].reachedAt);
  assert.deepEqual(lastAudit()?.detail, { from: 'received', to: 'confirmed', notifyCustomer: true });
  const updates = () => site.app.services.whatsapp.listMessages({ purpose: 'customer_update', q: 'Monday' });
  await waitUntil(() => updates().items[0]?.status === 'simulated');

  const count = () => site.app.services.whatsapp.listMessages({ purpose: 'customer_update' }).total;
  const before = count();
  await api('POST', 'orders/1/status', { status: 'in_progress', notifyCustomer: false });
  assert.equal(count(), before, 'the switch is respected');
  assert.equal((await api('POST', 'orders/1/status', { status: 'in_progress' })).status, 409);
  assert.equal((await api('POST', 'orders/1/status', { status: 'in_progress', note: 'Halfway' })).status, 200);
  for (const body of [{}, { status: 'x' }, { status: 'ready', notifyCustomer: 'yes' }, { status: 'ready', note: 1 }]) {
    assert.equal((await api('POST', 'orders/1/status', body)).status, 400, JSON.stringify(body));
  }
  assert.equal((await api('POST', 'orders/1/status', { status: 'cancelled' })).json.order.status_label, 'Cancelled');
});

test('an order says why its customer cannot be told', async (t) => {
  const { api, submit } = await setUp(t);
  await submit();
  const { phone, email } = (await api('GET', 'customers/1')).json.customer;
  await api('POST', 'orders', { customerId: 1, title: 'Shelf', sendTo: { phone, email }, waOptIn: true });
  const notify = async () => (await api('GET', 'orders/1')).json.notify;
  assert.deepEqual(await notify(), { whatsapp: true, email: false, reason: '', whatsappTo: '15550100200', emailTo: '',
    emailReason: 'Sending e-mail is not set up.' });
  await api('PATCH', 'customers/1', { waStop: true });
  assert.match((await notify()).reason, /not agreed .* any more/);
  await api('PATCH', 'customers/1', { phone: '' });
  assert.match((await notify()).reason, /without a phone number/);
  await api('PUT', 'settings', { notifications: { 'customer.orderUpdates': false } });
  assert.match((await notify()).reason, /switched off/);
});

test('order fields can be edited, the status only through its own route', async (t) => {
  const { api, submit } = await setUp(t);
  await submit();
  await api('POST', 'orders', { customerId: 1, title: 'Shelf', amount: 100, sendTo: {} });
  const res = await api('PATCH', 'orders/1', { title: 'Tall shelf', amount: null, details: 'Two\nlines' });
  assert.deepEqual([res.json.order.title, res.json.order.amount, res.json.order.details],
    ['Tall shelf', null, 'Two\nlines']);
  assert.ok((await api('PATCH', 'orders/1', { status: 'ready' })).json.error.fields.status);
  assert.ok((await api('PATCH', 'orders/1', { title: '' })).json.error.fields.title);
});

test('customers: search, timeline, editing and conflicts', async (t) => {
  const { api, submit, lastAudit } = await setUp(t);
  await submit();
  await submit({ name: 'Bob', phone: '+1 555 010 0300', email: 'bob@example.com' });
  assert.equal((await api('GET', 'customers')).json.total, 2);
  assert.equal((await api('GET', 'customers?q=ann')).json.items[0].name, 'Ann Lee');
  const detail = (await api('GET', 'customers/1')).json;
  assert.ok(detail.timeline.some((/** @type {any} */ e) => e.type === 'interest'));

  const taken = await api('PATCH', 'customers/2', { phone: '555 010 0200' });
  assert.equal(taken.status, 400, 'without country code');
  for (const phone of ['+1 555 010 0200', '15550100200']) {
    const res = await api('PATCH', 'customers/2', { name: 'Robert', phone });
    assert.equal(res.status, 409);
    assert.match(res.json.error.fields.phone, /another customer/);
  }
  assert.equal((await api('PATCH', 'customers/2', { email: 'ANN@example.com' })).status, 409);
  assert.equal((await api('GET', 'customers/2')).json.customer.name, 'Bob', 'nothing was half saved');

  const saved = await api('PATCH', 'customers/2', {
    name: 'Robert', phone: '+1 555 010 0400', notes: 'Prefers\nmornings', waOptIn: false,
  });
  assert.deepEqual([saved.json.customer.phone, saved.json.customer.wa_opt_in, saved.json.customer.notes],
    ['15550100400', 0, 'Prefers\nmornings']);
  assert.equal(JSON.stringify(lastAudit()).includes('5550100400'), false, 'the log names fields, not values');
  /** @type {[any, string][]} */
  const wrong = [[{ email: 'x' }, 'email'], [{ phone: 'abc' }, 'phone'], [{ waOptIn: 1 }, 'waOptIn'],
    [{ name: {} }, 'name'], [{ notes: 'x'.repeat(4001) }, 'notes'], [{ phone: null, waOptIn: true }, 'waOptIn']];
  for (const [body, field] of wrong) {
    const res = await api('PATCH', 'customers/2', body);
    assert.equal(res.status, 400, field);
    assert.ok(res.json.error.fields[field], res.text);
  }
});

test('customer data can be exported and then deleted for good', async (t) => {
  const { site, api, submit, lastAudit } = await setUp(t);
  await site.request('POST', '/api/visit', { body: { path: '/' }, cookieJar: site.jar, headers: BROWSER });
  await submit();
  const res = await api('GET', 'customers/1/export');
  assert.equal(res.headers['content-disposition'], 'attachment; filename="customer-1.json"');
  assert.equal(res.json.customer.email, 'ann@example.com');
  assert.equal(res.json.visitors[0].id, 'visitor-1');
  assert.equal(res.json.pageViews[0].visitor_id, 'visitor-1');
  assert.equal(res.json.interests[0].visitor_id, 'visitor-1');
  assert.equal(res.text.includes(String(site.jar.get('vid'))), false, 'the visitor id opens the chat of this person');
  assert.equal(lastAudit()?.action, 'customer.exported');

  const gone = await api('DELETE', 'customers/1');
  assert.equal(gone.status, 200);
  assert.deepEqual([gone.json.customer.name, gone.json.customer.phone], ['', null]);
  assert.equal(lastAudit()?.action, 'customer.anonymized');
  assert.equal((await api('PATCH', 'customers/1', { name: 'Ann' })).status, 409);
  assert.equal((await api('POST', 'orders', { customerId: 1, title: 'x' })).status, 400);
  assert.equal((await api('GET', 'overview')).text.includes('Ann Lee'), false);
});
