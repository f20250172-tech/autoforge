// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createChatService } from '../src/chat/engine.js';
import { minimalConfig, startTestApp } from './helpers.js';

const CONFIG = minimalConfig({
  business: { name: 'Test Shop', hours: 'Mon-Fri 9-17' },
  offerings: [
    { key: 'table', name: 'Tables', priceFrom: 100, leadTime: '2 weeks' },
    { key: 'desk', name: 'Desks', priceFrom: 80 },
  ],
  chat: { greeting: 'Welcome!', handoffMessage: 'A colleague is coming.' },
});
const AI_ENV = { AI_BASE_URL: 'http://ai.test/v1', AI_MODEL: 'm' };

/** @param {unknown} content */
const completion = (content) => new Response(JSON.stringify({
  choices: [{ message: { content: typeof content === 'string' ? content : JSON.stringify(content) } }],
}));

/**
 * An app whose neighbours are fakes that record what the engine asks of them.
 * @param {import('node:test').TestContext} t
 * @param {{ ai?: (body: any, init: any) => any, env?: Record<string, string>, clock?: any, config?: any }} [options]
 */
async function setup(t, { ai, env, clock = true, config = CONFIG } = {}) {
  const site = await startTestApp({
    config,
    clock,
    env: { ...(ai ? AI_ENV : {}), ...env },
    ...(ai ? { fetch: /** @type {any} */ (async (/** @type {string} */ _url, /** @type {any} */ init) => (
      ai(JSON.parse(init.body), init))) } : {}),
  });
  t.after(site.close);
  const { app } = site;
  const { db, services } = app;

  /** @type {any[]} */
  const interests = [];
  /** @type {any[]} */
  const queued = [];
  /** @type {any[]} */
  const upserts = [];
  /** @type {{ type: string, payload: any }[]} */
  const events = [];
  for (const type of ['chat.started', 'chat.message', 'chat.handoff']) {
    app.bus.on(type, (payload) => void events.push({ type, payload }));
  }

  services.visitors = {
    get: (/** @type {string} */ id) => db.get('SELECT * FROM visitors WHERE id = ?', id) ?? null,
    linkCustomer: (/** @type {string} */ id, /** @type {number} */ customerId) => (
      db.run('UPDATE visitors SET customer_id = ? WHERE id = ?', customerId, id)),
  };
  const customers = {
    get: (/** @type {number} */ id) => db.get('SELECT * FROM customers WHERE id = ?', id) ?? null,
    getByPhone: (/** @type {string} */ phone) => (
      db.get('SELECT * FROM customers WHERE phone = ?', phone.replace('+', '')) ?? null),
    upsertByContact(/** @type {any} */ given) {
      upserts.push(given);
      const contact = { ...given, phone: given.phone?.replace('+', '') };
      const found = db.get('SELECT * FROM customers WHERE phone = ? OR email = ?', contact.phone, contact.email);
      if (found) return found;
      const { lastInsertRowid } = db.run(
        'INSERT INTO customers (name, phone, wa_user_id, email, wa_opt_in, created_at, updated_at) '
          + 'VALUES (?,?,?,?,?,1,1)',
        contact.name ?? '', contact.phone, contact.waUserId, contact.email, contact.waOptIn === true,
      );
      return customers.get(lastInsertRowid);
    },
    update(/** @type {number} */ id, /** @type {any} */ patch) {
      db.run('UPDATE customers SET wa_opt_in = ?, wa_opt_out_at = NULL WHERE id = ?', patch.waOptIn, id);
      return customers.get(id);
    },
    recordOptOut(/** @type {number} */ id) {
      db.run('UPDATE customers SET wa_opt_in = 0, wa_opt_out_at = 5 WHERE id = ?', id);
      return customers.get(id);
    },
  };
  services.customers = customers;
  services.orders = {
    createInterest: (/** @type {any} */ input) => ({ id: interests.push(input), ...input }),
    publicTracking: (/** @type {string} */ code) => (code.replace('-', '') !== 'ABCD2345' ? null : {
      code: 'ABCD-2345', title: 'Oak table', statusLabel: 'In progress', cancelled: false,
      eta: Date.UTC(2026, 0, 15, 12),
      events: [
        { label: 'In progress', note: '', at: 30 }, { label: 'Confirmed', note: 'Wood arrived', at: 20 },
        { label: 'Received', note: 'old note', at: 10 },
      ],
    }),
  };
  services.kb = { search: () => [] };
  services.whatsapp = {
    normalizePhone: (/** @type {string} */ raw) => (/^\+/.test(raw) ? raw.replace(/\D/g, '') : null),
    enqueue: (/** @type {any} */ message) => ({ id: queued.push(message) }),
    status: () => ({ state: 'ready' }),
  };

  db.run("INSERT INTO visitors (id, first_seen, last_seen) VALUES ('v1', 1, 1)");
  const { chat } = services;
  const conversation = chat.getOrCreateWebConversation({ id: 'v1', customer_id: null });
  let sent = 0;
  return {
    site, app, db, chat, services, conversation, interests, queued, upserts, events,
    /** @param {string} text @param {Record<string, any>} [more] */
    say: (text, more = {}) => (
      chat.handleInbound({ conversationId: conversation.id, text, clientId: `c${++sent}`, ...more })),
    /** The only answer, as text. @param {string} text */
    async answer(text) {
      const { replies } = await this.say(text);
      assert.equal(replies.length, 1, `one answer to ${text}`);
      return replies[0].body;
    },
    state: () => chat.getConversation(conversation.id).state,
    current: () => chat.getConversation(conversation.id),
    /** Put the site under a shorter time limit. @param {number} aiTimeoutMs */
    limitAi(aiTimeoutMs) {
      const service = createChatService(app, { aiTimeoutMs });
      app.onStop(service.close);
      services.chat = service;
      this.chat = service;
      this.say = (text, more = {}) => service.handleInbound({ conversationId: conversation.id, text, ...more });
    },
  };
}

