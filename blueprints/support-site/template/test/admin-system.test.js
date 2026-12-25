// @ts-check
// Overview, WhatsApp, knowledge base, settings, exports and backup against the real services (WhatsApp: mock driver).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { csvCell, toCsv } from '../src/api/admin-data.js';
import { openDb } from '../src/db.js';
import { CookieJar, loginAsAdmin, minimalConfig, startTestApp, waitUntil } from './helpers.js';

const BROWSER = { 'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) Firefox/140.0' };

/** @param {import('node:test').TestContext} t @param {Parameters<typeof startTestApp>[0]} [options] */
async function setUp(t, options = {}) {
  const site = await startTestApp({ clock: true, ...options });
  t.after(site.close);
  const admin = await loginAsAdmin(site);
  /** @param {string} method @param {string} url @param {any} [body] */
  const api = (method, url, body) => site.request(method, `/admin/api/${url}`, { ...admin, body });
  const lastAudit = () => {
    const row = site.app.db.get('SELECT action, target, detail FROM audit_log ORDER BY id DESC LIMIT 1');
    return row && { ...row, detail: JSON.parse(row.detail) };
  };
  return { site, api, lastAudit };
}

/* ---------------------------------------------------------------------------------------- overview */

test('the overview counts visitors, chats, leads and orders and tells what happened', async (t) => {
  const { site, api } = await setUp(t);
  const visit = (/** @type {CookieJar} */ cookieJar, headers = BROWSER) => (
    site.request('POST', '/api/visit', { body: { path: '/' }, cookieJar, headers }));
  await visit(new CookieJar());
  site.clock.advance(3 * 24 * 60 * 60_000);
  await visit(site.jar);
  await visit(new CookieJar(), { 'user-agent': 'curl/8' });
  await site.request('POST', '/api/chat/messages', {
    body: { text: '<b>hi</b> talk to a person' }, cookieJar: site.jar, headers: BROWSER,
  });
  await site.request('POST', '/api/interest', {
    body: { name: 'Ann', email: 'ann@example.com', kind: 'order', offeringKey: 'table', consent: true },
    cookieJar: site.jar, headers: BROWSER,
  });
  const admin = await loginAsAdmin(site); // the first login has expired with the days that passed
  const { json, text } = await site.request('GET', '/admin/api/overview', admin);
  assert.deepEqual(json.visitors, { today: 1, last7Days: 2 });
  assert.deepEqual(json.conversations, { open: 0, pendingHuman: 1, unread: 1 });
  assert.deepEqual(json.interests, { new: 0 });
  assert.equal(json.orders.open, 1);
  assert.deepEqual(json.orders.byStage[0], { key: 'received', label: 'Order received', count: 1 });
  assert.deepEqual([json.whatsapp.driver, json.whatsapp.state, json.whatsapp.usage.freeForm], ['mock', 'ready', 0]);
  assert.equal(json.ai.enabled, false);
  const sentences = json.activity.map((/** @type {any} */ entry) => entry.text);
  assert.ok(sentences.some((/** @type {string} */ s) => /^Order \w{4}-\w{4} created for Ann$/.test(s)), sentences);
  assert.ok(sentences.includes('Chat #1 is waiting for a person'));
  assert.ok(sentences.includes('New order request from Ann about Tables'));
  assert.equal(json.activity.find((/** @type {any} */ e) => e.type === 'order.created').link, '#/orders/1');
  assert.ok(json.activity.length <= 20);
  assert.equal(text.includes(String(site.jar.get('vid'))), false);
  void api;
});

test('damaged or shortened events do not break the overview', async (t) => {
  const { site, api } = await setUp(t);
  for (const type of ['visitor.new', 'chat.started', 'chat.handoff', 'interest.created', 'order.created',
    'order.status', 'wa.inbound', 'settings.changed']) {
    for (const payload of ['{"truncated":true}', '[]', '{"order":null,"message":5,"visitor":{"referrer":7}}']) {
      site.app.db.run('INSERT INTO event_log (type, payload, ts) VALUES (?, ?, 1)', type, payload);
    }
  }
  const res = await api('GET', 'overview');
  assert.equal(res.status, 200, res.text);
  assert.equal(res.json.activity.length, 20);
});

/* ---------------------------------------------------------------------------------------- whatsapp */

