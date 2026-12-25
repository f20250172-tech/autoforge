// @ts-check
/** Contact details typed into the chat: whose they are, which digits are a phone number, and what may be sent there. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizeConfig } from '../src/config.js';
import { detectIntent } from '../src/chat/rules.js';
import { renderCustomer, renderOwner } from '../src/notify/templates.js';
import { normalizePhone } from '../src/whatsapp/phone.js';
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
  assert.deepEqual([s.count('customers'), s.count('interests')], [5, 5], 'no records of strangers beyond the limit');
  assert.equal(s.count('interests WHERE contact_consent = 1'), 5);
  for (const text of answers) assert.match(text, /about "Tables" to our team\. We'll get back to you/);
  assert.equal((await s.visitor().form({ phone: '+15550209999' })).status, 429, 'the form shares the limit');
  // What was promised is kept: the other seven chats wait for the team, and the owner hears of each.
  assert.equal(s.count("conversations WHERE status = 'pending_human'"), 7);
  assert.equal(s.alerts().filter((line) => /^Contact details in chat #6 need your attention$/.test(line)).length, 1);
  s.clock.advance(60 * 60_000);
  await s.app.jobs.runNow('notify.bundles');
  const heard = s.outbox({ purpose: 'owner_alert' }).map((m) => m.body).join('\n');
  for (let id = 6; id <= 12; id++) assert.match(heard, new RegExp(`/inbox/${id}(\\D|$)`));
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
  assert.equal(s.count("customers WHERE wa_opt_in = 1"), 0, 'typed by somebody, so no record has consent');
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

/** What the chat reads from a message when the site has this default country. @param {string} text */
const contactIn = (text, country = '44', state = {}) => detectIntent(text, {
  normalizePhone: (raw) => normalizePhone(raw, country), state,
}).contact;
const ASKED = { awaiting: /** @type {const} */ ('contact') };

test('digits are a phone number only with + or 00, directly after a phone word, or as the whole answer', () => {
  /** @type {[string, string | null][]} */
  const cases = [
    ['my number is 07911 123456', '+44 7911 123456'], ['Call me: 07911 123456', '+44 7911 123456'],
    ['about my invoice, call me on 07911 123456', '+44 7911 123456'], ['mob 07911123456', '+44 7911123456'],
    ['Invoice 4512345678, my number is 07911 123456', '+44 7911 123456'], ['phone: 020 7946 0958', '+44 20 7946 0958'],
    ['WhatsApp: 7911 123456', '+44 7911 123456'], ['Reach me at 07911 123456 please', '+44 7911 123456'],
    ['07911 123456 is my whatsapp', '+44 7911 123456'], ['I called you from 07911 123456', '+44 7911 123456'],
    ['Please get back to me at 07911 123456 about a table quote', '+44 7911 123456'],
    ['my new mobile number is now 07911 123456', '+44 7911 123456'], ['ring me back on 07911 123456', '+44 7911 123456'],
  ];
  for (const [text, shown] of cases) {
    const { phone, guess, badPhone } = contactIn(text);
    assert.deepEqual([phone, guess?.shown, badPhone], [null, shown, false], text);
    assert.deepEqual([contactIn(text, '').guess, contactIn(text, '').badPhone], [null, true], `${text}: no country`);
  }
  for (const [text, phone] of [['+1 604 555 0100', '16045550100'], ['invoice sent to +1 604 555 0100', '16045550100'],
    ['0044 7911 123456', '447911123456'], ['I want to order a table. Ann Lee, +44 07911 123456', '447911123456']]) {
    assert.deepEqual([contactIn(text).phone, contactIn(text).guess], [phone, null], text);
  }
  for (const [text, name] of [['07911 123456', ''], ['Ann Lee, 07911 123456', 'Ann Lee'], ['ann 07911 123456', 'ann'],
    ['Sure, it is 07911 123456, thanks!', ''], ['ann@example.com, 07911 123456', ''], ["I'm Ann, 07911 123456", 'Ann']]) {
    const found = contactIn(text, '44', ASKED);
    assert.deepEqual([found.guess?.phone, found.name], ['447911123456', name], `asked: ${text}`);
  }
});

