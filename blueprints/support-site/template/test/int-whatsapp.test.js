// @ts-check
/** Journeys on WhatsApp in demo mode: customers, strangers, opt-out, hand-off, owner commands (SPEC §7, §8). */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { OWNER, startShop } from './fake-graph-api.js';

const ANN = '15550100200';
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/** @param {Awaited<ReturnType<typeof startShop>>} s @param {Record<string, any>} [contact] */
function addOrder(s, contact = { name: 'Ann Lee', email: 'ann@x.example' }) {
  const customer = s.customers.upsertByContact({ source: 'admin', ...contact });
  const order = s.orders.createOrder({ customerId: customer.id, title: 'Oak table', by: 'admin' });
  return { customer, order, code: s.orders.formatCode(order.code) };
}

test('an unknown number is stored and shown in the inbox, but not answered', async (t) => {
  const s = await startShop(t);
  const result = await s.write(ANN, 'Dinner tonight?', 'Annie');
  assert.deepEqual([result.route, result.answered], ['customer', false]);
  await s.write(ANN, 'I want to order a table');
  const { items, total } = s.chat.listConversations({ channel: 'whatsapp' });
  assert.equal(total, 1);
  assert.deepEqual([items[0].customer_name, items[0].wa_phone, items[0].unread_admin, items[0].last_message.body],
    ['Annie', ANN, 2, 'I want to order a table']);
  assert.deepEqual(s.chat.listMessages(items[0].id).map((/** @type {any} */ m) => m.sender), ['customer', 'customer']);
  assert.deepEqual([s.eventsOf('chat.started').length, s.eventsOf('chat.message').length], [1, 2]);
  assert.equal(s.count('interests'), 0);
  assert.deepEqual(s.alerts(), ['New chat #1 on WhatsApp']);
  assert.deepEqual(s.outbox({ purpose: 'chat_reply' }), []);

  // The owner answers from the inbox: the message leaves, and from now on a person is in charge.
  const message = await s.chat.sendAdminMessage(items[0].id, 'Wrong number?', { adminId: 1 });
  await s.whatsapp.processOutbox();
  const [sent] = s.outbox({ purpose: 'chat_reply' });
  assert.deepEqual([sent.id, sent.phone, sent.body, sent.status, sent.conversation_id],
    [message.meta.waMessageId, ANN, 'Wrong number?', 'simulated', items[0].id]);
  assert.deepEqual([s.chat.getConversation(items[0].id).mode, s.chat.getConversation(items[0].id).unread_admin],
    ['human', 0]);
});

test('a customer of the web form is answered by the same engine and stays one customer', async (t) => {
  const s = await startShop(t);
  await s.visitor().form({ kind: 'quote' });
  const result = await s.write(ANN, 'Do you deliver?', 'Annie');
  assert.equal(result.answered, true);
  await s.write(ANN, 'I want to order a desk');
  assert.match(s.outbox({ purpose: 'chat_reply' }).at(-1).body, /passed your request to our team/);
  await s.whatsapp.processOutbox();
  assert.equal(s.outbox({ purpose: 'chat_reply' })[0].body, 'Yes, within 50 miles.');
  assert.ok(s.outbox().every((m) => m.status === 'simulated'));
  assert.deepEqual([s.count('customers'), s.customers.getByPhone(`+${ANN}`).name], [1, 'Ann Lee']);
  assert.deepEqual(s.orders.listInterests().items.map((/** @type {any} */ i) => [i.kind, i.source_channel]),
    [['order', 'whatsapp'], ['quote', 'web_form']]);
  assert.deepEqual(s.alerts(),
    ['New quote request from Ann Lee', 'New chat #1 on WhatsApp', 'New order request from Ann Lee']);
  assert.deepEqual(s.site.errors(), []);
});