test('WhatsApp: status, test message, outbox filters and retry', async (t) => {
  const { site, api, lastAudit } = await setUp(t);
  const status = (await api('GET', 'whatsapp/status')).json;
  assert.deepEqual([status.driver, status.ownerConfigured, status.webhook.signed], ['mock', false, false]);
  assert.match(status.webhook.url, /\/webhooks\/whatsapp$/);
  const refused = await api('POST', 'whatsapp/test');
  assert.equal(refused.status, 400);
  assert.ok(refused.json.error.fields.ownerNumber);

  await api('PUT', 'settings', { whatsapp: { ownerNumber: '+44 20 7946 0000' } });
  const sent = await api('POST', 'whatsapp/test');
  assert.equal(sent.status, 200, sent.text);
  assert.equal(lastAudit()?.action, 'whatsapp.test');
  const id = sent.json.message.id;
  await waitUntil(async () => (await api('GET',
    'whatsapp/messages?purpose=test')).json.items[0].status === 'simulated');
  assert.equal((await api('GET', 'whatsapp/messages?status=failed')).json.total, 0);
  assert.equal((await api('GET', 'whatsapp/messages?phone=%2B442079460000')).json.total, 1);
  assert.equal((await api('GET', 'whatsapp/messages?status=lost')).status, 400);

  assert.equal((await api('POST', `whatsapp/retry/${id}`)).status, 409);
  site.app.db.run("UPDATE wa_messages SET status = 'failed', error = 'x' WHERE id = ?", id);
  assert.equal((await api('POST', `whatsapp/retry/${id}`)).status, 200);
  assert.deepEqual([lastAudit()?.action, lastAudit()?.target], ['whatsapp.retry', `wa_message:${id}`]);
  for (const action of ['pair', 'logout']) {
    assert.equal((await api('POST', `whatsapp/${action}`, { phone: '+442079460000' })).status, 409, 'not linked');
  }
  assert.ok((await api('POST', 'whatsapp/pair', {})).json.error.fields.phone);
  assert.equal((await api('POST', 'whatsapp/reconnect')).json.state, 'ready');
});

test('the simulator plays customers and the owner, in demo mode only', async (t) => {
  const { api, lastAudit } = await setUp(t);
  await api('PUT', 'settings', { whatsapp: { ownerNumber: '+442079460000', autoReply: 'all' } });
  const customer = await api('POST', 'whatsapp/simulate-inbound', {
    from: '+1 555 010 0200', name: 'Ann', text: 'What do you offer?',
  });
  assert.equal(customer.status, 200, customer.text);
  assert.deepEqual([customer.json.route, customer.json.answered], ['customer', true]);
  assert.equal(lastAudit()?.action, 'whatsapp.simulated');
  const thread = (await api('GET', 'whatsapp/messages?phone=15550100200')).json;
  assert.ok(thread.items.some((/** @type {any} */ m) => m.purpose === 'chat_reply' && m.body.includes('Tables')));

  const owner = await api('POST', 'whatsapp/simulate-inbound', { from: '+442079460000', text: 'help' });
  assert.equal(owner.json.route, 'owner');
  const bad = await api('POST', 'whatsapp/simulate-inbound', { from: 'me', text: 'x' });
  assert.ok(bad.json.error.fields.from);
  assert.deepEqual(Object.keys((await api('POST', 'whatsapp/simulate-inbound', {})).json.error.fields), ['from',
    'text']);

  await api('PUT', 'settings', { whatsapp: { driver: 'callmebot' } });
  await waitUntil(async () => (await api('GET', 'whatsapp/status')).json.driver === 'callmebot');
  const res = await api('POST', 'whatsapp/simulate-inbound', { from: '+15550100200', text: 'x' });
  assert.equal(res.status, 409);
});

/* --------------------------------------------------------------------------------- knowledge base */

