// @ts-check
import assert from 'node:assert/strict';
import test from 'node:test';
import { CODE_ALPHABET, createOrderService, formatCode, generateCode, normalizeCodeInput } from '../src/orders.js';
import { minimalConfig, startTestApp } from './helpers.js';

const HOUR = 3_600_000;
const config = minimalConfig({
  offerings: [{ key: 'table', name: 'Tables' }, { key: 'chair', name: 'Chairs' }],
  orderStages: ['received', 'making', 'ready', 'delivered'].map((key) => ({ key, label: key.toUpperCase() })),
});

/** @param {import('node:test').TestContext} t */
async function setUp(t) {
  const site = await startTestApp({ config, clock: true });
  t.after(site.close);
  const { orders, customers } = site.app.services;
  /** @type {{ type: string, payload: any }[]} */
  const events = [];
  site.app.bus.on('*', (payload, type) => void events.push({ type, payload }));
  const customer = customers.upsertByContact({ name: 'Ann Lee', phone: '+15550100200', email: 'ann@x.example',
    source: 'admin' });
  return { site, orders, customers, customer, events };
}

/** @param {string} field @param {number} [status] */
const problem = (field, status = 400) => (/** @type {any} */ err) => {
  assert.equal(err.status, status);
  if (status === 400) assert.deepEqual(Object.keys(err.fields), [field]);
  return true;
};

test('codes: alphabet, formatting and tolerant input', () => {
  for (let i = 0; i < 200; i++) assert.match(generateCode(), new RegExp(`^[${CODE_ALPHABET}]{8}$`));
  assert.equal(formatCode('ABCD2345'), 'ABCD-2345');
  assert.equal(formatCode('nonsense!'), 'nonsense!');
  for (const input of ['abcd2345', 'ABCD-2345', ' abcd – 2345 ', '#AbCd 2345', 'ＡＢＣＤ２３４５']) {
    assert.equal(normalizeCodeInput(input), 'ABCD2345', input);
  }
  for (const input of ['', 'ABCD234', 'ABCD23456', 'ABCD-234O', 'ABCD-2341', "ABCD2345' OR 1", null, undefined,
    12345678, {}]) {
    assert.equal(normalizeCodeInput(input), null, String(input));
  }
});

test('1000 orders get unique, well-formed codes; a collision is retried, endless collisions are an error',
  async (t) => {
  const { site, orders, customer } = await setUp(t);
  const created = await Promise.all(Array.from({ length: 1000 }, async () => (
    orders.createOrder({ customerId: customer.id, title: 'x', by: 'admin' }))));
  assert.equal(new Set(created.map((o) => o.code)).size, 1000);
  assert.ok(created.every((o) => normalizeCodeInput(o.code) === o.code));

  const codes = [created[0].code, created[1].code, 'ZZZZ9999'];
  const forced = createOrderService(site.app, { randomCode: () => /** @type {string} */ (codes.shift()) });
  const order = forced.createOrder({ customerId: customer.id, title: 'x' });
  assert.equal(order.code, 'ZZZZ9999');
  assert.equal(orders.listEvents(order.id).length, 1);
  const stuck = createOrderService(site.app, { randomCode: () => 'ZZZZ9999' });
  assert.throws(() => stuck.createOrder({ customerId: customer.id, title: 'x' }), /UNIQUE/);
  assert.equal(orders.listOrders().total, 1001);
});

test('createInterest stores the lead, emits once and validates', async (t) => {
  const { orders, customer, events } = await setUp(t);
  const interest = orders.createInterest({
    customerId: customer.id, kind: 'quote', offeringKey: 'table', message: ' Oak\r\nplease ', quantity: 2,
      sourceChannel: 'web_form',
  });
  assert.deepEqual(
    [interest.offering_name, interest.message, interest.quantity, interest.status, interest.order_id],
    ['Tables', 'Oak\nplease', 2, 'new', null],
  );
  assert.deepEqual(events, [{ type: 'interest.created', payload: { interest, customer } }]);
  assert.deepEqual(orders.getInterest(interest.id), interest);
  assert.equal(orders.getInterest('x'), null);

  const base = { customerId: customer.id, kind: 'quote', sourceChannel: 'web_form' };
  assert.throws(() => orders.createInterest({ ...base, customerId: 99 }), problem('customerId'));
  assert.throws(() => orders.createInterest({ ...base, kind: 'gift' }), problem('kind'));
  assert.throws(() => orders.createInterest({ ...base, offeringKey: 'sofa' }), problem('offeringKey'));
  assert.throws(() => orders.createInterest({ ...base, quantity: 1.5 }), problem('quantity'));
  assert.throws(() => orders.createInterest({ ...base, sourceChannel: 'fax' }), problem('sourceChannel'));
  assert.equal(events.length, 1);
});

