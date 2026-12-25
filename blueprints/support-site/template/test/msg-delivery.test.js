// @ts-check
/** What becomes of a message after it was queued: order, honest words about failures, replies by command. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  notification, OWNER, postNotification, startFakeGraph, startShop, statusUpdate, textMessage,
} from './fake-graph-api.js';
import { waitUntil } from './helpers.js';

const ANN = '15550100200';
const SEC = 1000;
const MINUTE = 60 * SEC;
const DAY = 24 * 60 * MINUTE;

/** The shop on a fake Graph API. @param {import('node:test').TestContext} t @param {Record<string, string>} [env] */
async function cloud(t, env = {}) {
  const graph = await startFakeGraph();
  t.after(graph.close);
  const s = await startShop(t, { fetch: globalThis.fetch, env: { ...graph.env, ...env } });
  let n = 0;
  return {
    ...s,
    graph,
    /** Texts that were sent, also those refused. @returns {string[]} */
    texts: () => graph.messages().map((/** @type {any} */ m) => m.text?.body ?? m.template?.name),
    /** @param {string} from @param {string} body */
    async receive(from, body) {
      const id = `wamid.in${++n}`;
      await postNotification(s.site, notification({ messages: [textMessage({ from, id, at: s.clock.now(), body })] }));
      await waitUntil(() => s.db.get("SELECT 1 AS ok FROM wa_messages WHERE provider_id = ?", id));
      await s.app.bus.idle();
    },
    alertTexts: () => s.outbox({ purpose: 'owner_alert' }).map((m) => m.body),
  };
}

test('a newer message of the same chat waits behind one that is tried again; other people do not', async (t) => {
  const s = await cloud(t);
  await s.visitor().form();
  await s.receive(ANN, 'Do you deliver?');
  await waitUntil(() => s.outbox({ purpose: 'chat_reply' }).length === 1);
  await s.drain();
  s.clock.advance(MINUTE);
  const before = s.texts().length;
  s.graph.fail(131000, 'temporary', 500);
  const send = (/** @type {string} */ text, to = `+${ANN}`) => s.whatsapp.enqueue({
    to, text, purpose: 'chat_reply', conversationId: 1,
  });
  send(`ONE ${'a '.repeat(2000)}\n\nTWO ${'b '.repeat(300)}`);
  await s.whatsapp.processOutbox();
  send('THREE');
  s.customers.upsertByContact({ phone: '+15550100300', waOptIn: true, source: 'admin' });
  await s.receive('15550100300', 'stop');
  for (let i = 0; i < 25; i++) {
    s.clock.advance(2 * SEC);
    await s.whatsapp.processOutbox();
  }
  const starts = s.texts().slice(before).map((text) => text.slice(0, 5).trim());
  assert.deepEqual(starts.filter((text) => text !== 'Done:'), ['ONE a', 'ONE a', 'TWO b', 'THREE']);
  assert.ok(starts.indexOf('Done:') < starts.lastIndexOf('ONE a'), 'somebody else is not held up');
});

test('the customer never reads an older state of the order after a newer one', async (t) => {
  const s = await cloud(t);
  const { orderCode } = (await s.visitor().form({ kind: 'order' })).json;
  await s.receive(ANN, 'Do you deliver?');
  await waitUntil(() => s.outbox({ purpose: 'chat_reply' }).length === 1);
  await s.drain();
  s.clock.advance(MINUTE);
  const before = s.texts().length;
  const { id } = s.orders.getOrderByCode(orderCode);
  s.graph.fail(131000, 'temporary', 500);
  s.orders.setStatus(id, 'confirmed');
  await s.whatsapp.processOutbox();
  s.clock.advance(5 * SEC);
  s.orders.setStatus(id, 'delivered');
  for (let i = 0; i < 20; i++) {
    await s.whatsapp.processOutbox();
    s.clock.advance(5 * SEC);
  }
  const seen = s.texts().slice(before);
  assert.equal(seen.length, 2);
  assert.match(seen[0], /is confirmed/);
  assert.match(seen[1], /was delivered/);
  const dropped = s.outbox({ purpose: 'customer_update' }).find((m) => /is confirmed/.test(m.body));
  assert.deepEqual([dropped.status, dropped.error],
    ['failed', 'Not sent: a newer update about the same order took its place.']);
});

