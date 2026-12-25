// @ts-check
// Everything here runs against the real chat, WhatsApp (mock driver) and visitor services.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CookieJar, loginAsAdmin, startTestApp, waitUntil } from './helpers.js';

const BROWSER = { 'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) Firefox/140.0' };

/** @param {import('node:test').TestContext} t @param {Parameters<typeof startTestApp>[0]} [options] */
async function setUp(t, options = {}) {
  const site = await startTestApp({ clock: true, ...options });
  t.after(site.close);
  const admin = await loginAsAdmin(site);
  /** @param {string} method @param {string} path @param {any} [body] */
  const api = (method, path, body) => site.request(method, `/admin/api/${path}`, { ...admin, body });
  /** @param {string} text @param {CookieJar} [jar] */
  const visitorSays = (text, jar = site.jar) => (
    site.request('POST', '/api/chat/messages', { body: { text }, cookieJar: jar, headers: BROWSER }));
  const audit = () => site.app.db.all('SELECT action, target, admin_id FROM audit_log ORDER BY id')
    .filter((row) => !row.action.startsWith('login') && row.action !== 'admin.created');
  return { site, admin, api, visitorSays, audit };
}

test('the list has previews, unread counts, filters and paging', async (t) => {
  const { site, api, visitorSays } = await setUp(t);
  await visitorSays('Do you make round tables?');
  site.clock.advance(1000);
  await visitorSays('I want to talk to a person', new CookieJar());
  site.clock.advance(1000);
  await site.app.services.whatsapp.simulateInbound({ from: '+15550100200', text: 'hello there', name: 'Ann' });

  const all = await api('GET', 'conversations');
  assert.equal(all.status, 200);
  assert.equal(all.json.total, 3);
  const [ann, person, table] = all.json.items;
  assert.deepEqual([ann.channel, ann.customer_name, ann.unread_admin], ['whatsapp', 'Ann', 1]);
  assert.deepEqual([person.status, person.mode], ['pending_human', 'human']);
  assert.equal(typeof table.last_message.body, 'string');
  assert.equal(all.text.includes(String(site.jar.get('vid'))), false, 'the visitor id is a cookie value');

  const totals = async (/** @type {string} */ query) => (await api('GET', `conversations?${query}`)).json.total;
  // The one who asked for a person, and the message on WhatsApp that got no automatic answer.
  assert.equal(await totals('status=pending_human'), 2);
  assert.equal(await totals('channel=whatsapp'), 1);
  assert.equal(await totals('q=round'), 1);
  assert.equal(await totals('q=%25'), 0);
  assert.equal(await totals('q=nothing+like+this'), 0);
  const page = (await api('GET', 'conversations?limit=1&offset=1')).json;
  assert.deepEqual([page.items.length, page.items[0].id, page.total], [1, person.id, 3]);
  for (const bad of ['status=weird', 'channel=fax', 'limit=x', 'offset=-1']) {
    const res = await api('GET', `conversations?${bad}`);
    assert.equal(res.status, 400, bad);
    assert.ok(res.json.error.fields[bad.split('=')[0]], bad);
  }
});

test('details show messages, visitor and customer without exposing the visitor id', async (t) => {
  const { site, api, visitorSays } = await setUp(t);
  await site.request('POST', '/api/visit', {
    body: { path: '/', referrer: 'https://search.example/?q=x' }, cookieJar: site.jar, headers: BROWSER,
  });
  await visitorSays('hello');
  const { json, text } = await api('GET', 'conversations/1');
  assert.deepEqual(json.messages.map((/** @type {any} */ m) => m.sender), ['bot', 'visitor', 'bot']);
  assert.equal(json.messageCount, 3);
  assert.equal(json.visitor.referrer, 'https://search.example/');
  assert.deepEqual(json.visitor.pages.map((/** @type {any} */ p) => p.path), ['/']);
  assert.equal(json.customer, null);
  assert.equal(text.includes(String(site.jar.get('vid'))), false);
  assert.equal(text.includes('ip_hash'), false);
  const later = await api('GET', `conversations/1?afterId=${json.messages[1].id}`);
  assert.equal(later.json.messages.length, 1);
  assert.equal((await api('GET', 'conversations/1?afterId=x')).status, 400);
});

test('a reply reaches the visitor live, takes the chat over and is audited', async (t) => {
  const { site, api, visitorSays, audit } = await setUp(t);
  await visitorSays('hello');
  const stream = await site.sse('/api/chat/stream', { cookieJar: site.jar });
  const res = await api('POST', 'conversations/1/messages', { text: '  Good morning!\nHow can I help?  ' });
  assert.equal(res.status, 200);
  assert.equal(res.json.message.body, 'Good morning!\nHow can I help?');
  assert.deepEqual([res.json.conversation.mode, res.json.conversation.unread_admin], ['human', 0]);
  const { data } = await stream.waitFor('message');
  assert.equal(data.body, 'Good morning!\nHow can I help?');
  assert.deepEqual([data.sender, 'meta' in data], ['admin', false]);
  assert.deepEqual(audit(), [{ action: 'conversation.reply', target: 'conversation:1', admin_id: 1 }]);

  for (const text of ['', '   ', undefined, 5, null, 'x'.repeat(4001)]) {
    const bad = await api('POST', 'conversations/1/messages', { text });
    assert.equal(bad.status, 400);
    assert.ok(bad.json.error.fields.text);
  }
  assert.equal((await api('POST', 'conversations/1/messages', { text: '😀'.repeat(4000) })).status, 200);
});

