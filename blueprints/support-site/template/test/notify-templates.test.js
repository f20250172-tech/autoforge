// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizeConfig } from '../src/config.js';
import {
  fillPlaceholders, MAX_CHARS, oneLine, renderCustomer, renderOwner, renderSubject,
} from '../src/notify/templates.js';
import { minimalConfig } from './helpers.js';

const URL_BASE = 'https://shop.example';
const ctx = { config: normalizeConfig(minimalConfig()), publicUrl: URL_BASE };
const customer = {
  id: 3, name: 'Jane Doe', phone: '15550100200', wa_user_id: null, email: 'jane@example.org', wa_opt_in: 1,
};
const order = { id: 9, code: 'ABCD2345', title: 'Oak table', amount: 450, currency: 'USD', status: 'received' };
const conversation = { id: 12, channel: 'web', mode: 'ai', customer_id: null };

/** @param {Record<string, any>[]} orderStages @returns {typeof ctx} */
const withStages = (orderStages) => ({ ...ctx, config: normalizeConfig(minimalConfig({ orderStages })) });
const STAGE = { key: 'received', label: 'Received', customerMessage: 'x' };
const OTHERS = [{ key: 'b', label: 'B' }, { key: 'c', label: 'C' }];

test('placeholders: a missing value leaves no trace', () => {
  const none = { name: '', code: null, link: undefined, status: 'Ready', business: 'Shop' };
  const cases = /** @type {const} */ ([
    ['Hi {name}, your order {code} is ready.', 'Hi, your order is ready.'],
    ['{name}, your order is ready', 'Your order is ready'],
    ['Hello {name}!', 'Hello!'],
    ['Ready, {name}.', 'Ready.'],
    ['Your order ({code}) is ready', 'Your order is ready'],
    ['Your order "{code}" is ready', 'Your order is ready'],
    ['Order #{code} is ready', 'Order is ready'],
    ['Track it here: {link}', 'Track it here'],
    ['Line one\nTrack: {link}\nLine two', 'Line one\nTrack\nLine two'],
    ['{link}\nLine two', 'Line two'],
    ['Thanks {name} – {status}', 'Thanks – Ready'],
    ['{name} {code}', ''],
    ['{name}, {code}: done', 'Done'],
    ['{status} at {business}', 'Ready at Shop'],
    // Without a gap the owner's own typography stays as it is.
    ['Prêt !  {status} :', 'Prêt !  Ready :'],
    ['{unknown} stays', '{unknown} stays'],
  ]);
  for (const [template, expected] of cases) assert.equal(fillPlaceholders(template, none), expected, template);
});

test('placeholders: values are inserted literally and only once', () => {
  assert.equal(fillPlaceholders('Hi {name}', { name: "{code} $& $' \\1", code: 'SECRET' }), "Hi {code} $& $' \\1");
  assert.equal(fillPlaceholders('Hi {name}!', { name: '\u0000' }), 'Hi!');
  assert.equal(fillPlaceholders('{constructor}', {}), '{constructor}');
});

test('owner alerts contain what the table in the specification asks for', () => {
  const utm = { source: 'ads', campaign: 'may' };
  assert.equal(renderOwner('visitor.new', {
    visitor: { landing_path: '/track', referrer: 'https://www.google.com/search', utm },
  }, ctx), 'New visitor on Test Shop\nPage: /track\nCame from: www.google.com\nCampaign: ads / may\n'
    + `${URL_BASE}/admin/#/overview`);

  assert.equal(renderOwner('chat.started', { conversation, message: { body: 'Do you\ndeliver?' } }, ctx),
    `New chat #12\n"Do you deliver?"\n${URL_BASE}/admin/#/inbox/12`);

  assert.equal(renderOwner('chat.handoff', {
    conversation: { ...conversation, channel: 'whatsapp', wa_phone: '4915123456789' }, reason: 'assistant',
  }, ctx), 'Someone wants a person in chat #12 on WhatsApp\nFrom: +4915123456789\n'
    + `Reason: the assistant could not help\n${URL_BASE}/admin/#/inbox/12`);

  assert.equal(renderOwner('chat.message', { conversation, message: { body: 'Hello?' }, customer }, ctx),
    'New message in chat #12, waiting for you\nFrom: Jane Doe, +15550100200, jane@example.org\n"Hello?"\n'
    + `${URL_BASE}/admin/#/inbox/12`);

  assert.equal(renderOwner('interest.created', {
    interest: { id: 5, kind: 'quote', offering_name: 'Tables', message: 'For six', quantity: 2 }, customer,
  }, ctx), 'New quote request from Jane Doe\nPhone: +15550100200\nE-mail: jane@example.org\n'
    + `About: Tables\nQuantity: 2\n"For six"\n${URL_BASE}/admin/#/leads/5`);

  assert.equal(renderOwner('order.created', { order, customer }, ctx),
    'New order ABCD-2345\nOak table\nCustomer: Jane Doe, +15550100200, jane@example.org\nAmount: $450\n'
    + `${URL_BASE}/admin/#/orders/9`);

  assert.equal(renderOwner('order.status', { order, customer }, ctx), null);
  assert.equal(renderOwner('wa.inbound', {}, ctx), null);
  assert.equal(renderOwner('toString', {}, ctx), null);
});

