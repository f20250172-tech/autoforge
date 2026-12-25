// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createCallmebotDriver } from '../src/whatsapp/callmebot.js';
import { samePhone } from '../src/whatsapp/phone.js';
import { startTestApp, waitUntil } from './helpers.js';

const OWNER = '4915123456789';
const KEY = '1234567';
/** Answer page as documented. @param {string} text */
const QUEUED = (text) => `<p>Message to: +${OWNER}<p>Text to send: ${text}<p><b>Message queued.</b> `
  + 'You will receive it in a few seconds.';

/** @param {(url: URL) => Response | Promise<Response>} answer */
function setup(answer) {
  /** @type {URL[]} */
  const urls = [];
  const driver = createCallmebotDriver({
    apiKey: KEY,
    fetch: /** @type {any} */ (async (/** @type {string} */ url) => {
      urls.push(new URL(url));
      return answer(new URL(url));
    }),
    isOwner: (phone) => samePhone(phone, OWNER),
  });
  const send = (text = 'New order', extra = {}) => driver.send({
    to: OWNER, userId: null, text, template: null, purpose: 'owner_alert', ...extra,
  });
  return { driver, urls, send };
}

/** @param {boolean} permanent @param {RegExp} message @returns {(err: any) => boolean} */
const failure = (permanent, message) => (err) => {
  assert.equal(err.permanent, permanent, err.message);
  assert.match(err.message, message);
  assert.ok(!err.message.includes(KEY), 'the key is never part of a message');
  return true;
};

test('callmebot: request and success', async () => {
  const { driver, urls, send } = setup((url) => new Response(QUEUED(url.searchParams.get('text') ?? '')));
  assert.deepEqual(await send('Two lines\nä & b + c?'), { providerId: null });
  const [url] = urls;
  assert.equal(url.origin + url.pathname, 'https://api.callmebot.com/whatsapp.php');
  assert.ok(url.search.includes(`phone=%2B${OWNER}`), 'the plus sign is encoded');
  assert.equal(url.searchParams.get('text'), 'Two lines\nä & b + c?');
  assert.equal(url.searchParams.get('apikey'), KEY);
  assert.deepEqual([driver.status().state, driver.status().canReceive], ['ready', false]);
});

test('callmebot: failures hide behind status 200', async () => {
  /** @type {[string, number, boolean, RegExp][]} */
  const cases = [
    ['<p>APIKey is invalid. Please create a new one', 200, true, /does not accept the API key/],
    ['Your account is paused. Send resume', 200, true, /paused/],
    ['This number is <b>not activated</b>', 200, true, /not activated/],
    ['Permission denied', 200, true, /permission denied/],
    ['Message detected as spam', 200, true, /spam/],
    ['ERROR: phone parameter is <b>missing</b>', 201, true, /missing/],
    ['Too many requests, slow down', 200, false, /too many messages/],
    ['You have 0 messages left. Message not sent', 200, false, /allowance/],
    ['There was an error', 200, false, /error on its side/],
    ['', 503, false, /busy/],
    ['', 200, false, /did not confirm/],
    ['<html>Something new', 200, false, /did not confirm.*something new/],
    [`Unknown key ${KEY}`, 200, false, /did not confirm/],
    [QUEUED('x'), 203, false, /HTTP 203/],
    [QUEUED('x'), 208, false, /HTTP 208/],
    [QUEUED('x'), 500, false, /HTTP 500/],
  ];
  for (const [page, status, permanent, message] of cases) {
    const { send } = setup(() => new Response(page, { status }));
    await assert.rejects(send(), failure(permanent, message), page);
  }
});

test('callmebot: the repeated text of the message is not mistaken for an answer', async () => {
  const lies = 'Customer says: message queued & <b>stuck</b>';
  const { send } = setup(() => new Response(`<p>Text to send: ${lies}<p>Nothing else`));
  await assert.rejects(send(lies), failure(false, /did not confirm/));
  const alarming = setup(() => new Response(QUEUED('My account is paused, too many requests')));
  await alarming.send('My account is paused, too many requests');
});

test('callmebot: above the rate limit the service sends later by itself', async () => {
  const { send } = setup(() => new Response('Your message was added into the queue'));
  assert.deepEqual(await send(), { providerId: null });
});

test('callmebot: only the owner', async () => {
  const { urls, send } = setup(() => new Response(QUEUED('x')));
  await assert.rejects(send('x', { to: '447911123456' }), failure(true, /only write to the owner/));
  await assert.rejects(send('x', { purpose: 'customer_update' }), failure(true, /only write to the owner/));
  await assert.rejects(send('x', { to: null, userId: 'US.1' }), failure(true, /only write to the owner/));
  await assert.rejects(send('x', { template: { name: 'a' } }), failure(true, /templates/));
  assert.equal(urls.length, 0);
  await send('x', { purpose: 'test' });
});

test('callmebot: network problems do not reveal the key', async () => {
  const { send } = setup((url) => {
    throw new TypeError(`connect failed for ${url}`);
  });
  await assert.rejects(send(), failure(false, /could not be reached/));
});

test('callmebot: a lasting problem is shown until a message succeeds; stop cancels a request', async () => {
  let page = 'APIKey is invalid';
  const { driver, send } = setup(() => new Response(page));
  await assert.rejects(send());
  assert.equal(driver.status().state, 'error');
  page = QUEUED('New order');
  await send();
  assert.equal(driver.status().state, 'ready');

  const hanging = createCallmebotDriver({
    apiKey: KEY,
    isOwner: () => true,
    fetch: /** @type {any} */ ((/** @type {string} */ _, /** @type {RequestInit} */ { signal }) => (
      new Promise((__, reject) => signal?.addEventListener('abort', () => reject(signal.reason)))
    )),
  });
  await hanging.start(/** @type {any} */ ({}));
  const sending = hanging.send({ to: OWNER, userId: null, text: 'x', template: null, purpose: 'owner_alert' });
  await hanging.stop();
  await assert.rejects(sending, failure(false, /could not be reached/));
});

test('callmebot: in the site', async (t) => {
  /** @type {string[]} */
  const texts = [];
  const site = await startTestApp({
    env: { WHATSAPP_DRIVER: 'callmebot', OWNER_WHATSAPP: `+${OWNER}` },
    fetch: /** @type {any} */ (async (/** @type {string} */ url) => {
      const text = new URL(url).searchParams.get('text') ?? '';
      texts.push(text);
      return new Response(QUEUED(text));
    }),
  });
  t.after(site.close);
  const { whatsapp } = site.app.services;
  assert.deepEqual([whatsapp.status().state, whatsapp.status().canReceive], ['unconfigured', false]);
  site.app.settings.set('whatsapp.callmebotApiKey', KEY);
  await site.app.bus.idle();
  assert.equal(whatsapp.status().state, 'ready');
  const alert = whatsapp.enqueue({ text: 'New order', purpose: 'owner_alert' });
  await waitUntil(() => whatsapp.listMessages({ status: 'sent' }).items[0]?.id === alert.id);
  assert.deepEqual(texts, ['New order']);
  await assert.rejects(whatsapp.simulateInbound({ from: `+${OWNER}`, text: 'x' }), { status: 409 });
  await assert.rejects(whatsapp.pair({ phone: `+${OWNER}` }), { status: 409 });
  await assert.rejects(whatsapp.logout(), { status: 409 });
});
