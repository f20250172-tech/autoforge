// @ts-check
/** The whole site on Meta's Cloud API, against a local stand-in for the Graph API (SPEC §8). */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  graphError, mediaMessage, notification, OWNER, PHONE_NUMBER_ID, postNotification, startFakeGraph, startShop,
  statusUpdate, textMessage,
} from './fake-graph-api.js';
import { waitUntil } from './helpers.js';

const ANN = '15550100200';
const DAY = 24 * 60 * 60_000;

/** @param {import('node:test').TestContext} t @param {Record<string, string>} [env] */
async function startCloudShop(t, env = {}) {
  const graph = await startFakeGraph();
  t.after(graph.close);
  const s = await startShop(t, { fetch: globalThis.fetch, env: { ...graph.env, ...env } });
  let count = 0;
  return {
    ...s,
    graph,
    /** Deliver messages through the signed webhook and wait until they are handled.
     * @param {...ReturnType<typeof textMessage>} messages */
    async receive(...messages) {
      const seen = s.eventsOf('wa.inbound').length;
      const res = await postNotification(s.site, notification({ messages }));
      assert.equal(res.status, 200);
      await waitUntil(() => s.eventsOf('wa.inbound').length >= seen + messages.length, { what: 'the messages' });
      await waitUntil(() => !messages.some(({ message }) => message.type === 'text'
        && s.db.get('SELECT 1 AS open FROM wa_messages w WHERE w.provider_id = ? AND w.phone <> ? AND NOT EXISTS '
          + '(SELECT 1 FROM messages m WHERE m.client_id = w.provider_id)', message.id, OWNER)), { what: 'the chat' });
      await s.drain();
    },
    /** @param {string} body @param {string} [from] */
    text: (body, from = ANN) => textMessage({ from, body, id: `wamid.${++count}`, at: s.clock.now() }),
    /** Texts sent to one number. @param {string} to */
    sentTo: (to) => graph.messages().filter((m) => m.to === `+${to}`).map((m) => m.text?.body ?? m.template),
  };
}

test('webhook → engine → Graph API, with delivery reports on the way back', async (t) => {
  const s = await startCloudShop(t);
  await s.visitor().form({ kind: 'quote' });
  await s.receive(s.text('Do you deliver?'));
  const request = s.graph.requests.find((r) => r.body.text?.body === 'Yes, within 50 miles.');
  assert.equal(request?.path, `/v27.0/${PHONE_NUMBER_ID}/messages`);
  assert.deepEqual(request?.body, {
    messaging_product: 'whatsapp', recipient_type: 'individual', to: `+${ANN}`, type: 'text',
    text: { preview_url: false, body: 'Yes, within 50 miles.' },
  });
  assert.ok(s.graph.receipts().some((r) => r.message_id === 'wamid.1'), 'read receipt and typing indicator');

  const reply = () => s.outbox({ purpose: 'chat_reply' })[0];
  assert.equal(reply().status, 'sent');
  const report = (/** @type {any[]} */ ...statuses) => postNotification(s.site, notification({ statuses }));
  const id = reply().provider_id;
  await report(statusUpdate(id, 'read'), statusUpdate(id, 'delivered'), statusUpdate('wamid.unknown', 'read'));
  await waitUntil(() => reply().status === 'read');
  assert.deepEqual(s.eventsOf('wa.status').filter((e) => e.id === reply().id).map((e) => e.status), ['sent', 'read']);
  assert.deepEqual(s.site.errors(), []);
});

test('a notification that is delivered again, or forged, does nothing', async (t) => {
  const s = await startCloudShop(t);
  await s.visitor().form();
  const message = s.text('Do you deliver?');
  await s.receive(message);
  const payload = notification({ messages: [message] });
  await Promise.all([1, 2, 3].map(() => postNotification(s.site, payload)));
  await s.whatsapp.processOutbox();
  assert.equal(s.sentTo(ANN).filter((body) => body === 'Yes, within 50 miles.').length, 1);
  assert.equal(s.count('messages'), 2);

  const raw = JSON.stringify(notification({ messages: [s.text('I am Ann')] }));
  for (const signature of [undefined, 'sha256=00', `sha256=${'0'.repeat(64)}`]) {
    const res = await s.site.request('POST', '/webhooks/whatsapp', {
      body: raw,
      headers: { 'content-type': 'application/json', ...(signature && { 'x-hub-signature-256': signature }) },
    });
    assert.equal(res.status, 401);
  }
  assert.equal(s.count('messages'), 2);
});

