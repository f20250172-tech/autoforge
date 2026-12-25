// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { installFakeServices } from './fake-graph-api.js';
import { startTestApp, waitUntil } from './helpers.js';

const ANN = '4915123456789';
const OWNER = '447911123456';

/** @param {import('node:test').TestContext} t @param {Record<string, string>} [env] */
async function setup(t, env = {}) {
  const site = await startTestApp({ clock: true, env: { OWNER_WHATSAPP: `+${OWNER}`, ...env } });
  t.after(site.close);
  const fakes = installFakeServices(site.app);
  const { whatsapp } = site.app.services;
  /** @type {any[]} */
  const events = [];
  site.app.bus.on('wa.inbound', ({ message }) => void events.push(message));
  let count = 0;
  /** @param {string} text @param {object} [extra] */
  const receive = (text, extra) => whatsapp.handleInbound({
    from: ANN, text, name: 'Ann', providerId: `in${++count}`, ...extra,
  });
  /** @returns {any[]} oldest first */
  const outgoing = () => whatsapp.listMessages({ direction: 'out', limit: 100 }).items.reverse();
  return { site, fakes, whatsapp, events, receive, outgoing };
}

test('routing: a known customer reaches the chat engine', async (t) => {
  const { fakes, receive, events, outgoing, whatsapp } = await setup(t);
  fakes.addCustomer({ phone: ANN, name: 'Ann Smith' });
  fakes.answer = () => 'Hello Ann';
  const result = await receive('  What do tables cost? ');
  assert.deepEqual([result.route, result.answered], ['customer', true]);
  const [call] = fakes.calls.chat;
  assert.deepEqual(call, {
    conversationId: result.conversationId, text: 'What do tables cost?', sender: 'customer', clientId: 'in1',
    meta: { via: 'whatsapp', waMessageId: result.message.id },
  });
  assert.equal(events.length, 1);
  assert.deepEqual([events[0].body, events[0].status, events[0].purpose, events[0].conversation_id],
    ['What do tables cost?', 'received', 'inbound', result.conversationId]);
  await whatsapp.processOutbox();
  assert.deepEqual(outgoing().map((m) => [m.body, m.status, m.purpose]), [['Hello Ann', 'simulated', 'chat_reply']]);
  assert.equal(fakes.customers()[0].name, 'Ann Smith', 'the profile name does not replace a known one');
});

test('routing: customers_only stores strangers without answering, also the second time', async (t) => {
  const { fakes, receive, whatsapp } = await setup(t);
  for (const text of ['Dinner tonight?', 'Hello??', 'Where are you']) {
    const result = await receive(text);
    assert.deepEqual([result.route, result.answered], ['customer', false], text);
  }
  assert.deepEqual(fakes.calls.chat, []);
  assert.equal(whatsapp.listMessages({ direction: 'in' }).total, 3);
  assert.deepEqual([fakes.customers().length, fakes.customers()[0].source], [1, 'whatsapp']);
  assert.equal(fakes.conversations().length, 1);
});

test('routing: what makes somebody a customer', async (t) => {
  const { fakes, receive, site } = await setup(t);
  const from = (/** @type {number} */ n) => `49151000000${n}`;
  fakes.addCustomer({ phone: from(10), source: 'whatsapp', optIn: 1 });
  fakes.addCustomer({ phone: from(11), source: 'admin' });
  const buyer = fakes.addCustomer({ phone: from(12), source: 'whatsapp' });
  fakes.addOrder(buyer, 'ABCD2345');
  const lead = fakes.addCustomer({ phone: from(13), source: 'whatsapp' });
  site.app.db.run('INSERT INTO interests (customer_id, kind, source_channel, created_at, updated_at) '
    + "VALUES (?, 'quote', 'admin', 1, 1)", lead);
  for (const n of [10, 11, 12, 13]) assert.equal((await receive('Hi', { from: from(n) })).answered, true, String(n));
  assert.equal((await receive('Hi', { from: from(14) })).answered, false);
});

test('routing: a reference to the site is enough, and the talk goes on afterwards', async (t) => {
  const { fakes, receive, whatsapp } = await setup(t);
  fakes.answer = () => 'Hi there';
  assert.equal((await receive('Hi TEST shop! I have a question.')).answered, true);
  await whatsapp.processOutbox();
  assert.equal((await receive('Do you deliver?')).answered, true, 'we answered this person a moment ago');
});