test('knowledge base: own entries are editable, those from the file only on or off', async (t) => {
  const { site, api, lastAudit } = await setUp(t, {
    config: minimalConfig({ faq: [{ q: 'Do you deliver?', a: 'Yes, everywhere.' }] }),
  });
  const created = await api('POST', 'kb', { question: 'Do you ship abroad?', answer: 'Within Europe.',
    tags: 'export' });
  assert.equal(created.status, 200, created.text);
  const { id } = created.json.article;
  assert.equal(lastAudit()?.target, `kb:${id}`);
  const list = (await api('GET', 'kb')).json;
  assert.deepEqual([list.total, list.items[0].source, list.items[1].source], [2, 'config', 'admin']);
  assert.equal((await api('GET', 'kb?q=EUROPE')).json.total, 1);
  assert.equal((await api('GET', 'kb?source=config')).json.total, 1);
  assert.equal((await api('PATCH', `kb/${id}`, { answer: 'Worldwide.' })).json.article.answer, 'Worldwide.');
  assert.equal(site.app.services.kb.search('ship abroad')[0].answer, 'Worldwide.');

  const fromFile = list.items[0].id;
  assert.equal((await api('PATCH', `kb/${fromFile}`, { answer: 'No.' })).status, 409);
  assert.equal((await api('DELETE', `kb/${fromFile}`)).status, 409);
  assert.equal((await api('PATCH', `kb/${fromFile}`, { enabled: false })).json.article.enabled, 0);
  assert.equal((await api('DELETE', `kb/${id}`)).status, 200);
  assert.equal(lastAudit()?.action, 'kb.deleted');
  assert.deepEqual(Object.keys((await api('POST', 'kb', { question: ' ' })).json.error.fields), ['question', 'answer']);
  assert.ok((await api('POST', 'kb', { question: 'q', answer: 'x'.repeat(4001) })).json.error.fields.answer);
  assert.ok((await api('POST', 'kb', { question: 'q', answer: 'a', enabled: 'no' })).json.error.fields.enabled);
});

/* --------------------------------------------------------------------------------------- settings */

test('settings: grouped, validated, and secrets never leave the server', async (t) => {
  const secrets = {
    ai: { apiKey: 'sk-live-THESECRETVALUE1' },
    whatsapp: {
      cloudAccessToken: 'EAAG-THESECRETVALUE2', cloudAppSecret: 'app-THESECRETVALUE3',
      cloudVerifyToken: 'verify-THESECRETVALUE4', callmebotApiKey: 'cmb-THESECRETVALUE5',
    },
    email: { pass: ' mail THESECRETVALUE6 ' },
  };
  const { site, api, lastAudit } = await setUp(t);
  const saved = await api('PUT', 'settings', secrets);
  assert.equal(saved.status, 200, saved.text);
  assert.deepEqual(Object.keys(saved.json), ['notifications', 'ai', 'whatsapp', 'email']);
  assert.deepEqual(saved.json.ai.apiKey, {
    value: '••••LUE1', source: 'admin', secret: true, isSet: true, locked: false,
  });
  assert.equal(site.app.settings.effective('email').pass, ' mail THESECRETVALUE6 ', 'spaces of a password count');
  const answers = [saved, await api('GET', 'settings'), await api('GET', 'overview'), await api('GET',
    'whatsapp/status')];
  for (const res of answers) assert.equal(res.text.includes('THESECRET'), false);
  const logged = JSON.stringify([site.app.db.all('SELECT * FROM audit_log'), site.app.db.all('SELECT * FROM '
    + 'event_log')]);
  assert.equal(logged.includes('THESECRET'), false);
  assert.ok(lastAudit()?.detail.keys.includes('ai.apiKey'));

  // The mask coming back means "unchanged"; null removes the value.
  await api('PUT', 'settings', { ai: { apiKey: '••••LUE1', model: 'small' } });
  assert.deepEqual([site.app.settings.effective('ai').apiKey, site.app.settings.effective('ai').model],
    ['sk-live-THESECRETVALUE1', 'small']);
  assert.equal((await api('PUT', 'settings', { ai: { apiKey: null } })).json.ai.apiKey.isSet, false);
});