test('one person with two spellings of the number is one customer, whichever comes first', async (t) => {
  for (const [typed, reported] of [['+54 11 2345 6789', '5491123456789'], ['+5215512345678', '525512345678'],
    ['+55 11 91234 5678', '551112345678'], ['+55 11 98765 4321', '551187654321']]) {
    const s = await startShop(t);
    const mobile = typed !== '+55 11 91234 5678'; // 1234 5678 was never a mobile number without its ninth digit
    await s.visitor().form({ phone: typed });
    const { conversationId } = await s.write(reported, 'Do you deliver?');
    assert.equal(s.count('customers'), mobile ? 1 : 2, typed);
    if (!mobile) continue;
    const [customer] = s.customers.find().items;
    assert.equal(s.chat.getConversation(conversationId).customer_id, customer.id);
    assert.equal(s.customers.getByPhone(`+${reported}`).id, customer.id);
    await s.visitor().form({ phone: `+${reported}` });
    assert.deepEqual([s.count('customers'), s.customers.get(customer.id).notes], [1, '']);
    assert.throws(() => s.customers.update(s.customers.upsertByContact({ email: 'b@x.example' }).id,
      { phone: `+${reported}` }), { status: 409 });
    await s.write(reported, 'stop');
    assert.equal(s.customers.get(customer.id).wa_opt_in, 0, 'and one consent');

    const other = await startShop(t);
    await other.write(reported, 'Hello');
    await other.visitor().form({ phone: typed });
    assert.equal(other.count('customers'), 1);
  }
});

test('an order code links the number: the earlier chat moves to the customer of the order', async (t) => {
  const s = await startShop(t);
  const before = await s.write(ANN, 'Hello?', 'Annie');
  const shell = s.chat.getConversation(before.conversationId).customer_id;
  const { customer, order, code } = addOrder(s);
  assert.notEqual(shell, customer.id);
  const updates = () => s.outbox({ purpose: 'customer_update' });
  assert.deepEqual(updates(), [], 'no number yet');

  const result = await s.write(ANN, `Hi Oak & Co! I just placed the order ${code} on your website.`, 'Annie');
  assert.deepEqual([result.conversationId, result.answered], [before.conversationId, true]);
  const linked = s.customers.get(customer.id);
  assert.deepEqual([linked.phone, linked.wa_opt_in, linked.name], [ANN, 1, 'Ann Lee']);
  assert.equal(s.chat.getConversation(before.conversationId).customer_id, customer.id);
  assert.equal(s.customers.get(shell), null, 'no empty record is left behind');
  assert.equal(s.count('customers'), 1);
  const [answer] = s.outbox({ purpose: 'chat_reply' });
  assert.match(answer.body, new RegExp(`Order ${code} \\(Oak table\\): Order received`));
  assert.deepEqual(s.customers.timeline(customer.id).filter((/** @type {any} */ e) => e.type === 'message').length, 3);

  s.orders.setStatus(order.id, 'ready');
  assert.deepEqual(updates().map((m) => [m.phone, m.related_id]), [[ANN, order.id]]);
});

test('a chat follows its number when the admin gives the number to another customer', async (t) => {
  const s = await startShop(t);
  await s.visitor().form();
  const { conversationId } = await s.write(ANN, 'Do you deliver?');
  const old = s.customers.getByPhone(`+${ANN}`);
  s.customers.update(old.id, { phone: null });
  const { id } = s.customers.upsertByContact({ name: 'Ben', phone: `+${ANN}`, source: 'admin' });
  assert.equal((await s.write(ANN, 'stop')).conversationId, conversationId);
  assert.equal(s.chat.getConversation(conversationId).customer_id, id);
  assert.equal(s.customers.exportData(old.id).conversations.length, 0);
});

test('codes without a digit, one in eleven, work in the message the site prepares', async (t) => {
  const s = await startShop(t);
  const { orderCode, whatsappLink } = (await s.visitor().form({ kind: 'order', phone: '', email: 'ann@x.example' })).json;
  s.db.run("UPDATE orders SET code = 'SXXWMGJD'");
  const text = decodeURIComponent(whatsappLink.split('text=')[1]).replace(orderCode, 'SXXW-MGJD');
  await s.write(ANN, text);
  assert.match(s.outbox({ purpose: 'chat_reply' })[0].body, /^Order SXXW-MGJD \(Tables\): Order received/);
  assert.equal(s.customers.getByPhone(`+${ANN}`).email, 'ann@x.example');
  const web = s.visitor();
  assert.match((await web.say('Hello, it is about SXXW-MGJD'))[0], /^Order SXXW-MGJD/);
  assert.doesNotMatch((await web.say('Hello, it is about a DATABASE'))[0], /tracking code|Order /);
});

test('the code of an order never gives away somebody else’s number or consent', async (t) => {
  const s = await startShop(t);
  const { customer, code } = addOrder(s, { name: 'Ann Lee', phone: '+1 555 010 0999' });
  await s.write(ANN, `Where is my order ${code}?`);
  assert.deepEqual([s.customers.get(customer.id).phone, s.customers.get(customer.id).wa_opt_in], ['15550100999', 0]);
  assert.notEqual(s.customers.getByPhone(`+${ANN}`).id, customer.id);

  await s.visitor().form({ phone: '+1 555 010 0300', name: 'Ben' });
  const second = addOrder(s, { name: 'Cat', email: 'cat@x.example' });
  await s.write('15550100300', second.code);
  assert.equal(s.customers.get(second.customer.id).phone, null);
  assert.equal(s.customers.getByPhone('+15550100300').name, 'Ben');
});

