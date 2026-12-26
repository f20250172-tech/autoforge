// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { liveRun, suggestionWish, workText } from '../../../ui/components/growth.js';

test('a suggestion becomes a wish with its title and every statement', () => {
  assert.equal(suggestionWish({ title: 'Print', statements: ['A page.', 'A list.'] }), 'Print\n- A page.\n- A list.');
  assert.equal(suggestionWish({ title: 'Print' }), 'Print');
});

test('any run that has not ended keeps the project busy', () => {
  for (const status of ['queued', 'running', 'waiting_human', 'waiting_quota', 'sleeping', 'paused']) assert.equal(liveRun([{ status: 'failed' }, { status }])?.status, status);
  assert.equal(liveRun([{ status: 'succeeded' }, { status: 'failed' }, { status: 'cancelled' }]), undefined);
});

test('the page says where a question appears, and when work waits for the production hours', () => {
  const wish = { status: 'queued', input: { step: { wish: 'x' } } };
  assert.match(workText(wish, false), /shows you what it understood\. That question appears in the inbox/);
  assert.doesNotMatch(workText(wish, false), /production hours/);
  assert.match(workText(wish, true), /starts when the production hours begin/);
  assert.doesNotMatch(workText({ ...wish, status: 'running' }, true), /production hours/);
  assert.doesNotMatch(workText({ ...wish, ignoreWindow: true }, true), /production hours/);
  assert.match(workText({ ...wish, status: 'waiting_human' }, false), /is waiting for you in the inbox/);
  assert.match(workText({ status: 'running', input: { step: { missing: true } } }, false), /builds what is missing\. If it has a question/);
  assert.doesNotMatch(workText({ status: 'running', input: { check: {} } }, false), /inbox/);
  assert.equal(workText({ status: 'running' }, false), 'AutoForge is working on this project.');
});
