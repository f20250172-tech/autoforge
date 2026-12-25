// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readNotification, verifySignature } from '../src/whatsapp/webhook.js';
import {
  APP_SECRET, buttonMessage, change, installFakeServices, mediaMessage, notification, PHONE_NUMBER_ID,
  postNotification, sign, startFakeGraph, statusUpdate, textMessage, VERIFY_TOKEN,
} from './fake-graph-api.js';
import { startTestApp, waitUntil } from './helpers.js';

const ANN = '4915123456789';
const BOB = '447911123456';
const PATH = '/webhooks/whatsapp';

/** @param {import('node:test').TestContext} t @param {Record<string, string>} [env] */
async function setup(t, env = {}) {
  const graph = await startFakeGraph();
  t.after(graph.close);
  const site = await startTestApp({
    clock: true, fetch: globalThis.fetch, env: { ...graph.env, WA_AUTOREPLY: 'all', ...env },
  });
  t.after(site.close);
  const fakes = installFakeServices(site.app);
  const { whatsapp } = site.app.services;
  const inbound = () => whatsapp.listMessages({ direction: 'in', limit: 100 }).items.reverse();
  return { graph, site, fakes, whatsapp, inbound };
}

/** @param {Record<string, string>} query */
const handshake = (query) => `${PATH}?${new URLSearchParams(query)}`;

test('webhook: handshake', async (t) => {
  const { site } = await setup(t);
  const ok = { 'hub.mode': 'subscribe', 'hub.verify_token': VERIFY_TOKEN, 'hub.challenge': '1158201444' };
  const res = await site.request('GET', handshake(ok));
  assert.deepEqual([res.status, res.text], [200, '1158201444']);
  assert.match(String(res.headers['content-type']), /^text\/plain/);
  for (const wrong of [{ 'hub.verify_token': 'x' }, { 'hub.verify_token': '' }, { 'hub.mode': 'unsubscribe' }]) {
    assert.equal((await site.request('GET', handshake({ ...ok, ...wrong }))).status, 403, JSON.stringify(wrong));
  }
  assert.equal((await site.request('GET', PATH)).status, 403);
});

test('webhook: without a configured verify token nothing matches', async (t) => {
  const { site } = await setup(t, { WA_CLOUD_VERIFY_TOKEN: '' });
  const res = await site.request('GET', handshake({ 'hub.mode': 'subscribe', 'hub.verify_token': '' }));
  assert.equal(res.status, 403);
});

test('webhook: exists only with the cloud driver', async (t) => {
  const site = await startTestApp({ env: { WA_CLOUD_VERIFY_TOKEN: VERIFY_TOKEN } });
  t.after(site.close);
  const query = { 'hub.mode': 'subscribe', 'hub.verify_token': VERIFY_TOKEN };
  assert.equal((await site.request('GET', handshake(query))).status, 404);
  assert.equal((await postNotification(site, notification({}))).status, 404);
});

test('webhook: signatures', async (t) => {
  const { site, inbound } = await setup(t);
  const raw = JSON.stringify(notification({ messages: [textMessage({ from: ANN, body: 'Grüße 😀' })] }));
  /** @type {[string, string | undefined][]} */
  const bad = [
    ['missing', undefined], ['empty', ''], ['other secret', sign(raw, 'other')], ['no prefix', sign(raw).slice(7)],
    ['cut off', sign(raw).slice(0, -2)], ['longer', `${sign(raw)}00`], ['not hex', `sha256=${'z'.repeat(64)}`],
    ['sha1', sign(raw).replace('sha256', 'sha1')], ['other body', sign(`${raw} `)],
  ];
  for (const [name, signature] of bad) {
    /** @type {Record<string, string>} */
    const headers = signature === undefined ? {} : { 'x-hub-signature-256': signature };
    assert.equal((await site.request('POST', PATH, { body: raw, headers })).status, 401, name);
  }
  assert.equal(inbound().length, 0);
  const res = await site.request('POST', PATH, { body: raw, headers: { 'x-hub-signature-256': sign(raw) } });
  assert.equal(res.status, 200);
  await waitUntil(() => inbound().length === 1);
  assert.equal(inbound()[0].body, 'Grüße 😀');
  assert.equal(verifySignature(Buffer.from('x'), sign('x', ''), ''), false, 'an empty secret verifies nothing');
});

test('webhook: without an app secret notifications are accepted and the status warns', async (t) => {
  const { site, inbound, whatsapp } = await setup(t, { WA_CLOUD_APP_SECRET: '' });
  const body = JSON.stringify(notification({ messages: [textMessage({ from: ANN, body: 'Hi' })] }));
  assert.equal((await site.request('POST', PATH, { body })).status, 200);
  await waitUntil(() => inbound().length === 1);
  assert.match(whatsapp.status().detail, /App secret \(WA_CLOUD_APP_SECRET\) is not set/);
});

