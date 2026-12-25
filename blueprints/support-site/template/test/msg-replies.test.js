// @ts-check
/** The assistant on WhatsApp knows when to stop: loops with other programs, and people who want no messages. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  CONSENT_ANSWERS_PER_DAY, REPLIES_PER_DAY, REPLIES_PER_HOUR, SAME_TEXTS, STOP_ENDS_MS, UNSURE_ANSWERS,
} from '../src/chat/limits.js';
import { detectIntent } from '../src/chat/rules.js';
import { createApp } from '../src/app.js';
import { OWNER, SHOP_CONFIG, startShop } from './fake-graph-api.js';
import { ADMIN, createCollectingLogger, createFakeClock, FAST_COST, removeDir, tempDir } from './helpers.js';

const ANN = '15550100200';
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** Questions with an answer, no two alike. @param {number} i */
const question = (i) => `Do you deliver${'?'.repeat(i + 1)}`;

/** @param {Awaited<ReturnType<typeof startShop>>} s */
const replies = (s) => s.outbox({ purpose: 'chat_reply' }).map((m) => m.body);

test('an away message that answers our answers is cut off, and the owner hears it once', async (t) => {
  const s = await startShop(t);
  await s.visitor().form();
  const away = 'Thank you for your message. This is an automatic reply, we are currently away.';
  let id = 0;
  for (let i = 0; i < 100; i++) {
    id = Number((await s.write(ANN, away)).conversationId);
    s.clock.advance(6000);
  }
  assert.equal(replies(s).length, SAME_TEXTS);
  assert.equal(replies(s).at(-1), 'A colleague is coming.', 'a person must know that nobody else will answer');
  const conversation = s.chat.getConversation(id);
  assert.deepEqual([conversation.mode, conversation.status], ['human', 'pending_human']);
  assert.equal(s.count("messages WHERE direction = 'in'"), 100, 'all stored');
  s.clock.advance(HOUR);
  await s.write(ANN, away);
  const about = s.alerts().filter((line) => line.includes(`chat #${id}`));
  assert.deepEqual(about, [`New chat #${id} on WhatsApp`,
    `The assistant stopped answering in chat #${id} on WhatsApp: the same message came 3 times in a row, perhaps from `
      + 'another program.']);
});