test('one open web conversation per visitor, greeted exactly once', async (t) => {
  const { chat, conversation, events, db } = await setup(t);
  const again = chat.getOrCreateWebConversation({ id: 'v1' });
  assert.equal(again.id, conversation.id);
  assert.deepEqual(chat.listMessages(conversation.id).map((/** @type {any} */ m) => [m.sender, m.body]),
    [['bot', 'Welcome!']]);
  assert.equal(events.length, 0, 'opening the chat is not news');
  chat.setStatus(conversation.id, 'closed');
  const next = chat.getOrCreateWebConversation({ id: 'v1' });
  assert.notEqual(next.id, conversation.id);
  await assert.rejects(chat.sendAdminMessage(conversation.id, 'x', { via: 'admin' }), { status: 409 });
  assert.throws(() => chat.setStatus(conversation.id, 'open'), { status: 409 });
  db.run("INSERT INTO customers (id, phone, created_at, updated_at) VALUES (7, '15550100200', 1, 1)");
  assert.equal(chat.getOrCreateWebConversation({ id: 'v1', customer_id: 7 }).customer_id, 7, 'linked later');
});

test('model reply with interest → contact request → contact → exactly one interest', async (t) => {
  let asked = 0;
  const s = await setup(t, {
    ai: () => {
      asked++;
      return completion({
        reply: 'We can build that.', interest: { offeringKey: 'table', summary: 'Oak, 2 m' }, needsHuman: false,
      });
    },
  });
  const first = await s.answer('Could you make something for eight guests?');
  assert.match(first, /^We can build that\./);
  assert.match(first, /I agree to be contacted/, 'the consent text is shown before details are given');
  assert.equal(s.state().awaiting, 'contact');
  assert.equal(s.interests.length, 0);

  assert.equal(await s.answer("I'm Anna, +1 555 010 0200"),
    'Thank you, Anna! I\'ve passed your request about "Tables" to our team. We\'ll get back to you on +15550100200.');
  assert.equal(asked, 1, 'contact details need no model');
  assert.deepEqual(s.upserts, [{ name: 'Anna', phone: '+15550100200', waOptIn: true, source: 'web_chat' }]);
  assert.equal(s.interests.length, 1);
  assert.deepEqual(s.interests[0], {
    customerId: 1, visitorId: 'v1', conversationId: s.conversation.id, kind: 'inquiry', offeringKey: 'table',
    message: 'Oak, 2 m', contact: { name: 'Anna', phone: '15550100200', email: null, consent: true }, sourceChannel: 'web_chat',
  });
  assert.equal(s.current().customer_id, 1);
  assert.equal(s.services.visitors.get('v1').customer_id, 1);

  // The model keeps seeing the old wish in the history and reports it again.
  assert.equal(await s.answer('In a light colour'), 'We can build that.');
  assert.equal(s.interests.length, 1);
  // A clear new request is stored without asking for anything.
  assert.match(await s.answer('I want to order a desk as well'), /passed your request to our team/);
  assert.deepEqual(s.interests.slice(1).map((i) => [i.kind, i.offeringKey]), [['order', 'desk']]);
});

