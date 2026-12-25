// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openDb } from '../src/db.js';
import { migrate } from '../src/schema.js';
import { createOutbox, DeliveryError, MAX_ATTEMPTS, splitText } from '../src/whatsapp/outbox.js';
import { createCollectingLogger, createFakeClock, startTestApp, waitUntil } from './helpers.js';

const ANN = '4915123456789';
const BOB = '447911123456';
const SEC = 1000;
const MIN = 60 * SEC;

/** @typedef {import('../src/whatsapp/outbox.js').OutgoingMessage} OutgoingMessage */

/**
 * An outbox on its own database with a scripted driver.
 * @param {import('node:test').TestContext} t @param {{ optedIn?: string[], paced?: boolean }} [options]
 */
function setup(t, { optedIn = [ANN, BOB], paced = true } = {}) {
  const db = openDb(':memory:');
  migrate(db);
  t.after(() => db.close());
  const clock = createFakeClock();
  /** @type {import('./helpers.js').LogEntry[]} */
  const logs = [];
  /** @type {{ id: number, status: string }[]} */
  const statuses = [];
  /** @type {number[]} */
  const wakes = [];
  const driver = {
    /** @type {any} */ name: 'mock',
    paced,
    maxTextLength: 100,
    state: /** @type {any} */ ('ready'),
    /** @type {OutgoingMessage[]} */ sent: [],
    /** @type {(message: OutgoingMessage) => any} */ behave: () => ({ providerId: `p${driver.sent.length}` }),
    async start() {},
    async stop() {},
    status: () => ({ state: driver.state, detail: '', canReceive: true }),
    async send(/** @type {OutgoingMessage} */ message) {
      driver.sent.push(message);
      return driver.behave(message);
    },
  };
  const consent = new Set(optedIn);
  const make = () => createOutbox({
    db,
    clock,
    log: createCollectingLogger(logs),
    bus: /** @type {any} */ ({ emit: (/** @type {string} */ _, /** @type {any} */ payload) => statuses.push(payload) }),
    getDriver: () => driver,
    defaultCountry: () => '49',
    mayWriteTo: ({ phone }) => phone !== null && consent.has(phone),
    wakeIn: (ms) => void wakes.push(ms),
  });
  const outbox = make();
  /** @param {string} text @param {object} [extra] */
  const add = (text, extra) => outbox.enqueue({ to: `+${ANN}`, text, purpose: 'customer_update', ...extra });
  /** @param {number} id @returns {any} */
  const row = (id) => outbox.getMessage(id);
  return { db, clock, logs, statuses, wakes, driver, consent, outbox, make, add, row };
}

test('outbox: a queued message is sent once and its state is announced', async (t) => {
  const { outbox, driver, add, row, statuses } = setup(t);
  const message = add('Hello', { related: { type: 'order', id: 7 } });
  assert.deepEqual(
    [message.status, message.phone, message.purpose, message.attempts, message.related_type, message.related_id],
    ['queued', ANN, 'customer_update', 0, 'order', 7],
  );
  assert.deepEqual(await outbox.processOutbox(), { sent: 1, failed: 0 });
  assert.deepEqual(driver.sent, [
    { to: ANN, userId: null, text: 'Hello', template: null, purpose: 'customer_update' },
  ]);
  const { status, provider_id: providerId, attempts, error, next_attempt_at: next, template } = row(message.id);
  assert.deepEqual([status, providerId, attempts, error, next, template], ['sent', 'p1', 1, null, null, null]);
  assert.deepEqual(statuses, [{ id: message.id, status: 'sent' }]);
  assert.deepEqual(await outbox.processOutbox(), { sent: 0, failed: 0 });
});