test('settings: wrong values are refused together and nothing is stored', async (t) => {
  const { site, api } = await setUp(t);
  const res = await api('PUT', 'settings', {
    ai: { baseUrl: 'localhost', model: 'fine' }, whatsapp: { driver: 'pigeon' }, email: { port: 99999 },
    notifications: { 'owner.newVisitor': 'sometimes', 'owner.order': 'yes', dailySummaryHour: 24 },
  });
  assert.equal(res.status, 400);
  assert.deepEqual(Object.keys(res.json.error.fields).sort(), [
    'ai.baseUrl', 'email.port', 'notifications.dailySummaryHour', 'notifications.owner.newVisitor',
    'notifications.owner.order', 'whatsapp.driver',
  ]);
  assert.match(res.json.error.fields['whatsapp.driver'], /^Must be one of: .*\.$/);
  assert.equal(site.app.settings.effective('ai').model, 'auto');
  /** @type {[any, string][]} */
  const wrong = [
    [{ internal: { ipSalt: 'x' } }, 'internal'], [{ ai: 'x' }, 'ai'], [{ ai: { extra: 1 } }, 'ai.extra'],
    [{ constructor: { name: 'x' } }, 'constructor'], [{ ai: { toString: 'x' } }, 'ai.toString'],
    [{ ai: { model: ['a'] } }, 'ai.model'], [{ ai: { apiKey: 'a\r\nX: b' } }, 'ai.apiKey'],
    [{ whatsapp: { ownerNumber: '0171 234567' } }, 'whatsapp.ownerNumber'],
  ];
  for (const [body, field] of wrong) {
    const refused = await api('PUT', 'settings', body);
    assert.equal(refused.status, 400, field);
    assert.ok(refused.json.error.fields[field], refused.text);
  }
  const good = await api('PUT', 'settings', {
    whatsapp: { ownerNumber: '0171 2345678', defaultCountry: '+49' },
    notifications: { dailySummaryHour: 18, 'owner.newVisitor': 'off' },
  });
  assert.equal(good.status, 200, good.text);
  assert.equal(good.json.notifications.dailySummaryHour.value, 18);
  assert.ok((await api('PUT', 'settings', { whatsapp: { defaultCountry: null } })).json
    .error.fields['whatsapp.defaultCountry'], 'the stored owner number needs it');
  assert.equal((await api('PUT', 'settings', { notifications: { dailySummaryHour: null } })).json
    .notifications.dailySummaryHour.value, null);
});

test('settings fixed in the environment are marked and refused', async (t) => {
  const { site, api } = await setUp(t, { env: { AI_BASE_URL: 'http://ai.example/v1', AI_API_KEY: 'env-SECRETKEY99' } });
  const view = (await api('GET', 'settings')).json;
  assert.deepEqual([view.ai.baseUrl.locked, view.ai.apiKey.locked, view.ai.model.locked], [true, true, false]);
  assert.equal(view.ai.apiKey.value, '••••EY99');
  const res = await api('PUT', 'settings', { ai: { baseUrl: 'http://evil.example/v1', model: 'other' } });
  assert.equal(res.status, 409);
  assert.deepEqual(Object.keys(res.json.error.fields), ['ai.baseUrl']);
  assert.deepEqual(site.app.settings.effective('ai'),
    { baseUrl: 'http://ai.example/v1', apiKey: 'env-SECRETKEY99', model: 'auto' });
});

/* ----------------------------------------------------------------------------------------- exports */