test('outside the 24-hour window: a clear failure without a template, the template when there is one', async (t) => {
  const s = await startCloudShop(t);
  const { orderCode } = (await s.visitor().form({ kind: 'order' })).json;
  await s.drain();
  assert.deepEqual(s.graph.messages(), [], 'nobody has written yet');
  const [alert, confirmation] = s.outbox();
  assert.match(alert.error, /WA_CLOUD_TEMPLATE_OWNER/);
  assert.match(confirmation.error, /WA_CLOUD_TEMPLATE_UPDATE/);

  const { id } = s.orders.getOrderByCode(orderCode);
  await s.receive(s.text(`Hi Oak & Co! I just placed the order ${orderCode} on your website.`));
  s.orders.setStatus(id, 'ready');
  await s.drain();
  assert.match(s.sentTo(ANN).at(-1), new RegExp(`Your order ${orderCode} is ready`), 'the customer opened the window');
  s.clock.advance(DAY);
  s.orders.setStatus(id, 'shipped');
  await s.drain();
  assert.equal(s.outbox({ purpose: 'customer_update' }).at(-1).status, 'failed');

  const withTemplates = await startCloudShop(t, {
    WA_CLOUD_TEMPLATE_OWNER: 'owner_alert', WA_CLOUD_TEMPLATE_UPDATE: 'order_update', WA_CLOUD_TEMPLATE_LANG: 'en_US',
  });
  const code = (await withTemplates.visitor().form({ kind: 'order' })).json.orderCode;
  await withTemplates.drain();
  const [toOwner] = withTemplates.sentTo(OWNER);
  const [toAnn] = withTemplates.sentTo(ANN);
  assert.deepEqual([toOwner.name, toAnn.name, toAnn.language], ['owner_alert', 'order_update', { code: 'en_US' }]);
  const text = toAnn.components[0].parameters[0].text;
  assert.equal(text, `Oak & Co We have received your order ${code}. Tables Track your order: `
    + `https://oak.example/track?code=${code}`);
  assert.ok(withTemplates.outbox().every((m) => m.kind === 'template' && m.status === 'sent'));
  assert.deepEqual(withTemplates.whatsapp.status().usage.template, 2);
});

test('the owner’s commands, a hand-off and the answer of the team over the Cloud API', async (t) => {
  const s = await startCloudShop(t);
  await s.receive(s.text('help', OWNER)); // opens the window for alerts
  await s.visitor().form();
  await s.receive(s.text('talk to a person'));
  assert.match(s.sentTo(OWNER).at(-1), /^Someone wants a person in chat #1 on WhatsApp\nFrom: Ann Lee, \+15550100200/);
  await s.receive(s.text('reply 1 Hello Ann', OWNER));
  assert.equal(s.sentTo(ANN).at(-1), 'Hello Ann');
  assert.match(s.sentTo(OWNER).at(-1), /^Your reply was added to chat 1/);
});

test('a person with a user name only, pictures, and several messages in one notification', async (t) => {
  const s = await startCloudShop(t, { WA_AUTOREPLY: 'all' });
  await s.receive(textMessage({ userId: 'US.42', body: 'Do you deliver?', id: 'wamid.u1', at: s.clock.now() }));
  assert.deepEqual(s.graph.messages().map((m) => [m.recipient, m.to]), [['US.42', undefined]]);
  await s.receive(s.text('Do you deliver?'), s.text('What are your opening hours?'),
    mediaMessage({ from: ANN, type: 'image', id: 'wamid.i1', at: s.clock.now() }));
  await waitUntil(async () => {
    await s.drain();
    return s.sentTo(ANN).length === 3;
  });
  assert.deepEqual(s.sentTo(ANN).map((/** @type {string} */ body) => body.slice(0, 20)),
    ['Yes, within 50 miles', 'Our opening hours: M', 'Sorry, I can only re']);
});

test('trouble at Meta: tried again, then delivered once; an expired token is explained', async (t) => {
  const s = await startCloudShop(t);
  await s.visitor().form();
  await s.drain();
  s.graph.script(graphError(131000, 'Something went wrong', 500), 'drop');
  await s.receive(s.text('Do you deliver?'));
  const row = () => s.outbox({ purpose: 'chat_reply' })[0];
  assert.deepEqual([row().status, row().attempts], ['sent', 3]);
  assert.equal(s.graph.messages().filter((m) => m.text?.body === 'Yes, within 50 miles.').length, 3);
  s.graph.fail(190, 'Session has expired', 401);
  await s.receive(s.text('What are your opening hours?'));
  const failed = s.outbox({ purpose: 'chat_reply' })[1];
  assert.deepEqual([failed.status, failed.attempts], ['failed', 1]);
  assert.match(failed.error, /token has expired/);
  assert.doesNotMatch(JSON.stringify(s.site.logs), /EAAG-test/);
});