test('outbox: enqueue validates and normalises', (t) => {
  const { outbox, add } = setup(t);
  assert.equal(add('x', { to: '0151 23456789' }).phone, ANN);
  assert.equal(add('x', { to: ANN }).phone, ANN);
  assert.equal(add('x', { to: '33612345678' }).phone, '33612345678', 'stored digits never get another country code');
  assert.equal(add('x', { to: undefined, userId: 'US.13491208655302741918' }).wa_user_id, 'US.13491208655302741918');
  /** @type {[object, string][]} */
  const invalid = [
    [{ to: '12' }, 'to'], [{ to: 'call me' }, 'to'], [{ to: undefined }, 'to'], [{ to: '' }, 'to'],
    [{ to: undefined, userId: 'a b\nc' }, 'userId'], [{ text: '   ' }, 'text'], [{ text: undefined }, 'text'],
    [{ text: 'x'.repeat(20_001) }, 'text'], [{ purpose: 'inbound' }, 'purpose'], [{ purpose: 'spam' }, 'purpose'],
    [{ template: {} }, 'template'], [{ template: { name: 'a b' } }, 'template'],
  ];
  for (const [extra, field] of invalid) {
    assert.throws(() => add('x', extra), (/** @type {any} */ err) => err.status === 400 && field in err.fields,
      JSON.stringify(extra).slice(0, 80));
  }
  assert.equal(outbox.listMessages().total, 4, 'nothing invalid was stored');
});

test('outbox: retries after 30 s, 2 min, 10 min and 1 h, then gives up', async (t) => {
  const { outbox, driver, add, row, clock, statuses } = setup(t);
  driver.behave = () => {
    throw new DeliveryError('Network down');
  };
  const { id } = add('Hello');
  for (const [i, delay] of [30 * SEC, 2 * MIN, 10 * MIN, 60 * MIN].entries()) {
    assert.deepEqual(await outbox.processOutbox(), { sent: 0, failed: 1 });
    assert.equal(driver.sent.length, i + 1);
    const { status, attempts, next_attempt_at: next, error } = row(id);
    assert.deepEqual([status, attempts, next, error],
      ['queued', i + 1, clock.now() + delay, 'Network down. It will be tried again.']);
    clock.advance(delay - 1);
    assert.deepEqual(await outbox.processOutbox(), { sent: 0, failed: 0 }, 'not before the time');
    clock.advance(1);
  }
  await outbox.processOutbox();
  assert.equal(driver.sent.length, MAX_ATTEMPTS);
  assert.deepEqual([row(id).status, row(id).attempts, row(id).next_attempt_at], ['failed', 5, null]);
  assert.equal(row(id).error,
    'Network down. It was given up after 5 attempts. Send it again from the WhatsApp page.', 'no promise any more');
  assert.deepEqual(statuses, [{ id, status: 'failed' }]);
  clock.advance(24 * 60 * MIN);
  await outbox.processOutbox();
  assert.equal(driver.sent.length, MAX_ATTEMPTS);
});

test('outbox: a later attempt can succeed and clears the error', async (t) => {
  const { outbox, driver, add, row, clock } = setup(t);
  driver.behave = () => {
    throw new Error('fetch failed for Bearer abcdef123456');
  };
  const { id } = add('Hello');
  await outbox.processOutbox();
  assert.equal(row(id).error, 'fetch failed for Bearer [redacted]. It will be tried again.',
    'unknown errors are retried, without secrets');
  driver.behave = () => ({ providerId: 'ok' });
  clock.advance(30 * SEC);
  await outbox.processOutbox();
  assert.deepEqual([row(id).status, row(id).error, row(id).attempts], ['sent', null, 2]);
});

