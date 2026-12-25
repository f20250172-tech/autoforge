// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sanitizeTemplateParam } from '../src/whatsapp/cloud.js';
import {
  ACCESS_TOKEN, graphError, installFakeServices, notification, PHONE_NUMBER_ID, postNotification, startFakeGraph,
  textMessage,
} from './fake-graph-api.js';
import { startTestApp, waitUntil } from './helpers.js';

const ANN = '4915123456789';
const OWNER = '447911123456';
const DAY = 24 * 60 * 60_000;

/** @param {import('node:test').TestContext} t @param {Record<string, string>} [env] */
async function setup(t, env = {}) {
  const graph = await startFakeGraph();
  t.after(graph.close);
  const site = await startTestApp({
    clock: true, fetch: globalThis.fetch, env: { ...graph.env, OWNER_WHATSAPP: `+${OWNER}`, ...env },
  });
  t.after(site.close);
  const fakes = installFakeServices(site.app);
  const { whatsapp } = site.app.services;
  /** Ann writes, which opens the 24-hour window. @param {object} [extra] */
  const annWrites = (extra) => whatsapp.handleInbound({
    from: ANN, text: 'Hi', providerId: `in-${Math.random()}`, ...extra,
  });
  /** @param {string} text @param {object} [extra] */
  const reply = (text, extra) => whatsapp.enqueue({ to: `+${ANN}`, text, purpose: 'chat_reply', ...extra });
  /** Let the worker finish, moving the clock over the pauses between messages. */
  const settle = async () => {
    for (let i = 0; i < 12; i++) {
      await whatsapp.processOutbox();
      site.clock.advance(1000);
    }
    await whatsapp.processOutbox();
  };
  /** @param {number} id @returns {any} */
  const row = (id) => whatsapp.listMessages({ limit: 100 }).items.find((/** @type {any} */ m) => m.id === id);
  return { graph, site, fakes, whatsapp, annWrites, reply, settle, row };
}

test('cloud: free text inside the window', async (t) => {
  const { graph, annWrites, reply, settle, row, whatsapp } = await setup(t);
  await annWrites();
  assert.equal(whatsapp.isWindowOpen(`+${ANN}`), true);
  const { id } = reply('Hello https://example.com');
  await settle();
  const [request] = graph.requests;
  assert.equal(request.method, 'POST');
  assert.equal(request.path, `/v27.0/${PHONE_NUMBER_ID}/messages`);
  assert.equal(request.headers.authorization, `Bearer ${ACCESS_TOKEN}`);
  assert.equal(request.headers['content-type'], 'application/json');
  assert.deepEqual(request.body, {
    messaging_product: 'whatsapp', recipient_type: 'individual', to: `+${ANN}`, type: 'text',
    text: { preview_url: false, body: 'Hello https://example.com' },
  });
  assert.deepEqual([row(id).status, row(id).provider_id, row(id).kind], ['sent', 'wamid.OUT1', 'text']);
  assert.equal(whatsapp.status().usage.freeForm, 1);
});

test('cloud: long texts are split at paragraphs', async (t) => {
  const { graph, annWrites, reply, settle } = await setup(t);
  await annWrites();
  const paragraphs = [1, 2, 3].map((n) => `${n} ${'word '.repeat(500).trim()}`);
  reply(paragraphs.join('\n\n'));
  await settle();
  assert.deepEqual(graph.messages().map((m) => m.text.body), [paragraphs[0], paragraphs[1], paragraphs[2]]);
});

