/** The value and the thing of a claim, against the words of the claim itself. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { bindClaims } from '../../../../src/research/deep/claims.js';
import { splitSentences } from '../../../../src/research/deep/sentences.js';
import { briefFor, slot } from './desk.js';

const SLOTS = [
  { id: 'S1.1', ask: 'the baths of Tolm', kind: 'list' },
  { id: 'S1.2', ask: 'price of a day ticket', kind: 'number', of: 'S1.1' },
  { id: 'S1.3', ask: 'whether dogs are allowed', kind: 'yes or no', of: 'S1.1' },
  { id: 'S1.4', ask: 'opening year', kind: 'date', of: 'S1.1' },
  { id: 'S1.5', ask: 'length of the pool in metres', kind: 'number', of: 'S1.1' },
];
const BRIEF = /** @type {any} */ ({ question: 'Which baths are there in Tolm?', kind: 'list',
  parts: [{ id: 'S1', question: 'Which baths are there in Tolm?', slots: SLOTS }] });
const PAGE = /** @type {any} */ ({ id: 'P1', url: 'https://baths.example/', title: 'Baths of Tolm', class: 'unknown',
  origin: 'P1', date: null, warning: '' });

/** @param {string} text @param {object[]} items */
const bind = (text, items) => bindClaims({
  items: items.map((item) => ({ sentences: [1], ...item })), page: PAGE, text, sentences: splitSentences(text),
    brief: BRIEF, nextId: 1,
}).claims;
/** @param {any} claim */
const fieldsOf = ({ value, unit, thing }) => [value, unit, thing];

const PRICES = 'A day ticket costs 6 euros in the Northbath and 9 euros in the Southbath.';

test('a value is that of the claim, not another one of the same sentence', () => {
  const claim = 'A day ticket costs 6 euros in the Northbath.';
  const ask = { slot: 'S1.2', thing: 'Northbath', claim, unit: 'euros' };
  assert.deepEqual(fieldsOf(bind(PRICES, [{ ...ask, value: '6' }])[0]), ['6', 'euros', 'Northbath']);
  assert.equal(parseInt(bind(PRICES, [{ ...ask, value: '9' }])[0].value ?? '', 10), 6, 'the claim has only one');
});

test('of several numbers in a claim the value has to belong to its thing', () => {
  const both = { slot: 'S1.2', claim: PRICES, unit: 'euros' };
  const items = [{ ...both, thing: 'Northbath', value: '9' }, { ...both, thing: 'Southbath', value: '9',
    claim: `${PRICES.slice(0, -1)} today.` }];
  const [north] = bind(PRICES, items);
  assert.notEqual(north.value, '9');
});

test('the thing is the one that the claim names, whatever the model says', () => {
  const items = [
    { slot: 'S1.2', thing: 'Southbath', claim: 'A day ticket costs 6 euros in the Northbath.', value: '6',
      unit: 'euros' },
    { slot: 'S1.1', thing: 'Northbath', claim: 'The Northbath is a bath in Tolm.' },
  ];
  assert.equal(bind(PRICES, items)[0].thing, 'Northbath');
  const text = '# Northbath\n\nA day ticket costs 6 euros.';
  const [kept] = bind(text, [{ slot: 'S1.2', sentences: [2], thing: 'Northbath', claim: 'A day ticket costs 6 euros.',
    value: '6' }]);
  assert.equal(kept.thing, 'Northbath', 'it names none, and the heading does');
});

test('"yes" for a sentence that says no is not kept', () => {
  const text = 'Dogs are not allowed in the Northbath.';
  const item = { slot: 'S1.3', thing: 'Northbath', claim: text };
  assert.equal(bind(text, [{ ...item, value: 'yes' }])[0].value, undefined);
  assert.equal(bind(text, [{ ...item, value: 'no' }])[0].value, 'no');
  const rule = 'Dogs are forbidden in the Northbath.';
  assert.equal(bind(rule, [{ ...item, claim: rule, value: 'yes' }])[0].value, undefined, 'another word for no');
  assert.equal(bind(rule, [{ ...item, claim: rule, value: 'no' }])[0].value, 'no');
  const but = 'Dogs are allowed in the Northbath, but not in the water.';
  assert.equal(bind(but, [{ ...item, claim: but, value: 'yes' }])[0].value, 'yes');
});

test('a value has the form and the measure that is asked for', () => {
  const text = 'The Northbath opened in 1931 and has a pool that is 50 metres long and closes for 20 minutes at noon.';
  const item = { thing: 'Northbath', claim: text };
  assert.match(bind(text, [{ ...item, slot: 'S1.5', value: '20', unit: 'minutes' }])[0].value ?? '', /^50/);
  assert.match(bind(text, [{ ...item, slot: 'S1.4', value: '50' }])[0].value ?? '1931', /1931/);
});

test('bare words of the page stand in only when they are about the point', () => {
  const wrong = (/** @type {string} */ slot, /** @type {string} */ text) =>
    bind(text, [{ slot, thing: 'Northbath', claim: 'It has 77 of them.' }]).length;
  assert.equal(wrong('S1.5', 'The way to the Northbath takes 45 minutes.'), 0, 'minutes are no length of a pool');
  assert.equal(wrong('S1.5', 'The pool of the Northbath is 50 metres long.'), 1);
  assert.equal(wrong('S1.2', 'The restaurant has 120 seats.'), 0);
  assert.equal(wrong('S1.2', 'A day ticket costs 6 euros.'), 1);
});

test('the unit is that of the statement, never another one that measures the same', () => {
  const unitOf = (/** @type {string} */ claim, /** @type {string} */ value, /** @type {string} */ unit) =>
    bind(claim, [{ slot: 'S1.2', thing: 'Northbath', claim, value, unit }])[0].unit ?? '';
  assert.doesNotMatch(unitOf('A day ticket at the Northbath costs 90 cents.', '90', 'euros'), /euro/);
  assert.doesNotMatch(unitOf('A ticket at the Northbath costs 19 euros a week.', '19', 'euros a month'), /month/);
  assert.match(unitOf('A day ticket at the Northbath costs 6 euros.', '6', 'euros'), /euro/);
});

test('"Höhe" is asked of a tower and of a fine', () => {
  const text = 'Das Bußgeld beträgt 35 Euro. Der Turm ist 61 Meter hoch.';
  const valueFor = (/** @type {string} */ ask, /** @type {object} */ item) => bindClaims({
    items: [{ slot: 'S1.1', ...item }], text, sentences: splitSentences(text), page: PAGE, nextId: 1,
    brief: briefFor(`${ask}?`, [slot('S1.1', ask, { kind: 'number' })]),
  }).claims[0].value;
  assert.equal(valueFor('Höhe des Bußgelds', { sentences: [1], claim: 'Das Bußgeld beträgt 35 Euro.', value: '35',
    unit: 'Euro' }), '35');
  assert.equal(valueFor('Höhe des Turms', { sentences: [2], claim: 'Der Turm ist 61 Meter hoch.', value: '61',
    unit: 'Meter' }), '61');
});