test('outbox: permanent errors are not retried, but can be sent again by hand', async (t) => {
  const { outbox, driver, add, row, clock } = setup(t);
  driver.behave = () => {
    throw new DeliveryError('Not on WhatsApp', { permanent: true });
  };
  const { id } = add('Hello');
  await outbox.processOutbox();
  assert.deepEqual([row(id).status, row(id).error, row(id).attempts], ['failed', 'Not on WhatsApp', 1]);
  clock.advance(48 * 60 * MIN);
  await outbox.processOutbox();
  assert.equal(driver.sent.length, 1);

  driver.behave = () => ({ providerId: 'second' });
  assert.equal(outbox.retry(id).status, 'queued');
  await outbox.processOutbox();
  assert.equal(row(id).status, 'sent', 'an old message does not expire right after it was queued again');
  assert.throws(() => outbox.retry(id), { status: 409 });
  assert.throws(() => outbox.retry(999), { status: 404 });
});

test('outbox: a driver may bring its own retry schedule, which holds back the recipient', async (t) => {
  const { outbox, driver, add, row, clock } = setup(t);
  driver.behave = ({ to }) => {
    if (to === ANN) throw new DeliveryError('Too fast', { retryDelaysMs: [4 * SEC, 16 * SEC] });
    return { providerId: null };
  };
  const first = add('one');
  add('two');
  const other = add('three', { to: `+${BOB}` });
  await outbox.processOutbox();
  assert.equal(row(first.id).next_attempt_at, clock.now() + 4 * SEC);
  clock.advance(SEC);
  await outbox.processOutbox();
  assert.deepEqual(driver.sent.map((m) => m.text), ['one', 'three'], 'the second message to Ann waits as well');
  assert.equal(row(other.id).status, 'sent');
  clock.advance(3 * SEC);
  await outbox.processOutbox();
  assert.equal(driver.sent[2].text, 'one');
  assert.equal(row(first.id).next_attempt_at, clock.now() + 16 * SEC);
});

test('outbox: at most one message per second', async (t) => {
  const { outbox, driver, clock, wakes } = setup(t);
  for (let i = 0; i < 3; i++) outbox.enqueue({ to: `+4915123456${i}00`, text: `m${i}`, purpose: 'owner_alert' });
  assert.deepEqual(await outbox.processOutbox(), { sent: 1, failed: 0 });
  assert.deepEqual(wakes, [1000], 'asks to be called again');
  clock.advance(999);
  assert.deepEqual(await outbox.processOutbox(), { sent: 0, failed: 0 });
  assert.deepEqual(wakes, [1000, 1]);
  clock.advance(1);
  await outbox.processOutbox();
  clock.advance(1000);
  await outbox.processOutbox();
  assert.deepEqual(driver.sent.map((m) => m.text), ['m0', 'm1', 'm2']);
});

test('outbox: after a burst of five one message per 6 s to the same person, others are not held up', async (t) => {
  const { outbox, driver, clock } = setup(t);
  const alert = (/** @type {string} */ to, /** @type {string} */ text) => outbox.enqueue({
    to, text, purpose: 'owner_alert',
  });
  const start = clock.now();
  /** @type {[string, number][]} */
  const times = [];
  driver.behave = ({ text }) => {
    times.push([text, (clock.now() - start) / 1000]);
    return { providerId: null };
  };
  for (let i = 0; i < 8; i++) alert(ANN, `a${i}`);
  alert(BOB, 'b');
  for (let second = 0; second <= 30; second++) {
    await outbox.processOutbox();
    clock.advance(1000);
  }
  assert.deepEqual(times.filter(([text]) => text !== 'b').map(([, at]) => at), [0, 1, 2, 3, 4, 6, 12, 18]);
  assert.deepEqual(times.find(([text]) => text === 'b'), ['b', 5]);
});

test('outbox: a clock that is set back does not stop the queue', async (t) => {
  const { outbox, driver, add, clock } = setup(t);
  for (let i = 0; i < 6; i++) add(`m${i}`);
  for (let i = 0; i < 5; i++) {
    await outbox.processOutbox();
    clock.advance(1000);
  }
  clock.advance(-5 * 60 * MIN);
  add('later');
  await outbox.processOutbox();
  clock.advance(6000);
  await outbox.processOutbox();
  assert.ok(driver.sent.length >= 6);
});

