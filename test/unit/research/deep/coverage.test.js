import assert from 'node:assert/strict';
import test from 'node:test';
import { mergeClaims } from '../../../../src/research/deep/claims.js';
import { coverageOf, nextStep } from '../../../../src/research/deep/coverage.js';

/** @param {object} [fields] */
const briefWith = (fields = {}) => /** @type {any} */ ({
  question: 'How many?', today: '2026-12-15',
  parts: [{ id: 'S0', question: 'How many?', slots: [] }, { id: 'S1', question: 'How many?', slots: [{ id: 'S1.1', ask: 'how many', kind: 'number', key: true, maxAgeMonths: null, ...fields }] }],
});
/**
 * One claim per page. @param {Array<object>} pages @param {object} [slot] @param {(i: number) => object} [claim]
 */
function look(pages, slot = {}, claim = () => ({ value: '5' })) {
  const full = /** @type {any[]} */ (pages.map((page, i) => ({
    id: `P${i + 1}`, url: `https://site${i + 1}.example/`, class: 'unknown', origin: `P${i + 1}`, date: '2026-10-01', warning: '', ...page,
  })));
  const claims = /** @type {any[]} */ (full.map((page, i) => ({ id: `C${i + 1}`, slot: 'S1.1', text: `Text number ${i}`, page: page.id, support: 'all', ...claim(i) })));
  const brief = briefWith(slot);
  return coverageOf(brief, mergeClaims(claims, full, brief), full, claims)[0];
}

test('without anything a point is empty', () => {
  assert.deepEqual(look([]), { slot: 'S1.1', state: 'empty', why: 'Nothing was found.', groups: [], key: true, claims: 0, origins: 0 });
});

test('one source of a reliable kind fills a point', () => {
  for (const kind of ['authority', 'study', 'data', 'maker', 'reference']) assert.equal(look([{ class: kind }]).state, 'filled', kind);
  assert.equal(look([{ class: 'study' }]).why, 'Supported by a study. No second independent source was found.');
});

test('one source of another kind does not', () => {
  for (const kind of ['press', 'community', 'shop', 'unknown']) assert.equal(look([{ class: kind }]).state, 'thin', kind);
  assert.equal(look([{ class: 'community' }]).why, 'Not certain: only one source says it, a comment or a forum post.');
});

test('two independent sources fill a point, copies do not', () => {
  const two = look([{ class: 'press' }, { class: 'unknown' }]);
  assert.deepEqual([two.state, two.origins, two.claims], ['filled', 2, 2]);
  assert.equal(two.why, 'As far as we can tell, two independent sources say the same. None of them is an official source, a study or the maker.');
  const copies = look([{ class: 'press' }, { class: 'press', origin: 'P1' }, { class: 'press', origin: 'P1' }]);
  assert.deepEqual([copies.state, copies.origins], ['thin', 1]);
  assert.equal(copies.why, 'Not certain: three pages say it, but they go back to one source, a news report.');
  assert.match(look([{ class: 'maker' }, { class: 'study' }]).why, /two independent sources say the same, among them a study and the maker or operator\.$/);
  const strong = look([{ class: 'press' }, { class: 'authority' }, { class: 'press' }]);
  assert.equal(strong.why, 'Well supported: as far as we can tell, three independent sources say the same, among them an official source.');
});

test('two sources that say different things do not support each other', () => {
  const state = look([{ class: 'press' }, { class: 'press' }], {}, (i) => ({ value: String(5 + i) }));
  assert.deepEqual([state.state, state.origins, state.claims, state.groups], ['thin', 1, 2, ['G1', 'G2']]);
});

test('for an explanation or a list every source counts, because nobody says it with the same words', () => {
  const own = (/** @type {number} */ i) => ({ text: `An explanation of its own ${'abc'[i]}` });
  assert.equal(look([{ class: 'press' }, { class: 'press' }], { kind: 'explanation' }, own).state, 'filled');
  assert.equal(look([{ class: 'press' }, { class: 'press', origin: 'P1' }], { kind: 'explanation' }, own).state, 'thin');
  assert.equal(look([{ class: 'press' }, { class: 'study' }], { kind: 'explanation' }, own).why,
    'As far as we can tell, two independent sources answer this, among them a study.', 'not "well supported": they may say different things');
  assert.equal(look([{ class: 'press' }, { class: 'press' }], { kind: 'list' }, (i) => ({ value: ['Norway', 'Sweden'][i] })).why,
    'As far as we can tell, two independent sources answer this. None of them is an official source, a study or the maker.');
});