test('the confirmation of an order is not dropped for its first update', async (t) => {
  const s = await startShop(t);
  s.whatsapp.drivers.mock = () => ({ ...s.whatsapp.drivers.cloud(), name: 'mock', canSend: () => false });
  await s.whatsapp.restart();
  const { orderCode } = (await s.visitor().form({ kind: 'order' })).json;
  const { id } = s.orders.getOrderByCode(orderCode);
  for (const status of ['confirmed', 'ready']) s.orders.setStatus(id, status);
  assert.deepEqual(s.outbox({ purpose: 'customer_update' }).map((m) => m.status), ['queued', 'failed', 'queued']);
});

test('e-mails keep their order as well, and only the newest state of an order is sent', async (t) => {
  const s = await startShop(t);
  /** @type {string[]} */
  const mails = [];
  let broken = true;
  s.app.services.email = {
    enabled: () => true,
    async send(/** @type {any} */ { to, subject }) {
      if (broken) throw new Error('451 try later');
      mails.push(`${to}: ${subject}`);
    },
  };
  const { orderCode } = (await s.visitor().form({ kind: 'order', phone: '', email: 'ann@x.example' })).json;
  await s.app.jobs.runNow('notify.emails');
  broken = false;
  const { id } = s.orders.getOrderByCode(orderCode);
  s.orders.setStatus(id, 'confirmed');
  s.orders.setStatus(id, 'delivered');
  await s.app.jobs.runNow('notify.emails');
  assert.deepEqual(mails, [], 'the first one is still waiting');
  s.clock.advance(MINUTE);
  await s.app.jobs.runNow('notify.emails');
  assert.deepEqual(mails.map((line) => line.replace(orderCode, 'X')), [
    'ann@x.example: Your order X: Order received – Oak & Co', 'ann@x.example: Your order X: Delivered – Oak & Co',
  ]);
});

test('a failure that WhatsApp reports later promises no other attempt', async (t) => {
  const s = await cloud(t);
  await s.visitor().form();
  await s.receive(ANN, 'Do you deliver?');
  await waitUntil(() => s.outbox({ purpose: 'chat_reply' }).length === 1);
  await s.drain();
  const reply = () => s.outbox({ purpose: 'chat_reply' })[0];
  const failed = statusUpdate(reply().provider_id, 'failed', { code: 131049, details: 'healthy ecosystem' });
  await postNotification(s.site, notification({ statuses: [failed] }));
  await waitUntil(() => reply().status === 'failed');
  assert.doesNotMatch(reply().error, /tried again/);
  assert.match(reply().error, /healthy ecosystem\)\. It was not delivered\. Send it again from the WhatsApp page\.$/);

  // The same problem in the answer to a request is really tried again, and says so.
  s.clock.advance(MINUTE);
  s.graph.fail(131049, 'healthy ecosystem', 400);
  const { id } = s.whatsapp.enqueue({ to: `+${ANN}`, text: 'Hello', purpose: 'chat_reply' });
  await s.whatsapp.processOutbox();
  const row = () => s.outbox().find((m) => m.id === id);
  assert.equal(row().status, 'queued');
  assert.match(row().error, /It will be tried again\.$/);
  s.clock.advance(MINUTE);
  await s.whatsapp.processOutbox();
  assert.equal(row().status, 'sent');
});

test('an alert that WhatsApp refuses for a while does not hold back the alert about an order', async (t) => {
  const s = await cloud(t, { WA_CLOUD_TEMPLATE_OWNER: 'own' });
  s.graph.fail(131049, 'held back', 400);
  await s.visitor().say('hello');
  await s.whatsapp.processOutbox();
  await s.visitor().say('talk to a person');
  await s.visitor().form({ kind: 'order' });
  for (let i = 0; i < 12; i++) {
    s.clock.advance(2 * SEC); // less than the pause before the second attempt
    await s.whatsapp.processOutbox();
  }
  const states = s.outbox({ purpose: 'owner_alert' }).map((m) => [m.body.split(' ').slice(0, 2).join(' '), m.status]);
  assert.deepEqual(states, [
    ['New chat', 'queued'], ['New chat', 'sent'], ['Someone wants', 'sent'], ['New order', 'sent'],
  ]);
});

