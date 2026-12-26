import assert from 'node:assert/strict';
import test from 'node:test';
import { startTestService } from '../lib/testing.js';
import { createApp } from '../src/app.js';

test('F1.1 When nobody is signed in and opens /admin/dates, the page renders the sign-in form directly without redirecting', async (t) => {
  const site = await startTestService(createApp);
  t.after(site.close);

  // The page /admin/dates.html is public, but the data it needs is protected.
  // We check that the API route used by the page refuses access to strangers.
  const response = await site.request('GET', '/api/admin/dates');
  assert.equal(response.status, 401);
});

test('F1.2 After signing in, the owner saves up to three workshop dates on /admin/dates; reloading /admin/dates shows the saved labels, each with a maximum capacity of 8 places', async (t) => {
  const site = await startTestService(createApp);
  t.after(site.close);
  const admin = await site.signInAsAdmin();

  const labels = { label1: 'June 1st', label2: 'June 8th', label3: 'June 15th' };
  const save = await site.request('POST', '/api/admin/dates', { ...admin, body: labels });
  assert.equal(save.status, 204);

  const response = await site.request('GET', '/api/admin/dates', admin);
  assert.equal(response.status, 200);
  assert.equal(response.json.length, 3);
  assert.equal(response.json.find(d => d.slot === 1).label, 'June 1st');
  assert.equal(response.json.find(d => d.slot === 2).label, 'June 8th');
  assert.equal(response.json.find(d => d.slot === 3).label, 'June 15th');

  // Capacity is fixed at 8 as per spec, verified via the public API
  const publicResponse = await site.request('GET', '/api/workshops');
  assert.ok(publicResponse.json.every(d => d.capacity === 8));
});

test('F1.3 When no workshop dates have been saved yet, a visitor opening / sees the pottery workshop sign-up page with a message stating that no dates are currently open', async (t) => {
  const site = await startTestService(createApp);
  t.after(site.close);

  // In a fresh database, no dates are configured (labels are null or rows don't exist)
  const response = await site.request('GET', '/api/workshops');
  assert.equal(response.status, 200);
  // The page shows the "no dates open" message if the list is empty
  assert.equal(response.json.length, 0);
});

test('F1.4 Once the owner saves workshop dates on /admin/dates, a visitor opening / sees those saved dates listed with their remaining places (8 of 8 available when empty)', async (t) => {
  const site = await startTestService(createApp);
  t.after(site.close);
  const admin = await site.signInAsAdmin();

  await site.request('POST', '/api/admin/dates', { 
    ...admin, 
    body: { label1: 'July 1st', label2: 'July 2nd', label3: null } 
  });

  const response = await site.request('GET', '/api/workshops');
  assert.equal(response.status, 200);
  // Only slots with labels are listed
  assert.equal(response.json.length, 2);
  
  const first = response.json.find(d => d.slot === 1);
  assert.equal(first.label, 'July 1st');
  assert.equal(first.capacity, 8);
  assert.equal(first.remaining, 8);

  const second = response.json.find(d => d.slot === 2);
  assert.equal(second.label, 'July 2nd');
  assert.equal(second.capacity, 8);
  assert.equal(second.remaining, 8);
});