test('rules capture interest too, and an order refers to what was discussed', async (t) => {
  const s = await setup(t);
  assert.match(await s.answer('How much is a table?'), /from \$100[^]*Would you like us to follow up\?/);
  assert.match(await s.answer('yes, I want to order one'), /send your name and a WhatsApp number/);
  assert.match(await s.answer('anna@example.com'), /at anna@example\.com/);
  assert.deepEqual(s.interests.map((i) => [i.kind, i.offeringKey]), [['order', 'table']]);
  assert.equal(s.upserts[0].waOptIn, undefined, 'an e-mail address is no WhatsApp consent');
});

test('interest with contact details in the same message needs no question', async (t) => {
  const s = await setup(t);
  assert.match(await s.answer('I want to buy a desk. My number is +1 555 010 0200'), /passed your request/);
  assert.equal(s.interests.length, 1);
  assert.equal(s.upserts[0].waOptIn, undefined, 'the consent text was not shown');
  assert.equal(s.state().awaiting, null);
});

test('contact details are asked for twice at most; other questions are still answered', async (t) => {
  const s = await setup(t);
  await s.answer('I want to buy a table');
  assert.match(await s.answer('in solid oak, two metres long'), /^Got it/);
  assert.match(s.state().pendingInterest.message, /buy a table[^]*solid oak/, 'details are kept');
  assert.match(await s.answer('and please hurry'), /leave it there/);
  assert.equal(s.state().awaiting, null);
  assert.doesNotMatch(await s.answer('how much is a desk?'), /WhatsApp/, 'not again because of a mere price question');
  assert.match(await s.answer('I want to buy a desk'), /WhatsApp/, 'a clear wish may be answered with the question');
  assert.match(await s.answer('what are your opening hours?'), /9-17[^]*WhatsApp/);
  assert.equal(await s.answer('are you open on Sunday?'), 'Our opening hours: Mon-Fri 9-17.');
  assert.equal(s.interests.length, 0);
});

test('unusable numbers, names and refusals while waiting for contact details', async (t) => {
  const s = await setup(t);
  await s.answer('get a quote');
  assert.match(await s.answer('yes'), /Please send your name/);
  assert.match(await s.answer('Anna Smith'), /^Thank you, Anna Smith! Which/);
  assert.match(await s.answer('555 0100'), /country code/);
  assert.match(await s.answer('+1 555 010 0200'), /passed your request/);
  assert.equal(s.upserts[0].name, 'Anna Smith');
  assert.equal(s.interests[0].kind, 'quote');

  const other = await setup(t);
  await other.answer('get a quote');
  assert.match(await other.answer("I'm Ben. What are your opening hours?"), /9-17/, 'a question is answered first');
  assert.equal(other.state().pendingInterest.name, 'Ben');
  assert.match(await other.answer('no thanks, not now'), /No problem/);
  assert.equal(other.state().awaiting, null);
});

test('details named while waiting belong to the request', async (t) => {
  const s = await setup(t);
  await s.answer('get a quote');
  await s.answer('an oak table, two metres');
  assert.match(await s.answer('Anna, 555 0100'), /country code/);
  assert.match(await s.answer('anna@example.com'), /about "Tables"/);
  assert.equal(s.upserts[0].name, 'Anna');
  assert.deepEqual([s.interests[0].kind, s.interests[0].offeringKey], ['quote', 'table']);
  assert.match(s.interests[0].message, /get a quote[^]*oak table/);
});