test('without a connection nothing is given up, and everything arrives when it is back', async (t) => {
  let online = false;
  const s = await startShop(t, {
    env: { WHATSAPP_DRIVER: 'cloud', WA_CLOUD_PHONE_NUMBER_ID: '1', WA_CLOUD_ACCESS_TOKEN: 'x',
      WA_CLOUD_TEMPLATE_OWNER: 'own' },
    fetch: /** @type {any} */ (async () => {
      if (!online) throw new TypeError('fetch failed', { cause: Object.assign(new Error('x'), { code: 'ENOTFOUND' }) });
      return new Response(JSON.stringify({ messages: [{ id: `m${Math.random()}` }] }));
    }),
  });
  for (let i = 0; i < 4; i++) await s.visitor().say('talk to a person');
  for (let i = 0; i < 6 * 60; i++) {
    await s.whatsapp.processOutbox();
    s.clock.advance(MINUTE);
  }
  const states = () => [...new Set(s.outbox({ purpose: 'owner_alert' }).map((m) => m.status))];
  assert.deepEqual(states(), ['queued'], 'six hours later');
  online = true;
  await s.drain();
  assert.deepEqual(states(), ['sent']);

  online = false;
  await s.visitor().say('talk to a person');
  for (let i = 0; i < 25 * 60; i++) {
    await s.whatsapp.processOutbox();
    s.clock.advance(MINUTE);
  }
  const last = s.outbox({ purpose: 'owner_alert' }).at(-1);
  assert.equal(last.status, 'failed');
  assert.match(last.error, /24 hours/);
});

test('a text that is too long for the template goes out in several messages instead of losing its end', async (t) => {
  const s = await cloud(t, { WA_CLOUD_TEMPLATE_UPDATE: 'upd' });
  await s.visitor().form();
  await s.receive(ANN, 'Do you deliver?');
  await s.drain();
  s.clock.advance(DAY + MINUTE);
  const before = s.graph.messages().length;
  await s.chat.sendAdminMessage(1, `${'Our answer is long. '.repeat(120)}THE END`);
  await s.drain();
  const parts = s.graph.messages().slice(before).map((m) => m.template.components[0].parameters[0].text);
  assert.equal(parts.length, 3);
  assert.ok(parts.every((text) => text.length <= 1000 && !text.endsWith('…')));
  assert.match(parts[2], /THE END$/);
});

test('the parts of a reply that is split just before sending stay in front of a later reply', async (t) => {
  const s = await cloud(t, { WA_CLOUD_TEMPLATE_UPDATE: 'upd' });
  await s.visitor().form();
  await s.receive(ANN, 'Hi');
  await s.drain();
  // The 24-hour window closes between the first attempt and the second one, so less fits into a message.
  s.clock.advance(DAY - 30 * SEC);
  const before = s.graph.messages().length;
  s.graph.fail(131000, 'temporary', 500);
  await s.chat.sendAdminMessage(1, `ONE ${'a '.repeat(480)}\n\nTWO ${'b '.repeat(480)}\n\nTHREE end`);
  await s.whatsapp.processOutbox();
  s.clock.advance(5 * SEC);
  await s.chat.sendAdminMessage(1, 'SECOND reply');
  s.clock.advance(2 * MINUTE);
  await s.drain();
  const first = s.graph.messages().slice(before)
    .map((m) => String(m.text?.body ?? m.template.components[0].parameters[0].text).split(' ')[0]);
  assert.deepEqual(first, ['ONE', 'ONE', 'TWO', 'SECOND']);
});

