import assert from 'node:assert/strict';
import test from 'node:test';
import { openBrowser } from '../lib/browser-testing.js';
import { startTestService } from '../lib/testing.js';
import { createApp } from '../src/app.js';

test('F1.1 When nobody is signed in and opens /admin/dates, the page renders the sign-in form directly', async (t) => {
  const site = await startTestService(createApp);
  t.after(site.close);
  const page = await (await openBrowser(t)).open(site, '/admin/dates.html');

  await page.waitForVisible('input[type="password"]');
  assert.ok(await page.isVisible('button'), 'Sign-in button should be visible');
});

test('F1.2 After signing in, the owner saves workshop dates and sees them on reload', async (t) => {
  const site = await startTestService(createApp);
  t.after(site.close);
  const page = await (await openBrowser(t)).open(site, '/admin/dates.html');

  await page.signInAsOwner();
  await page.fill('#label1', 'January 10th');
  await page.fill('#label2', 'February 20th');
  await page.fill('#label3', 'March 30th');
  await page.click('#dates-form button');
  await page.waitForText('#message', 'saved successfully');

  await page.open('/admin/dates.html');
  await page.waitForVisible('#dates-form');

  const adminData = await site.request('GET', '/api/admin/dates', await site.signInAsAdmin());
  assert.equal(adminData.json[0].label, 'January 10th');
  assert.equal(adminData.json[1].label, 'February 20th');
  assert.equal(adminData.json[2].label, 'March 30th');

  await page.waitForText('main', '8 places');
});

test('F1.3 When no workshop dates have been saved yet, a visitor opening / sees a message stating that no dates are currently open', async (t) => {
  const site = await startTestService(createApp);
  t.after(site.close);
  const page = await (await openBrowser(t)).open(site, '/');

  await page.waitForText('#message', 'no dates are currently open');
  assert.equal(await page.isVisible('#signup-form'), false);
});

test('F1.4 Once the owner saves workshop dates, a visitor opening / sees those dates with 8 of 8 available', async (t) => {
  const site = await startTestService(createApp);
  t.after(site.close);

  await site.request('POST', '/api/admin/dates', {
    ...(await site.signInAsAdmin()),
    body: { label1: 'April 5th', label2: 'May 12th' },
  });

  const page = await (await openBrowser(t)).open(site, '/');

  await page.waitForText('#workshop-list', 'April 5th');
  await page.waitForText('#workshop-list', '8 of 8 available');
  await page.waitForText('#workshop-list', 'May 12th');

  const options = await page.options('#workshopId');
  assert.ok(options.includes('April 5th'));
  assert.ok(options.includes('May 12th'));
});