test('sizes, times, prices, dates, postcodes and order numbers are no phone number', () => {
  /** After our own question these are only shown with the question whether they are the number. */
  const maybe = ['I want a table 240 100 75', 'I want a quote for tables: 1200 800 750 and 1400 900 750', 'I want to order. Delivery to 80331 12 34 56',
    'I want to order a table. Ann Lee, 07911 123456', '4512345678 appears on my statement',
    'My contact at your shop gave me docket 4512345678', 'the meter stands at 4512345678', 'I want to order 4512345678',
    'The number on the box is 4512345678'];
  for (const country of ['44', '1', '49', '91', '']) {
    for (const text of ['I want a quote for tables: 1200 800 750 and 1400 900 750', 'I want a table 240 100 75',
      'sizes 1200 800 750', 'I need a table, 2400 x 1000 x 750', 'I would like a table 200/100/75 cm',
      'please ring me between 10.30 - 11.30', 'You can call me 14.00-16.30', 'can I call 10.30 - 11.30?',
      '10.30 - 11.30', 'I want to order 12 tables, budget 10 000 - 15 000', 'I want a table for 3 500 - 4 000 euros',
      'I want to order. Delivery to 80331 12 34 56', 'I want to buy a table, 75001 Paris', 'I want a quote: 1.250.000,00',
      'I want to order 3 tables on 12.03. - 15.03.26', '12.03.2026 - 15.03.2026', 'I want to order 4512345678',
      'I want to order a table. Ann Lee, 07911 123456',
      'My invoice number is 4512345678, why was I charged twice?', 'I never got an answer to ticket 4512345678',
      'The serial number is 202 555 0143 9', 'case 4512345678', 'Reference: 0045 1234567', 'my account 4512345678',
      'customer number 4512345678', '#4512345678', 'Call me about invoice 4512345678', '4512345678 appears on my statement',
      'I called you about booking 4512345678 and nobody answered', 'purchase order 4512345678, please call me',
      'My contact at your shop gave me docket 4512345678', 'ISBN 9781234567897 call', 'PO 4512345678 contact?',
      'I cannot reach your site, error 1234567890', 'I got a message about parcel 4512345678',
      'The number on the box is 4512345678', 'the meter stands at 4512345678', 'my budget is 5000000000, I want a table']) {
      for (const state of [{}, ASKED]) {
        if (state === ASKED && maybe.includes(text)) {
          const { phone, badPhone } = contactIn(text, country, state);
          assert.deepEqual([phone, badPhone], [null, false], `asked: ${text} (${country})`);
          continue;
        }
        const { phone, guess, badPhone } = contactIn(text, country, state);
        assert.deepEqual([phone, guess, badPhone], [null, null, false], `${text} (${country})`);
      }
    }
  }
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

test('a number without a country code is shown first and used only after "yes"', async (t) => {
  const s = await startShop(t, { env: { WA_DEFAULT_COUNTRY: '44' } });
  const v = s.visitor();
  await v.say('I want to order a table');
  const [question] = await v.say('Ann Lee, 020 7946 0958');
  assert.match(question, /^Is \+44 20 7946 0958 your number\? Please answer "yes"[^]*you agree: "/);
  assert.deepEqual([s.count('customers'), s.count('interests'), toCustomers(s).length], [0, 0, 0]);
  const [thanks] = await v.say('Yes, it is.');
  assert.match(thanks, /^Thank you, Ann Lee! I've passed your request about "Tables" to our team\. We'll get back to you on \+442079460958\. If you once asked us to stop writing on WhatsApp, send START to our WhatsApp number\.$/);
  const lead = s.orders.getInterest(1);
  assert.deepEqual([lead.contact_phone, lead.contact_consent, lead.contact_name, lead.kind],
    ['442079460958', 1, 'Ann Lee', 'order']);
  assert.deepEqual(toCustomers(s), ['442079460958']);
});

test('without "yes" nobody is written to: "no", another number, another question, or silence', async (t) => {
  const s = await startShop(t, { env: { WA_DEFAULT_COUNTRY: '44' } });
  const ask = async () => {
    const v = s.visitor();
    assert.match((await v.say('I want a quote for a table, my number is 7911 123456'))[0], /Is \+44 7911 123456 your number\?/);
    return v;
  };
  const no = await ask();
  assert.match((await no.say('No'))[0], /WhatsApp number with its country code/);
  assert.equal(s.count('customers'), 0);
  assert.match((await no.say('+1 604 555 0100'))[0], /passed your request[^]*on \+16045550100/);
  const other = await ask();
  assert.match((await other.say('no, 07911 123457'))[0], /Is \+44 7911 123457 your number\?/);
  const question = await ask();
  assert.match((await question.say('Do you deliver?'))[0], /^Yes, within 50 miles\.[^]*Is \+44 7911 123456 your number\?/);
  assert.equal((await question.say('Do you deliver?'))[0], "Yes, within 50 miles.\n\nI've passed your request to our team, "
    + 'together with the number as you typed it.', 'asked twice at most');
  assert.equal((await question.say('Do you deliver?'))[0], 'Yes, within 50 miles.', 'said once');
  assert.equal(s.count('customers'), 1);
  assert.match((await question.say('yes'))[0], /passed your request/, 'a late yes still counts');
  assert.deepEqual(toCustomers(s), ['16045550100', '447911123456']);
});

test('an e-mail address next to such a number is used at once, and the number joins the request after "yes"', async (t) => {
  const s = await startShop(t, { env: { WA_DEFAULT_COUNTRY: '44' } });
  const v = s.visitor();
  await v.say('I want to order a table');
  const [answer] = await v.say('Ann Lee, ann@example.org, 07911 123456');
  assert.match(answer, /get back to you at ann@example\.org\.\n\nIs \+44 7911 123456 your number\?/);
  assert.deepEqual([s.orders.getInterest(1).contact_email, s.orders.getInterest(1).contact_phone], ['ann@example.org', null]);
  await v.say('yes');
  const { contact_email: email, contact_phone: phone, contact_consent: consent } = s.orders.getInterest(1);
  assert.deepEqual([email, phone, consent, s.count('interests')], ['ann@example.org', '447911123456', 1, 1]);
});

test('sizes are no contact: the assistant asks how to reach the visitor and writes to nobody', async (t) => {
  const s = await startShop(t, { env: { WA_DEFAULT_COUNTRY: '44' } });
  const v = s.visitor();
  assert.match((await v.say('I want a quote for tables: 1200 800 750 and 1400 900 750'))[0], /Would you like us to follow up/);
  assert.match((await v.say('sizes 1200 800 750'))[0], /please send a WhatsApp number/);
  assert.deepEqual([s.count('customers'), toCustomers(s).length], [0, 0]);
});

test('who asks for a call names the number in the alert, although nobody has confirmed it', async (t) => {
  const s = await startShop(t, { env: { WA_DEFAULT_COUNTRY: '44' } });
  await s.visitor().say('Please call me on 07911 123456');
  const { body } = s.outbox({ purpose: 'owner_alert' }).at(-1);
  assert.match(body, /^Someone wants a person[^]*"Please call me on 07911 123456"/);
  assert.equal(s.count('customers'), 0);
});

/** A visitor who wants a table and was asked for a number. @param {import('node:test').TestContext} t */
async function askedForNumber(t, country = '44') {
  const s = await startShop(t, { env: { WA_DEFAULT_COUNTRY: country } });
  const v = s.visitor();
  assert.match((await v.say('I want a quote for a table'))[0], /WhatsApp number/);
  return { s, v, waiting: () => s.chat.listConversations({ status: 'pending_human' }).items.length };
}

test('whatever begins with an affirmative word confirms the number, unless it takes something back', async (t) => {
  for (const [text, name] of [['yes that is my number', ''], ['yes thats right', ''], ['Yes, that\u2019s right', ''], ['ok', ''],
    ['sure', ''], ['ok yes', ''], ['Y', ''], ['yes 👍', ''], ['okay', ''], ['yes, i agree', ''], ['Yes, Ann Lee', 'Ann Lee'],
    ['That is my number', ''], ['thats my number thank you', ''], ['yes please call me there', ''],
    ['yes, and please call in the evening', ''], ['yes I want a quote', ''], ['Yes 07911 123456', ''], ['yes sir', '']]) {
    const { s, v } = await askedForNumber(t);
    await v.say('07911 123456');
    assert.match((await v.say(text))[0], /passed your request about "Tables"[^]*on \+447911123456/, text);
    const lead = s.orders.getInterest(1);
    assert.deepEqual([lead.contact_phone, lead.contact_consent, lead.contact_name, s.count('interests')],
      ['447911123456', 1, name, 1], text);
  }
  for (const text of ["yes, but that's not mine", 'ok, no', 'sure, use another one', 'yes dont use it', 'correct one ends in 457',
    'that is wrong', 'yes?', 'yesterday', 'okra', 'that is interesting']) {
    const { s, v } = await askedForNumber(t);
    await v.say('07911 123456');
    await v.say(text);
    assert.deepEqual([s.count('customers'), toCustomers(s)], [0, []], text);
  }
});

test('a message that corrects the number, puts the answer off or withdraws the request is no yes', async (t) => {
  /** @param {string} text @returns the shop after "I want a quote for a table", "07911 123456" and this answer */
  const answered = async (text) => {
    const { s, v, waiting } = await askedForNumber(t);
    await v.say('07911 123456');
    const [answer] = await v.say(text);
    assert.deepEqual([s.count('customers'), s.count('interests'), toCustomers(s)], [0, 0, []], text);
    return { s, v, waiting, answer };
  };
  for (const text of ['correct the last digit to 7', 'yes but the last digit is 7', 'ok but it ends with 57',
    'right, that was a typo', 'ok but that is my old number', 'the last digit is 7']) {
    const { s, v, answer } = await answered(text);
    assert.match(answer, /^Then please send the whole number with its country code/, text);
    assert.match((await v.say('07911 123457'))[0], /^Is \+44 7911 123457 your number\?/, text);
    await v.say('yes');
    assert.deepEqual(toCustomers(s), ['447911123457'], text);
  }
  for (const text of ['ok wait', 'ok I will send you my mobile', 'ok, one moment', 'no wait', 'right, let me check']) {
    const { s, v, answer, waiting } = await answered(text);
    assert.match(answer, /^Of course, take your time\.\n\nIs \+44 7911 123456 your number\?/, text);
    for (let i = 0; i < 3; i++) await v.say('wait');
    assert.equal(waiting(), 0, 'who asks for time gets it');
    await v.say('Yes, that is my number');
    assert.deepEqual(toCustomers(s), ['447911123456'], text);
  }
  for (const text of ['ok forget it', 'ok cancel', 'ok stop', 'stop', 'never mind']) {
    const { s, v, answer, waiting } = await answered(text);
    assert.match(answer, /^No problem!/, text);
    assert.match((await v.say('ok'))[0], /^Great\. Just let me know/, 'nothing is open any more');
    assert.deepEqual([s.count('interests'), waiting()], [0, 0], text);
  }
  for (const text of ['yes, and please call after 5', "it is my wife's number", 'ok, whose number is that?', 'Y tho',
    'yes but please do not write on whatsapp', 'yes? who is this', 'sure if you say so', 'ok call the office']) {
    const { v, s } = await answered(text);
    assert.match((await v.say('yes'))[0], /passed your request/, `${text}: asked once more, nothing is lost`);
    assert.deepEqual(toCustomers(s), ['447911123456'], text);
  }
});

test('a corrected number that never comes: the team gets the request with the digits as typed', async (t) => {
  const { s, v, waiting } = await askedForNumber(t);
  for (const text of ['07911 123456', 'yes but the last digit is 7', 'I live in Bristol']) await v.say(text);
  assert.match((await v.say('near the station'))[0], /passed your request to our team/);
  assert.equal(waiting(), 1);
  assert.match(s.outbox({ purpose: 'owner_alert' }).at(-1).body, /not confirmed: 07911 123456\n"I want a quote/);
  assert.deepEqual(toCustomers(s), []);
});

test('"yes" with a separate question confirms the number and gets the answer', async (t) => {
  for (const [text, name] of [['yes, how long does delivery take?', ''], ['Yes, Ann Lee. Do you deliver?', 'Ann Lee']]) {
    const { s, v } = await askedForNumber(t);
    await v.say('07911 123456');
    assert.match((await v.say(text))[0], /^Thank you[^]*on \+447911123456[^]*\n\n/, text);
    assert.deepEqual([s.orders.getInterest(1).contact_name, toCustomers(s)], [name, ['447911123456']], text);
  }
});

test('what else is asked or wished together with "yes" gets its answer', async (t) => {
  const { s, v } = await askedForNumber(t);
  await v.say('07911 123456');
  assert.match((await v.say('Yes. Do you deliver?'))[0], /passed your request[^]*Yes, within 50 miles/);
  assert.equal(s.count('interests'), 1);
  const other = await askedForNumber(t);
  await other.v.say('07911 123456');
  assert.match((await other.v.say('Yes. I want to talk to a person'))[0], /passed your request[^]*A colleague is coming/);
  assert.deepEqual([other.s.count('interests'), other.waiting()], [1, 1]);
});

test('a number asked about twice without a yes: the request goes to the team with the number as typed', async (t) => {
  const { s, v, waiting } = await askedForNumber(t);
  await v.say('07911 123456');
  await v.say('affirmative');
  assert.equal(waiting(), 0, 'asked once more');
  assert.match((await v.say('of course'))[0], /passed your request to our team, together with the number as you typed it/);
  assert.equal(waiting(), 1);
  const { body } = s.outbox({ purpose: 'owner_alert' }).at(-1);
  assert.match(body, /^A request in chat #1 waits for you\nNumber as typed, not confirmed: 07911 123456\n"I want a quote for a table"/);
  assert.deepEqual([s.count('customers'), toCustomers(s)], [0, []], 'nobody uses the number');
  const alerts = s.outbox({ purpose: 'owner_alert' }).length;
  await v.say('ok thanks');
  assert.equal(s.count('customers'), 0, 'our last message was no question about the number any more');
  assert.equal(s.outbox({ purpose: 'owner_alert' }).length, alerts, 'told once');
  await v.say('yes');
  assert.deepEqual(toCustomers(s), ['447911123456'], 'a plain yes still counts');
});

test('typing the same number again instead of "yes" does not go on for ever', async (t) => {
  const { v, waiting } = await askedForNumber(t);
  for (let i = 0; i < 2; i++) assert.match((await v.say('07911 123456'))[0], /^Is \+44 7911 123456 your number/);
  assert.match((await v.say('07911 123456'))[0], /passed your request to our team/);
  assert.equal(waiting(), 1);
  assert.match((await v.say('07911 123456'))[0], /Our team has this number/);
});

test('an answer to our question is understood whatever words stand around the number', async (t) => {
  for (const text of ['its 07911 123456', 'It is 07911 123456 (WhatsApp)', 'use this one 07911 123456',
    'you can whatsapp me here 07911 123456', '07911 123456, evenings are best', '07911 123456 - Ann from Bristol',
    'Evenings are best, 07911 123456', 'please ring me on 07911 123456 in the evening']) {
    const found = contactIn(text, '44', ASKED);
    assert.deepEqual([found.guess?.shown, found.name], ['+44 7911 123456', ''], text);
  }
  for (const text of ['1200 800 750 mm please', 'the size is about 1200 800 750 cm', 'dimensions: 1200 800 750, in oak',
    '3 500 - 4 000 euros', '12.03.2026 - 15.03.2026 would be fine', 'invoice 4512345678 says so']) {
    assert.deepEqual([contactIn(text, '44', ASKED).guess, contactIn(text, '44', ASKED).typed], [null, ''], text);
  }
  assert.equal(contactIn('Ann Lee, 07911 123456, evenings are best', '44', ASKED).name, 'Ann Lee');
  const { s, v } = await askedForNumber(t);
  assert.match((await v.say('07911 123456, evenings are best'))[0], /^Is \+44 7911 123456 your number\?/);
  assert.equal(s.count('customers'), 0);
  await v.say('yes');
  assert.match(s.orders.getInterest(1).message, /evenings are best/);
});

test('a question next to the number is answered, and "yes" in front of it confirms nothing that was not shown', async (t) => {
  const { s, v } = await askedForNumber(t);
  assert.match((await v.say('Yes, 07911 123456. Do you deliver?'))[0], /^Yes, within 50 miles\.\n\nIs \+44 7911 123456 your number\?/);
  assert.equal(s.count('customers'), 0);
  await v.say('yes');
  assert.deepEqual(toCustomers(s), ['447911123456']);
});

test('digits that cannot be completed are not dropped: the team gets the request, not "let’s leave it there"', async (t) => {
  const { s, v, waiting } = await askedForNumber(t, '');
  assert.match((await v.say('07911 123456, evenings are best'))[0], /with country code/);
  const [answer] = await v.say('I said 07911 123456, evenings are best');
  assert.match(answer, /passed your request to our team/);
  assert.doesNotMatch(answer, /leave it there/);
  assert.equal(waiting(), 1);
  assert.match(s.outbox({ purpose: 'owner_alert' }).at(-1).body, /not confirmed: 07911 123456\n"I want a quote for a table/);
  const other = await askedForNumber(t, '');
  await other.v.say('in oak please');
  assert.match((await other.v.say('or walnut'))[0], /let's leave it there/, 'without any number');
  assert.equal(other.waiting(), 0);
});

test('a request with a number that cannot be used is never dropped, whatever the last answer says', async (t) => {
  for (const [country, number] of [['', '07911 123456'], ['44', '07911 12']]) {
    for (const answers of [[number, number], [number, 'I live in Bristol'], [number, 'I do not know the code'],
      [number, 'ok thanks'], [number, 'No, that is my number'], [number, 'Ann Lee'],
      [`${number}, evenings are best`, 'I live in Bristol'],
      ['in oak please', number, 'I live in Bristol']]) {
      const { s, v, waiting } = await askedForNumber(t, country);
      for (const text of answers.slice(0, -1)) assert.match((await v.say(text))[0], /country code/, text);
      assert.match((await v.say(answers.at(-1) ?? ''))[0], /^Thank you! I've passed your request to our team/, answers.join(' | '));
      assert.equal(waiting(), 1);
      const { body } = s.outbox({ purpose: 'owner_alert' }).at(-1);
      assert.ok(body.includes(`Number as typed, not confirmed: ${number}\n"I want a quote for a table`), body);
      assert.deepEqual([s.count('customers'), toCustomers(s)], [0, []], 'nobody uses the number');
    }
  }
  const { s, v } = await askedForNumber(t, '');
  await v.say('07911 123456');
  await v.say('07911 123456');
  const alerts = s.outbox({ purpose: 'owner_alert' }).length;
  assert.equal((await v.say('07911 123456'))[0], 'Our team has this number and your request.');
  assert.equal(s.outbox({ purpose: 'owner_alert' }).length, alerts, 'told once');
  assert.match((await v.say('+44 7911 123456'))[0], /passed your request about "Tables"[^]*on \+447911123456/);
});

test('digits typed with the wish, or asked about with a question in between, reach the team as well', async (t) => {
  const s = await startShop(t);
  const v = s.visitor();
  await v.say('I want a quote for a table, my number is 07911 123456');
  await v.say('in oak');
  assert.match((await v.say('Do you deliver?'))[0], /^Yes, within 50 miles\.\n\nI've passed your request to our team/);
  assert.match(s.outbox({ purpose: 'owner_alert' }).at(-1).body, /not confirmed: 07911 123456\n"I want a quote[^]*in oak/);
});

test('who gives a usable number at the second attempt is confirmed, and nobody is called', async (t) => {
  for (const second of ['+44 7911 123456', 'ann@example.org']) {
    const { s, v, waiting } = await askedForNumber(t, '');
    await v.say('07911 123456');
    assert.match((await v.say(second))[0], /passed your request about "Tables"/);
    assert.deepEqual([s.count('interests'), waiting(), s.chat.getConversation(1).state.typedNumber], [1, 0, '']);
  }
  const { v, waiting } = await askedForNumber(t, '');
  await v.say('07911 123456');
  assert.match((await v.say('no thanks'))[0], /^No problem!/, 'who gives it up is left alone');
  assert.equal(waiting(), 0);
});

test('a number that waits for "yes" survives a second wish and a question about an order', async (t) => {
  const { s, v } = await askedForNumber(t);
  await v.say('07911 123456');
  assert.match((await v.say('I also want a desk'))[0], /Is \+44 7911 123456 your number\?/);
  assert.match((await v.say('yes'))[0], /passed your request/);
  const lead = s.orders.getInterest(1);
  assert.match(lead.message, /quote for a table[^]*also want a desk/, 'both wishes');
  assert.equal(lead.contact_phone, '447911123456');

  const order = await askedForNumber(t);
  await order.v.say('07911 123456');
  assert.match((await order.v.say('where is my order?'))[0], /tracking code/);
  assert.match((await order.v.say('I lost the code'))[0], /look up your order[^]*Is \+44 7911 123456 your number\?/);
  await order.v.say('yes');
  assert.deepEqual(toCustomers(order.s), ['447911123456']);
});

test('a wish added after the team was told reaches the team, too', async (t) => {
  const { s, v } = await askedForNumber(t);
  for (const text of ['07911 123456', 'hm', 'hm']) await v.say(text);
  s.clock.advance(2 * 60_000);
  assert.match((await v.say('I also want a desk'))[0], /passed your request to our team/);
  assert.match(s.outbox({ purpose: 'owner_alert' }).at(-1).body, /07911 123456[^]*also want a desk/);
});

/* ------------------------------------------------------------- one browser, several conversations */

/** Ann sent the form days ago; now somebody writes in the chat of the same browser. @param {import('node:test').TestContext} t */
async function sharedBrowser(t, country = '') {
  const s = await startShop(t, { env: { WA_DEFAULT_COUNTRY: country } });
  const v = s.visitor();
  await v.form({ email: 'ann@example.org' });
  s.clock.advance(3 * 24 * 60 * 60_000);
  assert.match((await v.say('I want a quote for a desk'))[0], /passed your request/);
  const before = toCustomers(s).length;
  return { s, v, after: () => toCustomers(s).slice(before) };
}
/** The owner makes an order of the newest lead and moves it on. @param {Awaited<ReturnType<typeof startShop>>} s */
function convert(s) {
  const lead = s.orders.getInterest(s.count('interests'));
  const { id } = s.orders.createOrder({ customerId: lead.customer_id, interestId: lead.id, title: 'Desk', by: 'admin' });
  s.orders.setStatus(id, 'ready');
}

test('a second person who types the own number one message after the wish gets the messages, the first one nothing', async (t) => {
  for (const [country, text] of [['', 'Bob Ray, +44 7911 123456'], ['44', 'Bob Ray, my number is 07911 123456']]) {
    const { s, v, after } = await sharedBrowser(t, country);
    const [answer] = await v.say(text);
    assert.match(answer, /By answering yes you agree/);
    assert.deepEqual(after(), [], 'nobody has agreed to messages there yet');
    await v.say('yes');
    assert.deepEqual(contactOfLead(s, 2), ['Bob Ray', '447911123456', null, 1], 'nothing of Ann is left');
    assert.equal(s.count('interests'), 2, 'no second lead');
    assert.deepEqual(after(), ['447911123456'], 'the confirmation');
    assert.match(s.outbox({ purpose: 'customer_update' }).at(-1).body, /^Hi Bob Ray, [^]*Desks/);
    convert(s);
    assert.ok(after().length >= 2 && after().every((phone) => phone === '447911123456'), String(after()));
  }
});

test('without "yes" the request already has the new number, and the person before hears nothing more', async (t) => {
  const { s, v, after } = await sharedBrowser(t);
  await v.say('Bob Ray, +44 7911 123456');
  assert.deepEqual(contactOfLead(s, 2), ['Bob Ray', '447911123456', null, 0]);
  convert(s);
  assert.deepEqual(after(), []);
  await v.say('hm');
  await v.say('hm');
  assert.equal(s.chat.listConversations({ status: 'pending_human' }).items.length, 0, 'the lead has the number already');
});

test('a returning customer with a new number is reached there', async (t) => {
  const { s, v, after } = await sharedBrowser(t);
  assert.match((await v.say('My new number is +1 555 010 0999, please use it'))[0], /May we write to \+15550100999 on WhatsApp\?/);
  await v.say('yes please');
  convert(s);
  assert.equal(s.count('interests'), 2);
  assert.ok(after().length >= 2 && after().every((phone) => phone === '15550100999'), String(after()));
});

test('several wishes: all of them go to the new details, and each address has its own share of confirmations', async (t) => {
  const { s, v, after } = await sharedBrowser(t);
  await v.say('I want to order a table');
  assert.deepEqual(after(), ['15550100200']);
  await v.say('Bob Ray, +44 7911 123456');
  await v.say('yes');
  for (const id of [2, 3]) assert.deepEqual(contactOfLead(s, id), ['Bob Ray', '447911123456', null, 1]);
  assert.deepEqual(after(), ['15550100200', '447911123456', '447911123456']);
  // What Ann got goes on counting for Ann: one connection causes no more than three in a day.
  const strangers = s.visitor();
  await strangers.form();
  await strangers.form({ offeringKey: 'desk' });
  assert.equal(after().filter((phone) => phone === '15550100200').length, 2, 'one more after the two for the wishes');
});

test('replaced addresses are named in the note of the request', async (t) => {
  const { s, v } = await sharedBrowser(t);
  await v.say('Bob Ray, +44 7911 123456');
  await v.say('yes');
  assert.equal(s.orders.getInterest(2).note, 'New contact details were typed in the chat. The request came with these '
    + 'before: Ann Lee, +15550100200, ann@example.org');
  const same = await sharedBrowser(t);
  await same.v.say('+1 555 010 0200');
  assert.equal(same.s.orders.getInterest(2).note, '', 'nothing was replaced');
});

test('a request made more than an hour before keeps its addresses: the first person’s own wish is not handed over', async (t) => {
  const ann = ['Ann Lee', '15550100200', 'ann@example.org', 1];
  const note = 'Also gave these contact details in the chat: Bob Ray, +447911123456';
  for (const hours of [2, 5 * 24]) {
    // Without a wish of his own.
    const { s, v, after } = await sharedBrowser(t);
    s.clock.advance(hours * 60 * 60_000);
    assert.match((await v.say('Hi, my number is +44 7911 123456, Bob Ray'))[0], /added these contact details to your request/);
    assert.deepEqual([contactOfLead(s, 2), s.orders.getInterest(2).note, s.count('interests')], [ann, note, 2]);
    convert(s);
    assert.ok(after().length > 0 && after().every((phone) => phone === '15550100200'), 'Ann goes on hearing of it');

    // With one: his goes to him, hers stays hers.
    const both = await sharedBrowser(t);
    both.s.clock.advance(hours * 60 * 60_000);
    await both.v.say('I want a quote for a table');
    assert.match((await both.v.say('Bob Ray, +44 7911 123456'))[0], /your own contact details now/);
    await both.v.say('yes');
    assert.deepEqual(contactOfLead(both.s, 3), ['Bob Ray', '447911123456', null, 1]);
    assert.match(both.s.orders.getInterest(3).note, /before: Ann Lee, \+15550100200, ann@example\.org$/);
    assert.deepEqual([contactOfLead(both.s, 2), both.s.orders.getInterest(2).note], [ann, note]);
    assert.equal(both.after().at(-1), '447911123456');
  }
});

test('the same wish with other details later is a request of its own, not a change of the first person’s', async (t) => {
  const { s, v } = await sharedBrowser(t);
  s.clock.advance(2 * 60 * 60_000);
  await v.say('I want a quote for a desk, my name is Bob Ray, my number is +44 7911 123456');
  assert.deepEqual(contactOfLead(s, 2), ['Ann Lee', '15550100200', 'ann@example.org', 1]);
  assert.deepEqual(contactOfLead(s, 3).slice(0, 2), ['Bob Ray', '447911123456']);
  // Without another address it is one lead, as before.
  const same = await sharedBrowser(t);
  same.s.clock.advance(2 * 60 * 60_000);
  await same.v.say('I want a quote for a desk, in oak');
  assert.equal(same.s.count('interests'), 2);
});

test('"no" to messages on WhatsApp is respected, and another number sent instead is the own one', async (t) => {
  const { s, v, after } = await sharedBrowser(t);
  await v.say('Bob Ray, +44 7911 123456');
  assert.match((await v.say('no thanks'))[0], /won't write to that number on WhatsApp\. Our team has your request/);
  assert.deepEqual([contactOfLead(s, 2)[3], after()], [0, []]);
  const other = await sharedBrowser(t);
  await other.v.say('Bob Ray, +44 7911 123456');
  await other.v.say('+44 7911 123457');
  assert.deepEqual(contactOfLead(other.s, 2), ['Bob Ray', '447911123457', null, 1]);
  assert.deepEqual(other.after(), ['447911123457']);
});

test('who types the known number again keeps the other address and the consent, and gets nothing twice', async (t) => {
  const { s, v, after } = await sharedBrowser(t);
  const [answer] = await v.say('+1 555 010 0200');
  assert.doesNotMatch(answer, /May we write/);
  assert.deepEqual(contactOfLead(s, 2), ['Ann Lee', '15550100200', 'ann@example.org', 1]);
  assert.deepEqual(after(), []);
});

test('an order that was made in the meantime keeps its addresses, and later details are a colleague’s', async (t) => {
  const { s, v } = await sharedBrowser(t);
  s.orders.createOrder({ customerId: 1, interestId: 2, title: 'Desk', by: 'admin' });
  await v.say('Bob Ray, +44 7911 123456');
  assert.deepEqual(contactOfLead(s, 2).slice(0, 2), ['Ann Lee', '15550100200']);
  const other = await sharedBrowser(t);
  await other.v.say('Bob Ray, +44 7911 123456');
  await other.v.say('yes');
  await other.v.say('my colleague is Cy, +44 7911 999999');
  assert.deepEqual(contactOfLead(other.s, 2).slice(0, 2), ['Bob Ray', '447911123456']);
});

/** @param {Awaited<ReturnType<typeof startShop>>} s @param {number} id */
const contactOfLead = (s, id) => {
  const lead = s.orders.getInterest(id);
  return [lead.contact_name, lead.contact_phone, lead.contact_email, lead.contact_consent];
};

test('who sent the form and then asks in the chat is answered at the addresses of the form', async (t) => {
  const s = await startShop(t);
  const v = s.visitor();
  await v.open();
  await v.form({ kind: 'quote', email: 'ann@example.org' });
  const before = toCustomers(s).length;
  assert.match((await v.say('I want to order a desk'))[0], /passed your request to our team/);
  assert.deepEqual(contactOfLead(s, 2), ['Ann Lee', '15550100200', 'ann@example.org', 1]);
  assert.equal(toCustomers(s).length, before + 1);
  const { id } = s.orders.createOrder({ customerId: 1, interestId: 2, title: 'Desk', by: 'admin' });
  s.orders.setStatus(id, 'ready');
  assert.match(s.outbox({ purpose: 'customer_update' }).at(-1).body, /is ready/);
});

test('a chat days after the owner closed the first one still knows what this browser typed', async (t) => {
  const s = await startShop(t);
  const v = s.visitor();
  await v.say('I want to order a table');
  await v.say('Ann Lee, +1 555 010 0200');
  s.chat.setStatus(1, 'closed');
  s.clock.advance(3 * 24 * 60 * 60_000);
  assert.match((await v.say('I want a quote for a desk'))[0], /passed your request to our team/);
  assert.equal(s.count('conversations'), 2);
  assert.deepEqual(contactOfLead(s, 2), ['Ann Lee', '15550100200', null, 1]);
});

test('a second person at the same computer who types other details gets the answers from then on', async (t) => {
  const s = await startShop(t);
  const v = s.visitor();
  await v.form({ email: 'ann@example.org' });
  await v.say('I want to buy a desk, my number is +1 555 010 0300, my name is Tom');
  assert.deepEqual(contactOfLead(s, 2), ['Tom', '15550100300', null, 0], 'nothing of Ann goes along');
  s.chat.setStatus(1, 'closed');
  await v.say('I want a quote for a table');
  assert.deepEqual(contactOfLead(s, 3).slice(0, 2), ['Tom', '15550100300']);
});

test('a browser that is only linked to a customer is asked, and the addresses on the record stay unused', async (t) => {
  const s = await startShop(t);
  const v = s.visitor();
  await v.open();
  const { id } = s.customers.upsertByContact({ name: 'Ann', phone: '+15550100200', source: 'admin' }, { trusted: true });
  s.db.run('UPDATE visitors SET customer_id = ? WHERE id = ?', id, v.id());
  const [answer] = await v.say('I want a quote for a table');
  assert.match(answer, /Would you like us to follow up\? Please send your name and a WhatsApp number/);
  assert.doesNotMatch(answer, /get back to you/);
  assert.equal(s.count('interests'), 0);
  await v.say('ann@example.org');
  assert.deepEqual(contactOfLead(s, 1).slice(1, 3), [null, 'ann@example.org']);
  assert.deepEqual(toCustomers(s), []);
});

test('after the customer was deleted, this browser is a new visitor for the chat', async (t) => {
  const s = await startShop(t);
  const v = s.visitor();
  await v.form();
  s.customers.anonymize(1);
  assert.match((await v.say('I want a quote for a table'))[0], /Would you like us to follow up/);
});

test('one conversation creates at most three customer records; what is typed after that is a note', async (t) => {
  const s = await startShop(t);
  const v = s.visitor();
  await v.say('I want to order a table');
  await v.say('Ann Lee, +1 555 010 0200');
  for (let i = 0; i < 4; i++) await v.say(`please also ask Tom on +1 555 010 030${i}`);
  assert.equal(s.count('customers'), 3);
  const { note } = s.orders.listInterests().items[0];
  for (let i = 0; i < 4; i++) assert.ok(note.includes(`+1555010030${i}`), note);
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

test('a request is answered with the name typed with it, and the owner sees both names', () => {
  const ctx = { config: normalizeConfig(minimalConfig()), publicUrl: 'https://shop.example' };
  const customer = { id: 1, name: 'Annabel Quist', phone: '15550100200' };
  const typed = { contact_bound: 1, contact_name: 'Mallory' };
  const order = { id: 2, code: 'ABCD2345', status: 'x', title: 'Table' };
  const config = normalizeConfig(minimalConfig({ orderStages: [
    { key: 'x', label: 'X', customerMessage: 'Hi {name}, thanks.' }, { key: 'b', label: 'B' }, { key: 'c', label: 'C' },
  ] }));
  for (const type of ['order.created', 'order.status']) {
    const text = renderCustomer(type, { customer, order: { ...order, ...typed } }, { ...ctx, config }) ?? '';
    assert.match(text, /Hi Mallory, thanks/);
    assert.doesNotMatch(text, /Annabel/);
    const byTeam = renderCustomer(type, { customer, order }, { ...ctx, config }) ?? '';
    assert.match(byTeam, /Hi Annabel Quist/);
  }
  const enquiry = { interest: { id: 3, kind: 'quote', ...typed }, customer };
  assert.match(renderCustomer('interest.created', enquiry, ctx) ?? '', /^Hi Mallory, /);
  const nameless = { ...enquiry, interest: { ...enquiry.interest, contact_name: '' } };
  assert.match(renderCustomer('interest.created', nameless, ctx) ?? '', /^Hi, thank you/);
  assert.match(renderOwner('interest.created', enquiry, ctx) ?? '', /from Annabel Quist\nRequested by: Mallory\n/);
  assert.match(renderOwner('order.created', { customer, order: { ...order, ...typed } }, ctx) ?? '',
    /Customer: Annabel Quist, \+15550100200\nRequested by: Mallory\n/);
  const same = { ...typed, contact_name: 'annabel quist' };
  assert.doesNotMatch(renderOwner('order.created', { customer, order: { ...order, ...same } }, ctx) ?? '', /Requested/);
});

test('name and consent of the chat go with the request', async (t) => {
  const s = await startShop(t);
  const v = s.visitor();
  await v.say('I want to order a table');
  await v.say('Ann Lee, +1 555 010 0200');
  const contact = (/** @type {any} */ i) => [i.contact_name, i.contact_phone, i.contact_consent];
  assert.deepEqual(contact(s.orders.getInterest(1)), ['Ann Lee', '15550100200', 1], 'the consent text was shown');
  await s.visitor().say('I want to buy a desk, my number is +1 555 010 0300');
  assert.deepEqual(contact(s.orders.getInterest(2)), ['', '15550100300', 0], 'typed without having seen it');
  await s.write('15550100200', 'I want a quote for a desk');
  assert.deepEqual(contact(s.orders.getInterest(3)), ['', '15550100200', 1], 'written from that number');
});