test('consent given with an order is enough for its updates, whoever holds the number, until "stop"', async (t) => {
  const s = await startShop(t);
  const { orderCode } = (await s.visitor().form({ kind: 'order' })).json;
  const { id } = s.orders.getOrderByCode(orderCode);
  s.db.run('UPDATE customers SET wa_opt_in = 0, wa_opt_in_at = NULL');
  s.orders.setStatus(id, 'ready');
  const last = () => s.outbox({ purpose: 'customer_update' }).at(-1);
  assert.deepEqual([last().status, /is ready/.test(last().body)], ['queued', true]);
  await s.write(ANN, 'stop');
  await s.drain();
  const refused = s.whatsapp.enqueue({
    to: `+${ANN}`, text: 'x', purpose: 'customer_update', related: { type: 'order', id },
  });
  assert.equal(refused.status, 'failed');
  assert.match(refused.error, /has not agreed/);
  assert.equal(s.whatsapp.enqueue({ to: '+15550109999', text: 'x', purpose: 'customer_update',
    related: { type: 'order', id } }).status, 'failed', 'only the number of the order');
});

/* --------------------------------------------------------------------------- notes of the owner */

test('a note that was not delivered yet goes along with the next update of the order', async (t) => {
  const s = await cloud(t, { WA_CLOUD_TEMPLATE_UPDATE: 'upd' });
  const { orderCode } = (await s.visitor().form({ kind: 'order' })).json;
  await s.drain();
  s.clock.advance(MINUTE);
  const { id } = s.orders.getOrderByCode(orderCode);
  s.graph.fail(131000, 'temporary', 500);
  s.orders.setStatus(id, 'shipped', { note: 'Parcel number JD014600003 with DHL' });
  await s.whatsapp.processOutbox();
  s.orders.setStatus(id, 'shipped', { note: 'Somebody must be at home to sign' });
  s.orders.setStatus(id, 'delivered');
  const updates = s.outbox({ purpose: 'customer_update' });
  assert.deepEqual(updates.map((m) => m.status), ['sent', 'failed', 'failed', 'queued']);
  assert.match(updates[3].body,
    /was delivered[^]*\nParcel number JD014600003 with DHL\nSomebody must be at home to sign\n/);
  await s.drain();
  s.orders.setStatus(id, 'ready');
  assert.doesNotMatch(s.outbox({ purpose: 'customer_update' }).at(-1).body, /JD014600003/, 'only once');
});

test('two notes too long for one message are both sent, in their order', async (t) => {
  const s = await cloud(t, { WA_CLOUD_TEMPLATE_UPDATE: 'upd' });
  const { orderCode } = (await s.visitor().form({ kind: 'order' })).json;
  await s.drain();
  const { id } = s.orders.getOrderByCode(orderCode);
  s.orders.setStatus(id, 'shipped', { note: `A ${'first '.repeat(90)}` });
  s.orders.setStatus(id, 'delivered', { note: `B ${'second '.repeat(80)}` });
  const updates = s.outbox({ purpose: 'customer_update' }).slice(1);
  assert.deepEqual(updates.map((m) => m.status), ['queued', 'queued']);
  assert.match(updates[0].body, /\nA first/);
  assert.match(updates[1].body, /\nB second/);
});

test('the same for e-mails; a note marked as private is never carried along', async (t) => {
  const s = await startShop(t);
  /** @type {string[]} */
  const mails = [];
  let broken = false;
  s.app.services.email = {
    enabled: () => true,
    async send(/** @type {any} */ { text }) {
      if (broken) throw new Error('451 try later');
      mails.push(text);
    },
  };
  const { orderCode } = (await s.visitor().form({ kind: 'order', phone: '', email: 'ann@x.example' })).json;
  await s.app.jobs.runNow('notify.emails');
  const { id } = s.orders.getOrderByCode(orderCode);
  broken = true;
  s.orders.setStatus(id, 'shipped', { note: 'Parcel number JD014600003' });
  await s.app.jobs.runNow('notify.emails');
  s.orders.setStatus(id, 'shipped', { note: 'Shelf 7', isPublic: false });
  s.orders.setStatus(id, 'delivered', { note: 'With your neighbour' });
  broken = false;
  s.clock.advance(10 * MINUTE);
  await s.app.jobs.runNow('notify.emails');
  assert.equal(mails.length, 2);
  assert.match(mails[1], /was delivered[^]*Parcel number JD014600003\nWith your neighbour/);
  assert.doesNotMatch(mails.join(), /Shelf 7/);
});

/* ------------------------------------------------------------------------------ reply by command */

