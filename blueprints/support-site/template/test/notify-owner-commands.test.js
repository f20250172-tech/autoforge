// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HELP_TEXT, parseOwnerCommand, resolveStage } from '../src/notify/owner-commands.js';
import { validationError } from '../src/util.js';
import { startTestApp } from './helpers.js';

const UNKNOWN = { command: 'unknown' };

test('parser: everything that is understood', () => {
  const cases = /** @type {[string, Record<string, any>][]} */ ([
    ['help', { command: 'help' }],
    ['HELP', { command: 'help' }],
    ['  Help  ', { command: 'help' }],
    ['/help', { command: 'help' }],
    ['help!', { command: 'help' }],
    ['help me', { command: 'help' }],
    ['orders', { command: 'orders' }],
    ['Orders.', { command: 'orders' }],
    ['\u200eorders\u200f', { command: 'orders' }],
    ['LEADS', { command: 'leads' }],
    ['leads\n', { command: 'leads' }],
    ['status ABCD-2345 ready', { command: 'status', code: 'ABCD2345', stageAndNote: 'ready' }],
    ['Status abcd2345 Ready', { command: 'status', code: 'ABCD2345', stageAndNote: 'Ready' }],
    ['status   #abcd-2345    3', { command: 'status', code: 'ABCD2345', stageAndNote: '3' }],
    ['status\u00a0ABCD-2345\u00a0ready', { command: 'status', code: 'ABCD2345', stageAndNote: 'ready' }],
    ['status abcd 2345 on its way', { command: 'status', code: 'ABCD2345', stageAndNote: 'on its way' }],
    ['status ABCD - 2345 ready', { command: 'status', code: 'ABCD2345', stageAndNote: 'ready' }],
    ['status ABCD–2345: ready', { command: 'status', code: 'ABCD2345', stageAndNote: 'ready' }],
    ['status ABCD-2345\nready\nline two', { command: 'status', code: 'ABCD2345', stageAndNote: 'ready\nline two' }],
    ['status ABCD-2345', { command: 'status', code: 'ABCD2345', stageAndNote: '' }],
    ['reply 12 We are open', { command: 'reply', conversationId: 12, text: 'We are open' }],
    ['REPLY #12: Hello', { command: 'reply', conversationId: 12, text: 'Hello' }],
    ['reply   7   two  spaces\nand a line', { command: 'reply', conversationId: 7, text: 'two  spaces\nand a line' }],
    ['reply 12 5', { command: 'reply', conversationId: 12, text: '5' }],
    ['ai on 12', { command: 'ai', on: true, conversationId: 12 }],
    ['AI Off #3', { command: 'ai', on: false, conversationId: 3 }],
    ['ai   on    12', { command: 'ai', on: true, conversationId: 12 }],
  ]);
  for (const [text, expected] of cases) assert.deepEqual(parseOwnerCommand(text), expected, JSON.stringify(text));
});

test('parser: known commands with unusable arguments say what is wrong', () => {
  const cases = /** @type {[string, string, RegExp][]} */ ([
    ['status', 'status', /^Use: status/],
    ['status ready', 'status', /"ready" is not an order code/],
    ['status ABCD-234 ready', 'status', /"ABCD-234" is not an order code/],
    ['status ABCD-0000 ready', 'status', /not an order code/],
    [`status ${'x'.repeat(5000)}`, 'status', /not an order code/],
    ['reply', 'reply', /^Use: reply/],
    ['reply 12', 'reply', /text of your reply is missing/],
    ['reply hello there', 'reply', /"hello" is not a chat number/],
    ['reply 0 x', 'reply', /not a chat number/],
    ['reply -1 x', 'reply', /not a chat number/],
    ['reply 1.5 x', 'reply', /not a chat number/],
    ['reply 99999999999999999999 x', 'reply', /not a chat number/],
    ['ai', 'ai', /^Use: ai on/],
    ['ai on', 'ai', /chat number is missing/],
    ['ai maybe 12', 'ai', /^Use: ai on/],
    ['ai on twelve', 'ai', /"twelve" is not a chat number/],
    ['ai on 12 13', 'ai', /^Use: ai on/],
  ]);
  for (const [text, name, problem] of cases) {
    const parsed = parseOwnerCommand(text);
    assert.equal(parsed.command, 'invalid', text);
    assert.ok(parsed.command === 'invalid' && parsed.name === name);
    assert.match(parsed.problem, problem);
  }
});

