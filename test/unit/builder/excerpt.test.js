// @ts-check
import test from 'node:test';
import assert from 'node:assert/strict';
import { changedLines, excerpt } from '../../../src/builder/excerpt.js';

const lines = (/** @type {number} */ count, /** @type {Record<number, string>} */ special = {}) =>
  Array.from({ length: count }, (_, i) => special[i + 1] ?? `line number ${i + 1} of the file`).join('\n');

test('a text is shown whole when there is room, and else the lines in question with as much around them as fits', () => {
  const text = lines(1_000, { 500: 'the defect', 510: 'its twin' });
  assert.equal(excerpt(text, [], text.length), text);
  const shown = excerpt(text, [510, 500], 5_000) ?? '';
  assert.ok(shown.length <= 5_000);
  assert.match(shown, /^… \[lines 1 to 449 of the file are not shown\] …\nline number 450 [\s\S]*\nthe defect\n[\s\S]*\nits twin\n[\s\S]*\nline number 560 of the file\n… \[lines 561 to 1000 of the file are not shown\] …$/);
  assert.equal(shown.match(/not shown/g)?.length, 2, 'what overlaps is shown once');
  assert.match(excerpt(text, [1, 1_000], 1_000) ?? '', /^line number 1 [\s\S]*are not shown[\s\S]*line number 1000 of the file$/);
});

test('what does not fit, or is nowhere, is not shown at all', () => {
  const text = lines(1_000);
  assert.equal(excerpt(text, [500], 100), null);
  assert.equal(excerpt(text, [], 5_000), null);
  assert.equal(excerpt(text, [2_000], 5_000), null);
  assert.equal(excerpt(`${'x'.repeat(9_000)}\nshort`, [2], 5_000), null, 'one endless line');
  assert.equal(excerpt(text, [500], -10), null);
});

test('changed lines: replaced, moved, added and removed ones, but no change of layout', () => {
  assert.deepEqual(changedLines('a\nb\nc', 'a\n  b\nc\n'.trimEnd()), { before: [], after: [] });
  const replaced = changedLines(lines(50, { 20: 'old' }), lines(50, { 20: 'new' }));
  assert.ok(replaced.before.includes(20) && replaced.after.includes(20) && replaced.before.length <= 3 && replaced.after.length <= 3, JSON.stringify(replaced));
  assert.deepEqual(changedLines('a\nb\nc', 'a\nb\nnew\nc'), { before: [2, 3], after: [3] });
  assert.deepEqual(changedLines('a\nb\ngone\nc', 'a\nb\nc'), { before: [3], after: [2, 3] });
  const moved = changedLines('check\nsave\nlog\nend', 'save\nlog\ncheck\nend');
  assert.ok(moved.before.includes(1) && moved.after.includes(3), 'the order can be the whole fix');
  const far = changedLines(lines(400, { 10: 'x', 390: 'y' }), lines(400, { 10: 'X', 390: 'Y' }));
  assert.ok(far.before.length <= 6 && far.before.includes(10) && far.before.includes(390), 'what lies between two changes is not changed');
});

test('two very long versions without a common line count as changed throughout, without endless work', () => {
  const from = Date.now();
  const { before, after } = changedLines(lines(6_000), lines(6_000).replaceAll('line', 'row'));
  assert.deepEqual([before.length, after.length], [6_000, 6_000]);
  assert.ok(Date.now() - from < 5_000);
});