test('chat repeats within 24 hours update the earlier lead; forms, other topics and closed leads do not', async (t) => {
  const { site, orders, customer, events } = await setUp(t);
  const say = (/** @type {any} */ extra = {}) => orders.createInterest({
    customerId: customer.id, kind: 'quote', offeringKey: 'table', message: 'oak', sourceChannel: 'web_chat', ...extra,
  });
  const first = say();
  site.clock.advance(23 * HOUR);
  const again = say({ message: 'two metres', quantity: 3, sourceChannel: 'whatsapp' });
  assert.equal(again.id, first.id);
  assert.deepEqual([again.message, again.quantity], ['two metres\noak', 3]);
  assert.equal(say({ message: 'oak' }).message, 'two metres\noak');
  assert.equal(events.length, 1);

  assert.notEqual(say({ offeringKey: 'chair' }).id, first.id);
  assert.notEqual(say({ kind: 'order' }).id, first.id);
  const general = say({ offeringKey: null });
  assert.equal(say({ offeringKey: undefined }).id, general.id);
  assert.notEqual(say({ sourceChannel: 'web_form' }).id, first.id);
  site.clock.advance(HOUR);
  assert.notEqual(say({ kind: 'inquiry' }).id, first.id);
  site.clock.advance(24 * HOUR);
  const later = say();
  assert.notEqual(later.id, first.id);
  orders.updateInterest(later.id, { status: 'lost' });
  assert.notEqual(say().id, later.id);
});

test('createOrder converts the lead once and emits order.created', async (t) => {
  const { orders, customers, customer, events } = await setUp(t);
  const interest = orders.createInterest({ customerId: customer.id, kind: 'order', sourceChannel: 'web_form' });
  events.length = 0;
  const order = orders.createOrder({
    customerId: customer.id, interestId: interest.id, title: 'Oak table', amount: 12.5, eta: 1_800_000_000_000,
      by: 'admin',
  });
  assert.deepEqual([order.status, order.currency, order.amount, order.interest_id],
    ['received', 'USD', 12.5, interest.id]);
  assert.deepEqual(events, [{ type: 'order.created', payload: { order, customer } }]);
  const converted = orders.getInterest(interest.id);
  assert.deepEqual([converted.status, converted.order_id], ['converted', order.id]);
  const [event] = orders.listEvents(order.id);
  assert.deepEqual([event.status, event.created_by, event.is_public], ['received', 'admin', 1]);

  assert.throws(() => orders.createOrder({ customerId: customer.id, interestId: interest.id, title: 'x' }),
    problem('', 409));
  const other = customers.upsertByContact({ email: 'o@x.example', source: 'admin' });
  const free = orders.createInterest({ customerId: customer.id, kind: 'quote', sourceChannel: 'admin' });
  assert.throws(() => orders.createOrder({ customerId: other.id, interestId: free.id, title: 'x' }),
    problem('interestId'));
  const base = { customerId: customer.id, title: 'x' };
  assert.throws(() => orders.createOrder({ ...base, title: '  ' }), problem('title'));
  assert.throws(() => orders.createOrder({ ...base, amount: -1 }), problem('amount'));
  assert.throws(() => orders.createOrder({ ...base, amount: NaN }), problem('amount'));
  assert.throws(() => orders.createOrder({ ...base, eta: '2030-01-01' }), problem('eta'));
  assert.throws(() => orders.createOrder({ ...base, by: 'hacker' }), problem('by'));
  assert.equal(events.filter((e) => e.type === 'order.created').length, 1);
});

test('setStatus: valid keys, history, event payload, going back and cancelling', async (t) => {
  const { site, orders, customer, events } = await setUp(t);
  const order = orders.createOrder({ customerId: customer.id, title: 'Table' });
  const start = site.clock.now();
  events.length = 0;
  site.clock.advance(HOUR);
  const ready = orders.setStatus(order.id, 'ready', { note: 'Sanded', by: 'admin' });
  assert.deepEqual(events, [{
    type: 'order.status',
    payload: { order: ready, customer, previous: 'received', note: 'Sanded', notifyCustomer: true },
  }]);
  let track = orders.publicTracking(order.code);
  assert.deepEqual([track.stageIndex, track.statusLabel, track.cancelled], [2, 'READY', false]);
  assert.deepEqual(track.stages.map((/** @type {any} */ s) => s.reachedAt), [start, null, start + HOUR, null]);

  site.clock.advance(HOUR);
  orders.setStatus(order.id, 'making', { notifyCustomer: false });
  assert.deepEqual([events[1].payload.previous, events[1].payload.notifyCustomer], ['ready', false]);
  track = orders.publicTracking(formatCode(order.code).toLowerCase());
  assert.deepEqual(track.stages.map((/** @type {any} */ s) => s.reachedAt), [start, start + 2 * HOUR, null, null]);
  assert.deepEqual(track.events.map((/** @type {any} */ e) => e.label), ['MAKING', 'READY', 'RECEIVED']);

  site.clock.advance(HOUR);
  orders.setStatus(order.id, 'making', { note: 'still on it' });
  assert.equal(orders.publicTracking(order.code).stages[1].reachedAt, start + 2 * HOUR);
  orders.setStatus(order.id, 'cancelled');
  track = orders.publicTracking(order.code);
  assert.deepEqual([track.cancelled, track.stageIndex, track.statusLabel], [true, -1, 'Cancelled']);
  assert.equal(track.stages[1].reachedAt, start + 2 * HOUR);

  for (const key of ['shipped', '', null, 'constructor', 'READY']) {
    assert.throws(() => orders.setStatus(order.id, key), (/** @type {any} */ err) => {
      assert.match(err.fields.status, /received, making, ready, delivered, cancelled/);
      return problem('status')(err);
    });
  }
  assert.throws(() => orders.setStatus(999, 'ready'), problem('', 404));
  assert.equal(events.length, 4);
  assert.equal(orders.listEvents(order.id).length, 5);
});