test('take over, hand back, close and reopen', async (t) => {
  const { site, api, visitorSays, audit } = await setUp(t);
  await visitorSays('hello');
  const stream = await site.sse('/api/chat/stream', { cookieJar: site.jar });
  assert.equal((await api('POST', 'conversations/1/mode', { mode: 'human' })).json.conversation.mode, 'human');
  assert.deepEqual((await stream.waitFor('mode')).data, { mode: 'human', status: 'open' });
  assert.deepEqual((await visitorSays('anybody?')).json.replies, []);
  assert.equal((await api('POST', 'conversations/1/mode', { mode: 'ai' })).json.conversation.mode, 'ai');
  assert.equal((await visitorSays('hello again')).json.replies.length, 1);
  const closed = (await api('POST', 'conversations/1/status', { status: 'closed' })).json.conversation;
  assert.deepEqual([closed.status, closed.unread_admin], ['closed', 0]);
  assert.equal((await api('POST', 'conversations/1/status', { status: 'open' })).json.conversation.status, 'open');
  assert.equal((await api('POST', 'conversations/1/mode', { mode: 'robot' })).status, 400);
  assert.equal((await api('POST', 'conversations/1/mode', {})).status, 400);
  assert.equal((await api('POST', 'conversations/1/status', { status: 'gone' })).status, 400);
  assert.deepEqual(audit().map((row) => row.action),
    ['conversation.mode', 'conversation.mode', 'conversation.status', 'conversation.status']);
});

test('reading clears the unread mark once', async (t) => {
  const { api, visitorSays, audit } = await setUp(t);
  await visitorSays('hello');
  assert.equal((await api('GET', 'overview')).json.conversations.unread, 1);
  assert.equal((await api('POST', 'conversations/1/read')).json.conversation.unread_admin, 0);
  await api('POST', 'conversations/1/read');
  assert.equal((await api('GET', 'overview')).json.conversations.unread, 0);
  assert.equal(audit().length, 1);
});

test('replies on WhatsApp carry their delivery state, including failures', async (t) => {
  const { site, api } = await setUp(t);
  await site.app.services.whatsapp.simulateInbound({ from: '+15550100200', text: 'hi', name: 'Ann' });
  const { message } = (await api('POST', 'conversations/1/messages', { text: 'Hello Ann' })).json;
  assert.equal(message.meta.deliveryError, undefined);
  await waitUntil(async () => {
    const { messages } = (await api('GET', 'conversations/1')).json;
    return messages.at(-1).delivery?.status === 'simulated';
  });
  site.app.db.run("UPDATE wa_messages SET status = 'failed', error = 'No credit' WHERE direction = 'out'");
  assert.deepEqual((await api('GET', 'conversations/1')).json.messages.at(-1).delivery.error, 'No credit');

  site.app.services.whatsapp.enqueue = () => {
    throw new Error('The queue is broken');
  };
  const failed = (await api('POST', 'conversations/1/messages', { text: 'Again' })).json.message;
  assert.equal(failed.meta.deliveryError, 'The queue is broken');
});

test('the admin stream relays events with ids and previews only', async (t) => {
  const { site, admin, api, visitorSays } = await setUp(t);
  const stream = await site.sse('/admin/api/stream', { cookieJar: admin.cookieJar });
  assert.equal(stream.status, 200);
  const long = `secret-tail ${'x'.repeat(500)}`;
  await visitorSays(long);
  const started = (await stream.waitFor('chat.started')).data;
  assert.equal(started.conversationId, 1);
  const message = (await stream.waitFor('chat.message')).data;
  assert.deepEqual([message.sender, message.unread, message.channel], ['visitor', 1, 'web']);
  assert.ok(message.preview.length <= 140);
  assert.equal(JSON.stringify(stream.events).includes(String(site.jar.get('vid'))), false);

  await visitorSays('talk to a person');
  assert.equal((await stream.waitFor('chat.handoff')).data.reason, 'visitor_request');
  const form = {
    name: 'Ann Lee', phone: '+15550100200', kind: 'order', offeringKey: 'table', message: 'Oak', consent: true,
  };
  await site.request('POST', '/api/interest', { body: form, cookieJar: site.jar, headers: BROWSER });
  assert.equal((await stream.waitFor('interest.created')).data.interestId, 1);
  const created = (await stream.waitFor('order.created')).data;
  assert.match(created.code, /^\w{4}-\w{4}$/);
  await api('POST', `orders/${created.orderId}/status`, { status: 'confirmed' });
  assert.equal((await stream.waitFor('order.status')).data.status, 'confirmed');
  await site.app.services.whatsapp.simulateInbound({ from: '+15550100200', text: 'hi' });
  assert.equal(typeof (await stream.waitFor('wa.inbound')).data.id, 'number');
  assert.equal(typeof (await stream.waitFor('wa.status')).data.status, 'string');
  const all = JSON.stringify(stream.events);
  assert.equal(all.includes('15550100200'), false, 'no phone numbers');
  assert.deepEqual(site.errors(), []);
});

test('the admin stream ends with the login', async (t) => {
  const { site, admin, api, visitorSays } = await setUp(t);
  const stream = await site.sse('/admin/api/stream', { cookieJar: admin.cookieJar });
  await api('POST', 'logout');
  await visitorSays('private');
  await stream.waitForClose();
  assert.deepEqual(stream.events, []);
  assert.equal((await site.sse('/admin/api/stream', { cookieJar: admin.cookieJar })).status, 401);
});