test('cloud: outside the window the template carries the text', async (t) => {
  const { graph, whatsapp, fakes, settle, row, site, annWrites, reply } = await setup(t, {
    WA_CLOUD_TEMPLATE_OWNER: 'owner_alert', WA_CLOUD_TEMPLATE_UPDATE: 'order_update', WA_CLOUD_TEMPLATE_LANG: 'de',
  });
  fakes.addCustomer({ phone: ANN, optIn: 1 });
  const update = whatsapp.enqueue({
    to: `+${ANN}`, text: 'Your order\n\tABCD-2345      is ready.', purpose: 'customer_update',
  });
  whatsapp.enqueue({ text: 'New order', purpose: 'owner_alert' });
  await settle();
  const template = (/** @type {string} */ name, /** @type {string} */ text) => ({
    name, language: { code: 'de' }, components: [{ type: 'body', parameters: [{ type: 'text', text }] }],
  });
  assert.deepEqual(graph.messages(), [
    {
      messaging_product: 'whatsapp', recipient_type: 'individual', to: `+${ANN}`, type: 'template',
      template: template('order_update', 'Your order ABCD-2345 is ready.'),
    },
    {
      messaging_product: 'whatsapp', recipient_type: 'individual', to: `+${OWNER}`, type: 'template',
      template: template('owner_alert', 'New order'),
    },
  ]);
  assert.equal(row(update.id).kind, 'template');
  assert.deepEqual([whatsapp.status().usage.template, whatsapp.status().usage.freeForm], [2, 0]);

  // The window closes exactly 24 hours after the last message.
  await annWrites();
  site.clock.advance(DAY - 1);
  assert.equal(whatsapp.isWindowOpen(ANN), true);
  site.clock.advance(1);
  assert.equal(whatsapp.isWindowOpen(ANN), false);
  reply('Sorry for the delay');
  await settle();
  assert.equal(graph.messages().at(-1).type, 'template');
});

test('cloud: without a template a message outside the window fails with an explanation', async (t) => {
  const { graph, whatsapp, fakes, settle, row } = await setup(t);
  fakes.addCustomer({ phone: ANN, optIn: 1 });
  const { id } = whatsapp.enqueue({ to: `+${ANN}`, text: 'Ready', purpose: 'customer_update' });
  const alert = whatsapp.enqueue({ text: 'New order', purpose: 'owner_alert' });
  await settle();
  assert.equal(graph.requests.length, 0);
  assert.deepEqual([row(id).status, row(id).attempts], ['failed', 1]);
  assert.match(row(id).error, /24 hours.*WA_CLOUD_TEMPLATE_UPDATE/);
  assert.match(row(alert.id).error, /WA_CLOUD_TEMPLATE_OWNER/);
});

test('cloud: when Meta says the window is closed, the template is used', async (t) => {
  const { graph, annWrites, reply, settle, row } = await setup(t, { WA_CLOUD_TEMPLATE_UPDATE: 'order_update' });
  await annWrites();
  graph.fail(131047, 'More than 24 hours have passed');
  const { id } = reply('Hello');
  await settle();
  assert.deepEqual(graph.messages().map((m) => m.type), ['text', 'template']);
  assert.deepEqual([row(id).status, row(id).kind], ['sent', 'template']);
});

test('cloud: explicit templates', async (t) => {
  const { graph, whatsapp, settle } = await setup(t);
  whatsapp.enqueue({
    to: `+${ANN}`, text: 'hello_world', purpose: 'test', template: { name: 'hello_world', language: 'en_US' },
  });
  await settle();
  assert.deepEqual(graph.messages()[0].template, { name: 'hello_world', language: { code: 'en_US' } });
});

test('cloud: template parameters are cleaned', () => {
  assert.equal(sanitizeTemplateParam('a\r\nb\tc       d'), 'a b c d');
  assert.equal(sanitizeTemplateParam('  \n '), '-');
  assert.equal(sanitizeTemplateParam(null), '-');
  const long = sanitizeTemplateParam('😀'.repeat(900));
  assert.ok(long.length <= 1000 && long.endsWith('…') && long.isWellFormed());
});