test('a person known only by a WhatsApp user id is linked by the code, too', async (t) => {
  const s = await startShop(t);
  const { customer, order, code } = addOrder(s);
  const receive = (/** @type {string} */ text) => s.whatsapp.handleInbound({ userId: 'US.77', text, name: 'annie' });
  const first = await receive('Hi');
  assert.equal(first.answered, false);
  assert.equal((await receive(`My order: ${code}`)).answered, true);
  const linked = s.customers.get(customer.id);
  assert.deepEqual([linked.wa_user_id, linked.phone, linked.wa_opt_in, s.count('customers')], ['US.77', null, 1, 1]);
  assert.equal(s.chat.getConversation(first.conversationId).customer_id, customer.id);
  s.orders.setStatus(order.id, 'ready');
  assert.equal(s.outbox({ purpose: 'customer_update' })[0].wa_user_id, 'US.77');
});

test('stop is confirmed once, also while a person answers, and ends the updates', async (t) => {
  const s = await startShop(t);
  const { orderCode } = (await s.visitor().form({ kind: 'order' })).json;
  const { id } = s.orders.getOrderByCode(orderCode);
  await s.whatsapp.processOutbox();
  await s.write(ANN, 'talk to a person');
  await s.write(ANN, 'STOP');
  await s.write(ANN, 'stop');
  const replies = () => s.outbox({ purpose: 'chat_reply' }).map((m) => m.body);
  assert.deepEqual(replies(), ['A colleague is coming.',
    'Done: Oak & Co will not send you any more updates here. You can still write to us, and "start" switches '
      + 'them on again.']);
  assert.equal(s.customers.getByPhone(`+${ANN}`).wa_opt_in, 0);
  const before = s.outbox({ purpose: 'customer_update' }).length;
  s.orders.setStatus(id, 'ready');
  assert.equal(s.outbox({ purpose: 'customer_update' }).length, before);

  // A message that was waiting already is held back as well.
  s.customers.update(s.customers.getByPhone(`+${ANN}`).id, { waOptIn: true });
  const waiting = s.whatsapp.enqueue({ to: `+${ANN}`, text: 'x', purpose: 'customer_update' });
  s.customers.update(s.customers.getByPhone(`+${ANN}`).id, { waOptIn: false });
  await s.whatsapp.processOutbox();
  assert.equal(s.outbox().find((m) => m.id === waiting.id)?.status, 'failed');
});

test('after stop a tracking code is answered but switches nothing on; only start does', async (t) => {
  const s = await startShop(t);
  const { orderCode } = (await s.visitor().form({ kind: 'order' })).json;
  const { id } = s.orders.getOrderByCode(orderCode);
  const ann = () => s.customers.getByPhone(`+${ANN}`);
  const updates = () => s.outbox({ purpose: 'customer_update' }).length;
  await s.write(ANN, 'stop');
  assert.deepEqual([ann().wa_opt_in, ann().wa_opt_in_at, typeof ann().wa_opt_out_at], [0, null, 'number']);

  // Asking about the order still works: the person wrote first, and the answer goes to them.
  await s.write(ANN, `Where is ${orderCode}?`);
  assert.match(s.outbox({ purpose: 'chat_reply' }).at(-1).body, new RegExp(`^Order ${orderCode}`));
  assert.equal(ann().wa_opt_in, 0, 'a tracking code is no consent');
  const before = updates();
  s.orders.setStatus(id, 'confirmed');
  assert.equal(updates(), before);

  await s.write(ANN, 'start');
  assert.match(s.outbox({ purpose: 'chat_reply' }).at(-1).body, /will send you updates here again/);
  assert.deepEqual([ann().wa_opt_in, ann().wa_opt_out_at], [1, null]);
  s.orders.setStatus(id, 'ready');
  assert.equal(updates(), before + 1);

  // Anybody can type this number into a form, so the consent box there does not take the stop back.
  await s.write(ANN, 'STOP');
  const count = updates();
  await s.visitor().form({ kind: 'quote' });
  assert.deepEqual([ann().wa_opt_in, typeof ann().wa_opt_out_at, s.count('customers')], [0, 'number', 1]);
  assert.equal(updates(), count, 'not even a confirmation');
  assert.deepEqual(s.site.errors(), []);
});

