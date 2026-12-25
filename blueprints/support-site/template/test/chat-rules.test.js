// @ts-check
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { normalizeConfig } from '../src/config.js';
import {
  basicPhone, bestKbHit, detectIntent, extractContact, findOrderCodes, matchOfferings, priceText, ruleReply,
} from '../src/chat/rules.js';
import { minimalConfig } from './helpers.js';

// A fixture, not the site's own site.config.json: these tests must pass whatever business the site is set up for.
const config = normalizeConfig(JSON.parse(fs.readFileSync(new URL('./fixtures/sample.config.json', import.meta.url), 'utf8')));
const { offerings } = config;
const kb = config.faq.map(({ q, a }, id) => ({ id, question: q, answer: a, score: 0.3 }));

/** @param {string} text @param {Record<string, any>} [context] */
const detect = (text, context = {}) => detectIntent(text, { offerings, ...context });

/** [message, intent, buying kind or null (left out: not checked), offering key or null (left out: not checked)] */
const MATRIX = /** @type {[string, string, (string | null)?, (string | null)?][]} */ ([
  // hand-off
  ['Talk to a person', 'handoff'],
  ['human', 'handoff'],
  ['Agent please!', 'handoff'],
  ['I want to speak to a real human being', 'handoff'],
  ['can I talk with someone from your team?', 'handoff'],
  ['Could someone call me?', 'handoff'],
  ['Please call me back tomorrow', 'handoff'],
  ['call me', 'handoff'],
  ['call me on +1 555 010 0200', 'handoff'],
  ['I need a representative', 'handoff'],
  ['connect me to customer service', 'handoff'],
  ['is there a person I can talk to', 'handoff'],
  ['I’d like to chat with somebody', 'handoff'],
  ['get me the manager', 'handoff'],
  // … and what only sounds like it
  ["I don't want to talk to a person", 'unknown'],
  ['What is the price per person?', 'price'],
  ['I need a table for one person', 'buy', 'inquiry', 'dining-table'],
  ['a table for 8 people', 'offering', null, 'dining-table'],
  ['Can I visit you in person?', 'location'],
  ['I am an estate agent', 'unknown'],
  ['I have people coming over on Sunday', 'unknown'],
  ['My friends call me Bob', 'unknown'],
  ['this chair is so humane', 'unknown'],
  ['are you a real person?', 'identity'],
  ['Am I talking to a bot?', 'identity'],
  ['who are you?', 'identity'],
  // tracking
  ['Track my order', 'track_order'],
  ['track', 'track_order'],
  ['Where is my order?', 'track_order'],
  ["where's my package", 'track_order'],
  ['order status', 'track_order'],
  ['What is the status of my order?', 'track_order'],
  ['how can I follow my order?', 'track_order'],
  ['has my order shipped yet', 'track_order'],
  ['ABCD-2345', 'track_order'],
  ['my code is abcd2345', 'track_order'],
  ['https://shop.example/track?code=ABCD-2345', 'track_order'],
  // … and what is not
  ['I ordered pizza yesterday', 'unknown'],
  ['do you have a database', 'unknown'],
  ['I like the soundtrack in your video', 'unknown'],
  ['you have a good track record', 'unknown'],
  ['write to abcd2345@example.com', 'contact'],
  ['the space is 245x85cm', 'unknown'],
  ['my serial is ABCD-23456', 'unknown'],
  // buying
  ['I want to order a dining table', 'buy', 'order', 'dining-table'],
  ["I'd like to buy two desks", 'buy', 'order', 'desk'],
  ['Get a quote', 'buy', 'quote', null],
  ['can I get a quote for a bookcase?', 'buy', 'quote', 'shelving'],
  ["I'm interested in a bed frame", 'buy', 'inquiry', 'bed-frame'],
  ['need a desk for my home office', 'buy', 'inquiry', 'desk'],
  ['I want to place an order', 'buy', 'order', null],
  ['Can I order online?', 'buy', 'order', null],
  ["I'd like to book an appointment", 'buy', 'order', null],
  ['order 2 tables please', 'buy', 'order', 'dining-table'],
  ["I don't know which desk to buy", 'buy', 'order', 'desk'],
  ['how much is a dining table?', 'price', 'quote', 'dining-table'],
  ['Price for shelves?', 'price', 'quote', 'shelving'],
  // … and what is not
  ["I don't want to buy anything", 'unknown', null],
  ["I'm not interested in a desk", 'offering', null, 'desk'],
  ['Can I change my order after confirming it?', 'unknown', null],
  ['in order to fit, it must be small', 'unknown', null],
  ['I am reading a good book in bed', 'offering', null, 'bed-frame'],
  ['I work for an enterprise', 'unknown', null],
  ['this advice is priceless', 'unknown', null],
  ['I recorded a video', 'unknown', null],
  ['the border is broken', 'unknown', null],
  // facts
  ['What are your opening hours?', 'hours'],
  ['are you open on Sunday?', 'hours'],
  ['when do you close', 'hours'],
  ['Hours?', 'hours'],
  ['how many hours does it take to build?', 'lead_time'],
  ['Where are you located?', 'location'],
  ['what is your address', 'location'],
  ['how can I contact you?', 'location'],
  ['What do you offer?', 'offerings'],
  ['what kind of things can you do', 'offerings'],
  ['show me your products', 'offerings'],
  ['menu', 'offerings'],
  ['What does it cost?', 'price', null, null],
  ['your prices', 'price', null, null],
  ['How long does a bed frame take?', 'lead_time', null, 'bed-frame'],
  ['what is the lead time for desks', 'lead_time', null, 'desk'],
  ['when can I get it delivered', 'lead_time'],
  ['how much time do you need', 'lead_time', null],
  ['do you make bookcases', 'offering', null, 'shelving'],
  // small talk
  ['Hi', 'greeting'],
  ['hello there!', 'greeting'],
  ['Good morning, how are you?', 'greeting'],
  ['hi, I have a question', 'greeting'],
  ['Hi, what are your hours?', 'hours'],
  ['hidden drawers', 'unknown'],
  ['thanks a lot', 'thanks'],
  ['No, thank you', 'thanks'],
  ['ok bye', 'bye'],
  ['have a nice day', 'bye'],
  ['ok', 'ack'],
  ['Sounds good!', 'ack'],
  // contact details without a question
  ['anna@example.com', 'contact'],
  ['+44 20 7946 0958', 'contact'],
  // nothing at all
  ['???', 'unknown'],
  ['stop', 'unknown'],
  ['asdf qwer', 'unknown'],
  ['', 'unknown'],
]);