test('cloud: permanent errors', async (t) => {
  const { graph, annWrites, reply, settle, row, site } = await setup(t);
  await annWrites();
  const codes = [190, 100, 131009, 131026, 131030, 131047, 131051, 131058, 132000, 132001, 132015, 368, 200, 999999];
  for (const code of codes) {
    graph.fail(code, `Reason ${code}`, code === 190 ? 401 : 400);
    const { id } = reply(`m${code}`);
    await settle();
    const { status, attempts, error } = row(id);
    assert.deepEqual([status, attempts], ['failed', 1], `code ${code}`);
    assert.match(error, new RegExp(`error ${code}\\)?: Reason ${code}`));
    assert.ok(!error.includes(ACCESS_TOKEN));
    site.clock.advance(60_000);
  }
  assert.equal(graph.messages().length, codes.length);
});

test('cloud: temporary errors are retried', async (t) => {
  const { graph, annWrites, reply, settle, row, site } = await setup(t);
  await annWrites();
  /** @type {[any, RegExp][]} */
  const cases = [
    [graphError(130429, 'Throughput'), /Throughput/],
    [graphError(131048), /spam/],
    [graphError(131049), /protect the recipient/],
    [graphError(131000, 'x', 500), /problem on its side/],
    [graphError(2, 'x', 500), /error 2/],
    [graphError(777, 'x', 503), /error 777/],
    [{ status: 502, body: '<html>Bad gateway</html>' }, /HTTP 502/],
    [{ status: 429, body: '' }, /HTTP 429/],
    [{ status: 200, body: '<html>Please log in to the hotel WiFi</html>' }, /HTTP 200/],
    ['drop', /could not be reached/],
  ];
  for (const [answer, expected] of cases) {
    graph.script(answer);
    const { id } = reply('Hello');
    await settle();
    assert.deepEqual([row(id).status, row(id).attempts], ['queued', 1], String(expected));
    assert.match(row(id).error, expected);
    site.clock.advance(30_000);
    await settle();
    assert.deepEqual([row(id).status, row(id).attempts, row(id).error], ['sent', 2, null]);
  }
});

test('cloud: after the pair rate limit the next attempt waits 4^n seconds', async (t) => {
  const { graph, annWrites, reply, row, site, whatsapp } = await setup(t);
  await annWrites();
  graph.fail(131056);
  graph.fail(131056);
  const { id } = reply('Hello');
  await whatsapp.processOutbox();
  await waitUntil(() => row(id).attempts === 1 && row(id).status === 'queued');
  assert.equal(row(id).next_attempt_at - site.clock.now(), 4000);
  site.clock.advance(4000);
  await whatsapp.processOutbox();
  assert.equal(row(id).next_attempt_at - site.clock.now(), 16_000);
  site.clock.advance(16_000);
  await whatsapp.processOutbox();
  assert.equal(row(id).status, 'sent');
});

test('cloud: a rejected token is shown in the status until a message succeeds', async (t) => {
  const { graph, annWrites, reply, settle, whatsapp } = await setup(t);
  await annWrites();
  assert.equal(whatsapp.status().state, 'ready');
  graph.fail(190, 'Session has expired', 401);
  reply('one');
  await settle();
  assert.equal(whatsapp.status().state, 'error');
  assert.match(whatsapp.status().detail, /access token has expired/);
  reply('two');
  await settle();
  assert.equal(whatsapp.status().state, 'ready');
});

test('cloud: read receipt and typing indicator', async (t) => {
  const { graph, whatsapp, fakes, settle } = await setup(t);
  fakes.addCustomer({ phone: ANN });
  let typingWasShown = false;
  fakes.answer = async () => {
    await waitUntil(() => graph.receipts().length === 1);
    typingWasShown = graph.messages().length === 0;
    return 'Hello Ann';
  };
  await whatsapp.handleInbound({ from: ANN, text: 'Hi', providerId: 'wamid.A' });
  await settle();
  assert.equal(typingWasShown, true);
  assert.deepEqual(graph.receipts(), [{
    messaging_product: 'whatsapp', status: 'read', message_id: 'wamid.A', typing_indicator: { type: 'text' },
  }]);
});

