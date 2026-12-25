// @ts-check
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  describeDays, describeWindow, formatBytes, formatClock, formatCompact, formatDateTime, formatDuration, formatUntil,
  highlightParts, humanize, plural, shorten, timeAgo,
} from '../../../ui/format.js';

const NOW = new Date(2026, 2, 11, 14, 5, 9).getTime(); // a Wednesday
const MIN = 60_000;

test('formats clock times and "until" times relative to today', () => {
  assert.equal(formatClock(NOW), '14:05');
  assert.equal(formatUntil(NOW + 30 * MIN, NOW), '14:35');
  assert.equal(formatUntil(new Date(2026, 2, 13, 9, 0).getTime(), NOW), 'Fri 09:00');
  assert.equal(formatUntil(new Date(2026, 3, 13, 9, 0).getTime(), NOW), '13 Apr 09:00');
  assert.equal(formatDateTime(new Date(2024, 11, 1, 0, 3).getTime(), NOW), '1 Dec 2024 00:03');
});

test('formats ages', () => {
  assert.equal(timeAgo(NOW - 10_000, NOW), 'just now');
  assert.equal(timeAgo(NOW - 5 * MIN, NOW), '5 min ago');
  assert.equal(timeAgo(NOW - 3 * 60 * MIN, NOW), '3 h ago');
  assert.equal(timeAgo(NOW - 24 * 60 * MIN, NOW), '1 day ago');
});

test('formats durations at the unit boundaries', () => {
  assert.equal(formatDuration(400), '0.4 s');
  assert.equal(formatDuration(9_949), '9.9 s');
  assert.equal(formatDuration(59_999), '1 min');
  assert.equal(formatDuration(185_000), '3 min 5 s');
  assert.equal(formatDuration(7_800_000), '2 h 10 min');
});

test('formats numbers', () => {
  assert.equal(formatCompact(999), '999');
  assert.equal(formatCompact(12_345), '12.3k');
  assert.equal(formatCompact(999_999), '1M');
  assert.equal(formatBytes(2048), '2.0 kB');
  assert.equal(plural(1, 'run'), '1 run');
  assert.equal(plural(1200, 'run'), '1,200 runs');
});

test('missing and damaged values never throw or print NaN', () => {
  for (const value of [undefined, null, NaN, Infinity, 'x', {}]) {
    for (const fn of [formatClock, formatDateTime, formatUntil, timeAgo, formatDuration, formatBytes, formatCompact]) {
      assert.doesNotMatch(fn(/** @type {any} */ (value)), /NaN|undefined|Invalid/);
    }
  }
});

test('shortens at a word and humanises keys', () => {
  assert.equal(shorten('one two three four', 12), 'one two…');
  assert.equal(shorten('  a\n b ', 10), 'a b');
  assert.equal(shorten('x'.repeat(20), 5), 'xxxx…');
  assert.equal(humanize('project_health-check'), 'Project health check');
});

test('describes production windows from Monday', () => {
  assert.equal(describeWindow({ days: [1, 2, 3, 4, 5], start: '09:00', end: '15:00' }), 'Mon–Fri 09:00–15:00');
  assert.equal(describeDays([0, 6]), 'Sat, Sun');
  assert.equal(describeDays([0, 5, 6]), 'Fri–Sun');
  assert.equal(describeDays([0, 1, 2, 3, 4, 5, 6]), 'Every day');
  assert.equal(describeDays([1, 3, 5]), 'Mon, Wed, Fri');
  assert.equal(describeWindow(/** @type {any} */ ({})), 'No days ?–?');
});

test('highlights only what was searched for', () => {
  assert.deepEqual(highlightParts('a [builder] in arr[0] and [note]', 'builds'), [
    { text: 'a ', match: false }, { text: 'builder', match: true }, { text: ' in arr[0] and [note]', match: false },
  ]);
  assert.deepEqual(highlightParts('[<img onerror=x>]', 'img'), [{ text: '<img onerror=x>', match: true }]);
  assert.deepEqual(highlightParts(undefined, undefined), []);
});
