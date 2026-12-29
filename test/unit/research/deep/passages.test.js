/** What a model gets to read of a page that is too long for one call. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { passagesFor } from '../../../../src/research/deep/passages.js';
import { splitSentences } from '../../../../src/research/deep/sentences.js';

const filler = (n) => `Paragraph ${n} is about the garden, the weather and other things that nobody asked for.`;
const page = (needle, at, length = 900) => ['# The Marbeck Viaduct', 'This page is about a bridge.',
  ...Array.from({ length }, (_, i) => (i === at ? needle : filler(i)))].join('\n\n');

test('a page that fits is given whole', () => {
  const units = splitSentences(page('It is 2,310 metres long.', 3, 6));
  assert.equal(passagesFor(units, ['length'], 30_000).split('\n').length, units.length);
});

test('of a long page: its head, and the places with the words that were asked for', () => {
  const units = splitSentences(page('The viaduct was opened to traffic in June 1987.', 700));
  const text = passagesFor(units, ['When was the viaduct opened to traffic?'], 10_000);
  assert.ok(text.length <= 10_000, `${text.length}`);
  assert.match(text, /^\[1\] # The Marbeck Viaduct/);
  assert.match(text, /opened to traffic in June 1987/);
  // The numbers are those of the whole page, in order.
  const numbers = [...text.matchAll(/^\[(\d+)\]/gm)].map(([, n]) => Number(n));
  assert.deepEqual(numbers, numbers.toSorted((a, b) => a - b));
  const at = numbers.find((n) => units[n - 1].text.includes('June 1987'));
  assert.ok(numbers.includes(at + 1) || numbers.includes(at - 1), 'with what stands beside it');
});

test('a row of a table brings the names of its columns', () => {
  const rows = Array.from({ length: 900 }, (_, i) => `| tower ${i} | ${i + 10} m |`);
  rows[800] = '| Sandkap | 23 m |';
  const units = splitSentences(['# Towers', '', '| Name | Height |', '|---|---|', ...rows].join('\n'));
  const text = passagesFor(units, ['How high is Sandkap?'], 6_000);
  assert.match(text, /Sandkap \| 23 m/);
  assert.match(text, /Name \| Height/);
});

test('a page without any of the words gives its head', () => {
  const text = passagesFor(splitSentences(page(filler(0), 0)), ['Quastenflosser'], 10_000);
  assert.match(text, /^\[1\] # The Marbeck Viaduct/);
  assert.ok(text.length < 5_000);
});