test('CSV cells cannot become formulas and survive quotes, commas and line breaks', () => {
  for (const start of ['=', '+', '-', '@', '\t', '\r']) {
    assert.match(csvCell(`${start}1+1`), /^"?'/, JSON.stringify(start));
  }
  assert.equal(csvCell('=HYPERLINK("http://evil.example","x")'), `"'=HYPERLINK(""http://evil.example"",""x"")"`);
  assert.equal(csvCell('say "hi", ok\nbye'), '"say ""hi"", ok\nbye"');
  assert.deepEqual([null, undefined, '', 0, -5, 1.5, 'plain'].map(csvCell), ['', '', '', '0', '-5', '1.5', 'plain']);
  // Where spreadsheets separate cells by semicolon (most of Europe), text after one starts a new cell: a formula there
  // must stay text as well. Plain numbers, lists and ordinary sentences are left alone.
  assert.equal(csvCell('hi;=1+1'), `"hi;'=1+1"`);
  assert.equal(csvCell('a,@SUM(A1)\n+cmd'), `"a,'@SUM(A1)\n'+cmd"`);
  assert.equal(csvCell('x;\uff1d1'), `"x;'\uff1d1"`);
  assert.equal(csvCell('sizes: 120;-5;+3,5'), '"sizes: 120;-5;+3,5"');
  // With a decimal comma this is one cell that begins with a minus sign.
  assert.equal(csvCell("hi;-2,3+cmd|'/C calc'!A0;"), `"hi;'-2,3+cmd|'/C calc'!A0;"`);
  assert.equal(csvCell('hi;+1,1+HYPERLINK(1)'), `"hi;'+1,1+HYPERLINK(1)"`);
  assert.equal(csvCell('a;-5\nb;-2,3\tc;-1.5'), '"a;-5\nb;-2,3\tc;-1.5"', 'numbers up to a line break, tab or the end');
  assert.equal(csvCell('Elm Street 3, ring twice; thanks'), '"Elm Street 3, ring twice; thanks"');
  assert.equal(toCsv([['a', 'b'], [1, 'ü']]), '\ufeffa,b\r\n1,ü\r\n');
});

test('exports: all three files, codes with dash, hostile names harmless', async (t) => {
  const { site, api, lastAudit } = await setUp(t);
  const { customers, orders } = site.app.services;
  const ann = customers.upsertByContact({ name: '=cmd|\' /C calc\'!A0', phone: '+15550100200', source: 'admin' });
  const interest = orders.createInterest({
    customerId: ann.id, kind: 'quote', offeringKey: 'table', message: '@SUM(A1)', sourceChannel: 'admin',
  });
  const order = orders.createOrder({ customerId: ann.id, interestId: interest.id, title: '-1+1', amount: 12.5,
    by: 'admin' });

  const res = await api('GET', 'export/customers.csv');
  assert.equal(res.headers['content-type'], 'text/csv; charset=utf-8');
  assert.match(String(res.headers['content-disposition']), /^attachment; filename="customers-\d{4}-\d\d-\d\d\.csv"$/);
  assert.deepEqual([...res.bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  assert.ok(res.text.includes("'=cmd"));
  assert.ok(res.text.includes("'+15550100200"));
  assert.equal(lastAudit()?.action, 'data.exported');
  assert.ok((await api('GET', 'export/interests.csv')).text.includes(",'@SUM(A1),"));
  const csv = (await api('GET', 'export/orders.csv')).text;
  assert.ok(csv.includes(`${order.code.slice(0, 4)}-${order.code.slice(4)},`));
  assert.ok(csv.includes(",'-1+1,"));
  for (const name of ['admin_users', 'constructor', '..%2Fsite', 'settings']) {
    assert.equal((await api('GET', `export/${name}.csv`)).status, 404, name);
  }
});

test('a backup is a complete database that names no path', async (t) => {
  const { site, api, lastAudit } = await setUp(t);
  site.app.services.customers.upsertByContact({ name: 'Ann', email: 'ann@example.com' });
  const res = await api('POST', 'backup');
  assert.equal(res.status, 200, res.text);
  assert.match(res.json.file, /^site-[\d-]+\.db$/);
  const file = path.join(site.dataDir, 'backups', res.json.file);
  assert.equal(fs.statSync(file).size, res.json.size);
  const copy = openDb(file);
  try {
    assert.equal(copy.get('SELECT name FROM customers')?.name, 'Ann');
  } finally {
    copy.close();
  }
  assert.deepEqual([lastAudit()?.action, lastAudit()?.target], ['backup.created', res.json.file]);
});

/* -------------------------------------------------------------------------------- connection check */

test('the connection check shows how the request reached the site', async (t) => {
  const direct = await setUp(t);
  const plain = (await direct.api('GET', 'connection')).json;
  assert.deepEqual([plain.ip, plain.secure, plain.trustProxy, plain.forwardedFor, plain.publicUrlSet],
    ['127.0.0.1', false, '0', '', false]);
  assert.match(plain.publicUrl, /^http:\/\/localhost:\d+$/);

  // Behind a host that adds its own address: with two hops the visitor is found, and https is believed.
  const hosted = await setUp(t, { env: { TRUST_PROXY: '2', PUBLIC_URL: 'https://shop.example.com' } });
  const admin = await loginAsAdmin(hosted.site);
  const res = await hosted.site.request('GET', '/admin/api/connection', {
    ...admin,
    headers: { ...admin.headers, 'x-forwarded-for': '9.9.9.9, 198.51.100.20, 203.0.113.77', 'x-forwarded-proto': 'https' },
  });
  assert.deepEqual(res.json, {
    ip: '198.51.100.20', secure: true, trustProxy: '2', forwardedFor: '9.9.9.9, 198.51.100.20, 203.0.113.77',
    publicUrl: 'https://shop.example.com', publicUrlSet: true,
  });
  assert.equal((await hosted.site.request('GET', '/admin/api/connection')).status, 401);
});