test('a point that needs a recent source is not filled by an old or undated one', () => {
  const recent = { maxAgeMonths: 12 };
  const state = (/** @type {string | null} */ date) => look([{ class: 'maker', date }], recent);
  for (const date of ['2026-01-01', '2025-12-15', '2025-12', '2026', '2025']) assert.equal(state(date).state, 'filled', date);
  for (const date of ['2025-11-30', '2024', null, '2027-05-01']) assert.equal(state(date).state, 'thin', String(date));
  assert.equal(state('2023-03-04').why, 'Not certain: this needs a recent source, and the newest one found is from 4 March 2023.');
  assert.equal(state(null).why, 'Not certain: this needs a recent source, and what was found has no date.');
  assert.equal(look([{ class: 'maker', date: null }]).state, 'filled', 'where age does not matter');
  const mixed = look([{ class: 'press', date: '2026-05-01' }, { class: 'press', date: '2020-05-01' }], recent);
  assert.deepEqual([mixed.state, mixed.origins], ['thin', 1], 'the old one does not count as a second source');
});

test('a withdrawn paper fills nothing', () => {
  const state = look([{ class: 'study', warning: 'withdrawn' }]);
  assert.deepEqual([state.state, state.origins], ['thin', 0]);
  assert.equal(state.why, 'Not certain: the source that says it was withdrawn.');
});

test('what the question takes for granted needs the same support', () => {
  assert.equal(look([{ class: 'press' }], { about: 'premise' }).state, 'thin');
  assert.equal(look([{ class: 'authority' }], { about: 'premise' }).state, 'filled');
});

/** @param {string} state @param {number} [origins] @param {object} [more] */
const slot = (state, origins = state === 'filled' ? 2 : state === 'thin' ? 1 : 0, more = {}) => /** @type {any} */ ({
  slot: 'S1.1', state, origins, claims: origins, key: true, groups: [], why: '', ...more,
});
/** @param {object} input */
const step = (input) => nextStep(/** @type {any} */ ({ size: 'large', round: 1, coverage: [slot('thin')], before: null, used: 10, ...input }));

test('there are two rounds, unless everything has independent sources after the first', () => {
  assert.equal(step({}), 'search');
  assert.equal(step({ coverage: [slot('filled', 1)] }), 'search', 'one good source is not enough to stop early');
  assert.equal(step({ coverage: [slot('filled'), slot('thin', 1, { key: false })] }), 'search');
  assert.equal(step({ coverage: [slot('filled'), slot('filled')] }), 'write');
  assert.equal(step({ coverage: [] }), 'search');
});

test('after two rounds the search ends when what matters is known', () => {
  assert.equal(step({ round: 2, before: [slot('thin')], coverage: [slot('filled', 1), slot('empty', 0, { key: false })] }), 'write');
  assert.equal(step({ round: 2, before: [slot('empty')], coverage: [slot('thin')] }), 'search');
});

test('a round that brought nothing for an open point is the last', () => {
  assert.equal(step({ round: 2, before: [slot('thin')], coverage: [slot('thin')] }), 'write');
  assert.equal(step({ round: 2, before: [slot('thin')], coverage: [slot('thin', 1, { claims: 4 })] }), 'search', 'more was said');
  assert.equal(step({
    round: 2, before: [slot('thin'), slot('filled', 2, { slot: 'S1.2' })], coverage: [slot('thin'), slot('filled', 5, { slot: 'S1.2' })],
  }), 'write', 'only a point that was closed already gained');
});

test('the last round and the calls that writing needs are limits', () => {
  assert.equal(step({ round: 3, before: [slot('empty')] }), 'write');
  assert.equal(step({ size: 'small', round: 2, before: [slot('empty')] }), 'write');
  assert.equal(step({ used: 58 }), 'search', '60 may be used before writing');
  assert.equal(step({ used: 59 }), 'write', 'one call is no round');
});