test('cloud: a reply by a person marks the message read once', async (t) => {
  const { graph, whatsapp, annWrites, reply, settle } = await setup(t);
  await annWrites({ providerId: 'wamid.B' }); // unknown person: stored, no automatic answer, no typing
  assert.deepEqual(graph.receipts(), []);
  reply('Hello');
  reply('Anything else?');
  await settle();
  await waitUntil(() => graph.receipts().length > 0);
  assert.deepEqual(graph.receipts(), [{ messaging_product: 'whatsapp', status: 'read', message_id: 'wamid.B' }]);
  assert.equal(whatsapp.listMessages({ direction: 'out', status: 'sent' }).total, 2);
});

test('cloud: people without a visible number are answered by user id', async (t) => {
  const { graph, site, fakes, settle, whatsapp } = await setup(t, { WA_AUTOREPLY: 'all' });
  const userId = 'US.13491208655302741918';
  fakes.answer = () => 'Hello!';
  const send = (/** @type {object} */ sender) => postNotification(site, notification({
    messages: [textMessage({ userId, body: 'Hi', at: site.clock.now(), ...sender })],
  }));
  await send({});
  await waitUntil(() => fakes.calls.chat.length === 1);
  await settle();
  const [message] = graph.messages();
  assert.equal(message.recipient, userId);
  assert.equal('to' in message, false);
  assert.equal(whatsapp.isWindowOpen(userId), true);
  assert.equal(fakes.customers()[0].wa_user_id, userId);

  // Once the number has been seen it belongs to the same person.
  await send({ from: ANN });
  await waitUntil(() => fakes.calls.chat.length === 2);
  await send({});
  await waitUntil(() => fakes.calls.chat.length === 3);
  assert.equal(whatsapp.listMessages({ direction: 'in' }).items[0].phone, ANN);
});

test('cloud: ids of another WhatsApp connection are refused', async (t) => {
  const { graph, whatsapp, settle, row, annWrites } = await setup(t);
  await annWrites({ from: undefined, userId: '222333444@lid' });
  const { id } = whatsapp.enqueue({ userId: '222333444@lid', text: 'x', purpose: 'chat_reply' });
  await settle();
  assert.deepEqual([graph.messages().length, row(id).status], [0, 'failed']);
});

test('cloud: status without and with incomplete settings', async (t) => {
  const site = await startTestApp({ clock: true, env: { WHATSAPP_DRIVER: 'cloud', OWNER_WHATSAPP: `+${OWNER}` } });
  t.after(site.close);
  const { whatsapp } = site.app.services;
  const status = whatsapp.status();
  assert.deepEqual([status.driver, status.state, status.canReceive, status.ownerConfigured],
    ['cloud', 'unconfigured', false, true]);
  assert.equal(status.detail,
    'Still missing: Phone number ID (WA_CLOUD_PHONE_NUMBER_ID), Access token (WA_CLOUD_ACCESS_TOKEN).');
  const { id } = whatsapp.enqueue({ text: 'x', purpose: 'owner_alert' });
  await whatsapp.processOutbox();
  assert.equal(whatsapp.listMessages().items[0].status, 'queued', 'waits for the settings');

  // The admin completes the settings: the driver restarts by itself and the message goes out.
  const graph = await startFakeGraph();
  t.after(graph.close);
  site.app.settings.setMany({
    'whatsapp.cloudPhoneNumberId': PHONE_NUMBER_ID, 'whatsapp.cloudAccessToken': ACCESS_TOKEN,
    'whatsapp.cloudApiBase': graph.url, 'whatsapp.templateOwner': 'owner_alert',
  });
  await site.app.bus.idle();
  assert.equal(whatsapp.status().state, 'ready');
  assert.match(whatsapp.status().detail, /Verify token \(WA_CLOUD_VERIFY_TOKEN\).*App secret \(WA_CLOUD_APP_SECRET\) is not set/);
  await waitUntil(() => whatsapp.listMessages().items[0].attempts === 1, { what: `message ${id}` });
  assert.match(whatsapp.listMessages().items[0].error ?? 'pending', /no network|pending/);
});