test('the matrix is large enough to mean something', () => assert.ok(MATRIX.length >= 80));

for (const [text, intent, buying, offering] of MATRIX) {
  test(`intent of ${JSON.stringify(text)} is ${intent}`, () => {
    const result = detect(text);
    assert.equal(result.intent, intent);
    if (buying !== undefined) assert.equal(result.buying, buying, 'buying');
    if (offering !== undefined) assert.equal(result.offering?.key ?? null, offering, 'offering');
  });
}

test('opt-out exists on WhatsApp only and must be the whole message', () => {
  for (const text of ['STOP', 'stop.', 'Unsubscribe', 'please stop messaging me', 'stop sending me messages', 'opt out',
    'Stop all']) {
    assert.equal(detect(text, { channel: 'whatsapp' }).intent, 'opt_out', text);
    assert.notEqual(detect(text, { channel: 'web' }).intent, 'opt_out', text);
  }
  for (const text of ['can I stop by the shop?', 'my clock stopped', "don't stop", 'the bus stop']) {
    assert.notEqual(detect(text, { channel: 'whatsapp' }).intent, 'opt_out', text);
  }
});

test('while contact details are awaited, weaker signs count', () => {
  const state = { awaiting: /** @type {const} */ ('contact') };
  const intent = (/** @type {string} */ text) => detect(text, { state }).intent;
  assert.equal(intent('Anna, +1 555 010 0200'), 'contact');
  assert.equal(intent('sure, call me on +1 555 010 0200'), 'contact', 'an answer, not a request for a person');
  assert.equal(intent('call me'), 'handoff');
  assert.equal(intent('talk to a person please, +1 555 010 0200'), 'handoff');
  assert.equal(intent('no thanks'), 'decline');
  assert.equal(intent("I'd rather not"), 'decline');
  assert.equal(intent('no, my number is +1 555 010 0200'), 'contact');
  assert.equal(intent('what are your hours?'), 'hours');
});

