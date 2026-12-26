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

const NOW = new Date(2026, 2, 11, 14, 5).getTime();
const AT = new Date(2026, 2, 11, 16, 30).getTime();
const closed = { withinWindow: false, nextWindowStart: new Date(2026, 2, 12, 9).getTime() };
/** @param {any} run @param {any} [about] */
const says = (run, about = {}) => workText({ status: 'running', ...run }, { now: NOW, ...about });
const wish = { input: { step: { wish: 'x' } } };

test('the first question of a step is announced until it was asked, and never after that', () => {
  assert.match(says(wish), /^AutoForge works on the step that you asked for\. It first shows you what it understood\. That question appears in the inbox\.$/);
  assert.match(says({ input: { step: { unmet: 0 } } }), /It first shows you what it understood/, 'a wish of the request is a wish as well');
  assert.match(says({ input: { step: { missing: true } } }), /builds what is missing\. If it has a question/);
  for (const status of ['queued', 'running', 'waiting_quota', 'sleeping']) {
    const text = says({ ...wish, status }, { questions: [{ title: 'Add this?', status: 'answered' }] });
    assert.doesNotMatch(text, /first shows|Add this\?|is in the inbox/, status);
    assert.match(text, /If it has another question/, status);
  }
  for (const input of [{ check: {} }, { strike: {} }]) assert.doesNotMatch(says({ input }), /inbox/);
  assert.equal(says({}), 'AutoForge is working on this project.');
});

test('the question that waits is named, and not one that was answered before', () => {
  const questions = [{ title: 'New?', status: 'pending' }, { title: 'Old?', status: 'answered' }];
  assert.equal(says({ ...wish, status: 'waiting_human', waitReason: 'New?' }, { questions }), 'The step that you asked for waits for your answer. The question "New?" is in the inbox.');
  assert.match(says({ ...wish, status: 'waiting_human', waitReason: 'New?' }), /The question "New\?" is in the inbox/);
  assert.match(says({ ...wish, status: 'waiting_human' }), /The question is in the inbox/);
});

test('a run that stands still is not called working, and the page says when it goes on', () => {
  assert.equal(says({ ...wish, status: 'paused' }), 'The step that you asked for is paused. Open the run and press Resume to go on.');
  assert.match(says({ ...wish, status: 'waiting_quota', wakeAt: AT }), /waits for free model capacity\. AutoForge asks again at about 16:30\./);
  assert.match(says({ ...wish, status: 'waiting_quota', wakeAt: NOW - 1 }), /asks again by itself\./, 'a time that has passed is not announced');
  const reason = 'outside the production hours';
  assert.match(says({ ...wish, status: 'sleeping', startedAt: 1, waitReason: reason, wakeAt: closed.nextWindowStart }), /goes on when the production hours begin \(Thu 09:00\)/);
  assert.match(says({ ...wish, status: 'sleeping', waitReason: 'timer x', wakeAt: AT }), /waits and goes on at 16:30\./);
  assert.match(says({ ...wish, status: 'queued' }, { scheduler: closed }), /starts when the production hours begin \(Thu 09:00\)/);
  assert.match(says({ ...wish, status: 'queued' }, { scheduler: { withinWindow: true } }), /waits for its turn and starts by itself/);
  assert.doesNotMatch(says({ ...wish, status: 'queued', ignoreWindow: true }, { scheduler: closed }), /production hours/);
  assert.doesNotMatch(says(wish, { scheduler: closed }), /production hours/, 'it runs, so the hours do not hold it back');
  assert.match(says({ ...wish, pauseRequested: true }), /^AutoForge works on .*pauses after the current step/);
  assert.match(says({ ...wish, cancelRequested: true }), /is being cancelled\.$/);
  for (const status of ['paused', 'waiting_quota', 'sleeping', 'waiting_human', 'queued']) assert.doesNotMatch(says({ ...wish, status }), /AutoForge works/, status);
});