test('a stranger who wrote stop and later proves an order is linked to it without being subscribed', async (t) => {
  const s = await startShop(t);
  const { customer, order, code } = addOrder(s);
  await s.write(ANN, 'stop', 'Annie');
  const shell = s.customers.getByPhone(`+${ANN}`);
  assert.equal(typeof shell.wa_opt_out_at, 'number');
  await s.write(ANN, `It is about ${code}`);
  const linked = s.customers.get(customer.id);
  assert.deepEqual([linked.phone, linked.wa_opt_in, linked.wa_opt_out_at, s.count('customers')],
    [ANN, 0, shell.wa_opt_out_at, 1]);
  s.orders.setStatus(order.id, 'ready');
  assert.equal(s.outbox({ purpose: 'customer_update' }).length, 0);

  // What the admin records is the owner's own statement and wins.
  s.customers.update(customer.id, { waOptIn: true });
  assert.equal(s.customers.get(customer.id).wa_opt_out_at, null);
  s.customers.update(customer.id, { name: 'Ann L.', waOptIn: false });
  assert.equal(typeof s.customers.get(customer.id).wa_opt_out_at, 'number', 'switched off by hand: remembered too');
});

test('hand-off: silence, one alert, a reminder every ten minutes, and the answer of the team arrives', async (t) => {
  const s = await startShop(t);
  await s.visitor().form();
  const { conversationId: id } = await s.write(ANN, 'Do you deliver?');
  const seen = s.alerts().length;
  await s.write(ANN, 'I want to talk to a person');
  const conversation = s.chat.getConversation(id);
  assert.deepEqual([conversation.mode, conversation.status], ['human', 'pending_human']);
  const alerts = () => s.alerts().slice(seen);
  assert.deepEqual(alerts(), [`Someone wants a person in chat #${id} on WhatsApp`]);

  await s.write(ANN, 'My table is broken');
  assert.equal(alerts().length, 1, 'the owner was told a moment ago');
  s.clock.advance(MINUTE);
  await s.write(ANN, 'Are you there?');
  const reminder = `New message in chat #${id} on WhatsApp, waiting for you`;
  assert.deepEqual(alerts().slice(1), [reminder]);
  for (const minutes of [1, 5, 3]) {
    s.clock.advance(minutes * MINUTE);
    await s.write(ANN, 'Hello?');
  }
  assert.equal(alerts().length, 2);
  s.clock.advance(MINUTE);
  await s.write(ANN, 'Hello??');
  assert.deepEqual(alerts().slice(1), [reminder, reminder]);
  for (const row of s.outbox({ purpose: 'owner_alert' }).slice(seen)) {
    assert.deepEqual([row.phone, row.related_type, row.related_id], [OWNER, 'conversation', id]);
  }

  await s.chat.sendAdminMessage(id, 'We will fix it.', { adminId: 1 });
  await s.whatsapp.processOutbox();
  const last = s.outbox({ purpose: 'chat_reply' }).at(-1);
  assert.deepEqual([last.phone, last.body, last.status], [ANN, 'We will fix it.', 'simulated']);
  assert.equal(s.chat.getConversation(id).status, 'open');
  assert.deepEqual(s.site.errors(), []);
});

test('pictures are kept for the team and answered once', async (t) => {
  const s = await startShop(t);
  await s.visitor().form();
  const send = () => s.whatsapp.handleInbound({ from: ANN, text: 'like this', kind: 'image' });
  const { conversationId } = await send();
  await send();
  assert.deepEqual(s.chat.listMessages(conversationId).map((/** @type {any} */ m) => [m.sender, m.body.slice(0, 17)]), [
    ['customer', '[image] like this'], ['bot', 'Sorry, I can only'], ['customer', '[image] like this'],
  ]);
  assert.equal(s.outbox({ purpose: 'chat_reply' }).length, 1);
});

test('a closed chat goes on in a new one of the same customer', async (t) => {
  const s = await startShop(t);
  await s.visitor().form();
  const first = await s.write(ANN, 'Do you deliver?');
  s.chat.setStatus(first.conversationId, 'closed');
  const second = await s.write(ANN, 'Do you deliver?');
  assert.notEqual(second.conversationId, first.conversationId);
  assert.equal(second.answered, true);
  const ids = s.chat.listConversations().items.map((/** @type {any} */ c) => c.customer_id);
  assert.equal(new Set(ids).size, 1);
  assert.equal(s.eventsOf('chat.started').length, 2);
});