test('customer messages: confirmation, order and stages with note and tracking link', () => {
  const link = `${URL_BASE}/track?code=ABCD-2345`;
  const enquiry = { kind: 'inquiry', offering_name: 'Tables' };
  assert.equal(renderCustomer('interest.created', { interest: enquiry, customer }, ctx),
    'Hi Jane Doe, thank you for contacting Test Shop.\n'
    + 'We have received your enquiry (Tables) and will get back to you as soon as we can.');
  assert.equal(renderCustomer('interest.created', { interest: { kind: 'order' }, customer: { name: '' } }, ctx),
    'Hi, thank you for contacting Test Shop.\n'
    + 'We have received your order request and will get back to you as soon as we can.');
  const created = String(renderCustomer('order.created', { order, customer }, ctx));
  assert.match(created, /^Test Shop\n.*ABCD-2345.*\nOak table\n/);
  assert.ok(created.endsWith(link));

  for (const { key, customerMessage } of ctx.config.orderStages) {
    const payload = { order: { ...order, status: key }, customer, note: 'By van' };
    const expected = customerMessage.replace('{code}', 'ABCD-2345');
    assert.equal(renderCustomer('order.status', payload, ctx),
      `Test Shop\n${expected}\nBy van\nTrack your order: ${link}`);
  }
  assert.match(String(renderCustomer('order.status', { order: { ...order, status: 'cancelled' } }, ctx)),
    /Your order ABCD-2345 has been cancelled\./);
  assert.match(String(renderCustomer('order.status', { order: { ...order, status: 'old_stage' } }, ctx)),
    /Your order ABCD-2345 is now: Old stage\./);
  for (const type of ['visitor.new', 'chat.started', 'chat.handoff', 'chat.message']) {
    assert.equal(renderCustomer(type, { conversation, customer }, ctx), null);
  }
});

test('a stage message that has the link or the business name already does not get them twice', () => {
  const customerMessage = '{business}: {name}, {code} is {status}. See {link}';
  const own = withStages([{ ...STAGE, customerMessage }, ...OTHERS]);
  assert.equal(renderCustomer('order.status', { order, customer }, own),
    `Test Shop: Jane Doe, ABCD-2345 is Received. See ${URL_BASE}/track?code=ABCD-2345`);
});

test('every message stays within the limit and keeps its link', () => {
  const long = '🪑ab '.repeat(2000);
  const payload = {
    visitor: { landing_path: long, referrer: long, utm: { source: long, campaign: long } },
    conversation: { ...conversation, wa_phone: long, wa_user_id: long },
    message: { body: long }, reason: long, note: long,
    interest: { id: 1, kind: 'quote', offering_name: long, message: long },
    order: { ...order, title: long },
    customer: { ...customer, name: long, email: long },
  };
  const customerMessage = `${'{name} '.repeat(5)}${'x'.repeat(400)}`;
  const own = withStages([{ ...STAGE, customerMessage }, ...OTHERS]);
  for (const type of ['visitor.new', 'chat.started', 'chat.message', 'chat.handoff', 'interest.created',
    'order.created', 'order.status']) {
    const texts = { owner: renderOwner(type, payload, own), customer: renderCustomer(type, payload, own) };
    for (const [who, text] of Object.entries(texts)) {
      if (text === null) continue;
      assert.ok(text.length <= MAX_CHARS, `${who} ${type}: ${text.length}`);
      assert.ok(text.isWellFormed(), `${who} ${type}`);
      if (who === 'owner' || type !== 'interest.created') assert.ok(text.split('\n').at(-1)?.includes(URL_BASE), text);
    }
  }
  const quote = /"([^"]*)"/.exec(String(renderOwner('chat.started', payload, own)));
  assert.ok(quote && quote[1].length <= 200 && quote[1].endsWith('…'));
});

test('incomplete and hostile payloads never break a template', () => {
  for (const payload of [undefined, null, 5, 'x', [], {}, { order: null, customer: 7, conversation: [], interest: 'x' },
    { order: { code: 5, status: {}, amount: NaN, title: {} }, note: 9, customer: { name: {}, phone: 5 } },
    { order: { ...order, currency: 'not a currency' } }]) {
    for (const type of ['visitor.new', 'chat.started', 'chat.message', 'chat.handoff', 'interest.created',
      'order.created', 'order.status']) {
      for (const text of [renderOwner(type, payload, ctx), renderCustomer(type, payload, ctx)]) {
        if (text !== null) assert.doesNotMatch(text, /undefined|null|NaN|\[object|\{|\u0000| {2}/, `${type}: ${text}`);
      }
      renderSubject('owner', type, payload, ctx);
      renderSubject('customer', type, payload, ctx);
    }
  }
});

test('visitor text cannot add lines, direction marks or control characters', () => {
  assert.equal(oneLine('a\r\nNew order\u202e\u0007\u2028b'), 'a New order b');
  const text = String(renderOwner('chat.started', { conversation, message: { body: 'x\n\nhttps://evil' } }, ctx));
  assert.equal(text.split('\n').length, 3);
});

test('subjects are one line and name the business', () => {
  assert.equal(renderSubject('owner', 'order.created', { order, customer }, ctx), 'New order ABCD-2345 – Test Shop');
  assert.equal(renderSubject('owner', 'visitor.new', {}, ctx), 'New visitor on Test Shop');
  assert.equal(renderSubject('customer', 'order.status', { order }, ctx),
    'Your order ABCD-2345: Order received – Test Shop');
  assert.equal(renderSubject('customer', 'interest.created', { interest: {} }, ctx),
    'Thank you for contacting Test Shop');
  const evil = { interest: {}, customer: { name: 'x\r\nBcc: a@b.example' } };
  assert.doesNotMatch(renderSubject('owner', 'interest.created', evil, ctx), /[\r\n]/);
});