test('reply: outside the 24-hour window without a template the owner is told, and nothing changes', async (t) => {
  const s = await cloud(t);
  await s.visitor().form();
  await s.receive(ANN, 'Do you deliver?');
  await waitUntil(() => s.outbox({ purpose: 'chat_reply' }).length === 1);
  await s.drain();
  s.clock.advance(DAY + MINUTE);
  await s.receive(OWNER, 'reply 1 Your table is ready');
  await waitUntil(() => s.alertTexts().some((text) => text.startsWith('Your reply')));
  assert.match(s.alertTexts().at(-1) ?? '',
    /^Your reply was NOT sent to chat 1\. .*last 24 hours.*WA_CLOUD_TEMPLATE_UPDATE\.$/);
  assert.equal(s.chat.getConversation(1).mode, 'ai', 'the assistant goes on');
  assert.equal(s.outbox({ purpose: 'chat_reply' }).length, 1);
});

test('reply: the approved template is mentioned when it is used', async (t) => {
  const s = await cloud(t, { WA_CLOUD_TEMPLATE_UPDATE: 'upd' });
  await s.visitor().form();
  await s.receive(ANN, 'Do you deliver?');
  s.clock.advance(DAY + MINUTE);
  await s.receive(OWNER, 'reply 1 Your table is ready');
  await waitUntil(() => s.alertTexts().some((text) => text.startsWith('Your reply')));
  assert.match(s.alertTexts().at(-1) ?? '',
    /^Your reply was added to chat 1 and is on its way by WhatsApp\. .*approved template/);
});

test('reply: a failure after the confirmation is reported once', async (t) => {
  const s = await cloud(t);
  await s.visitor().form();
  await s.receive(ANN, 'Do you deliver?');
  await waitUntil(() => s.outbox({ purpose: 'chat_reply' }).length === 1);
  await s.drain();
  await s.receive(OWNER, 'reply 1 Your table is ready');
  await waitUntil(() => s.alertTexts().some((text) => /is on its way by WhatsApp/.test(text)));
  await s.drain();
  const row = s.outbox({ purpose: 'chat_reply' }).at(-1);
  const failed = statusUpdate(row.provider_id, 'failed', { code: 131026, details: 'Undeliverable' });
  await postNotification(s.site, notification({ statuses: [failed] }));
  await waitUntil(() => s.alertTexts().some((text) => /was not delivered/.test(text)));
  const reports = s.alertTexts().filter((text) => text.startsWith('Your reply in chat 1 was not delivered. '));
  assert.equal(reports.length, 1);
  assert.match(reports[0], /inbox\/1$/);
});

test('reply: a failure of the assistant’s own answer is no message to the owner', async (t) => {
  const s = await cloud(t);
  await s.visitor().form();
  await s.receive(ANN, 'Do you deliver?');
  await waitUntil(() => s.outbox({ purpose: 'chat_reply' }).length === 1);
  await s.drain();
  const [row] = s.outbox({ purpose: 'chat_reply' });
  const failed = statusUpdate(row.provider_id, 'failed', { code: 131026, details: 'x' });
  await postNotification(s.site, notification({ statuses: [failed] }));
  await waitUntil(() => s.outbox({ purpose: 'chat_reply' })[0].status === 'failed');
  assert.ok(!s.alertTexts().some((text) => /was not delivered/.test(text)));
});

test('an owner number without country code is reported instead of being used as a foreign number', async (t) => {
  const s = await startShop(t, { env: { OWNER_WHATSAPP: '6045550100' } });
  assert.equal(s.whatsapp.status().ownerConfigured, false);
  assert.ok(s.site.logs.some(({ level, message }) => (
    level === 'warn' && /OWNER_WHATSAPP\) needs its country code/.test(message))));
  await s.visitor().say('talk to a person');
  assert.equal(s.outbox({ purpose: 'owner_alert' }).length, 0);

  const complete = await startShop(t, { env: { OWNER_WHATSAPP: '6045550100', WA_DEFAULT_COUNTRY: '1' } });
  await complete.visitor().say('talk to a person');
  assert.equal(complete.outbox({ purpose: 'owner_alert' })[0].phone, '16045550100');
});