test('parser: everything else is unknown', () => {
  for (const text of ['', '   ', 'hi', 'orders are late today', 'leads?? where', 'helpful', 'statusABCD-2345', '12',
    '👍', 'constructor', 'please help', '//help', null, undefined, 5, {}]) {
    assert.deepEqual(parseOwnerCommand(text), UNKNOWN, JSON.stringify(text));
  }
});

const STAGES = [
  { key: 'received', label: 'Order received' }, { key: 'confirmed', label: 'Confirmed' },
  { key: 'in_progress', label: 'In progress' }, { key: 'ready', label: 'Ready' },
  { key: 'ready_ship', label: 'Ready to ship' }, { key: 'shipped', label: 'On its way' },
  { key: 'fini', label: 'Terminé' },
];

test('stage: key, label, beginning of the label or number, then the note', () => {
  const cases = /** @type {[string, string, string][]} */ ([
    ['received', 'received', ''],
    ['IN_PROGRESS', 'in_progress', ''],
    ['in progress', 'in_progress', ''],
    ['in-progress almost done', 'in_progress', 'almost done'],
    ['on its way', 'shipped', ''],
    ['On its way with the van', 'shipped', 'with the van'],
    ['on', 'shipped', ''],
    ['ord', 'received', ''],
    ['ready', 'ready', ''],
    ['ready on Monday', 'ready', 'on Monday'],
    ['ready to ship tomorrow', 'ready_ship', 'tomorrow'],
    ['shipped - left at 9:00', 'shipped', 'left at 9:00'],
    ['shipped: call me', 'shipped', 'call me'],
    ['1', 'received', ''],
    ['#4', 'ready', ''],
    ['3. two chairs', 'in_progress', 'two chairs'],
    ['termine', 'fini', ''],
    ['cancel', 'cancelled', ''],
    ['cancelled out of stock', 'cancelled', 'out of stock'],
    ['conf first line\nsecond line', 'confirmed', 'first line\nsecond line'],
    ['ready -5 degrees', 'ready', '-5 degrees'],
  ]);
  for (const [text, key, note] of cases) {
    const found = resolveStage(text, STAGES);
    assert.ok('stage' in found, `${text}: ${JSON.stringify(found)}`);
    assert.deepEqual([found.stage.key, found.note], [key, note], text);
  }
});

test('stage: ambiguous, unknown and missing ones are explained', () => {
  const cases = /** @type {[string, RegExp][]} */ ([
    ['c', /^Which stage do you mean: Confirmed, Cancelled\?/],
    ['r', /Order received, Ready, Ready to ship\?/],
    ['ready to go', /Ready, Ready to ship\?/], // "ready" + note, or a mistyped "ready to ship"?
    ['finished', /"finished" is not a stage\. Stages:\n1 Order received\n[\s\S]*\nor: cancelled$/],
    ['0', /There is no stage 0/],
    ['8', /There is no stage 8/],
    ['!!!', /"!!!" is not a stage/],
    ['', /The stage is missing/],
  ]);
  for (const [text, problem] of cases) {
    const found = resolveStage(text, STAGES);
    assert.ok('problem' in found, `${text}: ${JSON.stringify(found)}`);
    assert.match(found.problem, problem);
  }
});