test('outbox: customer updates need consent, replies need a conversation the customer started', async (t) => {
  const { db, outbox, driver, add, row, consent } = setup(t, { optedIn: [] });
  const update = add('Your order is ready');
  assert.deepEqual([update.status, update.next_attempt_at], ['failed', null]);
  assert.match(update.error, /not agreed to WhatsApp messages/);
  assert.match(add('Hello?', { purpose: 'chat_reply' }).error, /neither written to you/);
  assert.equal(add('ping', { purpose: 'test' }).status, 'queued');
  assert.equal(add('alert', { purpose: 'owner_alert' }).status, 'queued');

  // The person writes first.
  outbox.record({ direction: 'in', phone: ANN, userId: null, body: 'Hi', providerId: 'in1', at: 1 });
  assert.equal(add('Hello!', { purpose: 'chat_reply' }).status, 'queued');
  assert.equal(add('Your order', {}).status, 'failed', 'writing once is no consent to notifications');

  // A conversation that was started, although no WhatsApp message of that person is stored.
  db.run("INSERT INTO conversations (id, channel, created_at, updated_at) VALUES (5, 'whatsapp', 1, 1)");
  assert.equal(add('x', { purpose: 'chat_reply', to: BOB, conversationId: 5 }).status, 'failed');
  db.run('INSERT INTO messages (conversation_id, direction, sender, body, created_at) '
    + "VALUES (5, 'in', 'customer', 'y', 1)");
  assert.equal(add('x', { purpose: 'chat_reply', to: BOB, conversationId: 5 }).status, 'queued');

  // Consent withdrawn while the message is waiting.
  consent.add(BOB);
  const waiting = add('Shipped', { to: BOB });
  assert.equal(waiting.status, 'queued');
  consent.delete(BOB);
  driver.paced = false;
  await outbox.processOutbox();
  assert.equal(row(waiting.id).status, 'failed');
  assert.ok(!driver.sent.some((m) => m.text === 'Shipped'));
});

