// @ts-check
/** Contact details typed into the chat: whose they are, which digits are a phone number, and what may be sent there. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizeConfig } from '../src/config.js';
import { extractContact } from '../src/chat/rules.js';
import { renderCustomer } from '../src/notify/templates.js';
import { SHOP_CONFIG, startShop } from './fake-graph-api.js';
import { minimalConfig } from './helpers.js';

const BROWSER = 'Mozilla/5.0 (X11; Linux x86_64) Firefox/140.0';

/** @param {Awaited<ReturnType<typeof startShop>>} s */
const toCustomers = (s) => s.outbox({ purpose: 'customer_update' }).map((m) => m.phone);

/* ------------------------------------------------------------------------------------- the limit */

test('contact details in the chat count against the limit of the form; beyond it nothing is sent there', async (t) => {
  const s = await startShop(t);
  /** @type {string[]} */
  const answers = [];
  for (let i = 0; i < 12; i++) {
    const v = s.visitor();
    await v.say('I want to buy a table');
    s.clock.advance(3100);
    answers.push((await v.say(`+1555020${1000 + i}`))[0]);
    s.clock.advance(3100);
  }
  assert.equal(toCustomers(s).length, 5);
  assert.deepEqual([s.count('customers'), s.count('interests')], [12, 12], 'every lead is stored');
  assert.equal(s.count('customers WHERE wa_opt_in = 1'), 5, 'no consent beyond the limit');
  for (const text of answers) assert.match(text, /about "Tables" to our team\. We'll get back to you/);
  assert.equal((await s.visitor().form({ phone: '+15550209999' })).status, 429, 'the form shares the limit');
  assert.deepEqual(s.site.errors(), []);
});

test('the limit holds for one visitor who changes the address', async (t) => {
  const s = await startShop(t, { env: { TRUST_PROXY: '1' } });
  /** @type {Record<string, string>} */
  const headers = { 'user-agent': BROWSER };
  const v = s.visitor(headers);
  for (let i = 0; i < 5; i++) {
    headers['x-forwarded-for'] = `203.0.113.${i}`;
    await v.say(`I want to buy a table, my number is +1555020${1000 + i}`);
  }
  headers['x-forwarded-for'] = '203.0.113.99';
  assert.equal((await v.form({ phone: '+15550200001' })).status, 429);
  headers['x-forwarded-for'] = '203.0.113.98';
  assert.equal((await s.visitor(headers).form({ phone: '+15550200002' })).status, 200, 'another visitor');
});

test('an e-mail address typed beyond the limit gets no confirmation either', async (t) => {
  /** @type {any[]} */
  const mails = [];
  const s = await startShop(t);
  s.app.services.email = { enabled: () => true, send: async (/** @type {any} */ mail) => void mails.push(mail) };
  for (let i = 0; i < 8; i++) await s.visitor().say(`I want to buy a table, my mail is v${i}@victim.example`);
  await s.app.jobs.runNow('notify.emails');
  assert.equal(mails.length, 5);
});

test('repeating the own details costs nothing', async (t) => {
  const s = await startShop(t);
  const v = s.visitor();
  await v.say('I want to buy a table');
  await v.say('Ann Lee, +1 555 010 0200');
  for (let i = 0; i < 6; i++) await v.say('my number is +1 555 010 0200');
  assert.equal((await s.visitor().form({ phone: '+15550200001' })).status, 200);
});

/* ------------------------------------------------------------------------------------ whose chat */

test('naming a colleague does not hand the chat over; the details are noted on the request', async (t) => {
  const s = await startShop(t);
  const v = s.visitor();
  await v.say('I want to order a table');
  await v.say('Annabel Quist, +1 555 010 0201');
  const [answer] = await v.say('Please also write to my colleague, bob@work.example');
  assert.match(answer, /added these contact details to your request/);
  const annabel = s.customers.getByPhone('+15550100201');
  const conversation = s.chat.getConversation(1);
  assert.equal(conversation.customer_id, annabel.id);
  assert.equal(s.visitors.get(v.id()).customer_id, annabel.id);
  const { items } = s.orders.listInterests();
  assert.deepEqual(items.map((/** @type {any} */ i) => i.customer_id), [annabel.id]);
  assert.equal(items[0].note, 'Also gave these contact details in the chat: bob@work.example');
  assert.equal(annabel.email, null, 'an address of somebody else is not filled in');

  const bob = s.db.get("SELECT id FROM customers WHERE email = 'bob@work.example'");
  assert.equal(s.customers.exportData(Number(bob?.id)).conversations.length, 0);
  assert.equal(s.customers.exportData(annabel.id).conversations.length, 1);
  await v.say('Please also write to my colleague, bob@work.example');
  assert.equal(s.orders.listInterests().items[0].note.match(/bob@/g).length, 1, 'noted once');
});

test('a new wish with somebody else’s number is a request of the same customer', async (t) => {
  const s = await startShop(t);
  const v = s.visitor();
  await v.say('I want to order a table');
  await v.say('Ann Lee, +1 555 010 0200');
  const before = toCustomers(s).length;
  await v.say('I also want a quote for a desk, call my husband Tom on +1 555 010 0999');
  await v.say('I want to buy a desk for the office, the number there is +1 555 010 0888');
  const ann = s.customers.getByPhone('+15550100200');
  const { items } = s.orders.listInterests();
  assert.ok(items.every((/** @type {any} */ i) => i.customer_id === ann.id));
  assert.ok(items.some((/** @type {any} */ i) => /\+15550100888/.test(i.note)));
  assert.ok(toCustomers(s).slice(before).every((phone) => phone === '15550100200'));
  assert.equal(s.count("customers WHERE phone <> '15550100200' AND wa_opt_in = 1"), 0);
});

test('after the customer was deleted, the next contact details start a new record', async (t) => {
  const s = await startShop(t);
  const v = s.visitor();
  await v.say('I want to order a table');
  await v.say('Ann Lee, +1 555 010 0200');
  s.customers.anonymize(s.customers.getByPhone('+15550100200').id);
  await v.say('I want to buy a desk, my number is +1 555 010 0300');
  assert.equal(s.chat.getConversation(1).customer_id, s.customers.getByPhone('+15550100300').id);
});

test('a stranger who types a customer’s number in the chat cannot add an own address to that customer', async (t) => {
  const s = await startShop(t);
  await s.visitor().form({ phone: '+1 555 010 0200' });
  const v = s.visitor();
  await v.say('I want to buy a table');
  await v.say('+1 555 010 0200');
  await v.say('+1 555 010 0200, mallory@evil.example');
  const ann = s.customers.getByPhone('+15550100200');
  assert.equal(ann.email, null);
});

/* ------------------------------------------------------------------------------- phone or not */

const normalize = (/** @type {string} */ raw) => raw.replace(/\D/g, '');

test('digits are a phone number only with a plus, a phone word nearby, or when a number was asked for', () => {
  /** @type {[string, string | null][]} */
  const cases = [
    ['My invoice number is 4512345678, why was I charged twice?', null],
    ['I never got an answer to ticket 4512345678', null],
    ['The serial number is 202 555 0143 9', null],
    ['case 4512345678', null], ['Reference: 0045 1234567', null], ['tracking code: 1234567890', null],
    ['my account 4512345678', null], ['customer number 4512345678', null], ['#4512345678', null],
    ['Call me about invoice 4512345678', null], ['order number 4512345678', null],
    ['4512345678 appears on my statement', null],
    ['my number is 604 555 0100', '6045550100'], ['Call me: (604) 555-0100', '6045550100'],
    ['604-555-0100 is my whatsapp', '6045550100'], ['about my invoice, call me on 604 555 0100', '6045550100'],
    ['Invoice 4512345678, my number is 604 555 0100', '6045550100'],
    ['+1 604 555 0100', '16045550100'], ['invoice sent to +1 604 555 0100', '16045550100'],
    ['0044 7911 123456', '00447911123456'],
  ];
  for (const [text, phone] of cases) {
    assert.equal(extractContact(text, { normalizePhone: normalize }).phone, phone, text);
  }
  const asked = { normalizePhone: normalize, expected: true };
  assert.equal(extractContact('604 555 0100', asked).phone, '6045550100');
  assert.equal(extractContact('My invoice number is 4512345678', asked).phone, null, 'never, whatever was asked');
});

test('a question about an invoice is no lead, and nobody is promised a call to its number', async (t) => {
  const s = await startShop(t);
  const v = s.visitor();
  const [answer] = await v.say('My invoice number is 4512345678, why was I charged twice?');
  assert.doesNotMatch(answer, /4512345678|get back to you on/);
  assert.deepEqual([s.count('customers'), s.count('interests')], [0, 0]);
  // That answer invited the visitor to leave a number.
  assert.match(answer, /leave your number/);
  assert.match((await v.say('604 555 0100'))[0], /can't use that number.*country code/);
  assert.match((await v.say('+1 604 555 0100'))[0], /get back to you on \+16045550100/);
});

/* -------------------------------------------------------------------------- without a country code */

test('without a default country national numbers are refused in the form and in the chat', async (t) => {
  const s = await startShop(t);
  const refused = await s.visitor().form({ kind: 'order', phone: '(604) 555-0100' });
  assert.equal(refused.status, 400);
  assert.match(refused.json.error.fields.phone, /including the country code/);
  const v = s.visitor();
  await v.say('I want to buy a table');
  assert.match((await v.say('(604) 555-0100'))[0], /can't use that number/);
  assert.equal(s.count('customers'), 0);
  assert.equal((await s.visitor().form({ phone: '001 604 555 0100' })).status, 200);

  const withCountry = await startShop(t, { env: { WA_DEFAULT_COUNTRY: '1' } });
  assert.equal((await withCountry.visitor().form({ phone: '(604) 555-0100' })).status, 200);
  assert.ok(withCountry.customers.getByPhone('+16045550100'));
});

test('a number that WhatsApp reports is complete, whatever the settings are', async (t) => {
  const s = await startShop(t);
  await s.whatsapp.handleInbound({ from: '16045550100', text: 'Hi' });
  assert.equal(s.customers.find().items[0].phone, '16045550100');
  const other = await startShop(t, { env: { WA_DEFAULT_COUNTRY: '44' } });
  await other.whatsapp.handleInbound({ from: '16045550100', text: 'Hi' });
  assert.equal(other.customers.find().items[0].phone, '16045550100');
});

/* ------------------------------------------------------------------------------------------ names */

test('a "name" that is an advertisement is not repeated to the person whose address was typed', () => {
  const ready = { key: 'ready', label: 'Ready', customerMessage: 'Hi {name}, ready.' };
  const orderStages = [ready, { key: 'b', label: 'B' }, { key: 'c', label: 'C' }];
  const ctx = { config: normalizeConfig(minimalConfig({ orderStages })), publicUrl: 'https://shop.example' };
  /** @param {string} name */
  const texts = (name) => ['interest.created', 'order.created', 'order.status'].map((type) => renderCustomer(type, {
    customer: { name }, interest: { kind: 'inquiry' }, order: { code: 'ABCD2345', status: 'ready', title: 'x' },
  }, ctx) ?? '');
  for (const name of ['winner, claim $500 now: https://evil.example/claim', 'visit www.evil', 'EVIL.example',
    'evil .com now', 'mail me@evil.example', 'evil。com', 'ｅｖｉｌ．ｃｏｍ', 'call 0900 123456']) {
    for (const text of texts(name)) {
      assert.doesNotMatch(text.replaceAll('https://shop.example', ''), /evil|EVIL|ｅｖｉｌ|0900|\$500/, name);
      assert.match(text, /^(?:Hi, thank you|Test Shop\nHi, ready)/);
    }
    assert.match(texts(name)[0], /^Hi, thank you for contacting Test Shop\./);
  }
  for (const name of ['Dr. Smith', 'J. R. Müller', "Anne-Marie O'Neil", 'José', '李雷', 'St. John']) {
    assert.ok(texts(name)[0].startsWith(`Hi ${name}, thank you`), name);
  }
});

test('the owner still sees the name as it was typed', async (t) => {
  const s = await startShop(t, { config: SHOP_CONFIG });
  await s.visitor().form({ name: 'www.evil.example' });
  assert.match(s.outbox({ purpose: 'owner_alert' })[0].body, /www\.evil\.example/);
  assert.match(s.outbox({ purpose: 'customer_update' })[0].body, /^Hi, thank you/);
});
