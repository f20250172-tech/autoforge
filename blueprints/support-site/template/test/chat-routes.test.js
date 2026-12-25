// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { newId } from '../src/util.js';
import { parseCookies, setCookie } from '../src/http/security.js';
import { CookieJar, minimalConfig, startTestApp } from './helpers.js';

/** @param {import('node:test').TestContext} t @param {Parameters<typeof startTestApp>[0]} [options] */
async function start(t, options = {}) {
  const site = await startTestApp({ clock: true, ...options });
  t.after(site.close);
  const { db, services } = site.app;
  services.visitors = {
    identify(/** @type {any} */ req, /** @type {any} */ res) {
      let id = parseCookies(req.headers.cookie).vid;
      if (!id) {
        id = newId();
        db.run('INSERT INTO visitors (id, first_seen, last_seen) VALUES (?, 1, 1)', id);
        setCookie(res, 'vid', id);
      }
      return db.get('SELECT * FROM visitors WHERE id = ?', id);
    },
    get: (/** @type {string} */ id) => db.get('SELECT * FROM visitors WHERE id = ?', id),
    linkCustomer: () => {},
  };
  services.kb = { search: () => [] };
  const { jar } = site;
  return {
    ...site,
    chat: services.chat,
    load: (cookieJar = jar) => site.request('GET', '/api/chat', { cookieJar }),
    send: (/** @type {any} */ body, cookieJar = jar) => (
      site.request('POST', '/api/chat/messages', { body, cookieJar })),
  };
}

test('GET /api/chat creates one conversation with the greeting', async (t) => {
  const site = await start(t, {
    config: minimalConfig({
      business: { name: 'Test Shop', whatsappNumber: '+1 555 010 0200' }, chat: { greeting: 'Welcome!' },
    }),
  });
  const res = await site.load();
  assert.equal(res.status, 200);
  assert.deepEqual(Object.keys(res.json),
    ['conversation', 'messages', 'assistantName', 'quickReplies', 'whatsappLink']);
  assert.deepEqual(res.json.conversation, { id: 1, mode: 'ai', status: 'open' });
  assert.equal(res.json.assistantName, 'Assistant');
  assert.equal(res.json.whatsappLink, 'https://wa.me/15550100200');
  assert.deepEqual(Object.keys(res.json.messages[0]), ['id', 'direction', 'sender', 'body', 'client_id', 'created_at']);
  assert.deepEqual((await site.load()).json, res.json);
  assert.notEqual((await site.load(new CookieJar())).json.conversation.id, 1, 'another visitor');
});

test('messages are answered, idempotent and private', async (t) => {
  const site = await start(t);
  const first = await site.send({ text: ' hello ', clientId: 'a-1' });
  assert.equal(first.status, 200);
  assert.equal(first.json.message.body, 'hello');
  assert.equal(first.json.message.client_id, 'a-1');
  assert.equal(first.json.replies.length, 1);
  assert.equal(first.json.replies[0].meta, undefined, 'internal details stay inside');
  assert.deepEqual((await site.send({ text: 'hello', clientId: 'a-1' })).json, first.json);
  assert.equal((await site.load()).json.messages.length, 3);
  const stranger = new CookieJar();
  await site.send({ text: 'hello', clientId: 'a-1' }, stranger);
  assert.equal((await site.load(stranger)).json.messages[1].id, 5, 'the same clientId, but another visitor');
});

test('invalid messages are refused with the field', async (t) => {
  const site = await start(t);
  for (const [body, field] of /** @type {[any, string][]} */ ([
    [{}, 'text'], [{ text: '  \u0000 ' }, 'text'], [{ text: 5 }, 'text'], [{ text: 'x'.repeat(2001) }, 'text'],
    [{ text: 'x', clientId: '' }, 'clientId'], [{ text: 'x', clientId: 7 }, 'clientId'],
    [{ text: 'x', clientId: 'y'.repeat(101) }, 'clientId'], [{ text: 'x', clientId: 'a b' }, 'clientId'],
  ])) {
    const res = await site.send(body);
    assert.equal(res.status, 400, JSON.stringify(body).slice(0, 60));
    assert.deepEqual(Object.keys(res.json.error.fields), [field]);
  }
  assert.equal(site.app.db.get('SELECT COUNT(*) AS n FROM visitors')?.n, 0, 'nothing is stored for a bad request');
  assert.equal((await site.send({ text: '😀'.repeat(2000) })).status, 200, 'characters are counted, not code units');
  assert.equal((await site.request('POST', '/api/chat/messages', {
    body: 'text=x', headers: { 'content-type': 'application/x-www-form-urlencoded' },
  })).status, 415);
});

