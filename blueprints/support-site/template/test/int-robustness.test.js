// @ts-check
/** Repeats, crowds, restarts and shutdown of the whole site (SPEC §4, §6, §11). */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createApp } from '../src/app.js';
import { CHAT_ALERTS_PER_WINDOW } from '../src/notify/alerts.js';
import { OWNER, SHOP_CONFIG, startShop } from './fake-graph-api.js';
import {
  ADMIN, CookieJar, createCollectingLogger, createFakeClock, FAST_COST, httpRequest, removeDir, tempDir, waitUntil,
} from './helpers.js';

const ANN = '15550100200';
const MINUTE = 60_000;
const BROWSER = 'Mozilla/5.0 (X11; Linux x86_64) Firefox/140.0';
const AI_ENV = { AI_BASE_URL: 'http://ai.test/v1', AI_MODEL: 'm' };

/** @param {any} init @returns {string} the visitor's latest text in a request to the model */
const askedFor = (init) => JSON.parse(init.body).messages.at(-1).content.split('\n').at(-1);

/** @param {any[]} messages */
const bodies = (messages) => messages.map((m) => m.body);

/** @param {string} content */
const completion = (content) => new Response(JSON.stringify({ choices: [{ message: { content } }] }));

test('a message sent twice, one after the other or at once, counts once', async (t) => {
  const s = await startShop(t);
  const ann = s.visitor();
  await ann.open();
  const order = () => ann.post('I want to order a table', 'x1');
  const [a, b] = await Promise.all([order(), order()]);
  const c = await order();
  assert.deepEqual([b.json, c.json], [a.json, a.json]);
  assert.equal(s.count('messages'), 3);
  await Promise.all([ann.post('ben@example.com', 'x2'), ann.post('ben@example.com', 'x2')]);
  assert.deepEqual([s.count('interests'), s.count('customers'), s.alerts().length], [1, 1, 2]);

  await s.visitor().form();
  const input = { from: ANN, text: 'Do you deliver?', providerId: 'wamid.same' };
  const results = await Promise.all([s.whatsapp.handleInbound(input), s.whatsapp.handleInbound(input)]);
  assert.deepEqual(results.map(({ route }) => route), ['customer', 'duplicate']);
  assert.equal(s.outbox({ purpose: 'chat_reply' }).length, 1);
});

test('two messages at once in one chat are answered one after the other', async (t) => {
  const s = await startShop(t, {
    env: AI_ENV,
    fetch: /** @type {any} */ (async (/** @type {string} */ _url, /** @type {any} */ init) => {
      const text = askedFor(init);
      await new Promise((resolve) => setTimeout(resolve, text === 'first' ? 40 : 1));
      return completion(`re ${text}`);
    }),
  });
  const ann = s.visitor();
  await ann.open();
  const stream = await ann.stream();
  const first = ann.post('first');
  await new Promise((resolve) => setTimeout(resolve, 5));
  const answers = await Promise.all([first, ann.post('second')]);
  assert.deepEqual(answers.map((r) => bodies(r.json.replies)), [['re first'], ['re second']]);
  const { messages } = (await ann.open()).json;
  assert.deepEqual(bodies(messages.slice(1)), ['first', 're first', 'second', 're second']);
  await stream.waitFor((e) => e.data.body === 're second');
  const pushed = stream.events.filter((e) => e.event === 'message').map((e) => e.data);
  assert.deepEqual(bodies(pushed), ['re first', 're second']);
});

test('50 visitors chatting at the same time: nothing is lost and nobody hears somebody else', async (t) => {
  const s = await startShop(t, {
    env: { ...AI_ENV, TRUST_PROXY: '1' },
    fetch: /** @type {any} */ (async (/** @type {string} */ _url, /** @type {any} */ init) => {
      const text = askedFor(init);
      await new Promise((resolve) => setTimeout(resolve, (text.length * 7) % 13));
      return completion(`re ${text}`);
    }),
  });
  await Promise.all(Array.from({ length: 50 }, async (_, i) => {
    const visitor = s.visitor({ 'user-agent': BROWSER, 'x-forwarded-for': `203.0.113.${i}` });
    await visitor.visit();
    await visitor.open();
    const stream = await visitor.stream();
    const texts = [`word${i} one`, `word${i} two`, `word${i} three`];
    for (const text of texts) assert.deepEqual(await visitor.say(text), [`re ${text}`]);
    const { messages } = (await visitor.open()).json;
    assert.deepEqual(bodies(messages.slice(1)), texts.flatMap((text) => [text, `re ${text}`]));
    await stream.waitFor((e) => e.data.body === `re ${texts[2]}`);
    assert.deepEqual(stream.events.filter((e) => e.event === 'message').map((e) => e.data.body),
      texts.map((text) => `re ${text}`));
    stream.close();
  }));
  assert.deepEqual([s.count('visitors'), s.count('conversations'), s.count('messages')], [50, 50, 350]);
  assert.equal(s.eventsOf('visitor.new').length, 50);
  // 50 chats within seconds: the owner hears about the first ones, then once that alerts are paused (SPEC §7).
  const alerts = s.alerts();
  assert.equal(alerts.length, CHAT_ALERTS_PER_WINDOW + 1);
  assert.equal(alerts.filter((line) => /alerts about new chats are paused/.test(line)).length, 1);
  assert.deepEqual(s.site.errors(), []);
});