test('code-shaped tokens', () => {
  const codes = (/** @type {string} */ text) => findOrderCodes(text);
  assert.deepEqual(codes('abcd-2345'), { sure: ['ABCD2345'], maybe: [] });
  assert.deepEqual(codes('Codes ABCD2345, and wxyz–6789!').sure, ['ABCD2345', 'WXYZ6789'], 'a typographic dash');
  assert.deepEqual(codes('database').maybe, ['DATABASE']);
  assert.deepEqual(codes('2345-6789').maybe, ['23456789']);
  assert.deepEqual(codes('ABCD 2345').maybe, ['ABCD2345']);
  for (const text of ['ABCD-234O', 'ABCD-1234', 'ABCDE-2345', 'ABCD-2345-6789', 'xABCD2345', 'a.abcd2345@x.org',
    'https://x.org/abcd2345', 'été2ABCD234']) {
    assert.deepEqual(codes(text), { sure: [], maybe: [] }, text);
  }
  assert.deepEqual(detect('where is my order abcdefgh').codes, ['ABCDEFGH']);
  assert.deepEqual(detect('ABCDEFGH', { state: { awaiting: 'order_code' } }).codes, ['ABCDEFGH']);
  assert.equal(detect('ABCDEFGH').intent, 'unknown', 'a word when nobody talks about orders');
  const orderExists = (/** @type {string} */ code) => code === 'ABCDEFGH';
  const known = detect('I just placed abcd-efgh, database', { orderExists });
  assert.deepEqual([known.intent, known.codes], ['track_order', ['ABCDEFGH']], 'unless there is such an order');
});

test('contact extraction', () => {
  /** @type {[string, { phone?: string | null, email?: string | null, name?: string, badPhone?: boolean }][]} */
  const cases = [
    ["I'm Anna, +1 (555) 010-0200", { phone: '15550100200', name: 'Anna' }],
    ['my name is anna smith and my email is Anna.Smith@Example.COM.',
      { email: 'anna.smith@example.com', name: 'anna smith' }],
    ['this is Jean-Luc O’Neil: 0044 20 7946 0958', { phone: '442079460958', name: "Jean-Luc O'Neil" }],
    ['Anna Smith\n+44 (0)20 7946 0958', { phone: '442079460958', name: 'Anna Smith' }],
    ['anna, anna@example.com', { email: 'anna@example.com', name: 'anna' }],
    ['anna@example.com, Anna', { email: 'anna@example.com', name: 'Anna' }],
    ['Sure, my number is +1 555 010 0200', { phone: '15550100200', name: '' }],
    ["I'm looking for a desk, anna@example.com", { email: 'anna@example.com', name: '' }],
    ['this is great, write to anna@example.com', { email: 'anna@example.com', name: '' }],
    ['Name: Zoë Müller, zoe@example.com', { email: 'zoe@example.com', name: 'Zoë Müller' }],
    ['+٩٧١ ٥٠ ١٢٣ ٤٥٦٧', { phone: '971501234567' }],
    ['my phone is 555 0100', { phone: null, badPhone: true }],
    ['it should be 120 x 80 x 75', { phone: null, badPhone: false }],
    ['needed by 2025-12-24 please, call', { phone: null, badPhone: false }],
    ['order number 5550100200', { phone: null, badPhone: false }],
    ['I paid $1,234,567 for it', { phone: null, badPhone: false }],
    ['not an address: anna@localhost', { email: null }],
  ];
  for (const [text, expected] of cases) {
    const found = extractContact(text);
    for (const [key, value] of Object.entries(expected)) {
      assert.equal(/** @type {any} */ (found)[key], value, `${key} of ${JSON.stringify(text)}`);
    }
  }
  assert.equal(extractContact('Anna Smith', { expected: true }).name, 'Anna Smith');
  assert.equal(extractContact('Anna Smith').name, '');
  assert.equal(extractContact('Yes please', { expected: true }).name, '');
  assert.deepEqual(extractContact('5550100', { expected: true, normalizePhone: (raw) => `1${raw}` }).guess,
    { phone: '15550100', shown: '+1 5550100', typed: '5550100', rest: '' }, 'a completed number is only a guess');
  assert.equal(basicPhone('07946 0958', '44'), '4479460958');
  assert.equal(basicPhone('07946 0958'), null);
  assert.equal(basicPhone('+123'), null);
});

test('offerings match by name, key, word and tag, in singular and plural', () => {
  const keys = (/** @type {string} */ text) => matchOfferings(text, offerings).map((o) => o.key);
  assert.deepEqual(keys('an oak dining table'), ['dining-table'], 'the name beats the tag of the others');
  assert.deepEqual(keys('one shelf'), ['shelving']);
  assert.deepEqual(keys('BEDS'), ['bed-frame']);
  assert.deepEqual(keys('table and desk'), ['dining-table', 'desk']);
  assert.deepEqual(keys('walnut'), ['dining-table', 'desk']);
  assert.deepEqual(keys('made to measure'), ['shelving']);
  assert.deepEqual(keys('stable tablets, a deskjet and embedded'), [], 'inside other words');
  const [cafe, sushi] = normalizeConfig(minimalConfig({
    offerings: [{ key: 'coffee', name: 'Café crème' }, { key: 'sushi', name: '寿司セット' }],
  })).offerings;
  assert.deepEqual(matchOfferings('un cafe creme', [cafe, sushi]), [cafe]);
  assert.deepEqual(matchOfferings('寿司セットをください', [cafe, sushi]), [sushi]);
});

