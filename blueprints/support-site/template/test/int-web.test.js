// @ts-check
/** Journeys of a visitor on the web site, through all modules (SPEC §4–§7, §14). */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createChatService } from '../src/chat/engine.js';
import { SHOP_CONFIG, startShop } from './fake-graph-api.js';

const PHONE = '15550100200';
const MINUTE = 60_000;
const AI_ENV = { AI_BASE_URL: 'http://ai.test/v1', AI_MODEL: 'm' };

/** @param {unknown} content */
const completion = (content) => new Response(JSON.stringify({
  choices: [{ message: { content: typeof content === 'string' ? content : JSON.stringify(content) } }],
}));

test('visit → greeting → answer → wish → contact: one lead, one alert, one confirmation', async (t) => {
  const s = await startShop(t);
  const ann = s.visitor();
  assert.deepEqual((await ann.visit()).json, { isNew: true, chatEnabled: true });
  assert.deepEqual((await ann.visit('/track')).json, { isNew: false, chatEnabled: true });
  assert.equal(s.eventsOf('visitor.new').length, 1);

  const opened = (await ann.open()).json;
  assert.deepEqual(opened.messages.map((/** @type {any} */ m) => [m.sender, m.body]), [['bot', 'Welcome!']]);
  const stream = await ann.stream();
  assert.deepEqual(s.alerts(), [], 'opening the chat is no news');

  assert.deepEqual(await ann.say('Do you deliver?'), ['Yes, within 50 miles.']);
  assert.equal((await stream.waitFor('message')).data.body, 'Yes, within 50 miles.');
  assert.deepEqual(s.alerts(), ['New chat #1']);

  const [question] = await ann.say('I want to order a table');
  assert.match(question, /from \$100[^]*Would you like us to follow up\?[^]*I agree to be contacted/);
  assert.equal(s.count('interests') + s.count('customers'), 0, 'nothing is stored before the visitor gives details');

  const [thanks] = await ann.say('Anna Lee, +1 555 010 0200');
  assert.match(thanks, /^Thank you, Anna Lee! I've passed your request about "Tables" to our team\./);
  assert.equal((await stream.waitFor((e) => /Thank you/.test(e.data.body))).data.sender, 'bot');

  const customer = s.customers.getByPhone(`+${PHONE}`);
  assert.deepEqual([customer.name, customer.source], ['Anna Lee', 'web_chat']);
  const { items: [lead], total } = s.orders.listInterests();
  assert.deepEqual([lead.contact_consent, customer.wa_opt_in], [1, 0], 'the consent belongs to this request');
  assert.equal(total, 1);
  assert.deepEqual(
    [lead.customer_id, lead.visitor_id, lead.conversation_id, lead.kind, lead.offering_key, lead.source_channel],
    [customer.id, ann.id(), opened.conversation.id, 'order', 'table', 'web_chat'],
  );
  const chat = s.chat.getConversation(opened.conversation.id);
  assert.deepEqual([chat.customer_id, chat.state.awaiting, chat.state.pendingInterest], [customer.id, null, null]);
  assert.equal(s.visitors.get(ann.id()).customer_id, customer.id);

  // Saying it again is neither a second lead nor a second alert.
  assert.equal((await ann.say('I want to order a table')).length, 1);
  assert.equal(s.count('interests'), 1);
  assert.equal(s.eventsOf('interest.created').length, 1);
  assert.deepEqual(s.alerts(), ['New chat #1', 'New order request from Anna Lee']);
  const [confirmation, ...others] = s.outbox({ purpose: 'customer_update' });
  assert.deepEqual([confirmation.phone, others.length], [PHONE, 0]);
  assert.match(confirmation.body, /^Hi Anna Lee, thank you for contacting Oak & Co/);
  await s.whatsapp.processOutbox();
  assert.ok(s.outbox().every((m) => m.status === 'simulated'));
  assert.equal(s.eventsOf('chat.started').length, 1);
  assert.deepEqual(s.site.errors(), []);
});

test('an e-mail address or a number without the consent text brings no WhatsApp message', async (t) => {
  const s = await startShop(t);
  const [byMail, unasked] = [s.visitor(), s.visitor()];
  await byMail.say('I want to order a desk');
  assert.match((await byMail.say('ben@example.com'))[0], /at ben@example\.com/);
  await unasked.say('I want to buy a table, my number is +1 555 010 0299');
  assert.equal(s.count('interests'), 2);
  assert.equal(s.eventsOf('interest.created').length, 2);
  assert.equal(s.alerts().filter((line) => line.startsWith('New order request')).length, 2);
  assert.deepEqual(s.outbox({ purpose: 'customer_update' }), []);
});

test('the model answers and reports the wish; the rest is the same as with the rules', async (t) => {
  /** @type {any[]} */
  const asked = [];
  const s = await startShop(t, {
    env: AI_ENV,
    fetch: /** @type {any} */ (async (/** @type {string} */ url, /** @type {any} */ init) => {
      asked.push({ url, body: JSON.parse(init.body) });
      return completion(asked.length === 1 ? { reply: 'We do.', interest: null, needsHuman: false } : {
        reply: 'A lovely idea.', needsHuman: false,
        interest: { offeringKey: 'desk', summary: 'Standing desk in walnut' },
      });
    }),
  });
  const ann = s.visitor();
  await ann.open();
  const stream = await ann.stream();
  assert.deepEqual(await ann.say('Do you deliver?'), ['We do.']);
  assert.equal(asked[0].url, 'http://ai.test/v1/chat/completions');
  assert.match(asked[0].body.messages[0].content, /Yes, within 50 miles\./, 'the knowledge base is in the prompt');
  assert.match((await ann.say('Could you make something for standing work?'))[0], /^A lovely idea\.\n\nWould you like/);
  await ann.say('Anna, +1 555 010 0200');
  assert.equal(asked.length, 2, 'contact details never go to the model');
  const [lead] = s.orders.listInterests().items;
  assert.deepEqual([lead.kind, lead.offering_key, lead.message], ['inquiry', 'desk', 'Standing desk in walnut']);
  assert.deepEqual(s.alerts(), ['New chat #1', 'New enquiry from Anna']);
  assert.equal(s.outbox({ purpose: 'customer_update' }).length, 1);

  await stream.waitFor((e) => /Thank you, Anna/.test(e.data.body));
  assert.deepEqual(stream.events.map((e) => (e.event === 'typing' ? e.data.active : e.event)),
    [true, false, 'message', true, false, 'message', 'message']);
});

test('a model that is late, broken or talks nonsense never leaves the visitor without an answer', async (t) => {
  /** @type {(() => any)[]} */
  const answers = [
    () => new Promise(() => {}),
    () => completion('{"reply": '),
    () => completion(''),
  ];
  const s = await startShop(t, {
    env: AI_ENV,
    fetch: /** @type {any} */ (async () => answers.shift()?.()),
    setup(app) {
      const { close, ...service } = createChatService(app, { aiTimeoutMs: 40 });
      app.services.chat = service;
      app.onStop(close);
    },
  });
  const ann = s.visitor();
  assert.deepEqual(await ann.say('Do you deliver?'), ['Yes, within 50 miles.']);
  assert.match(s.chat.aiStatus().lastError, /did not answer within/);
  assert.match((await ann.say('I want to order a table'))[0], /from \$100[^]*follow up\?/);
  assert.match((await ann.say('Anna, +1 555 010 0200'))[0], /passed your request about "Tables"/);
  assert.deepEqual(await ann.say('What are your opening hours?'), ['Our opening hours: Mon-Fri 9-17.']);
  assert.equal(s.chat.aiStatus().consecutiveFailures, 3);
  assert.equal(s.count('interests'), 1);
  assert.deepEqual(s.site.errors(), []);
});

test('order form: one alert, one confirmation, then an update with every new stage', async (t) => {
  const s = await startShop(t);
  const ann = s.visitor();
  await ann.visit();
  const res = await ann.form({ kind: 'order', message: 'In oak', quantity: 2 });
  assert.equal(res.status, 200);
  const { orderCode, trackUrl, whatsappLink } = res.json;
  assert.equal(trackUrl, `https://oak.example/track?code=${orderCode}`);
  assert.match(decodeURIComponent(whatsappLink), new RegExp(orderCode));
  const order = s.orders.getOrderByCode(orderCode);
  assert.equal(orderCode, s.orders.formatCode(order.code));

  assert.deepEqual([s.eventsOf('interest.created').length, s.eventsOf('order.created').length], [1, 1]);
  assert.deepEqual(s.alerts(), [`New order ${orderCode}`]);
  const [alert] = s.outbox({ purpose: 'owner_alert' });
  assert.deepEqual([alert.related_type, alert.related_id], ['order', order.id]);
  assert.match(alert.body, /Customer: Ann Lee, \+15550100200/);
  const updates = () => s.outbox({ purpose: 'customer_update' }).map((m) => m.body);
  assert.deepEqual(updates(),
    [`Oak & Co\nWe have received your order ${orderCode}.\nTables\nTrack your order: ${trackUrl}`]);

  s.clock.advance(MINUTE);
  s.orders.setStatus(order.id, 'in_progress', { note: 'The wood is here', by: 'admin' });
  // Delivered; an update that still waits would hand its note on to the next one.
  for (let i = 0; i < 3; i++) await s.whatsapp.processOutbox();
  s.clock.advance(MINUTE);
  s.orders.setStatus(order.id, 'ready', { note: 'Shelf 7', isPublic: false, by: 'admin' });
  s.orders.setStatus(order.id, 'shipped', { notifyCustomer: false, by: 'admin' });
  assert.deepEqual(updates().slice(1), [
    `Oak & Co\nWe are working on your order ${orderCode}.\nThe wood is here\nTrack your order: ${trackUrl}`,
    `Oak & Co\nYour order ${orderCode} is ready.\nTrack your order: ${trackUrl}`,
  ]);
  assert.equal(s.alerts().length, 1);

  const track = (await ann.call('GET', `/api/orders/track?code=${orderCode.toLowerCase()}`)).json;
  assert.deepEqual([track.code, track.status, track.stageIndex, track.cancelled], [orderCode, 'shipped', 4, false]);
  assert.deepEqual(track.events.map((/** @type {any} */ e) => [e.label, e.note]), [
    ['On its way', ''], ['In progress', 'The wood is here'], ['Order received', ''],
  ]);
  assert.doesNotMatch(JSON.stringify({ ...track, code: '' }), /Ann|555|Shelf|In oak/); // the random code may hold 555
  assert.match((await ann.say(`Where is my order ${orderCode}?`))[0], /On its way\.\nLatest note: The wood is here/);
  assert.deepEqual(s.site.errors(), []);
});

test('the form answers the question for contact details that is open in the chat', async (t) => {
  const s = await startShop(t);
  const [same, other, idle] = [s.visitor(), s.visitor(), s.visitor()];
  await same.say('I want to order a table');
  await same.form({ kind: 'order' });
  await other.say('I want a quote for a desk');
  await other.form({ phone: '+1 555 010 0300', name: 'Ben Ode' });
  await idle.say('Do you deliver?');
  await idle.form({ phone: '+1 555 010 0400', name: 'Cat Ion' });

  const names = s.chat.listConversations().items.map((/** @type {any} */ c) => c.customer_name).sort();
  assert.deepEqual(names, ['Ann Lee', 'Ben Ode', 'Cat Ion'], 'the inbox shows at once who is writing');
  for (const { state } of s.chat.listConversations().items) {
    assert.deepEqual([state.awaiting, state.pendingInterest], [null, null]);
  }
  const leads = s.orders.listInterests().items.map((/** @type {any} */ i) => [i.customer_name, i.offering_key]);
  assert.deepEqual(leads.sort(), [
    ['Ann Lee', 'table'], ['Ben Ode', 'desk'], ['Ben Ode', 'table'], ['Cat Ion', 'table'],
  ], 'the same matter is one lead, a second one is not lost');
  assert.deepEqual(await same.say('What are your opening hours?'), ['Our opening hours: Mon-Fri 9-17.']);
});

test('without the owner’s number and with the switches off nothing is queued, and all is stored', async (t) => {
  const s = await startShop(t, {
    env: { OWNER_WHATSAPP: '' },
    config: { ...SHOP_CONFIG, notifications: { customer: { interestConfirmation: false, orderUpdates: false } } },
  });
  const ann = s.visitor();
  await ann.say('talk to a person');
  await ann.say('hello?');
  const { orderCode } = (await ann.form({ kind: 'order' })).json;
  s.orders.setStatus(s.orders.getOrderByCode(orderCode).id, 'ready');
  assert.deepEqual(s.outbox(), []);
  assert.deepEqual([s.count('orders'), s.count('interests'), s.count('messages')], [1, 1, 4]);
  assert.deepEqual(s.site.logs.filter((l) => l.level === 'warn' || l.level === 'error'), []);
});