test('a call-back asked for out of the blue becomes an inquiry', async (t) => {
  const s = await setup(t);
  assert.match(await s.answer('can the moon be painted'), /leave your number/);
  assert.match(await s.answer('+1 555 010 0200'), /get back to you on \+15550100200/);
  assert.equal(s.interests[0].kind, 'inquiry');
  assert.match(s.interests[0].message, /moon/);
});

test('stored details of a customer are never repeated to whoever types the address', async (t) => {
  const s = await setup(t);
  s.db.run("INSERT INTO customers (name, email, created_at, updated_at) VALUES ('Secret Name', 'x@example.com', 1, 1)");
  await s.answer('get a quote');
  assert.doesNotMatch(await s.answer('x@example.com'), /Secret/);
});

test('nothing is promised when the request could not be stored', async (t) => {
  const s = await setup(t);
  s.services.orders.createInterest = () => {
    throw new Error('disk full');
  };
  await s.answer('get a quote');
  assert.match(await s.answer('+1 555 010 0200'), /couldn't save/);
  assert.equal(s.current().status, 'pending_human');
  assert.equal(s.events.at(-1)?.payload.reason, 'error');
});

test('a slow model is replaced by the rules', async (t) => {
  const s = await setup(t, { ai: () => new Promise(() => {}) });
  s.limitAi(30);
  const { replies } = await s.say('what are your opening hours?');
  assert.equal(replies[0].body, 'Our opening hours: Mon-Fri 9-17.');
  assert.match(s.chat.aiStatus().lastError, /did not answer within/);
  assert.deepEqual(s.site.errors(), []);
});

test('new AI settings end the pause', async (t) => {
  const s = await setup(t, { ai: () => new Response('', { status: 500 }) });
  for (let i = 0; i < 3; i++) await s.say('hm');
  assert.ok(s.chat.aiStatus().pausedUntil);
  s.app.settings.set('ai.model', 'other');
  assert.equal(s.chat.aiStatus().pausedUntil, null);
});

test('hand-off on request and by the model', async (t) => {
  const s = await setup(t);
  assert.equal(await s.answer('talk to a person'), 'A colleague is coming.');
  assert.equal(s.current().mode, 'human');
  assert.equal(s.current().status, 'pending_human');
  const handoff = s.events.filter((e) => e.type === 'chat.handoff');
  assert.equal(handoff.length, 1);
  assert.equal(handoff[0].payload.reason, 'visitor_request');
  assert.equal(handoff[0].payload.conversation.mode, 'human');
  assert.deepEqual((await s.say('hello?')).replies, []);
  s.chat.setMode(s.conversation.id, 'ai');
  assert.equal(s.current().status, 'open');
  assert.match(await s.answer('hello'), /How can I help/);

  const m = await setup(t, { ai: () => completion({ reply: 'I am sorry.', interest: null, needsHuman: true }) });
  assert.equal(await m.answer('my table is broken'), 'I am sorry.\n\nA colleague is coming.');
  assert.equal(m.events.at(-1)?.payload.reason, 'assistant');
});

test('human mode: silence; the engine leaves alerting the owner to notify', async (t) => {
  const s = await setup(t, { env: { OWNER_WHATSAPP: '+1 555 999 0000' } });
  await s.answer('talk to a person');
  // What notify makes of the events: the chat started, somebody wants a person.
  assert.deepEqual(s.queued.map((m) => m.text.split('\n')[0]), ['New chat #1', 'Someone wants a person in chat #1']);
  s.site.clock.advance(10 * 60_000);
  assert.deepEqual((await s.say('two')).replies, []);
  assert.deepEqual((await s.say('three')).replies, []);
  assert.equal(s.queued.length, 3);
  assert.match(s.queued[2].text, /^New message in chat #1, waiting for you\n"two"/);
  assert.equal(s.current().unread_admin, 3);

  const silent = await setup(t, { env: { OWNER_WHATSAPP: '+1 555 999 0000' } });
  const { bus } = silent.app;
  bus.emit = () => {}; // without the events nobody is alerted
  await silent.answer('talk to a person');
  await silent.say('hello?');
  assert.deepEqual(silent.queued, []);
});

test('an admin who takes over while the model thinks is not talked over', async (t) => {
  /** @type {(r: any) => void} */
  let finish = () => {};
  /** @type {() => void} */
  let asked = () => {};
  const called = new Promise((resolve) => { asked = () => resolve(undefined); });
  const s = await setup(t, { ai: () => {
    asked();
    return new Promise((resolve) => { finish = resolve; });
  } });
  const pending = s.say('hm, a question');
  await called;
  await s.chat.sendAdminMessage(s.conversation.id, 'I am here', { adminId: 1, via: 'admin' });
  finish(completion({ reply: 'bot answer', interest: { offeringKey: 'table', summary: 'x' }, needsHuman: false }));
  assert.deepEqual((await pending).replies, []);
  assert.equal(s.state().awaiting, null);
  assert.equal(s.chat.listMessages(s.conversation.id).at(-1).body, 'I am here');
});

test('order tracking with and without a code', async (t) => {
  const s = await setup(t);
  const url = s.app.publicUrl;
  assert.equal(await s.answer('where is my order abcd2345?'),
    `Order ABCD-2345 (Oak table): In progress.\nLatest note: Wood arrived\nExpected: Jan 15, 2026\n`
    + `All details: ${url}/track?code=ABCD-2345`);
  assert.equal(s.state().awaiting, null);
  assert.match(await s.answer('track my order'), /send me your tracking code/);
  assert.equal(s.state().awaiting, 'order_code');
  assert.match(await s.answer('WXYZ-6789'), /can't find an order with the code WXYZ-6789/);
  assert.match(await s.answer('ABCD-23'), /doesn't look like a tracking code/);
  assert.match(await s.answer('abcd 2345'), /In progress/);
  assert.equal(s.state().awaiting, null);
  await s.answer('order status');
  assert.match(await s.answer('I lost it'), /look up your order/);
  await s.answer('order status');
  assert.match(await s.answer('what are your hours?'), /9-17/, 'the visitor may change the subject');
  assert.equal(s.state().awaiting, null);

  await s.answer('get a quote');
  await s.answer('track my order');
  await s.answer('ABCD-2345');
  assert.equal(s.state().awaiting, 'contact', 'the open request is not forgotten');
  s.services.orders.publicTracking = () => {
    throw new Error('boom');
  };
  assert.match(await s.answer('ABCD-2345'), /can't look up orders/);
});

test('a repeated clientId is answered with the stored messages', async (t) => {
  let calls = 0;
  const s = await setup(t, { ai: async () => {
    calls++;
    await new Promise((resolve) => setTimeout(resolve, 10));
    return completion(`answer ${calls}`);
  } });
  const [a, b] = await Promise.all([s.say('hm', { clientId: 'x' }), s.say('hm', { clientId: 'x' })]);
  assert.equal(a.duplicate, false);
  assert.equal(b.duplicate, true);
  assert.equal(b.inbound.id, a.inbound.id);
  assert.deepEqual(b.replies, a.replies);
  assert.equal(a.replies[0].body, 'answer 1');
  assert.equal(calls, 1);
  assert.equal(s.chat.listMessages(s.conversation.id).length, 3);
  assert.equal(s.events.filter((e) => e.type === 'chat.started').length, 1);
  assert.equal(s.current().unread_admin, 1);
  // The retry arrives after the conversation was closed and a new one was opened.
  s.chat.setStatus(s.conversation.id, 'closed');
  const next = s.chat.getOrCreateWebConversation({ id: 'v1' });
  assert.equal((await s.say('hm', { clientId: 'x', conversationId: next.id })).duplicate, true);
});

test('messages of one conversation are answered in order, others do not wait', async (t) => {
  /** @type {Map<string, () => void>} */
  const waiting = new Map();
  const s = await setup(t, { ai: (body) => new Promise((resolve) => {
    const text = body.messages.at(-1).content.split('\n').at(-1);
    waiting.set(text, () => resolve(completion(`re ${text}`)));
  }) });
  s.db.run("INSERT INTO visitors (id, first_seen, last_seen) VALUES ('v2', 1, 1)");
  const other = s.chat.getOrCreateWebConversation({ id: 'v2' });
  const all = ['alpha', 'beta', 'gamma'].map((text) => s.say(text));
  const elsewhere = s.say('delta', { conversationId: other.id });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual([...waiting.keys()], ['alpha', 'delta']);
  waiting.get('delta')?.();
  assert.equal((await elsewhere).replies[0].body, 're delta');
  for (const text of ['alpha', 'beta', 'gamma']) {
    while (!waiting.has(text)) await new Promise((resolve) => setTimeout(resolve, 1));
    waiting.get(text)?.();
  }
  await Promise.all(all);
  assert.deepEqual(s.chat.listMessages(s.conversation.id).slice(1).map((/** @type {any} */ m) => m.body),
    ['alpha', 're alpha', 'beta', 're beta', 'gamma', 're gamma']);
});

test('events carry the conversation and the message', async (t) => {
  const s = await setup(t);
  await s.say('hello');
  await s.say('hello again');
  assert.deepEqual(s.events.map((e) => [e.type, e.payload.message?.sender]), [
    ['chat.started', 'visitor'], ['chat.message', 'visitor'], ['chat.message', 'bot'],
    ['chat.message', 'visitor'], ['chat.message', 'bot'],
  ]);
  assert.equal(s.events[0].payload.conversation.id, s.conversation.id);
});

test('broken neighbours never break the chat', async (t) => {
  const s = await setup(t);
  s.services.kb = { search: () => { throw new Error('kb down'); } };
  assert.match(await s.answer('something odd'), /not sure/);
  s.services.customers = null;
  assert.match(await s.answer('I want to buy a table, call +1 555 010 0200'), /couldn't save/);
  assert.equal((await s.say('x', { meta: 'not an object' })).inbound.body, 'x');
  await assert.rejects(s.say('   '), { status: 400 });
  await assert.rejects(s.say('x', { conversationId: 999 }), { status: 404 });
  await assert.rejects(s.chat.sendAdminMessage(s.conversation.id, ''), { status: 400 });
  assert.throws(() => s.chat.setMode(s.conversation.id, 'robot'), { status: 400 });
  assert.throws(() => s.chat.setStatus(s.conversation.id, 'gone'), { status: 400 });
});

test('stopping the site ends a running model call and still answers', async (t) => {
  const s = await setup(t, { ai: () => new Promise(() => {}) });
  const pending = s.say('opening hours?');
  await new Promise((resolve) => setTimeout(resolve, 5));
  const started = performance.now();
  await s.site.close();
  assert.ok(performance.now() - started < 3000);
  assert.match((await pending).replies[0].body, /9-17/);
});

/* --------------------------------------------------------------------------------------------- WhatsApp */

/** @param {import('node:test').TestContext} t @param {Parameters<typeof setup>[1]} [options] */
async function whatsapp(t, options) {
  const s = await setup(t, options);
  const conversation = s.chat.getOrCreateWhatsappConversation({ phone: '15550100200', name: 'Ben' });
  return { ...s, conversation, write: (/** @type {string} */ text, meta = {}) => (
    s.chat.handleInbound({ conversationId: conversation.id, text, sender: 'customer', meta })) };
}

test('WhatsApp: conversation, reply through the outbox, provider id makes repeats harmless', async (t) => {
  const s = await whatsapp(t);
  assert.equal(s.conversation.customer_id, 1);
  assert.deepEqual(s.chat.listMessages(s.conversation.id), [], 'nobody is greeted unasked');
  assert.equal(s.chat.getOrCreateWhatsappConversation({ phone: '+15550100200', userId: 'U1' }).id, s.conversation.id);
  assert.equal(s.chat.getOrCreateWhatsappConversation({ userId: 'U1' }).id, s.conversation.id);
  const first = await s.write('opening hours', { providerId: 'wamid.1' });
  const again = await s.write('opening hours', { providerId: 'wamid.1' });
  assert.equal(again.duplicate, true);
  assert.equal(first.inbound.sender, 'customer');
  assert.deepEqual(s.queued, [{
    to: '+15550100200', text: 'Our opening hours: Mon-Fri 9-17.', purpose: 'chat_reply',
    conversationId: s.conversation.id,
  }]);
  assert.equal(first.replies[0].meta.waMessageId, 1);
  assert.throws(() => s.chat.getOrCreateWhatsappConversation({}), { status: 400 });
});

test('WhatsApp: the contact is known, so interests are stored without a question', async (t) => {
  const s = await whatsapp(t);
  const { replies } = await s.write('I want to order a table');
  assert.match(replies[0].body, /passed your request/);
  assert.doesNotMatch(replies[0].body, /e-mail/);
  assert.equal(s.interests[0].sourceChannel, 'whatsapp');
  assert.equal(s.interests[0].customerId, 1);
  s.services.customers.upsertByContact = () => { throw new Error('no'); };
  const stranger = s.chat.getOrCreateWhatsappConversation({ userId: 'U9' });
  const answer = await s.chat.handleInbound({ conversationId: stranger.id, text: 'I want to order a table' });
  assert.doesNotMatch(answer.replies[0].body, /e-mail|passed/);
});

test('WhatsApp: opting out works in every mode and is confirmed once', async (t) => {
  const s = await whatsapp(t);
  const optedIn = () => s.db.get('SELECT wa_opt_in FROM customers WHERE id = 1')?.wa_opt_in;
  s.db.run('UPDATE customers SET wa_opt_in = 1 WHERE id = 1');
  assert.match((await s.write('STOP')).replies[0].body, /not send you any more/);
  assert.equal(optedIn(), 0);
  assert.deepEqual((await s.write('stop')).replies, []);
  s.db.run('UPDATE customers SET wa_opt_in = 1 WHERE id = 1');
  s.chat.setMode(s.conversation.id, 'human');
  assert.match((await s.write('Stop.')).replies[0].body, /not send you any more/, 'before the human-mode check');
  assert.equal(optedIn(), 0);
  assert.equal(s.chat.getConversation(s.conversation.id).mode, 'human');
  assert.deepEqual((await s.write('stop')).replies, []);

  s.db.run('UPDATE customers SET wa_opt_in = 1 WHERE id = 1');
  assert.deepEqual((await s.write('stop', { autoReply: false })).replies, [], 'nothing may be answered');
  assert.equal(optedIn(), 0);
});

test('WhatsApp: "start" is the way back after "stop", and an ordinary word for everybody else', async (t) => {
  const s = await whatsapp(t);
  const row = () => ({ ...s.db.get('SELECT wa_opt_in, wa_opt_out_at FROM customers WHERE id = 1') });
  assert.doesNotMatch((await s.write('start')).replies[0].body, /updates here again/, 'never asked to stop');
  assert.equal(row().wa_opt_in, 0);

  // Somebody who is not subscribed can still say stop, and it is remembered.
  assert.match((await s.write('stop')).replies[0].body, /"start" switches them on again/);
  assert.deepEqual(row(), { wa_opt_in: 0, wa_opt_out_at: 5 });
  assert.match((await s.write('Start')).replies[0].body, /^Done: .* will send you updates here again\. Send "stop"/);
  assert.deepEqual(row(), { wa_opt_in: 1, wa_opt_out_at: null });
  assert.doesNotMatch((await s.write('start')).replies[0].body, /updates here again/, 'already on: nothing to do');

  // The answer to "stop" promised that "start" works, whoever is in charge of the chat by then.
  await s.write('stop');
  s.chat.setMode(s.conversation.id, 'human');
  assert.match((await s.write('start')).replies[0].body, /updates here again/);
  assert.equal(row().wa_opt_in, 1);
  assert.deepEqual((await s.write('start')).replies, [], 'nothing to do: an ordinary message, and a person answers');
});

test('WhatsApp: a conversation follows its number, in every spelling, to another customer', async (t) => {
  const s = await setup(t);
  s.services.whatsapp.phoneVariants = (/** @type {string} */ digits) => (
    digits.startsWith('549') ? [digits, `54${digits.slice(3)}`] : [digits, `549${digits.slice(2)}`]);
  const first = s.chat.getOrCreateWhatsappConversation({ phone: '5491123456789' });
  assert.equal(first.customer_id, 1);
  s.db.run("UPDATE customers SET phone = NULL WHERE id = 1");
  s.db.run("INSERT INTO customers (id, phone, created_at, updated_at) VALUES (5, '541123456789', 1, 1)");
  const next = s.chat.getOrCreateWhatsappConversation({ phone: '541123456789' });
  assert.deepEqual([next.id, next.customer_id, next.wa_phone], [first.id, 5, '541123456789']);
  s.chat.setStatus(first.id, 'closed');
  s.chat.getOrCreateWhatsappConversation({ phone: '5491123456789' });
  assert.throws(() => s.chat.setStatus(first.id, 'open'), { status: 409 }, 'it goes on in the newer one');
});

test('WhatsApp: admin messages are queued; failures are stored, not thrown', async (t) => {
  const s = await whatsapp(t);
  await s.write('talk to a person');
  const sent = await s.chat.sendAdminMessage(s.conversation.id, 'Hi Ben', { adminId: 3, via: 'admin' });
  assert.deepEqual(sent.meta, { via: 'admin', adminId: 3, waMessageId: 2 });
  assert.equal(s.queued.at(-1).text, 'Hi Ben');
  const { status, mode, unread_admin: unread } = s.chat.getConversation(s.conversation.id);
  assert.deepEqual([status, mode, unread], ['open', 'human', 0]);
  await s.chat.sendAdminMessage(s.conversation.id, 'typed on the phone', { via: 'owner_device' });
  assert.equal(s.queued.length, 2, 'already delivered by the phone itself');
  s.services.whatsapp.enqueue = () => { throw new Error('no driver'); };
  const failed = await s.chat.sendAdminMessage(s.conversation.id, 'again');
  assert.equal(failed.meta.deliveryError, 'no driver');
  s.chat.setMode(s.conversation.id, 'ai');
  assert.equal((await s.write('hello')).replies[0].meta.deliveryError, 'no driver');
});

test('WhatsApp: automatic replies can be left out per message', async (t) => {
  const s = await whatsapp(t);
  assert.deepEqual((await s.write('hello', { autoReply: false })).replies, []);
  assert.equal(s.queued.length, 0);
  assert.equal(s.chat.getConversation(s.conversation.id).unread_admin, 1);
});

/* ------------------------------------------------------------------------------------------------ lists */

test('the inbox lists, filters, searches and pages', async (t) => {
  const s = await setup(t);
  await s.answer('I have 100% cotton_sheets');
  s.site.clock.advance(1000);
  const wa = s.chat.getOrCreateWhatsappConversation({ phone: '15550100200', name: 'Ben' });
  await s.chat.handleInbound({ conversationId: wa.id, text: `talk to a person\n${'long '.repeat(60)}` });
  const list = (/** @type {any} */ options) => {
    const { items, total } = s.chat.listConversations(options);
    return [items.map((/** @type {any} */ i) => i.id), total];
  };
  const web = s.conversation.id;
  assert.deepEqual(list(undefined), [[wa.id, web], 2]);
  assert.deepEqual(list({ limit: 1, offset: 1 }), [[web], 2]);
  assert.deepEqual(list({ channel: 'web' }), [[web], 1]);
  assert.deepEqual(list({ status: 'pending_human' }), [[wa.id], 1]);
  assert.deepEqual(list({ q: 'ben' }), [[wa.id], 1]);
  assert.deepEqual(list({ q: '0100200' }), [[wa.id], 1]);
  assert.deepEqual(list({ q: '100%' }), [[web], 1]);
  assert.deepEqual(list({ q: '%_%' }), [[], 0], 'wildcards are taken literally');
  const [item] = s.chat.listConversations({ q: 'ben' }).items;
  assert.equal(item.customer_name, 'Ben');
  assert.equal(item.last_message.sender, 'bot');
  assert.equal(item.state.awaiting, null);

  for (let i = 0; i < 5; i++) s.chat.addBotMessage(web, `n${i}`);
  const bodies = (/** @type {any} */ o) => s.chat.listMessages(web, o).map((/** @type {any} */ m) => m.body);
  assert.deepEqual(bodies({ limit: 2 }), ['n3', 'n4'], 'the newest, oldest first');
  const { id } = s.chat.listMessages(web, { limit: 3 })[0];
  assert.deepEqual(bodies({ afterId: id }), ['n3', 'n4']);
  assert.deepEqual(bodies({ afterId: String(id), limit: 1 }), ['n3']);
  s.chat.markRead(web);
  assert.equal(s.chat.getConversation(web).unread_admin, 0);
  assert.equal(s.chat.getConversation('nope'), null);
});
