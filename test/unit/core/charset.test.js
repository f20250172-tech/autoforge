import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeText } from '../../../src/core/charset.js';

const latin1 = (/** @type {string} */ text) => Buffer.from(text, 'latin1');

test('windows-1252 is read as such on every version of Node, under all of its names', () => {
  for (const label of ['windows-1252', 'ISO-8859-1', 'latin1']) {
    assert.equal(decodeText(latin1('\x80 5 \x96 \x93caf\xe9\x94'), label), '€ 5 – “café”', label);
  }
  assert.equal(decodeText(latin1('\x81'), 'windows-1252'), '\u0081', 'a byte without a meaning');
});

test('other encodings, unknown names and a cut character', () => {
  assert.equal(decodeText(Buffer.from('€ 5'), undefined), '€ 5');
  assert.equal(decodeText(Buffer.from('€ 5'), 'nonsense'), '€ 5');
  assert.equal(decodeText(Buffer.from('\u0085x'), 'utf-8'), '\u0085x', 'a real control character stays');
  assert.equal(decodeText(Buffer.from([0xa4, 0x35]), 'iso-8859-15'), '€5');
  assert.equal(decodeText(Buffer.from('ab€').subarray(0, 4), 'utf-8', { cut: true }), 'ab');
});
