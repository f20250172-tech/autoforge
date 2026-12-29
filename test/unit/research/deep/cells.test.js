/** What stands in a cell of the table: the short answer only where it is right when it stands alone. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { amountIn, dayIn, shortAnswer, statementIn } from '../../../../src/research/deep/cells.js';
import { briefFor, claimOf, slot } from './desk.js';

const LIST = slot('S1.1', 'name of a pool in Tolm', { kind: 'list' });
const PRICE = slot('S1.2', 'price of a day ticket', { kind: 'number', of: 'S1.1', label: 'Day ticket' });
const SLIDE = slot('S1.3', 'whether it has a slide', { kind: 'yes or no', of: 'S1.1', label: 'Slide' });
const OPENED = slot('S1.4', 'day of the opening', { kind: 'date', of: 'S1.1', label: 'Opened' });
const SLOTS = [LIST, PRICE, SLIDE, OPENED];
const ENGLISH = briefFor('Which pools are in Tolm, and what does a day ticket cost?', SLOTS, { kind: 'list' });
const GERMAN = briefFor('Welche Schwimmbäder hat Tolm, und was kostet eine Tageskarte?', SLOTS, { kind: 'list' });

/** @param {string} text @param {any} [more] @param {any} [place] */
const cell = (text, more = {}, place = {}) => shortAnswer(claimOf('C1', 'P1', text, { slot: 'S1.2', ...more }),
  { slot: PRICE, brief: ENGLISH, thing: 'Seabath', ...place });
const euros = (/** @type {string} */ value, more = {}) => ({ value, unit: 'euros', ...more });

test('the answer of the checking call decides whether the short answer stands alone', () => {
  const text = 'Families with a card of the town pay 12 euros at the Seabath.';
  assert.equal(cell(text, euros('12', { isShortRight: true })), '12 euros');
  assert.equal(cell('A day ticket of the Seabath costs 12 euros.', euros('12', { isShortRight: false })), '');
  assert.equal(cell('A day ticket of the Seabath is cheap.', { isShortRight: true }), '', 'there is no short answer');
});

test('where nobody looked, a statement with a limit that the column lacks stands there as a whole', () => {
  assert.equal(cell('A day ticket of the Seabath costs 12 euros.', euros('12')), '12 euros');
  assert.equal(cell('The Seabath in Tolm charges 12 euros for a day ticket.', euros('12')), '12 euros');
  assert.equal(cell('A day ticket of the Seabath costs 12 euros, published on 2 May 2026.', euros('12')), '12 euros');
  for (const text of [
    'For pensioners a day ticket of the Seabath costs 12 euros.', // for whom
    'In 2012 a day ticket of the Seabath cost 12 euros.', // when
    'Until June a day ticket of the Seabath costs 12 euros.',
    'A day ticket of the Seabath costs 12 euros, but only with a card of the town.', // on what condition
    'On Mondays a day ticket of the Seabath costs 12 euros.',
    'A day ticket of the Seabath costs at least 12 euros.',
    'Students pay 12 euros for a day ticket of the Seabath.',
    'A day ticket of the Seabath costs 12 euros a month.',
  ]) assert.equal(cell(text, euros('12')), '', text);
  assert.equal(cell('Montags kostet die Tageskarte im Seebad 12 Euro.', { value: '12', unit: 'Euro', lang: 'de' },
    { brief: GERMAN, thing: 'Seebad' }), '');
});

test('a "yes" stands alone only when it cannot have the wrong sign', () => {
  const slide = (/** @type {string} */ text, /** @type {any} */ more, asked = SLIDE) =>
    cell(text, { slot: 'S1.3', ...more }, { slot: asked });
  assert.equal(slide('The Seabath has a slide.', { value: 'yes' }), 'yes');
  assert.equal(slide('The Seabath has no slide.', { value: 'no' }), 'no');
  assert.equal(slide('The Seabath has no slide.', { value: 'yes' }), '', 'the statement denies it');
  assert.equal(slide('The Seabath has a slide for members.', { value: 'yes' }), '');
  // "Shows no ads" and "free of ads: no" look alike.
  const quiet = { ...SLIDE, ask: 'whether it is free of noise', condition: 'free of noise' };
  assert.equal(slide('The Seabath has no noise.', { value: 'no' }, quiet), '');
  assert.equal(slide('The Seabath has no noise.', { value: 'yes', isShortRight: true }, quiet), 'yes');
});

test('an amount of a page in another language is written as the readers of the report write it', () => {
  const amount = (/** @type {string} */ value, unit = '', from = 'en', to = 'de', text = '') =>
    amountIn(claimOf('C1', 'P1', text, { value, unit, lang: from }), to);
  assert.equal(amount('2,750', 'metres'), '2.750 Meter');
  assert.equal(amount('2750', 'metres'), '2750 Meter');
  assert.equal(amount('7.50', 'euros an hour'), '7,50 Euro pro Stunde');
  assert.equal(amount('1', 'week'), '1 Woche');
  assert.equal(amount('2.750,5', 'Meter', 'de', 'en'), '2,750.5 metres');
  assert.equal(amount('12.5', '%'), '12,5%');
  assert.equal(amount('3.10.2'), '3.10.2', 'a version is no amount');
  assert.equal(amount('2,750', 'visitors'), '2.750 visitors', 'a word that nobody knows stays');
  assert.equal(amount('2,750', 'metres', 'en', 'en'), '2,750 metres');
  const about = { value: 'about 2,750', unit: 'metres', isShortRight: true };
  assert.equal(cell('The Seabath is about 2,750 metres long.', about, { brief: GERMAN }), '',
    'no words of two languages in one amount');
  // The statement is German already and was checked in this form.
  assert.equal(amount('2,750', 'metres', 'en', 'de', 'Das Seebad ist 2.750 Meter lang.'), '2.750 Meter');
});

test('a day is written in the form of the report, and one with two readings as the page has it', () => {
  assert.equal(dayIn('2026-10-03', 'en'), '3 October 2026');
  assert.equal(dayIn('3 October 2026', 'de'), '3. Oktober 2026');
  assert.equal(dayIn('10/03/2026', 'en'), '10/03/2026', 'October or March');
  assert.equal(dayIn('23/10/2026', 'en'), '23 October 2026');
  assert.equal(dayIn('spring 1998', 'en'), 'spring 1998');
  assert.equal(cell('The Seabath was opened on 10/03/2026.', { slot: 'S1.4', value: '10/03/2026' }, { slot: OPENED }),
    '10/03/2026');
});

test('a statement in a table is short, and its language is named when it is another one', () => {
  const long = claimOf('C1', 'P1', `The Seabath has ${'many '.repeat(80)}slides.`);
  assert.ok(statementIn(long, 'en').length <= 201);
  assert.match(statementIn(claimOf('C1', 'P1', 'The Seabath has a slide.'), 'de'), /^auf Englisch: The Seabath/);
  assert.equal(statementIn(claimOf('C1', 'P1', 'The Seabath has a slide.', { asOf: '2011' }), 'en'),
    'The Seabath has a slide. (as of 2011)', 'the page is old and does not say it in the sentence');
});

test('an amount without its unit does not stand alone when the statement has one', () => {
  // The reading said "euros", the page says cents, and so the unit was taken away.
  assert.equal(cell('A day ticket of the Seabath costs 90 cents.', { value: '90' }), '');
  assert.equal(cell('A day ticket of the Seabath costs 90 cents.', { value: '90', unit: 'cents' }), '90 cents');
  assert.equal(cell('The price of a day ticket of the Seabath is 90.', { value: '90' }), '90');
});