test('after a restart on the same data everything goes on where it stopped', async (t) => {
  const dataDir = tempDir();
  t.after(() => removeDir(dataDir));
  const clock = createFakeClock();
  const cookieJar = new CookieJar();
  /** @type {import('./helpers.js').LogEntry[]} */
  const logs = [];
  /** @param {(url: string, app: import('../src/app.js').App) => Promise<any>} use */
  const run = async (use) => {
    const app = await createApp({
      dataDir, config: SHOP_CONFIG, clock, port: 0, host: '127.0.0.1', passwordCost: FAST_COST,
      logger: createCollectingLogger(logs),
      env: { ADMIN_PASSWORD: ADMIN.password, OWNER_WHATSAPP: `+${OWNER}`, PUBLIC_URL: 'https://oak.example' },
    });
    try {
      return await use((await app.start()).url, app);
    } finally {
      await app.stop();
    }
  };
  /** @param {string} url @param {string} method @param {string} path @param {any} [body] */
  const call = (url, method, path, body) => httpRequest(url, method, path, {
    cookieJar, headers: { 'user-agent': BROWSER }, ...(body ? { body } : {}),
  });

  const { code, orderId } = await run(async (url, app) => {
    await call(url, 'POST', '/api/visit', { path: '/' });
    await call(url, 'POST', '/api/chat/messages', { text: 'I want a quote for a desk', clientId: 'a1' });
    const { orderCode } = (await call(url, 'POST', '/api/interest', {
      name: 'Ann Lee', phone: `+${ANN}`, kind: 'order', offeringKey: 'table', consent: true,
    })).json;
    await call(url, 'POST', '/api/chat/messages', { text: 'talk to a person', clientId: 'a2' });
    app.settings.set('notifications.dailySummaryHour', 9);
    return { code: orderCode, orderId: app.services.orders.getOrderByCode(orderCode).id };
  });

  await run(async (url, app) => {
    const { chat, orders, whatsapp } = app.services;
    assert.deepEqual((await call(url, 'POST', '/api/visit', { path: '/' })).json, { isNew: false, chatEnabled: true });
    const opened = (await call(url, 'GET', '/api/chat')).json;
    assert.deepEqual([opened.conversation.mode, opened.messages.length], ['human', 5]);
    // The browser did not get the answer before the restart and sends its message again.
    const again = await call(url, 'POST', '/api/chat/messages', { text: 'talk to a person', clientId: 'a2' });
    assert.equal(again.json.replies[0].body, 'A colleague is coming.');
    assert.equal(chat.listMessages(opened.conversation.id).length, 5);
    assert.equal((await call(url, 'GET', `/api/orders/track?code=${code}`)).json.status, 'received');
    assert.equal(app.settings.effective('notifications').dailySummaryHour, 9);

    const sent = () => whatsapp.listMessages({ direction: 'out', limit: 100 }).total;
    const before = sent();
    app.bus.emit('order.created', {
      order: orders.getOrder(orderId), customer: app.services.customers.getByPhone(`+${ANN}`),
    });
    assert.equal(sent(), before, 'what was announced before the restart is not announced again');
    await whatsapp.processOutbox();
    assert.equal(whatsapp.listMessages({ status: 'queued' }).total, 0);
    orders.setStatus(orderId, 'ready');
    assert.equal(sent(), before + 1);
    clock.advance(11 * MINUTE);
    await call(url, 'POST', '/api/chat/messages', { text: 'still there?', clientId: 'a3' });
    assert.equal(sent(), before + 2, 'the owner is reminded of the waiting visitor');
  });
  assert.deepEqual(logs.filter((entry) => entry.level === 'error'
    && !entry.message.startsWith('Files of the web site')), []);
});

test('stopping cancels a hanging model, answers by the rules and leaves the reply for the next start', async (t) => {
  let asked = false;
  const s = await startShop(t, {
    env: AI_ENV,
    fetch: /** @type {any} */ (() => {
      asked = true;
      return new Promise(() => {});
    }),
  });
  await s.visitor().form();
  /** @type {any} */
  let left;
  const handled = s.write(ANN, 'Do you deliver?').then((/** @type {any} */ result) => {
    left = s.outbox({ purpose: 'chat_reply' }).map((m) => [m.body, m.status]);
    return result;
  });
  await waitUntil(() => asked);
  const started = performance.now();
  await s.site.close();
  assert.ok(performance.now() - started < 3000, 'WhatsApp does not wait for the time limit of the model');
  assert.equal((await handled).answered, true);
  assert.deepEqual(left, [['Yes, within 50 miles.', 'queued']]);
  assert.deepEqual(s.site.logs.filter((l) => /too long|did not finish/.test(l.message)), []);
  assert.deepEqual(s.site.errors(), []);
});