test('20 messages a minute per visitor and per address', async (t) => {
  const site = await start(t, { env: { TRUST_PROXY: '1' } });
  const from = (/** @type {string} */ ip, /** @type {CookieJar} */ cookieJar) => (
    site.request('POST', '/api/chat/messages', {
      body: { text: 'ok' }, cookieJar, headers: { 'x-forwarded-for': ip },
    }));
  for (let i = 0; i < 20; i++) assert.equal((await from(`8.8.4.${i}`, site.jar)).status, 200);
  const refused = await from('8.8.4.99', site.jar);
  assert.equal(refused.status, 429, 'the same visitor from changing addresses');
  assert.ok(Number(refused.headers['retry-after']) > 0);
  for (let i = 0; i < 20; i++) assert.equal((await from('9.9.9.9', new CookieJar())).status, 200);
  assert.equal((await from('9.9.9.9', new CookieJar())).status, 429, 'new visitors from the same address');
  site.clock.advance(60_000);
  assert.equal((await from('8.8.4.99', site.jar)).status, 200);
});

test('the stream carries bot and admin messages, typing and mode', async (t) => {
  const site = await start(t, {
    env: { AI_BASE_URL: 'http://ai.test/v1' },
    fetch: async () => new Response(JSON.stringify({ choices: [{ message: { content: 'From the model' } }] })),
  });
  const { conversation } = (await site.load()).json;
  const other = await site.sse('/api/chat/stream', { cookieJar: new CookieJar() });
  const events = await site.sse('/api/chat/stream', { cookieJar: site.jar });
  assert.equal(events.status, 200);

  const answered = await site.send({ text: 'something', clientId: 'c1' });
  assert.deepEqual((await events.waitFor('typing')).data, { active: true });
  assert.deepEqual((await events.waitFor('typing')).data, { active: false });
  assert.deepEqual((await events.waitFor('message')).data, answered.json.replies[0]);
  assert.equal(answered.json.replies[0].body, 'From the model');

  await site.chat.sendAdminMessage(conversation.id, 'A person here', { adminId: 1, via: 'admin' });
  assert.deepEqual((await events.waitFor('mode')).data, { mode: 'human', status: 'open' });
  const { data } = await events.waitFor('message');
  assert.equal(data.sender, 'admin');
  assert.equal(data.body, 'A person here');
  assert.equal(data.meta, undefined);
  assert.deepEqual((await site.send({ text: 'thanks' })).json.replies, [], 'the bot is silent now');
  assert.equal(other.events.length, 0, 'other visitors see nothing');
});

test('after a conversation was closed the stream moves on to the new one', async (t) => {
  const site = await start(t);
  const { conversation } = (await site.load()).json;
  const events = await site.sse('/api/chat/stream', { cookieJar: site.jar });
  site.chat.setStatus(conversation.id, 'closed');
  assert.equal((await events.waitFor('mode')).data.status, 'closed');
  const res = await site.send({ text: 'one more thing' });
  assert.notEqual(res.json.conversation.id, conversation.id);
  await events.waitForClose();
  const next = await site.sse('/api/chat/stream', { cookieJar: site.jar });
  await site.chat.sendAdminMessage(res.json.conversation.id, 'Hi again');
  assert.equal((await next.waitFor('message')).data.body, 'Hi again');
});

test('a chat that is switched off answers 404', async (t) => {
  const site = await start(t, { config: minimalConfig({ chat: { enabled: false } }) });
  assert.equal((await site.load()).status, 404);
  assert.equal((await site.send({ text: 'x' })).status, 404);
  assert.equal((await site.sse('/api/chat/stream')).status, 404);
});
