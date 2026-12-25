// @ts-check
/** Confirmations to customers: shares per sender and recipient, the ceilings, and orders that wait (SPEC §7). */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  CONFIRMATIONS_KEY, ENQUIRIES_PER_DAY, ENQUIRIES_PER_HOUR, ORDERS_PER_DAY, PER_RECIPIENT_PER_DAY,
  PER_REQUESTER_PER_DAY, PER_REQUESTER_PER_HOUR, QUEUE_KEEP_MS,
} from '../src/notify/confirmations.js';
import { startShop } from './fake-graph-api.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** The shop behind a proxy, so that visitors have different addresses. @param {import('node:test').TestContext} t */
async function shop(t) {
  const s = await startShop(t, { env: { TRUST_PROXY: '1' } });
  let phones = 0;
  return {
    ...s,
    /** A form from this internet address, with a new number unless one is given.
     * @param {string} ip @param {Record<string, any>} [fields] @returns {Promise<any>} */
    async form(ip, fields = {}) {
      const visitor = s.visitor({ 'user-agent': 'Mozilla/5.0 Firefox/140.0', 'x-forwarded-for': ip });
      const res = await visitor.form({ phone: `+1555020${1000 + ++phones}`, ...fields });
      assert.equal(res.status, 200, res.text);
      return res.json;
    },
    sent: () => s.db.all("SELECT id FROM wa_messages WHERE purpose = 'customer_update'"),
    tick: () => s.app.jobs.runNow('notify.bundles'),
    /** The next hourly summary; '' when there is none. */
    async summary() {
      const last = s.db.get('SELECT max(id) AS id FROM wa_messages')?.id ?? 0;
      s.clock.advance(HOUR);
      await s.app.jobs.runNow('notify.digest');
      return String(s.db.get('SELECT body FROM wa_messages WHERE id > ?', last)?.body ?? '');
    },
  };
}

test('one address cannot use up the confirmations of everybody', async (t) => {
  const s = await shop(t);
  for (let i = 0; i < 60; i++) {
    await s.form('198.51.100.7');
    s.clock.advance(3 * MINUTE);
  }
  assert.equal(s.sent().length, PER_REQUESTER_PER_DAY, 'three hours of forms');
  const before = s.sent().length;
  for (let i = 1; i <= 8; i++) await s.form(`203.0.113.${i}`, { kind: i % 2 ? 'order' : 'quote' });
  assert.equal(s.sent().length, before + 8, 'honest visitors get theirs at once');
});

test('one address: five in an hour', async (t) => {
  const s = await shop(t);
  for (let i = 0; i < 7; i++) {
    await s.form('198.51.100.7');
    s.clock.advance(3 * MINUTE);
  }
  assert.equal(s.sent().length, PER_REQUESTER_PER_HOUR);
  s.clock.advance(HOUR);
  await s.form('198.51.100.7');
  assert.equal(s.sent().length, PER_REQUESTER_PER_HOUR + 1);
});

test('nobody gets more than three in a day, whoever typed the address and however it is spelled', async (t) => {
  const s = await shop(t);
  for (let i = 1; i <= 6; i++) {
    await s.form(`203.0.113.${i}`, { phone: i % 2 ? '+1 555 010 0200' : '+15550100200', message: `No ${i}` });
  }
  assert.equal(s.sent().length, PER_RECIPIENT_PER_DAY);
  await s.form('203.0.113.50', { kind: 'order', phone: '+15550100200' });
  assert.equal(s.sent().length, PER_RECIPIENT_PER_DAY, 'an order counts as well');
  s.clock.advance(24 * HOUR);
  await s.tick();
  assert.equal(s.sent().length, PER_RECIPIENT_PER_DAY + 1, 'but it is only postponed');
});

test('orders beyond the share of an address wait, the owner reads which, and they are sent later', async (t) => {
  const s = await shop(t);
  const codes = [];
  for (let i = 0; i < 7; i++) {
    codes.push((await s.form('198.51.100.7', { kind: 'order' })).orderCode);
    s.clock.advance(3 * MINUTE);
    await s.tick();
  }
  assert.equal(s.sent().length, PER_REQUESTER_PER_HOUR);
  assert.doesNotMatch(JSON.stringify(s.app.settings.get(CONFIRMATIONS_KEY, null)), /555|Ann/, 'only record numbers');
  await s.app.jobs.runNow('notify.digest');
  const report = s.outbox({ purpose: 'owner_alert' }).map((m) => m.body)
    .find((text) => /Confirmations of these orders wait/.test(text)) ?? await s.summary();
  assert.ok(report.includes(codes[5]) && report.includes(codes[6]) && !report.includes(codes[0]), report);

  s.clock.advance(HOUR);
  await s.tick();
  assert.equal(s.sent().length, 7);
  const last = s.outbox({ purpose: 'customer_update' }).slice(-2).map((m) => m.body);
  assert.ok(last[0].includes(codes[5]) && last[1].includes(codes[6]), 'with code and link');
  await s.tick();
  assert.equal(s.sent().length, 7, 'once');
  assert.doesNotMatch(await s.summary(), /wait until there is room/, 'and nobody is told again');
});