test('outbox: overlapping runs and a second worker never send a row twice', async (t) => {
  const { outbox, make, driver, add } = setup(t, { paced: false });
  /** @type {(() => void)[]} */
  const waiting = [];
  driver.behave = () => new Promise((resolve) => waiting.push(() => resolve({ providerId: null })));
  for (let i = 0; i < 4; i++) add(`m${i}`);
  const other = make(); // as in a second process on the same database
  const runs = [outbox.processOutbox(), outbox.processOutbox(), other.processOutbox(), outbox.processOutbox()];
  let done = false;
  const all = Promise.all(runs).then((results) => {
    done = true;
    return results;
  });
  while (!done) {
    waiting.shift()?.();
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.deepEqual(driver.sent.map((m) => m.text).sort(), ['m0', 'm1', 'm2', 'm3']);
  const [a, b, c] = await all;
  assert.equal(a, b, 'overlapping calls share one run');
  assert.equal(a.sent + c.sent, 4);
});

test('outbox: a message stored while a run is ending is picked up by the next call', async (t) => {
  const { outbox, driver, add } = setup(t, { paced: false });
  await outbox.processOutbox();
  const run = outbox.processOutbox();
  add('late');
  await run;
  await outbox.processOutbox();
  assert.equal(driver.sent.length, 1);
});

test('outbox: rows left "sending" by a crash are sent again after two minutes', async (t) => {
  const { db, outbox, driver, add, row, clock } = setup(t);
  const { id } = add('Hello');
  const worn = add('Too often', { to: BOB });
  db.run("UPDATE wa_messages SET status = 'sending', attempts = 1, updated_at = ? WHERE id = ?", clock.now(), id);
  db.run("UPDATE wa_messages SET status = 'sending', attempts = 5, updated_at = ? WHERE id = ?", clock.now(), worn.id);
  clock.advance(2 * MIN - 1);
  await outbox.processOutbox();
  assert.equal(driver.sent.length, 0);
  clock.advance(1);
  await outbox.processOutbox();
  assert.equal(driver.sent.length, 1);
  assert.deepEqual([row(id).status, row(id).attempts], ['sent', 2]);
  assert.deepEqual([row(worn.id).status, row(worn.id).error], ['failed', 'Sending was interrupted several times.']);
});

test('outbox: a slow send of this process is not mistaken for a crash', async (t) => {
  const { outbox, driver, add, clock, row } = setup(t);
  /** @type {(value: any) => void} */
  let finish = () => {};
  driver.behave = () => new Promise((resolve) => {
    finish = resolve;
  });
  const { id } = add('Hello');
  const run = outbox.processOutbox();
  await waitUntil(() => driver.sent.length === 1);
  clock.advance(10 * MIN);
  finish({ providerId: 'slow' });
  assert.deepEqual(await run, { sent: 1, failed: 0 });
  await outbox.processOutbox();
  assert.deepEqual([driver.sent.length, row(id).status], [1, 'sent']);
});

test('outbox: nothing is attempted while the driver is not ready, and old messages expire', async (t) => {
  const { outbox, driver, add, row, clock } = setup(t);
  driver.state = 'disconnected';
  const { id } = add('Your order is ready');
  await outbox.processOutbox();
  assert.deepEqual([row(id).status, row(id).attempts], ['queued', 0]);
  clock.advance(23 * 60 * MIN);
  await outbox.processOutbox();
  assert.equal(row(id).status, 'queued');
  clock.advance(60 * MIN);
  assert.deepEqual(await outbox.processOutbox(), { sent: 0, failed: 1 });
  assert.match(row(id).error, /not connected for 24 hours/);
});

test('outbox: delivery states only move forward', async (t) => {
  const { outbox, add, row, statuses } = setup(t, { paced: false });
  const { id } = add('Hello');
  await outbox.processOutbox();
  const report = (/** @type {string} */ status, /** @type {string} */ error = '') => outbox.applyStatus({
    providerId: 'p1', status, error,
  });
  assert.equal(report('sent'), false);
  assert.equal(report('read'), true);
  assert.equal(report('delivered'), false);
  assert.equal(report('sent'), false);
  assert.equal(report('played'), false);
  assert.equal(report('failed', 'one device'), false);
  assert.equal(report('nonsense'), false);
  assert.equal(row(id).status, 'read');
  assert.deepEqual(statuses.map((s) => s.status), ['sent', 'read']);

  const second = add('Hello again');
  await outbox.processOutbox();
  assert.equal(outbox.applyStatus({ providerId: 'p2', status: 'failed', error: 'No such number' }), true);
  assert.equal(outbox.applyStatus({ providerId: 'p2', status: 'delivered' }), false, 'failed is final');
  assert.deepEqual([row(second.id).status, row(second.id).error],
    ['failed', 'No such number. It was not delivered. Send it again from the WhatsApp page.']);
});

test('outbox: a report that arrives before the answer to our request is not lost', async (t) => {
  const { outbox, driver, add, row } = setup(t, { paced: false });
  driver.behave = () => {
    outbox.applyStatus({ providerId: 'early', status: 'delivered' });
    outbox.applyStatus({ providerId: 'early', status: 'sent' });
    return { providerId: 'early' };
  };
  const { id } = add('Hello');
  await outbox.processOutbox();
  assert.equal(row(id).status, 'delivered');

  driver.behave = () => {
    outbox.applyStatus({ providerId: 'bad', status: 'failed', error: 'Refused' });
    outbox.applyStatus({ providerId: 'bad', status: 'sent' });
    return { providerId: 'bad' };
  };
  const second = add('Hello');
  await outbox.processOutbox();
  assert.equal(row(second.id).status, 'failed');
  assert.match(row(second.id).error, /^Refused\. It was not delivered\./);
});

test('outbox: a provider id that was used before does not break the row', async (t) => {
  const { outbox, driver, add, row } = setup(t, { paced: false });
  driver.behave = () => ({ providerId: 'same' });
  const a = add('one');
  const b = add('two');
  assert.deepEqual(await outbox.processOutbox(), { sent: 2, failed: 0 });
  assert.deepEqual([row(a.id).provider_id, row(b.id).provider_id, row(b.id).status], ['same', null, 'sent']);
});

test('outbox: long texts become several messages in order', async (t) => {
  const { outbox, driver, add } = setup(t, { paced: false });
  const text = `${'First sentence is here. '.repeat(6).trim()}\n\n${'Second part. '.repeat(5).trim()}`;
  const first = add(text);
  const { items } = outbox.listMessages();
  assert.ok(items.length >= 2);
  assert.equal(first.id, items.at(-1)?.id);
  add('after');
  driver.maxTextLength = 40; // another driver took over in the meantime
  await outbox.processOutbox();
  assert.ok(driver.sent.every((m) => m.text.length <= 40));
  const words = driver.sent.map((m) => m.text).filter((m) => m !== 'after').join(' ').split(/\s+/);
  assert.deepEqual(words.sort(), text.split(/\s+/).sort());
});

test('outbox: templates are stored and handed to the driver; a fallback is recorded', async (t) => {
  const { outbox, driver, add, row, clock } = setup(t, { paced: false });
  const template = { name: 'order_update', params: ['ABCD-2345'], language: 'de' };
  const { id } = add('Order ABCD-2345', { template });
  assert.deepEqual([row(id).kind, row(id).template], ['template', template]);
  await outbox.processOutbox();
  assert.deepEqual(driver.sent[0].template, template);

  driver.behave = () => ({ providerId: 'x', template: { name: 'generic', language: 'en', params: ['Hi'] } });
  const plain = add('Hi');
  await outbox.processOutbox();
  assert.deepEqual([row(plain.id).kind, row(plain.id).template.name], ['template', 'generic']);

  driver.behave = () => ({ providerId: 'y' });
  add('free text');
  await outbox.processOutbox();
  const counts = outbox.monthlyCounts();
  assert.deepEqual([counts.freeForm, counts.template], [1, 2]);
  driver.behave = () => ({ providerId: 'z', status: 'simulated' });
  add('demo');
  await outbox.processOutbox();
  assert.equal(outbox.monthlyCounts().freeForm, 1, 'simulated messages cost nothing');
  clock.advance(32 * 24 * 60 * MIN);
  assert.deepEqual([outbox.monthlyCounts().freeForm, outbox.monthlyCounts().template], [0, 0]);
});

test('outbox: anonymised people get nothing', async (t) => {
  const { db, outbox, driver, add, row } = setup(t);
  const { id } = add('Hello', { purpose: 'test' });
  const other = add('Hello', { purpose: 'test', to: undefined, userId: 'US.1' });
  db.run("UPDATE wa_messages SET phone = 'anonymized' WHERE id = ?", id);
  db.run("UPDATE wa_messages SET wa_user_id = 'anonymized' WHERE id = ?", other.id);
  await outbox.processOutbox();
  assert.deepEqual([driver.sent.length, row(id).status, row(other.id).status], [0, 'failed', 'failed']);
});

test('outbox: a stop signal ends the run after the current message', async (t) => {
  const { outbox, driver, add } = setup(t, { paced: false });
  const abort = new AbortController();
  driver.behave = () => {
    abort.abort();
    return { providerId: null };
  };
  add('one');
  add('two');
  assert.deepEqual(await outbox.processOutbox({ signal: abort.signal }), { sent: 1, failed: 0 });
});

test('outbox: list filters', (t) => {
  const { outbox, add } = setup(t);
  add('100% oak');
  add('1000 oak', { to: BOB });
  outbox.record({ direction: 'in', phone: ANN, userId: 'US.1', body: 'Hi', providerId: null, at: 5 });
  assert.equal(outbox.listMessages().total, 3);
  assert.deepEqual(outbox.listMessages({ q: '100%' }).items.map((m) => m.body), ['100% oak']);
  assert.equal(outbox.listMessages({ phone: `+${ANN}` }).total, 2);
  assert.equal(outbox.listMessages({ phone: 'garbage' }).total, 0);
  assert.equal(outbox.listMessages({ userId: 'US.1' }).total, 1);
  assert.equal(outbox.listMessages({ direction: 'in', status: 'received' }).total, 1);
  const page = outbox.listMessages({ limit: 1, offset: 1 });
  assert.deepEqual([page.items.length, page.total, page.items[0].body], [1, 3, '1000 oak']);
  assert.equal(outbox.listMessages(/** @type {any} */ ({ limit: 'x', offset: -4, status: '' })).items.length, 3);
});

test('splitText: boundaries, hard cuts and emoji', () => {
  assert.deepEqual(splitText('short', 10), ['short']);
  assert.deepEqual(splitText('one two\n\nthree four five', 16), ['one two', 'three four five']);
  assert.deepEqual(splitText('Aaa bbb. Ccc ddd eee', 14), ['Aaa bbb.', 'Ccc ddd eee']);
  assert.deepEqual(splitText('aaaa bbbb cccc', 9), ['aaaa bbbb', 'cccc']);
  assert.deepEqual(splitText('x'.repeat(25), 10).map((p) => p.length), [10, 10, 5]);
  const emoji = splitText('😀'.repeat(20), 7);
  assert.ok(emoji.every((part) => part.length <= 7 && !part.includes('\ufffd') && part.isWellFormed()));
  assert.equal(emoji.join(''), '😀'.repeat(20));
  assert.deepEqual(splitText('😀😀', 1).join(''), '😀😀', 'an impossible limit still ends');
  const long = Array.from({ length: 900 }, (_, i) => `word${i}`).join(' ');
  const parts = splitText(long, 4096);
  assert.ok(parts.every((part) => part.length <= 4096));
  assert.equal(parts.join(' '), long);
});

test('service: enqueue starts the worker by itself, also from inside a transaction', async (t) => {
  const site = await startTestApp({ clock: true, env: { OWNER_WHATSAPP: `+${ANN}` } });
  t.after(site.close);
  const { whatsapp } = site.app.services;
  const message = whatsapp.enqueue({ text: 'New order', purpose: 'owner_alert' });
  assert.equal(message.phone, ANN, 'alerts go to the owner by default');
  await waitUntil(() => whatsapp.listMessages().items[0].status === 'simulated');
  assert.throws(() => site.app.db.tx(() => {
    whatsapp.enqueue({ text: 'never happened', purpose: 'owner_alert' });
    throw new Error('rolled back');
  }), /rolled back/);
  await whatsapp.processOutbox();
  assert.equal(whatsapp.listMessages().total, 1);
  assert.deepEqual(site.errors(), []);
});

test('service: stopping waits for the message being sent', async (t) => {
  const site = await startTestApp({ env: { OWNER_WHATSAPP: `+${ANN}` } });
  t.after(site.close);
  const { whatsapp } = site.app.services;
  let finished = false;
  whatsapp.drivers.mock = () => ({
    name: 'mock', maxTextLength: 100, start: async () => {}, stop: async () => {},
    status: () => ({ state: 'ready', detail: '', canReceive: true }),
    async send() {
      await new Promise((resolve) => setTimeout(resolve, 50));
      finished = true;
      return { providerId: null };
    },
  });
  await whatsapp.restart();
  whatsapp.enqueue({ text: 'x', purpose: 'owner_alert' });
  void whatsapp.processOutbox();
  await site.close();
  assert.equal(finished, true);
  assert.deepEqual(site.errors(), []);
});
