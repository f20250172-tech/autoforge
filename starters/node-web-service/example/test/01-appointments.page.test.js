import assert from 'node:assert/strict';
import test from 'node:test';
import { openBrowser } from '../lib/browser-testing.js';
import { startTestService } from '../lib/testing.js';
import { createApp } from '../src/app.js';

test('F1.1 a visitor sends a request on the page, and the owner reads it after signing in', async (t) => {
  const site = await startTestService(createApp);
  t.after(site.close);
  const browser = await openBrowser(t);
  const visitor = await browser.open(site, '/index.html');
  await visitor.fill('#name', 'Ada');
  await visitor.fill('#email', 'ada@example.com');
  await visitor.fill('#wish', 'A check-up on Monday');
  await visitor.click('#request button');
  await visitor.waitForText('.success', 'Your request has arrived');
  const owner = await browser.open(site, '/admin.html');
  await owner.signInAsOwner();
  await owner.waitForText('#list', 'A check-up on Monday');
  await owner.click('#list button', 'Mark as done');
  await owner.waitForText('#list button', 'Open again');
  assert.deepEqual([...visitor.errors, ...owner.errors], []);
});
