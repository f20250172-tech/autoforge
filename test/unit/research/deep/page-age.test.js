/** The year of an old page: what it says as if it were so today was so then. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { bindClaims } from '../../../../src/research/deep/claims.js';
import { asOfOf } from '../../../../src/research/deep/page-age.js';
import { splitSentences } from '../../../../src/research/deep/sentences.js';
import { briefFor, slot } from './desk.js';

const about = (page, more = {}) => asOfOf({
  page: { title: '', url: 'https://town.example/prices', class: 'unknown', date: null, ...page },
  heading: '', text: 'A day pass costs 14 euros.', question: 'What does a day pass cost?', today: '2026-12-28', ...more,
});

test('the year in the title, in the heading or in the address', () => {
  assert.equal(about({ title: 'Climbing halls: prices 2017' }), '2017');
  assert.equal(about({ title: 'Season 2018/19' }), '2019');
  assert.equal(about({}, { heading: 'Prices 2014' }), '2014');
  assert.equal(about({ url: 'https://town.example/2016/05/halls' }), '2016');
});

test('the nearest year counts, and a page of last year is no old one', () => {
  assert.equal(about({ title: 'Halls of 2015' }, { heading: 'Prices 2026' }), '');
  assert.equal(about({ title: 'Prices 2025' }), '');
  assert.equal(about({ title: 'Prices 2024' }), '2024');
});

test('nothing when the statement or the question has the year, or the year is one of the thing itself', () => {
  assert.equal(about({ title: 'Prices 2017' }, { text: 'In 2017 a day pass cost 14 euros.' }), '');
  assert.equal(about({ title: 'Prices 2017' }, { question: 'What did a day pass cost in 2017?' }), '');
  assert.equal(about({ title: 'The Gate Tower (built 1874)' }), '');
  assert.equal(about({ title: 'Paper A4 2000g, model 120195' }), '');
});

test('a comment and a newspaper have the year of their day, a manual and a register have none', () => {
  assert.equal(about({ class: 'community', date: '2021-03-04' }), '2021');
  assert.equal(about({ class: 'press', date: '2022-03-04' }), '2022');
  assert.equal(about({ class: 'maker', date: '2021-03-04' }), '');
  assert.equal(about({ class: 'data', live: true, title: 'Release 2019', date: '2019-01-01' }), '');
});

test('a claim carries the year', () => {
  const text = 'A day pass costs 14 euros. In 2016 it was 12 euros.';
  const { claims } = bindClaims({
    items: [{ slot: 'S1.1', sentences: [1], claim: 'A day pass costs 14 euros.' }, { slot: 'S1.1', sentences: [2],
      claim: 'In 2016 it was 12 euros.' }],
    page: /** @type {any} */ ({ id: 'P1', url: 'https://town.example/a', title: 'Prices 2017', class: 'unknown',
      origin: 'P1', date: null, warning: '' }),
    text, sentences: splitSentences(text), nextId: 1,
    brief: { ...briefFor('What does a day pass cost?', [slot('S1.1', 'price of a day pass', { kind: 'number' })]),
      today: '2026-12-28' },
  });
  assert.deepEqual(claims.map(({ asOf }) => asOf), ['2017', undefined]);
});