test('webhook: size and format limits', async (t) => {
  const { site, inbound } = await setup(t);
  const post = (/** @type {string} */ raw) => site.request('POST', PATH, {
    body: raw, headers: { 'x-hub-signature-256': sign(raw) },
  });
  assert.equal((await post('{"object":')).status, 400);
  const odds = [null, [], 'x', {}, { entry: 7 }, { entry: [null, { changes: [null, { field: 'messages' }] }] }];
  for (const odd of odds.map((value) => JSON.stringify(value))) {
    assert.equal((await post(odd)).status, 200, odd);
  }
  const big = notification({ messages: [textMessage({ from: ANN, body: 'big' })] });
  const padded = JSON.stringify({ ...big, padding: 'x'.repeat(2.5 * 1024 * 1024) });
  assert.equal((await post(padded)).status, 200, 'above the usual 64 KB');
  await waitUntil(() => inbound().length === 1);
  assert.equal((await post(JSON.stringify({ padding: 'x'.repeat(3 * 1024 * 1024) }))).status, 413);
  assert.deepEqual(site.errors(), []);
});

test('webhook: a message delivered twice is handled once', async (t) => {
  const { site, fakes, inbound, graph } = await setup(t);
  fakes.answer = () => 'Hello!';
  const payload = notification({ messages: [textMessage({ from: ANN, body: 'Hi', at: site.clock.now() })] });
  const answers = await Promise.all([1, 2, 3].map(() => postNotification(site, payload)));
  assert.deepEqual(answers.map((a) => a.status), [200, 200, 200]);
  await waitUntil(() => graph.messages().length === 1);
  await postNotification(site, payload);
  await site.close(); // waits for everything that is still being handled
  assert.equal(fakes.calls.chat.length, 1);
  assert.equal(graph.messages().length, 1);
  assert.equal(fakes.calls.chat[0].text, 'Hi');
  assert.equal(fakes.calls.chat[0].clientId, payload.entry[0].changes[0].value.messages?.[0].id);
  assert.throws(inbound, /closed/);
});

test('webhook: answers before the message is handled', async (t) => {
  const { site, fakes } = await setup(t);
  /** @type {() => void} */
  let finish = () => {};
  fakes.answer = () => new Promise((resolve) => {
    finish = () => resolve(null);
  });
  const payload = notification({ messages: [textMessage({ from: ANN, body: 'Hi' })] });
  assert.equal((await postNotification(site, payload)).status, 200);
  await waitUntil(() => fakes.calls.chat.length === 1);
  finish();
});

test('webhook: batches keep the order per person', async (t) => {
  const { site, fakes, inbound } = await setup(t);
  /** @type {string[]} */
  const order = [];
  fakes.answer = async ({ text }) => {
    // The first message takes longest; without a queue the second one would overtake it.
    await new Promise((resolve) => setTimeout(resolve, text === 'a1' ? 40 : 1));
    order.push(text);
    return null;
  };
  await postNotification(site, notification(
    { messages: [textMessage({ from: ANN, body: 'a1' }), textMessage({ from: BOB, body: 'b1', name: 'Bob' })] },
    { field: 'account_update' },
    { messages: [textMessage({ from: ANN, body: 'a2' })] },
  ));
  await waitUntil(() => order.length === 3);
  assert.deepEqual(order.filter((text) => text.startsWith('a')), ['a1', 'a2']);
  assert.equal(order[0], 'b1', 'other people do not wait');
  assert.equal(inbound().length, 3);
  assert.equal(fakes.customers().find((c) => c.phone === BOB)?.name, 'Bob');
});

test('webhook: one broken message does not stop the others', async (t) => {
  const { site, fakes } = await setup(t);
  fakes.answer = ({ text }) => {
    if (text === 'boom') throw new Error('engine failure');
    return null;
  };
  await postNotification(site, notification({
    messages: [textMessage({ from: ANN, body: 'boom' }), textMessage({ from: BOB, body: 'fine' })],
  }));
  await waitUntil(() => fakes.calls.chat.length === 2);
  await waitUntil(() => site.errors().length === 1);
  assert.match(site.errors()[0].message, /could not be handled: engine failure/);
  assert.ok(!site.errors()[0].message.includes(ANN), 'numbers are masked in the log');
});