test('no more than a fixed number of automatic replies per person in an hour and in a day', async (t) => {
  const s = await startShop(t);
  await s.visitor().form();
  const { conversationId: id } = await s.write(ANN, question(0));
  for (let i = 1; i < REPLIES_PER_HOUR + 5; i++) await s.write(ANN, question(i));
  assert.equal(replies(s).length, REPLIES_PER_HOUR + 1);
  assert.equal(replies(s).at(-1), 'A colleague is coming.', 'told once');
  assert.ok(s.alerts().some((line) => (
    /^The assistant stopped answering in chat #\d+ on WhatsApp: it sent 15 /.test(line))));

  // Other people are not affected.
  await s.visitor().form({ phone: '+15550100300', name: 'Ben' });
  await s.write('15550100300', 'Do you deliver?');
  assert.equal(s.outbox({ purpose: 'chat_reply', phone: '+15550100300' }).length, 1);

  // Replies of the team do not count, and a new conversation does not start from zero.
  await s.chat.sendAdminMessage(id, 'Yes, we do.');
  await s.chat.setMode(id, 'ai');
  s.chat.setStatus(id, 'closed');
  await s.write(ANN, question(50));
  assert.equal(replies(s).length, REPLIES_PER_HOUR + 4, 'the answers to Ben and of the team, and the notice again');

  let n = 100;
  const bot = () => s.count('messages m JOIN conversations c ON c.id = m.conversation_id '
    + `WHERE c.wa_phone = '${ANN}' AND m.sender = 'bot'`);
  for (let hour = 0; hour < 6; hour++) {
    s.clock.advance(HOUR + MINUTE);
    for (const c of s.chat.listConversations({ channel: 'whatsapp' }).items) s.chat.setMode(c.id, 'ai');
    for (let i = 0; i < 10; i++) await s.write(ANN, question(n++));
  }
  // 6 times somebody switched the assistant on again; each time the person hears at most once that it stopped.
  assert.ok(bot() >= REPLIES_PER_DAY && bot() <= REPLIES_PER_DAY + 6, String(bot()));
  const before = bot();
  s.clock.advance(24 * HOUR);
  for (const c of s.chat.listConversations({ channel: 'whatsapp' }).items) s.chat.setMode(c.id, 'ai');
  await s.write(ANN, question(n++));
  assert.equal(bot(), before + 1, 'another day');
  assert.deepEqual(s.site.errors(), []);
});

test('order updates do not use up the automatic replies', async (t) => {
  const s = await startShop(t);
  const { orderCode } = (await s.visitor().form({ kind: 'order' })).json;
  const { id } = s.orders.getOrderByCode(orderCode);
  for (let i = 0; i < 20; i++) s.orders.setStatus(id, i % 2 ? 'ready' : 'confirmed');
  assert.ok(s.outbox({ purpose: 'customer_update' }).length > REPLIES_PER_HOUR);
  await s.write(ANN, 'Do you deliver?');
  assert.deepEqual(replies(s), ['Yes, within 50 miles.']);
});

test('after three answers that are none a person takes over', async (t) => {
  const s = await startShop(t);
  await s.visitor().form();
  /** @type {number} */
  let id = 0;
  for (const text of ['Blue or green elephants?', 'And what about giraffes?', 'Zebras then?', 'Hello?']) {
    id = Number((await s.write(ANN, text)).conversationId);
  }
  const sent = replies(s);
  assert.equal(sent.length, UNSURE_ANSWERS);
  assert.equal(sent.at(-1), "I'm not sure about that one. A colleague is coming.");
  assert.equal(s.chat.getConversation(id).status, 'pending_human');
  assert.match(s.alerts().at(-1) ?? '', /it had no answer 3 times in a row/);

  // Handed back, the assistant starts afresh.
  s.chat.setMode(id, 'ai');
  await s.write(ANN, 'Lions?');
  assert.match(replies(s).at(-1), /^I'm not sure about that one\. I can bring in/);
});

test('a good answer in between is no reason to stop, and "stop" is carried out at any limit', async (t) => {
  const s = await startShop(t);
  await s.visitor().form();
  for (const text of ['Elephants?', 'Giraffes?', 'Do you deliver?', 'Zebras?', 'Lions?']) await s.write(ANN, text);
  assert.equal(replies(s).length, 5);
  for (let i = 0; i < 9; i++) await s.write(ANN, question(i));
  await s.write(ANN, 'thank you');
  assert.equal(replies(s).length, REPLIES_PER_HOUR);
  await s.write(ANN, 'stop');
  assert.equal(s.customers.getByPhone(`+${ANN}`).wa_opt_in, 0);
  assert.match(replies(s).at(-1), /^Done: /);
});

test('the counters survive a restart', async (t) => {
  const dataDir = tempDir();
  t.after(() => removeDir(dataDir));
  const clock = createFakeClock();
  const run = async (/** @type {(app: any) => Promise<void>} */ use) => {
    const app = await createApp({
      dataDir, config: SHOP_CONFIG, clock, port: 0, host: '127.0.0.1', passwordCost: FAST_COST,
      logger: createCollectingLogger([]),
      env: { ADMIN_PASSWORD: ADMIN.password, OWNER_WHATSAPP: `+${OWNER}`, WA_AUTOREPLY: 'all' },
    });
    await app.start();
    try {
      await use(app);
    } finally {
      await app.stop();
    }
  };
  const write = (/** @type {any} */ app, /** @type {string} */ text) => (
    app.services.whatsapp.simulateInbound({ from: `+${ANN}`, text }));
  await run(async (app) => {
    for (let i = 0; i < REPLIES_PER_HOUR; i++) await write(app, question(i));
  });
  await run(async (app) => {
    await write(app, question(99));
    assert.equal(app.services.whatsapp.listMessages({ purpose: 'chat_reply', limit: 100 }).total, REPLIES_PER_HOUR + 1);
    assert.equal(app.services.chat.getConversation(1).status, 'pending_human');
  });
});

test('the web chat has no such limit: it costs nothing, and has a rate limit of its own', async (t) => {
  const s = await startShop(t);
  const v = s.visitor();
  for (let i = 0; i < 6; i++) assert.equal((await v.say('Elephants?')).length, 1);
});

/* ------------------------------------------------------------------------------- the end of a stop */

test('a tracking code sent three times in one day is three honest questions', async (t) => {
  const s = await startShop(t);
  const { orderCode } = (await s.visitor().form({ kind: 'order' })).json;
  for (let i = 0; i < 4; i++) {
    await s.write(ANN, orderCode);
    s.clock.advance(4 * HOUR);
  }
  assert.equal(replies(s).filter((text) => /Order received/.test(text)).length, 4);
});

test('after a stop because of repeated text anything else is answered at once', async (t) => {
  const s = await startShop(t);
  await s.visitor().form();
  for (let i = 0; i < 5; i++) await s.write(ANN, 'Thanks');
  assert.equal(replies(s).length, SAME_TEXTS);
  const { conversationId: id } = await s.write(ANN, 'Do you deliver?');
  assert.equal(replies(s).at(-1), 'Yes, within 50 miles.');
  assert.deepEqual([s.chat.getConversation(id).mode, s.chat.getConversation(id).status], ['ai', 'open']);
  assert.ok(!s.alerts().some((line) => /waiting for you/.test(line)), 'the assistant answered, so nobody is called');

  // The same text again counts from the start, and ends by itself after three hours.
  for (let i = 0; i < 4; i++) await s.write(ANN, 'hello');
  const before = replies(s).length;
  s.clock.advance(STOP_ENDS_MS - 1);
  await s.write(ANN, 'hello');
  assert.equal(replies(s).length, before);
  s.clock.advance(1);
  await s.write(ANN, 'hello');
  assert.equal(replies(s).length, before + 1);
});

test('while the hourly limit lasts, other messages reach the owner, wishes in any case', async (t) => {
  const s = await startShop(t);
  await s.visitor().form();
  for (let i = 0; i <= REPLIES_PER_HOUR; i++) await s.write(ANN, question(i));
  const told = replies(s).length;
  let seen = s.alerts().length;
  const news = async (/** @type {string} */ text) => {
    await s.write(ANN, text);
    const all = s.outbox({ purpose: 'owner_alert' });
    return all.slice(seen, seen = all.length).map((m) => m.body.split('\n').at(-2));
  };
  assert.deepEqual(await news(question(REPLIES_PER_HOUR)), [], 'the text that brought the stop');
  assert.deepEqual(await news('My table arrived broken'), ['"My table arrived broken"']);
  assert.deepEqual(await news('Two legs are off'), [], 'at most one in ten minutes');
  assert.deepEqual(await news('I need to talk to a person'), ['"I need to talk to a person"']);
  assert.deepEqual(await news('I would like to order 20 more tables'), ['"I would like to order 20 more tables"']);
  s.clock.advance(10 * MINUTE);
  assert.deepEqual(await news('Anybody there?'), ['"Anybody there?"']);
  assert.equal(replies(s).length, told, 'the limit is still in force');
  s.clock.advance(HOUR);
  await s.write(ANN, 'Do you deliver?');
  assert.equal(replies(s).at(-1), 'Yes, within 50 miles.');
});

test('a chat that somebody of the team took over does not go back to the assistant by itself', async (t) => {
  const s = await startShop(t);
  await s.visitor().form();
  let id = 0;
  for (let i = 0; i < SAME_TEXTS; i++) id = Number((await s.write(ANN, 'hello?')).conversationId);
  await s.write(OWNER, `ai off ${id}`);
  const before = replies(s).length;
  await s.write(ANN, 'Do you deliver?');
  s.clock.advance(STOP_ENDS_MS);
  await s.write(ANN, 'Do you deliver at all?');
  assert.equal(replies(s).length, before);
  assert.equal(s.chat.getConversation(id).mode, 'human');
});

test('a program that never writes the same text twice gets no more than the replies of a day', async (t) => {
  const s = await startShop(t);
  await s.visitor().form();
  for (let i = 0; i < 24 * 12; i++) {
    await s.write(ANN, question(i));
    s.clock.advance(5 * MINUTE);
  }
  assert.ok(replies(s).length <= REPLIES_PER_DAY + 1, String(replies(s).length));
});

test('"start" works after "stop" although the assistant is off, and a program cannot play with the two', async (t) => {
  const s = await startShop(t);
  const { orderCode } = (await s.visitor().form({ kind: 'order' })).json;
  const consent = () => s.customers.getByPhone(`+${ANN}`).wa_opt_in;
  const { conversationId: id } = await s.write(ANN, 'talk to a person');
  await s.write(ANN, 'stop');
  assert.equal(consent(), 0);
  await s.write(ANN, 'start');
  assert.match(replies(s).at(-1), /^Done: .* will send you updates here again/);
  assert.equal(consent(), 1);
  assert.equal(s.chat.getConversation(id).mode, 'human', 'the team still has the chat');
  s.orders.setStatus(s.orders.getOrderByCode(orderCode).id, 'ready');
  assert.match(s.outbox({ purpose: 'customer_update' }).at(-1).body, /is ready/);

  for (let i = 0; i < 20; i++) await s.write(ANN, i % 2 ? 'start' : 'stop');
  assert.equal(replies(s).filter((text) => text.startsWith('Done: ')).length, CONSENT_ANSWERS_PER_DAY);
  assert.equal(consent(), 1, 'the wish itself is always carried out');
  await s.write(ANN, 'stop');
  assert.equal(consent(), 0);
});

/* ------------------------------------------------------------------------------------------- stop */

test('plain sentences that ask for no more messages are an opt-out', () => {
  for (const text of ['stop', 'STOP!!!', 'stop please', 'Stop contacting me', 'stop messaging me', 'Stop texting me!!',
    'Stop spamming me', 'Please remove me', 'Please remove me from your list',
    'remove me from the list', 'do not message me again', "Don't text me any more", 'Don’t write to me anymore',
    'do not contact me', 'No more messages', 'no more messages please', 'Can you please stop messaging me?',
    'Stop contacting me. I am not interested.', 'unsubscribe me', "I don't want any more messages from you"]) {
    assert.equal(detectIntent(text, { channel: 'whatsapp' }).intent, 'opt_out', text);
  }
  for (const text of ["Don't write to me before Friday", 'leave me alone', 'How do I stop these messages?',
    "Don't call me", 'stop calling me']) {
    assert.equal(detectIntent(text, { channel: 'whatsapp' }).intent, 'stop_unclear', text);
  }
  for (const text of ['Can I stop by tomorrow?', 'When does the bus stop?', 'How long does it take me to get there?',
    'Please stop my order ABCD-2345', 'Do you have a door stop?', 'I want to remove a table from my order']) {
    assert.doesNotMatch(detectIntent(text, { channel: 'whatsapp' }).intent, /opt_out|stop/, text);
  }
});

test('whoever asks to be left alone gets no more updates; unclear wording is told how', async (t) => {
  const s = await startShop(t);
  const { orderCode } = (await s.visitor().form({ kind: 'order' })).json;
  const consent = () => s.customers.getByPhone(`+${ANN}`).wa_opt_in;
  await s.write(ANN, 'How can I stop these messages?');
  assert.match(replies(s).at(-1), /^Send STOP to end all updates\./);
  assert.equal(consent(), 1);
  await s.write(ANN, 'Please remove me from your list');
  assert.match(replies(s).at(-1), /^Done: Oak & Co will not send you any more updates/);
  assert.equal(consent(), 0);
  const before = s.outbox({ purpose: 'customer_update' }).length;
  s.orders.setStatus(s.orders.getOrderByCode(orderCode).id, 'ready');
  assert.equal(s.outbox({ purpose: 'customer_update' }).length, before);
});

test('questions and requests about calls never end the updates; further wordings of "stop" do', () => {
  const intent = (/** @type {string} */ text) => detectIntent(text, { channel: 'whatsapp' }).intent;
  for (const text of ['No more updates?', 'So no more updates?', 'no more messages from you?', 'So no more texts?',
    'Please stop calling me. WhatsApp is fine.', 'Stop calling me! Text me here instead.',
    'No more updates? When will my order arrive?', 'Do not text me. Email me the invoice please',
    "i don't want updates. just the date please", 'Stop texting me! Use WhatsApp.', 'Stop. When will my table arrive?',
    'You stop sending updates?']) {
    assert.equal(intent(text), 'stop_unclear', text);
  }
  for (const text of ['Ok thanks. Please stop', 'ok thanks, please stop', 'Stop.', 'please stop', '🛑 stop', 'stop 🙏',
    '👎 please stop 👎', 'I no longer want to receive these messages', 'I do not want to hear from you',
    "I don't want to hear from you any more", 'Please delete my number', 'Stop sending me whatsapp messages',
    'please stop sending me messages about my order', 'Can you stop messaging me?', 'Could you please stop texting me?',
    'Stop the updates', 'Stop messaging me. I never signed up for texts.', 'Hi\nstop']) {
    assert.equal(intent(text), 'opt_out', text);
  }
  for (const text of ['The order is wrong. Please stop the production.', 'Stop it. Where is my order?',
    'Please stop my order', 'Is there a bus stop?']) {
    assert.notEqual(intent(text), 'opt_out', text);
  }
  assert.equal(detectIntent('start 🙏', { channel: 'whatsapp' }).intent, 'opt_in');
});

test('a question next to a doubtful "stop" is answered, and the updates go on', async (t) => {
  const s = await startShop(t);
  const { orderCode } = (await s.visitor().form({ kind: 'order' })).json;
  await s.write(ANN, 'Please no more messages? Do you deliver?');
  assert.match(replies(s).at(-1), /^Yes, within 50 miles\.\n\nSend STOP to end all updates\.$/);
  await s.write(ANN, 'No more updates? When will my order arrive?');
  assert.match(replies(s).at(-1), /tracking code[^]*\n\nSend STOP to end all updates\.$/);
  assert.equal(s.customers.getByPhone(`+${ANN}`).wa_opt_in, 1);
  s.orders.setStatus(s.orders.getOrderByCode(orderCode).id, 'ready');
  assert.match(s.outbox({ purpose: 'customer_update' }).at(-1).body, /is ready/);
});