test('the owner runs the shop from WhatsApp', async (t) => {
  const s = await startShop(t);
  const ann = s.visitor();
  await ann.open();
  const stream = await ann.stream();
  await ann.say('Do you deliver?');
  const { orderCode } = (await ann.form({ kind: 'order' })).json;
  await s.visitor().form({ name: 'Ben Ode', phone: '+1 555 010 0300', kind: 'quote', offeringKey: 'desk' });
  /** Answer to a command. @param {string} text */
  const command = async (text) => {
    const result = await s.write(OWNER, text);
    assert.deepEqual([result.route, result.answered, result.conversationId], ['owner', true, null]);
    return s.outbox({ phone: OWNER }).at(-1).body;
  };
  const [chats, customers] = [s.count('conversations'), s.count('customers')];

  assert.equal(await command('orders'), `Open orders: 1\n${orderCode} Order received – Tables, Ann Lee`);
  assert.match(await command('Leads'), /^New enquiries: 1\n#2 Ben Ode, \+15550100300 – Desks$/);
  const updates = () => s.outbox({ purpose: 'customer_update', phone: `+${ANN}` });
  const before = updates().length;
  assert.equal(await command(`status ${orderCode.replace('-', '').toLowerCase()} in p Wood is here`),
    `Order ${orderCode} is now: In progress.\nNote: Wood is here`);
  assert.equal(updates().length, before + 1);
  assert.match(updates().at(-1).body, new RegExp(`working on your order ${orderCode}\\.\\nWood is here\\n`));
  const { id } = s.orders.getOrderByCode(orderCode);
  assert.equal(s.orders.listEvents(id).at(-1).created_by, 'owner_whatsapp');
  assert.match(await command('status ABCD-2345 ready'), /^There is no order ABCD-2345/);
  assert.match(await command(`status ${orderCode} flying`), /is not a stage/);

  assert.match(await command('reply 1 Yes, on Fridays.'), /^Your reply was added to chat 1\./);
  const pushed = await stream.waitFor((e) => e.data.sender === 'admin');
  assert.equal(pushed.data.body, 'Yes, on Fridays.');
  assert.deepEqual(await ann.say('Do you deliver?'), [], 'a person is in charge');
  assert.equal(await command('ai on 1'), 'Automatic replies are on in chat 1.');
  assert.deepEqual(await ann.say('Do you deliver?'), ['Yes, within 50 miles.']);
  assert.equal(await command('ai off 1'), 'Automatic replies are off in chat 1.');
  assert.deepEqual(await ann.say('Do you deliver?'), []);
  assert.match(await command('reply 99 Hi'), /no chat 99/);
  assert.match(await command('stop'), /^Commands:/);

  assert.deepEqual([s.count('conversations'), s.count('customers')], [chats, customers], 'commands are no chat');
  assert.deepEqual(s.site.errors(), []);
});

test('the owner reaches a WhatsApp customer with reply, and a second hand-off after "ai on" is news', async (t) => {
  const s = await startShop(t);
  await s.visitor().form();
  const { conversationId: id } = await s.write(ANN, 'talk to a person');
  await s.write(OWNER, `reply ${id} Here I am`);
  assert.deepEqual(s.outbox({ purpose: 'chat_reply' }).map((m) => [m.phone, m.body]).at(-1), [ANN, 'Here I am']);
  await s.write(OWNER, `ai on ${id}`);
  s.clock.advance(DAY);
  await s.write(ANN, 'I need a person again, talk to a person');
  assert.equal(s.alerts().filter((line) => line.startsWith('Someone wants a person')).length, 2);
});

test('texts of strangers stay text: SQL, markup and huge messages change nothing', async (t) => {
  const s = await startShop(t, { env: { WA_AUTOREPLY: 'all' } });
  const nasty = ["'); DROP TABLE customers; --", '<img src=x onerror=alert(1)>', '%s %n {code} ${1}', '\u202egnp.exe',
    '😀'.repeat(6000), 'reply 1 hi', '__proto__'];
  for (const text of nasty) {
    s.clock.advance(MINUTE);
    assert.equal((await s.write(ANN, text, `<b>${text.slice(0, 40)}</b>`)).route, 'customer');
  }
  await s.drain();
  assert.equal(s.chat.listMessages(1).filter((/** @type {any} */ m) => m.direction === 'in').length, nasty.length);
  assert.equal(s.count('customers'), 1);
  assert.deepEqual(s.site.errors(), []);
});
