/** Rows of a table, as a reader sees them. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readableRows } from '../../../../src/research/deep/rows.js';
import { quoteOf, splitSentences } from '../../../../src/research/deep/sentences.js';

/** @param {string} page @param {number[]} numbers */
function shown(page, numbers) {
  const units = splitSentences(page);
  return readableRows(units, quoteOf(page, units, numbers).numbers);
}

const PACKERS = `Program name | Ratio | Compression| Decompress.
[packa] 1.10.0 | 2.101 | 675 MB/s | 3850 MB/s
shrinko 1.1.0 -1 | 2.883 | 290 MB/s | 425 MB/s`;

test('every cell has the name of its column', () => {
  assert.equal(shown(PACKERS, [2]),
    'Program name: [packa] 1.10.0; Ratio: 2.101; Compression: 675 MB/s; Decompress.: 3850 MB/s');
  assert.equal(shown(PACKERS, [2, 3]), 'Program name: [packa] 1.10.0; Ratio: 2.101; Compression: 675 MB/s; '
    + 'Decompress.: 3850 MB/s [...] Program name: shrinko 1.1.0 -1; Ratio: 2.883; Compression: 290 MB/s; '
    + 'Decompress.: 425 MB/s');
});

test('a link or an empty cell does not move a value into another column', () => {
  const page = `| Station | Lines | Lift | Opened |
|---|---|---|---|
| [Lohm](https://lohm.example/station) West | | yes | 1901 |
| ![photo](https://lohm.example/a.png) | 3 | | 1910 |`;
  assert.equal(shown(page, [2]), 'Station: Lohm West; Lift: yes; Opened: 1901');
  assert.equal(shown(page, [3]), 'Lines: 3; Opened: 1910');
});

test('where the first row is no head, or does not fit, nothing gets a wrong name', () => {
  const noHead = 'Lohm | 3 677 km | 891\nVarde | 1 862 km | 755';
  assert.equal(shown(noHead, [2]), 'Lohm; 3 677 km; 891 [...] Varde; 1 862 km; 755');
  const uneven = 'Town | People\nLohm | 3677 | 891';
  assert.equal(shown(uneven, [2]), 'Town; People [...] Lohm; 3677; 891');
  assert.equal(shown(PACKERS, [1]), 'Program name; Ratio; Compression; Decompress.');
  const years = 'Exports | 2019 | 2020\nGlass | 14 t | 15 t';
  assert.equal(shown(years, [2]), 'Exports: Glass; 2019: 14 t; 2020: 15 t');
});

test('sentences beside a row stay sentences, and a quotation without a row needs no other form', () => {
  const page = `The table shows three towns. It is from 2019.\n\n${PACKERS}\n\nAll of them were measured twice.`;
  assert.equal(shown(page, [1, 2, 4, 6]), 'The table shows three towns. It is from 2019. [...] Program name: [packa] '
    + '1.10.0; Ratio: 2.101; Compression: 675 MB/s; Decompress.: 3850 MB/s [...] All of them were measured twice.');
  assert.equal(shown(page, [1, 2]), undefined);
});