test('a waiting confirmation is not sent any more after an update, a switch-off or three days', async (t) => {
  const s = await shop(t);
  s.app.settings.set(CONFIRMATIONS_KEY, {
    sent: Array.from({ length: ORDERS_PER_DAY }, () => [s.clock.now(), 'order', 9999]),
  });
  const { orderCode } = await s.form('203.0.113.1', { kind: 'order' });
  await s.form('203.0.113.2', { kind: 'order' });
  assert.equal(s.sent().length, 0);
  s.orders.setStatus(s.orders.getOrderByCode(orderCode).id, 'ready');
  assert.equal(s.sent().length, 1, 'updates have no ceiling');
  s.app.settings.set('notifications.customer.orderUpdates', false);
  s.clock.advance(24 * HOUR);
  await s.tick();
  assert.equal(s.sent().length, 1);
  assert.deepEqual(s.app.settings.get(CONFIRMATIONS_KEY, null).queue, []);

  s.app.settings.set('notifications.customer.orderUpdates', true);
  s.app.settings.set(CONFIRMATIONS_KEY, { queue: [[2, s.clock.now() - QUEUE_KEEP_MS]] });
  await s.tick();
  assert.equal(s.sent().length, 1);
  const { code } = s.orders.getOrder(2);
  assert.match(await s.summary(), new RegExp(`never sent[^]*: ${s.orders.formatCode(code)}\n`), 'the owner can do it');
  assert.doesNotMatch(await s.summary(), /never sent/);
});

test('orders have a reserve of their own; both ceilings of the site hold for a crowd of addresses', async (t) => {
  const s = await shop(t);
  /** @param {string} kind @param {number} count @param {number} from */
  const crowd = async (kind, count, from) => {
    for (let i = 0; i < count; i++) await s.form(`203.0.${from + (i >> 8)}.${i & 255}`, { kind });
  };
  await crowd('quote', ENQUIRIES_PER_HOUR + 5, 1);
  assert.equal(s.sent().length, ENQUIRIES_PER_HOUR);
  assert.equal(s.site.logs.filter((entry) => /confirmation to a customer was held back/.test(entry.message)).length, 5);
  s.app.settings.set(CONFIRMATIONS_KEY, {
    sent: Array.from({ length: ENQUIRIES_PER_DAY }, () => [s.clock.now() - 2 * HOUR, 'interest', 9999]), held: 5,
  });
  await crowd('quote', 1, 10);
  assert.equal(s.sent().length, ENQUIRIES_PER_HOUR, 'the ceiling of the day');
  await crowd('order', ORDERS_PER_DAY + 3, 20);
  assert.equal(s.sent().length, ENQUIRIES_PER_HOUR + ORDERS_PER_DAY, 'orders have room all the same');
  assert.equal(s.app.settings.get(CONFIRMATIONS_KEY, null).queue.length, 3);
  const report = await s.summary();
  assert.match(report, /Confirmations to customers held back, because there were too many: 6/);
  assert.match(report, /Confirmations of these orders wait.*: \w{4}-\w{4}, \w{4}-\w{4}, \w{4}-\w{4}\n/);
  assert.doesNotMatch(await s.summary(), /held back|wait until/, 'reported once');
});

test('what the team enters needs no room, and summaries that are off still report what was held back', async (t) => {
  const s = await shop(t);
  s.app.settings.set('notifications.owner.newVisitor', 'off');
  s.app.settings.set(CONFIRMATIONS_KEY, {
    sent: Array.from({ length: ORDERS_PER_DAY }, () => [s.clock.now(), 'order', 9999]), held: 3,
  });
  const { id } = s.customers.upsertByContact({ phone: '+15550209999', waOptIn: true, source: 'admin' });
  s.orders.createOrder({ customerId: id, title: 'Oak table', by: 'admin' });
  assert.equal(s.sent().length, 1);
  assert.match(await s.summary(), /held back, because there were too many: 3/);
});