test('routing: WA_AUTOREPLY all and off', async (t) => {
  const all = await setup(t, { WA_AUTOREPLY: 'all' });
  assert.equal((await all.receive('Hi')).answered, true);
  const off = await setup(t, { WA_AUTOREPLY: 'off' });
  off.fakes.addCustomer({ phone: ANN });
  assert.equal((await off.receive('Hi from Test Shop')).answered, false);
  assert.equal(off.whatsapp.listMessages({ direction: 'in' }).total, 1);
  // Somebody is already talking to this customer: the message must show up in the inbox.
  off.site.app.services.chat.setMode(1, 'human');
  assert.equal((await off.receive('Still there?')).answered, true);
});

test('routing: an order code links the number to the order’s customer and opts in', async (t) => {
  const { fakes, receive } = await setup(t);
  const id = fakes.addCustomer({ email: 'ann@example.com', name: 'Ann' });
  fakes.addOrder(id, 'ABCD2345');
  const result = await receive('Hi! My order is abcd-2345, thanks');
  assert.equal(result.answered, true);
  assert.equal(fakes.customers().length, 1, 'no second customer');
  assert.deepEqual([fakes.customer(id)?.phone, fakes.customer(id)?.wa_opt_in], [ANN, 1]);
});

test('routing: the number moves from an empty WhatsApp contact to the customer of the order', async (t) => {
  const { fakes, receive } = await setup(t);
  await receive('Hello');
  const id = fakes.addCustomer({ email: 'ann@example.com' });
  fakes.addOrder(id, 'ABCD2345');
  await receive('ABCD2345');
  assert.deepEqual([fakes.customer(id)?.phone, fakes.customer(id)?.wa_opt_in], [ANN, 1]);
  assert.equal(fakes.customers()[0].phone, null);
});

test('routing: an order code never takes over somebody else’s contact', async (t) => {
  const { fakes, receive } = await setup(t);
  const other = fakes.addCustomer({ phone: '33612345678' });
  fakes.addOrder(other, 'ABCD2345');
  assert.equal((await receive('ABCD-2345')).answered, true, 'the question is still answered');
  assert.deepEqual([fakes.customer(other)?.phone, fakes.customer(other)?.wa_opt_in], ['33612345678', 0]);

  // The sender is a customer already; the order belongs to a record without a number.
  const known = fakes.addCustomer({ phone: '33698765432' });
  const third = fakes.addCustomer({ email: 'c@example.com' });
  fakes.addOrder(third, 'WXYZ6789');
  await receive('WXYZ-6789', { from: '33698765432' });
  assert.deepEqual([fakes.customer(known)?.phone, fakes.customer(third)?.phone], ['33698765432', null]);

  // Words of eight letters are no codes, and codes inside longer tokens do not count.
  const before = fakes.calls.chat.length;
  await receive('Suddenly xABCD2345x', { from: '33611111111' });
  assert.equal(fakes.calls.chat.length, before);
});

test('routing: the same person under another spelling of the number', async (t) => {
  const { fakes, receive, whatsapp } = await setup(t);
  fakes.addCustomer({ phone: '541123456789', optIn: 1 });
  assert.equal((await receive('Hola', { from: '5491123456789' })).answered, true);
  assert.equal(fakes.customers().length, 1);
  assert.equal(whatsapp.isWindowOpen('+541123456789'), true);
  assert.equal(whatsapp.enqueue({ to: '5491123456789', text: 'x', purpose: 'customer_update' }).status, 'queued');
});

test('routing: the owner’s messages are commands', async (t) => {
  const { fakes, receive, outgoing, events, whatsapp } = await setup(t);
  fakes.command = (text) => `Done: ${text}`;
  const result = await receive('orders', { from: OWNER });
  assert.deepEqual([result.route, result.answered, result.conversationId], ['owner', true, null]);
  assert.deepEqual([fakes.calls.commands, fakes.calls.chat.length], [['orders'], 0]);
  assert.deepEqual([fakes.customers().length, fakes.conversations().length, events.length], [0, 0, 1]);
  await whatsapp.processOutbox();
  assert.deepEqual(outgoing().map((m) => [m.phone, m.body, m.status]), [[OWNER, 'Done: orders', 'simulated']]);

  await receive('', { from: OWNER, kind: 'audio' });
  assert.match(outgoing()[1].body, /only read text/);
  fakes.command = () => {
    throw new Error('broken');
  };
  await receive('leads', { from: OWNER });
  assert.match(outgoing()[2].body, /Something went wrong/);
});