test('webhook: delivery reports move a message forward only', async (t) => {
  const { site, whatsapp, graph } = await setup(t);
  await postNotification(site, notification({
    messages: [textMessage({ from: ANN, body: 'Hi', at: site.clock.now() })],
  }));
  await waitUntil(() => whatsapp.isWindowOpen(ANN));
  const { id } = whatsapp.enqueue({ to: ANN, text: 'Hello', purpose: 'chat_reply' });
  await waitUntil(() => graph.messages().length === 1);
  const row = () => whatsapp.listMessages({ direction: 'out' }).items.find((/** @type {any} */ m) => m.id === id);
  await waitUntil(() => row().status === 'sent');
  /** @param {...any} statuses */
  const report = (...statuses) => postNotification(site, notification({ statuses }));
  const wamid = row().provider_id;
  await report(statusUpdate(wamid, 'delivered'));
  await waitUntil(() => row().status === 'delivered');
  await report(statusUpdate(wamid, 'read'), statusUpdate(wamid, 'delivered'), statusUpdate(wamid, 'sent'));
  await waitUntil(() => row().status === 'read');
  await report(statusUpdate('wamid.UNKNOWN', 'read'), statusUpdate(wamid, 'failed', { code: 131026, details: 'x' }));
  await report(statusUpdate(wamid, 'sent'));
  assert.equal(row().status, 'read');

  whatsapp.enqueue({ to: ANN, text: 'Again', purpose: 'chat_reply' });
  site.clock.advance(1000);
  await whatsapp.processOutbox();
  const second = await waitUntil(() => whatsapp.listMessages({ direction: 'out', status: 'sent' }).items[0]);
  await report(statusUpdate(second.provider_id, 'failed', { code: 131026, details: 'Message undeliverable.' }));
  const failed = await waitUntil(() => whatsapp.listMessages({ status: 'failed' }).items[0]);
  assert.match(failed.error, /probably not on WhatsApp.*131026: Message undeliverable/);
});

test('webhook: reading notifications', () => {
  const read = (/** @type {any[]} */ ...changes) => readNotification(notification(...changes), PHONE_NUMBER_ID);
  const button = read({ messages: [buttonMessage({ from: ANN, title: 'Track my order' })] }).messages[0];
  assert.deepEqual([button.kind, button.text, button.from, button.name], ['text', 'Track my order', ANN, 'Ann']);
  const image = read({
    messages: [mediaMessage({ from: ANN, type: 'image', content: { id: '1', caption: 'Like this' } })],
  }).messages[0];
  assert.deepEqual([image.kind, image.text], ['image', 'Like this']);
  assert.equal(read({ messages: [mediaMessage({ from: ANN, type: 'weird type!' })] }).messages[0].kind, 'unsupported');

  const list = change({ messages: [textMessage({ from: ANN, body: 'x', id: 'w1', at: 5000 })] });
  Object.assign(/** @type {any} */ (list.value.messages)[0], {
    type: 'interactive', interactive: { type: 'list_reply', list_reply: { id: '1', title: 'Tables' } }, future: [1],
  });
  assert.deepEqual(readNotification({ entry: [{ changes: [list] }] }).messages, [{
    kind: 'text', text: 'Tables', from: ANN, userId: null, name: 'Ann', providerId: 'w1', timestamp: 5000,
  }]);

  const nameless = read({
    messages: [textMessage({ userId: 'US.1', body: 'x' }), textMessage({ userId: 'US.2', body: 'y' })],
  });
  assert.deepEqual(nameless.messages.map((m) => [m.from, m.userId]), [[null, 'US.1'], [null, 'US.2']]);
  const elsewhere = readNotification(notification({ messages: [textMessage({ from: ANN, body: 'x' })] }), '999');
  assert.equal(elsewhere.messages.length, 0, 'another number of the same account');

  const hostile = change({ messages: [textMessage({ from: ANN, body: 'x' })] });
  const value = /** @type {any} */ (hostile.value);
  value.contacts = 'none';
  value.messages.push(null, 7, { type: 'text' }, { type: 'text', text: 'flat', from: 5, id: {}, timestamp: 'soon' });
  value.statuses = [null, {}, { id: 1, status: 'read' }];
  value.errors = [{ code: 130429, title: 'Rate limit hit' }];
  const result = readNotification({ entry: [{ changes: [hostile] }] });
  assert.deepEqual(result.messages.map((m) => [m.text, m.from]), [['x', ANN], ['', null], ['', null]]);
  assert.deepEqual([result.statuses.length, result.errors.length], [0, 1]);
});

test('webhook: the secret of the settings page is used as well', async (t) => {
  const { site, inbound } = await setup(t, { WA_CLOUD_APP_SECRET: '' });
  site.app.settings.set('whatsapp.cloudAppSecret', APP_SECRET);
  const body = JSON.stringify(notification({ messages: [textMessage({ from: ANN, body: 'Hi' })] }));
  assert.equal((await site.request('POST', PATH, { body })).status, 401);
  const signed = await site.request('POST', PATH, { body, headers: { 'x-hub-signature-256': sign(body) } });
  assert.equal(signed.status, 200);
  await waitUntil(() => inbound().length === 1);
});