test('hostile input is handled quickly', () => {
  for (const text of ['a'.repeat(4000), '1 '.repeat(2000), 'talk to a '.repeat(400), "i'm ".repeat(1000),
    '@'.repeat(4000),
    'a.'.repeat(1000) + '@' + 'a.'.repeat(1000), '+'.repeat(4000), 'order '.repeat(600), '\u0000\ud800'.repeat(900),
    'when can i '.repeat(360), 'not want '.repeat(400), '('.repeat(4000), 'hi '.repeat(1300)]) {
    const started = performance.now();
    for (const awaiting of /** @type {const} */ ([null, 'contact', 'order_code'])) {
      detect(text, { state: { awaiting }, channel: 'whatsapp' });
    }
    const ms = performance.now() - started;
    assert.ok(ms < 1000, `${JSON.stringify(text.slice(0, 20))} took ${Math.round(ms)} ms`);
  }
});

/* ---------------------------------------------------------------------------------------------- answers */

/** @param {string} text @param {any} [cfg] @param {any[]} [articles] */
const answer = (text, cfg = config, articles = []) => (
  ruleReply(detectIntent(text, { offerings: cfg.offerings }), { config: cfg, kb: articles })
);

test('answers use the configured facts', () => {
  assert.equal(answer('how much is a dining table'), 'Dining tables: from $450, usual lead time 3–4 weeks.');
  assert.match(answer('how much is a repair'), /Repair and restoration: quoted from photos/);
  assert.match(answer('prices?'), /Dining tables: from \$450[^]*Bed frames: from \$620/);
  assert.match(answer('price for a table and a desk'), /\$450[^]*\$390/);
  assert.equal(answer('how long does a desk take?'), 'Our usual lead time for Desks and workspaces is 3–4 weeks.');
  assert.equal(answer('opening hours'), 'Our opening hours: Mon–Sat 9:00–18:00.');
  assert.match(answer('hello'), /I'm Maya from Maple & Oak Workshop/);
  assert.match(answer('are you a bot?'), /automated assistant/);
  assert.match(answer('what do you offer?'), /Shelves and bookcases/);
  assert.match(answer('do you make shelves?'), /alcoves.*from \$280/);
  assert.match(answer('asdf'), /not sure.*talk to a person/);
  assert.match(answer('where are you?'), /talk to a person/, 'no contact detail is configured');
});

test('prices follow currency, locale and the style of the note', () => {
  const cfg = normalizeConfig(minimalConfig({
    business: {
      name: 'Laden', currency: 'EUR', locale: 'de-DE', email: 'a@b.de', phone: '030 123', whatsappNumber: '4930123456',
    },
    offerings: [{ key: 'a', name: 'Alpha', priceFrom: 1234.5 },
      { key: 'b', name: 'Beta', priceFrom: 20, priceNote: 'per hour' },
      { key: 'c', name: 'Gamma' }],
  }));
  assert.equal(priceText(cfg.offerings[0], cfg).replace(/\s/g, ' '), 'from 1.234,50 €');
  assert.equal(priceText(cfg.offerings[1], cfg).replace(/\s/g, ' '), '20 € (per hour)');
  assert.equal(priceText(cfg.offerings[2], cfg), '');
  assert.match(answer('how much is gamma', cfg), /price Gamma individually/);
  assert.match(answer('contact details', cfg), /030 123[^]*wa\.me\/4930123456[^]*a@b\.de/);
  assert.match(answer('opening hours', cfg), /don't have our opening hours/);
  assert.match(answer('how long does it take', cfg), /talk to a person/);
});

test('the knowledge base answers only what it is about', () => {
  assert.match(answer('Can I change my order?', config, kb), /Small changes/);
  assert.match(answer('which woods do you use', config, kb), /oak, walnut, ash and maple/);
  assert.match(answer('Get a quote', config, kb), /Use the form/);
  assert.match(answer('do you have parking', config, kb), /not sure/);
  assert.match(answer('how much is a desk', config, kb), /\$390/, 'a named offering beats an article');
  assert.equal(bestKbHit('??', kb), null);
  const tagged = { question: 'By car', answer: 'Behind the house.', score: 0.9 };
  assert.match(answer('is there parking', config, [tagged]), /Behind/, 'the search knows the tags');
  assert.equal(bestKbHit('do you deliver', [{ question: 'Is delivery included?', answer: 'Yes.' }])?.answer, 'Yes.');
});
