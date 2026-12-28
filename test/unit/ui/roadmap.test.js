// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canStart, canStop, itemView } from '../../../ui/components/roadmap-card.js';

const NOW = new Date(2026, 2, 4, 12, 0).getTime();
const HOUR = 3_600_000;
/** @param {string} state @param {any} [patch] */
const item = (state, patch = {}) => ({ key: 'a', title: 'A', state, attempts: 1, maxAttempts: 3, notBefore: null, runId: null, projectId: null, why: '', ...patch });

test('every state of a tool has a badge and says what comes next', () => {
  assert.deepEqual(itemView(item('installed'), NOW), { badge: { label: 'Installed', tone: 'ok' }, detail: '' });
  assert.deepEqual(itemView(item('not started', { attempts: 0 }), NOW), { badge: { label: 'Not started', tone: 'neutral' }, detail: '' });
  assert.deepEqual(itemView(item('building', { attempts: 2 }), NOW), { badge: { label: 'Building', tone: 'info' }, detail: 'Attempt 2 of 3.' });
  assert.deepEqual(itemView(item('waiting', { attempts: 0 }), NOW), { badge: { label: 'Waiting', tone: 'neutral' }, detail: 'Waits for its turn (attempt 1 of 3).' });
  assert.deepEqual(itemView(item('given up', { attempts: 3, why: 'No model answered.' }), NOW), { badge: { label: 'Given up', tone: 'bad' }, detail: 'No model answered.' });
  assert.deepEqual(itemView(item('skipped', { why: 'A person stopped the roadmap.' }), NOW), { badge: { label: 'Skipped', tone: 'neutral' }, detail: 'A person stopped the roadmap.' });
});

test('a pause names its end as long as it lasts, and what went wrong', () => {
  const waiting = item('waiting', { notBefore: NOW + 5 * HOUR, why: 'A check did not pass: shows the date.' });
  assert.equal(itemView(waiting, NOW).detail, 'Waits until 17:00 (attempt 2 of 3). Last time: A check did not pass: shows the date.');
  assert.equal(itemView(waiting, NOW + 6 * HOUR).detail, 'Waits for its turn (attempt 2 of 3). Last time: A check did not pass: shows the date.');
});

test('an attempt that a person asked for on top is not "4 of 3"', () => {
  assert.equal(itemView(item('building', { attempts: 4 }), NOW).detail, 'Attempt 4.');
});

test('Start and Stop are offered only when they do something', () => {
  const card = (/** @type {any[]} */ ...items) => ({ name: 'r', title: 'R', installed: 0, total: items.length, items });
  assert.equal(canStart(card(item('installed'), item('not started'))), true);
  assert.equal(canStart(card(item('skipped'))), true, 'it has attempts left');
  assert.equal(canStart(card(item('skipped', { attempts: 3 }), item('given up', { attempts: 3 }), item('waiting'), item('building'), item('installed'))), false);
  assert.equal(canStop(card(item('installed'), item('waiting'))), true);
  assert.equal(canStop(card(item('building'), item('installed'), item('given up'), item('skipped'), item('not started'))), false);
});