/** App with fake orders and chat services. @param {import('node:test').TestContext} t */
async function setUp(t) {
  const site = await startTestApp({ clock: true, env: { PUBLIC_URL: 'https://shop.example' } });
  t.after(site.close);
  /** @type {any[][]} */
  const calls = [];
  /** @type {any[]} */
  const orders = [
    { id: 1, code: 'ABCD2345', title: 'Oak table', status: 'confirmed', customer_name: 'Jane', created_at: 10 },
    { id: 2, code: 'EFGH2345', title: 'Shelf', status: 'received', customer_name: '', created_at: 20 },
    { id: 3, code: 'JKMN2345', title: 'Old', status: 'delivered', customer_name: 'Bob', created_at: 5 },
    { id: 4, code: 'PQRS2345', title: 'Gone', status: 'cancelled', customer_name: 'Bob', created_at: 6 },
  ];
  /** @type {any[]} */
  const leads = [{
    id: 5, status: 'new', customer_name: 'Jane', customer_phone: '15550100200', customer_email: null,
    offering_name: 'Tables', message: 'hi',
  }];
  /** @param {any[]} all @param {any} options */
  const page = (all, { status, limit }) => {
    const found = all.filter((item) => item.status === status);
    return { items: found.slice(0, limit), total: found.length };
  };
  site.app.services.orders = {
    stages: () => site.app.config.orderStages.map((stage) => ({ ...stage })),
    listOrders: (/** @type {any} */ options) => page(orders, options),
    listInterests: (/** @type {any} */ options) => page(leads, options),
    getOrderByCode: (/** @type {string} */ code) => orders.find((o) => o.code === code) ?? null,
    setStatus: (/** @type {any[]} */ ...args) => void calls.push(['setStatus', ...args]),
  };
  site.app.services.chat = {
    getConversation: (/** @type {number} */ id) => (id === 12 ? { id } : null),
    sendAdminMessage: async (/** @type {any[]} */ ...args) => void calls.push(['sendAdminMessage', ...args]),
    setMode: (/** @type {any[]} */ ...args) => void calls.push(['setMode', ...args]),
  };
  /** @param {string} text @returns {Promise<string>} */
  const run = (text) => site.app.services.notify.handleOwnerCommand({ text });
  return { site, calls, orders, leads, run };
}

test('executor: orders and leads', async (t) => {
  const { run, orders, leads } = await setUp(t);
  assert.equal(await run('orders'),
    'Open orders: 2\nEFGH-2345 Order received – Shelf\nABCD-2345 Confirmed – Oak table, Jane');
  assert.equal(await run('leads'), 'New enquiries: 1\n#5 Jane, +15550100200 – Tables');

  for (let i = 0; i < 25; i++) {
    const id = 100 + i;
    orders.unshift({ id, code: 'TUVW2345', title: 'T'.repeat(300), status: 'ready', customer_name: 'N',
      created_at: id });
    leads.push({ id, status: 'new', customer_name: '', customer_phone: null, customer_email: null,
      message: 'm\n'.repeat(90) });
  }
  for (const [text, total, link] of /** @type {const} */ ([['orders', 27, 'orders'], ['leads', 26, 'leads']])) {
    const lines = (await run(text)).split('\n');
    assert.equal(lines.length, 12);
    assert.equal(lines.at(-1), `… and ${total - 10} more: https://shop.example/admin/#/${link}`);
    assert.ok(lines.every((line) => line.length <= 120));
  }
  orders.length = 0;
  leads.length = 0;
  assert.equal(await run('orders'), 'There are no open orders.');
  assert.equal(await run('leads'), 'There are no new enquiries.');
});