test('routing: the owner is recognised by the user id once the number was seen', async (t) => {
  const { fakes, receive } = await setup(t);
  await receive('help', { from: OWNER, userId: 'GB.42' });
  assert.equal((await receive('orders', { from: undefined, userId: 'GB.42' })).route, 'owner');
  assert.equal((await receive('orders', { from: undefined, userId: 'GB.43' })).route, 'customer');
  assert.deepEqual(fakes.calls.commands, ['help', 'orders']);
});

test('routing: a local owner number gets the default country', async (t) => {
  const { fakes, receive, whatsapp } = await setup(t, { OWNER_WHATSAPP: '07911 123456', WA_DEFAULT_COUNTRY: '44' });
  assert.equal((await receive('help', { from: OWNER })).route, 'owner');
  assert.deepEqual(fakes.calls.commands, ['help']);
  assert.equal(whatsapp.normalizePhone('07911 123456'), OWNER);
  assert.equal(whatsapp.enqueue({ to: '07911 123456', text: 'x', purpose: 'owner_alert' }).phone, OWNER);
});

test('routing: without the notify service commands do not break anything', async (t) => {
  const { site, receive } = await setup(t);
  delete site.app.services.notify;
  const result = await receive('help', { from: OWNER });
  assert.deepEqual([result.route, result.answered], ['owner', false]);
  assert.deepEqual(site.errors(), []);
});

test('routing: other kinds than text are answered once', async (t) => {
  const { fakes, receive, outgoing, site } = await setup(t);
  fakes.addCustomer({ phone: ANN });
  await receive('', { kind: 'image' });
  await receive('see this', { kind: 'image' });
  await receive('', { kind: 'audio' });
  assert.equal(outgoing().length, 1);
  assert.match(outgoing()[0].body, /only read text messages/);
  assert.equal(fakes.calls.chat.length, 0);

  // A person has taken over: they see what arrived, and the robot stays silent.
  site.app.services.chat.setMode(1, 'human');
  await receive('see this', { kind: 'image' });
  assert.equal(fakes.calls.chat[0].text, '[image] see this');
  assert.equal(outgoing().length, 1);

  // Strangers get no answer to pictures either.
  await receive('', { kind: 'image', from: '33612345678' });
  assert.equal(outgoing().length, 1);
});

test('routing: things that are ignored', async (t) => {
  const { receive, whatsapp, events } = await setup(t);
  /** @type {[string, object][]} */
  const cases = [
    ['', {}], ['   ', {}], ['x', { from: undefined }], ['x', { from: 'garbage' }], ['x', { from: '12' }],
    ['👍', { kind: 'reaction' }], ['', { kind: 'system' }],
  ];
  for (const [text, extra] of cases) assert.equal((await receive(text, extra)).route, 'ignored', JSON.stringify(extra));
  assert.equal(whatsapp.listMessages().total, 0);
  assert.equal(events.length, 0);
});

test('routing: duplicates by provider id', async (t) => {
  const { fakes, receive } = await setup(t, { WA_AUTOREPLY: 'all' });
  const results = await Promise.all([receive('Hi', { providerId: 'same' }), receive('Hi', { providerId: 'same' })]);
  assert.deepEqual(results.map((r) => r.route), ['customer', 'duplicate']);
  assert.equal(fakes.calls.chat.length, 1);
  await receive('Hi', { providerId: undefined });
  await receive('Hi', { providerId: undefined });
  assert.equal(fakes.calls.chat.length, 3, 'without an id every message counts');
});

test('routing: late notifications do not open the window again', async (t) => {
  const { receive, whatsapp, site } = await setup(t);
  await receive('old', { timestamp: site.clock.now() - 25 * 60 * 60_000 });
  assert.equal(whatsapp.isWindowOpen(ANN), false);
  await receive('from the future', { timestamp: site.clock.now() + 60_000 });
  assert.equal(whatsapp.isWindowOpen(ANN), true);
  site.clock.advance(24 * 60 * 60_000);
  assert.equal(whatsapp.isWindowOpen(ANN), false);
  assert.equal(whatsapp.isWindowOpen(''), false);
});

test('routing: an answer typed on the phone is stored, not sent again, and stops the robot', async (t) => {
  const { fakes, receive, outgoing, site } = await setup(t);
  fakes.addCustomer({ phone: ANN });
  await receive('Is the table ready?');
  const result = await receive('Yes, come by at 5 ', { fromOwnerDevice: true });
  assert.equal(result.route, 'owner_device');
  assert.deepEqual(outgoing().map((m) => [m.body, m.status, m.phone]), [['Yes, come by at 5', 'sent', ANN]]);
  const [call] = fakes.calls.admin;
  assert.deepEqual(
    [call.text, call.options, call.sent.id], ['Yes, come by at 5', { via: 'owner_device' }, result.message.id],
  );
  assert.equal(fakes.conversation(result.conversationId)?.mode, 'human');
  assert.equal(outgoing()[0].conversation_id, result.conversationId);

  // The same words sent from the inbox later are a real message.
  await site.app.services.chat.sendAdminMessage(result.conversationId, 'Yes, come by at 5', {});
  assert.equal(outgoing().length, 2);
});