test('public tracking exposes no personal data and no private notes', async (t) => {
  const { site, orders, customer, events } = await setUp(t);
  const order = orders.createOrder({ customerId: customer.id, title: 'Table', details: 'Elm Street 5', amount: 77 });
  orders.setStatus(order.id, 'making', { note: 'customer is difficult', isPublic: false });
  assert.equal(events.at(-1)?.payload.note, '');
  const track = orders.publicTracking(order.code);
  assert.deepEqual(Object.keys(track).sort(), [
    'cancelled', 'code', 'eta', 'events', 'stageIndex', 'stages', 'status', 'statusLabel', 'title',
  ]);
  assert.doesNotMatch(JSON.stringify({ ...track, code: '' }), /Ann|555|ann@|Elm|difficult|77/);
  assert.equal(track.events.length, 1);
  assert.equal(orders.publicTracking('AAAA-AAAA'), null);
  site.app.db.run("UPDATE orders SET status = 'in_paint' WHERE id = ?", order.id);
  assert.deepEqual([orders.publicTracking(order.code).statusLabel, orders.publicTracking(order.code).stageIndex],
    ['In paint', -1]);
});

test('lists: filters, search and paging', async (t) => {
  const { orders, customers, customer } = await setUp(t);
  const bob = customers.upsertByContact({ name: '100% Bob', email: 'bob@x.example', source: 'admin' });
  const a = orders.createOrder({ customerId: customer.id, title: 'Oak table' });
  const b = orders.createOrder({ customerId: bob.id, title: 'Chair_1' });
  orders.setStatus(b.id, 'ready');
  const ids = (/** @type {any} */ options) => orders.listOrders(options).items.map((/** @type {any} */ o) => o.id);
  assert.deepEqual(ids({}), [b.id, a.id]);
  assert.deepEqual(ids({ status: 'ready' }), [b.id]);
  assert.deepEqual(ids({ q: formatCode(a.code).toLowerCase() }), [a.id]);
  assert.deepEqual(ids({ q: a.code.slice(0, 6) }), [a.id]);
  for (const q of ['oak', 'ann l', 'ANN@X', '0100-200', '+1 (555) 010']) assert.deepEqual(ids({ q }), [a.id], q);
  for (const q of ['100%', 'chair_']) assert.deepEqual(ids({ q }), [b.id], q);
  assert.deepEqual(ids({ q: "'; DROP TABLE orders" }), []);
  assert.deepEqual(ids({ q: '%' }), [b.id]);
  assert.deepEqual(ids({ q: 'oak', status: 'ready' }), []);
  const page = orders.listOrders({ limit: '1', offset: '1' });
  assert.deepEqual([page.items.length, page.items[0].id, page.total, page.items[0].customer_name],
    [1, a.id, 2, 'Ann Lee']);
  assert.equal(orders.listOrders({ limit: 'abc', offset: -5 }).items.length, 2);

  const lead = orders.createInterest({ customerId: bob.id, kind: 'quote', offeringKey: 'chair', message: 'blue',
    sourceChannel: 'admin' });
  for (const q of ['Chairs', 'blue', 'bob@']) assert.equal(orders.listInterests({ q, status: 'new' }).items[0].id,
    lead.id);
  assert.equal(orders.listInterests({ status: 'lost' }).total, 0);
});

test('updateOrder and updateInterest change only what is given', async (t) => {
  const { orders, customer } = await setUp(t);
  const order = orders.createOrder({ customerId: customer.id, title: 'Table', amount: 5, details: 'd' });
  const next = orders.updateOrder(order.id, { title: 'Big table', amount: null, id: 77, code: 'x' });
  assert.deepEqual([next.id, next.code, next.title, next.amount, next.details],
    [order.id, order.code, 'Big table', null, 'd']);
  assert.throws(() => orders.updateOrder(order.id, { status: 'ready' }), problem('status'));
  assert.equal(orders.updateOrder(order.id, { status: 'received', eta: 5 }).eta, 5);
  assert.throws(() => orders.updateOrder(5555, {}), problem('', 404));

  const lead = orders.createInterest({ customerId: customer.id, kind: 'quote', offeringKey: 'table', message: 'm',
    sourceChannel: 'admin' });
  const updated = orders.updateInterest(lead.id, { status: 'contacted', note: 'called', offeringKey: 'chair' });
  assert.deepEqual([updated.status, updated.note, updated.offering_name, updated.message],
    ['contacted', 'called', 'Chairs', 'm']);
  assert.throws(() => orders.updateInterest(lead.id, { status: 'done' }), problem('status'));
});