test('executor: status', async (t) => {
  const { run, calls } = await setUp(t);
  assert.equal(await run('status abcd-2345 ready Pick it up any time'),
    'Order ABCD-2345 is now: Ready.\nNote: Pick it up any time');
  assert.deepEqual(calls, [['setStatus', 1, 'ready',
    { note: 'Pick it up any time', notifyCustomer: true, by: 'owner_whatsapp' }]]);
  calls.length = 0;
  assert.equal(await run('status abcd-2345 confirmed'), 'Order ABCD-2345 is already: Confirmed.');
  assert.match(await run('status ZZZZ-2345 ready'), /^There is no order ZZZZ-2345\./);
  assert.match(await run('status abcd-2345 c'), /Which stage do you mean: Confirmed, Cancelled\?/);
  assert.match(await run('status abcd-2345'), /The stage is missing/);
  assert.deepEqual(calls, []);
  await run('status abcd-2345 confirmed again, with a note');
  assert.equal(calls.length, 1);
});

test('executor: reply and ai', async (t) => {
  const { run, calls } = await setUp(t);
  assert.match(await run('reply 12 Hello\nyou'), /^Your reply was added to chat 12\./);
  assert.match(await run('ai on 12'), /^Automatic replies are on in chat 12\./);
  assert.match(await run('ai off 12'), /^Automatic replies are off in chat 12\./);
  assert.deepEqual(calls, [
    ['sendAdminMessage', 12, 'Hello\nyou', { via: 'owner_whatsapp' }], ['setMode', 12, 'ai'], ['setMode', 12, 'human'],
  ]);
  for (const text of ['reply 13 x', 'ai on 13']) assert.equal(await run(text), 'There is no chat 13.');
  assert.equal(calls.length, 3);
});

test('executor: unknown input gives the help text; the answer is also passed to reply', async (t) => {
  const { site, run } = await setUp(t);
  assert.equal(await run('what is this'), HELP_TEXT);
  assert.equal(await run('help'), HELP_TEXT);
  /** @type {string[]} */
  const replies = [];
  const { handleOwnerCommand } = site.app.services.notify;
  await handleOwnerCommand({ text: 'help', reply: async (/** @type {string} */ text) => void replies.push(text) });
  assert.deepEqual(replies, [HELP_TEXT]);
  const failing = () => Promise.reject(new Error('no connection'));
  assert.equal(await handleOwnerCommand({ text: 'help', reply: failing }), HELP_TEXT);
  assert.equal(site.errors().length, 1);
});

test('executor: problems become answers; internals stay in the log', async (t) => {
  const { site, run } = await setUp(t);
  site.app.services.chat.sendAdminMessage = async () => {
    throw validationError({ text: 'Use at most 2000 characters.' });
  };
  assert.equal(await run('reply 12 x'), 'That did not work: Use at most 2000 characters.');
  assert.equal(site.errors().length, 0);
  site.app.services.orders.setStatus = () => {
    throw new Error('SQLITE_FULL at /home/x');
  };
  const answer = await run('status abcd-2345 ready');
  assert.match(answer, /internal error/);
  assert.doesNotMatch(answer, /SQLITE/);
  assert.equal(site.errors().length, 1);
});

test('executor: works with the real orders module', async (t) => {
  const site = await startTestApp({ clock: true });
  t.after(site.close);
  const { customers, orders, notify } = site.app.services;
  const customer = customers.upsertByContact({ name: 'Jane', phone: '+15550100200', source: 'test' });
  const order = orders.createOrder({ customerId: customer.id, title: 'Oak table', by: 'admin' });
  const answer = await notify.handleOwnerCommand({ text: `status ${order.code} in progress sanding` });
  assert.match(answer, /is now: In progress\.\nNote: sanding$/);
  assert.equal(orders.getOrder(order.id).status, 'in_progress');
  assert.deepEqual(orders.listEvents(order.id).map((/** @type {any} */ e) => [e.status, e.note, e.created_by]).at(-1),
    ['in_progress', 'sanding', 'owner_whatsapp']);
  const list = await notify.handleOwnerCommand({ text: 'orders' });
  assert.match(list, /^Open orders: 1\n\S+ In progress – Oak table, Jane$/);
});