test('routing: private chats of the owner’s phone stay private', async (t) => {
  const { fakes, receive, whatsapp } = await setup(t);
  await receive('Dinner tonight?'); // a friend; stored, because anybody may be a future customer
  assert.equal((await receive('Yes!', { fromOwnerDevice: true })).route, 'ignored');
  assert.equal((await receive('Hi mum', { fromOwnerDevice: true, from: '33612345678' })).route, 'ignored');
  assert.equal(whatsapp.listMessages({ direction: 'out' }).total, 0);
  assert.equal(fakes.conversations()[0].mode, 'ai');
});

test('routing: a failing neighbour never loses the message', async (t) => {
  const { site, receive, whatsapp } = await setup(t, { WA_AUTOREPLY: 'all' });
  site.app.services.customers.upsertByContact = () => {
    throw new Error('customers are down');
  };
  assert.equal((await receive('one')).answered, true);
  site.app.services.chat.getOrCreateWhatsappConversation = () => {
    throw new Error('chat is down');
  };
  const result = await receive('two');
  assert.deepEqual([result.route, result.answered, result.message.body], ['customer', false, 'two']);
  assert.equal(whatsapp.listMessages({ direction: 'in' }).total, 2);
  assert.match(site.errors()[0].message, /chat is down/);
});

test('service: simulateInbound follows the real path', async (t) => {
  const { fakes, whatsapp } = await setup(t, { WA_AUTOREPLY: 'all', WA_DEFAULT_COUNTRY: '49' });
  fakes.answer = () => 'Hello';
  const result = await whatsapp.simulateInbound({ from: '0151 23456789', text: 'Hi', name: 'Ann' });
  assert.deepEqual([result.route, result.message.phone], ['customer', ANN]);
  assert.equal(fakes.customers()[0].name, 'Ann');
  await whatsapp.processOutbox();
  assert.equal(whatsapp.listMessages({ status: 'simulated' }).total, 1);
  await assert.rejects(whatsapp.simulateInbound({ from: 'x', text: 'Hi' }), { status: 400 });
  await assert.rejects(whatsapp.simulateInbound({ from: ANN, text: ' ' }), { status: 400 });
});

test('service: status and restart', async (t) => {
  const { site, whatsapp } = await setup(t);
  const { usage, ...status } = whatsapp.status();
  assert.deepEqual({ ...status, detail: '' }, {
    driver: 'mock', state: 'ready', detail: '', canReceive: true, ownerConfigured: true,
  });
  assert.equal(usage.freeServiceMessages, 1000);
  assert.equal((await site.request('GET', '/healthz')).json.whatsapp, 'ready');

  /** @type {string[]} */
  const log = [];
  const { mock } = whatsapp.drivers;
  whatsapp.drivers.mock = () => ({
    ...mock(), start: async () => void log.push('start'), stop: async () => void log.push('stop'),
  });
  await whatsapp.restart();
  await Promise.all([whatsapp.restart(), whatsapp.restart()]);
  assert.deepEqual(log, ['start', 'stop', 'start', 'stop', 'start']);

  site.app.settings.set('whatsapp.templateLang', 'de');
  await site.app.bus.idle();
  assert.equal(log.length, 7, 'connection settings restart the driver');
  site.app.settings.set('whatsapp.autoReply', 'all');
  site.app.settings.set('ai.model', 'x');
  await site.app.bus.idle();
  assert.equal(log.length, 7, 'other settings do not');
  await site.close();
  assert.equal(log.at(-1), 'stop');
});

test('service: messages are found and sent again by the admin', async (t) => {
  const { whatsapp } = await setup(t);
  const refused = whatsapp.enqueue({ to: ANN, text: 'Your order', purpose: 'customer_update' });
  assert.equal(refused.status, 'failed');
  whatsapp.retry(refused.id);
  await waitUntil(() => whatsapp.listMessages({ status: 'failed' }).total === 1, { what: 'the consent check' });
  assert.throws(() => whatsapp.retry(12345), { status: 404 });
});
