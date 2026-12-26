import assert from 'node:assert/strict';
import test from 'node:test';
import { startTestService } from '../lib/testing.js';
import { createApp } from '../src/app.js';

const REQUEST = { name: 'Siobhán O\'Brien', phone: '+44 7911 123456', email: '', wish: 'A check-up, any Tuesday.' };

test('what a visitor sends is stored as the owner needs it', async (t) => {
  const site = await startTestService(createApp);
  t.after(site.close);
  const sent = await site.request('POST', '/api/appointments', { body: REQUEST });
  assert.deepEqual([sent.status, sent.json.received], [201, true]);
  const owner = await site.signInAsAdmin();
  const { json } = await site.request('GET', '/api/admin/appointments', owner);
  assert.equal(json.total, 1);
  const { name, phone, email, done } = json.appointments[0];
  assert.deepEqual({ name, phone, email, done },
    { name: 'Siobhán O\'Brien', phone: '+447911123456', email: null, done: 0 });
});

test('an e-mail address alone is enough to be reached', async (t) => {
  const site = await startTestService(createApp);
  t.after(site.close);
  const body = { name: 'Ada', email: 'ada@example.com', wish: 'Monday' };
  assert.equal((await site.request('POST', '/api/appointments', { body })).status, 201);
});

test('F1.2 without phone and e-mail the visitor is told what is missing', async (t) => {
  const site = await startTestService(createApp);
  t.after(site.close);
  const res = await site.request('POST', '/api/appointments', { body: { name: 'Ada', wish: 'Monday' } });
  assert.equal(res.status, 400);
  assert.match(res.json.error.fields.phone, /phone number or an e-mail address/);
});

test('all wrong fields are reported at once and nothing is stored', async (t) => {
  const site = await startTestService(createApp);
  t.after(site.close);
  const res = await site.request('POST', '/api/appointments',
    { body: { name: ' ', phone: '604 555 0100', email: 'ada' } });
  assert.equal(res.status, 400);
  assert.deepEqual(Object.keys(res.json.error.fields), ['name', 'phone', 'email', 'wish']);
  const { json } = await site.request('GET', '/api/admin/appointments', await site.signInAsAdmin());
  assert.equal(json.total, 0);
});

test('a local phone number is completed when the country is known', async (t) => {
  const site = await startTestService(createApp, { env: { DEFAULT_COUNTRY: '44' } });
  t.after(site.close);
  await site.request('POST', '/api/appointments', { body: { ...REQUEST, phone: '07911 123456' } });
  const { json } = await site.request('GET', '/api/admin/appointments', await site.signInAsAdmin());
  assert.equal(json.appointments[0].phone, '+447911123456');
});

test('one address can send five requests an hour, others are not affected', async (t) => {
  const site = await startTestService(createApp);
  t.after(site.close);
  const send = async (ip) => (await site.request('POST', '/api/appointments', { body: REQUEST, ip })).status;
  for (let i = 0; i < 5; i++) assert.equal(await send('203.0.113.7'), 201);
  assert.equal(await send('203.0.113.7'), 429);
  assert.equal(await send('203.0.113.8'), 201);
  site.clock.advance(60 * 60_000 + 1);
  assert.equal(await send('203.0.113.7'), 201);
});

test('typing mistakes do not use up the limit', async (t) => {
  const site = await startTestService(createApp);
  t.after(site.close);
  for (let i = 0; i < 8; i++) {
    assert.equal((await site.request('POST', '/api/appointments', { body: { name: 'Ada' } })).status, 400);
  }
  assert.equal((await site.request('POST', '/api/appointments', { body: REQUEST })).status, 201);
});

test('F1.3 strangers see no request and change none', async (t) => {
  const site = await startTestService(createApp);
  t.after(site.close);
  await site.request('POST', '/api/appointments', { body: REQUEST });
  for (const [method, path] of [
    ['GET', '/api/admin/appointments'], ['GET', '/api/admin/appointments.csv'], ['PATCH', '/api/admin/appointments/1'],
  ]) {
    const res = await site.request(method, path, { body: method === 'PATCH' ? { done: true } : undefined });
    assert.equal(res.status, 401, `${method} ${path}`);
    assert.doesNotMatch(res.text, /Brien|7911/);
  }
});

test('F1.4 the owner marks a request as done and opens it again', async (t) => {
  const site = await startTestService(createApp);
  t.after(site.close);
  await site.request('POST', '/api/appointments', { body: REQUEST });
  const owner = await site.signInAsAdmin();
  for (const done of [true, false]) {
    const res = await site.request('PATCH', '/api/admin/appointments/1', { ...owner, body: { done } });
    assert.deepEqual([res.status, res.json.done], [200, done]);
    const { json } = await site.request('GET', '/api/admin/appointments', owner);
    assert.equal(json.appointments[0].done, Number(done));
  }
});

test('marking a request that does not exist says so', async (t) => {
  const site = await startTestService(createApp);
  t.after(site.close);
  const owner = await site.signInAsAdmin();
  const res = await site.request('PATCH', '/api/admin/appointments/99', { ...owner, body: { done: true } });
  assert.equal(res.status, 404);
  assert.equal((await site.request('PATCH', '/api/admin/appointments/x', { ...owner, body: { done: true } })).status,
    400);
});

test('open requests come first and long lists have pages', async (t) => {
  const site = await startTestService(createApp);
  t.after(site.close);
  for (let i = 1; i <= 51; i++) {
    const body = { ...REQUEST, name: `Visitor ${i}` };
    assert.equal((await site.request('POST', '/api/appointments', { body, ip: `203.0.113.${i}` })).status, 201);
  }
  const owner = await site.signInAsAdmin();
  await site.request('PATCH', '/api/admin/appointments/51', { ...owner, body: { done: true } });
  const first = await site.request('GET', '/api/admin/appointments', owner);
  assert.deepEqual([first.json.total, first.json.pages, first.json.appointments.length], [51, 2, 50]);
  assert.equal(first.json.appointments[0].name, 'Visitor 50');
  const second = await site.request('GET', '/api/admin/appointments?page=2', owner);
  assert.deepEqual(second.json.appointments.map((a) => a.name), ['Visitor 51']);
});

test('the CSV file holds every request and runs no formula', async (t) => {
  const site = await startTestService(createApp);
  t.after(site.close);
  await site.request('POST', '/api/appointments', { body: { ...REQUEST, wish: '=HYPERLINK("http://evil.example")' } });
  const res = await site.request('GET', '/api/admin/appointments.csv', await site.signInAsAdmin());
  assert.equal(res.headers['content-disposition'], 'attachment; filename="appointments.csv"');
  assert.match(res.text, /Siobhán O'Brien,\+447911123456,/);
  assert.match(res.text, /"'=HYPERLINK/);
});

test('looking at the list and downloading it change nothing', async (t) => {
  const site = await startTestService(createApp);
  t.after(site.close);
  await site.request('POST', '/api/appointments', { body: REQUEST });
  const owner = await site.signInAsAdmin();
  const list = async () => (await site.request('GET', '/api/admin/appointments', owner)).json;
  const before = await list();
  await site.request('GET', '/api/admin/appointments.csv', owner);
  assert.deepEqual(await list(), before);
});
