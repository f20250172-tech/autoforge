/** What the checking call sees of a claim, and what its answer does to the claim. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { checkPrompt } from '../../../../src/research/deep/prompts.js';
import { settle, verdictFrom } from '../../../../src/research/deep/verdict.js';
import { slot } from './desk.js';
import { pairsIn, questionsIn } from './world.js';

const pair = (more) => ({ context: 'Granitwerk', quote: 'Children pay 9 euros.', claim: 'Children pay 9 euros.',
  ...more });
const asked = (...pairs) => questionsIn(checkPrompt(pairs, { today: '2026-12-28' }).user);
const claim = (text, more = {}) => /** @type {any} */ ({ text, signs: [], lang: 'en', ...more });
const answer = (said, limit = '', when = 'now') => /** @type {any} */ ({ said, limit, when });

/** The fields of a claim after the answer. */
function settled(about, given, point, question = 'What does a day pass at the hall cost?') {
  settle(about, given, { slot: point, question });
  return [about.value, about.isShortRight, about.when];
}

test('each sort of point has its question, and what does not apply is not asked', () => {
  assert.deepEqual(asked(
    pair({ kind: 'number', asked: 'price of a day pass', about: 'Granitwerk', short: '9 euros' }),
    pair({ kind: 'explanation', asked: 'why it costs more' }),
    pair({ kind: 'list', asked: 'name of a climbing hall in Ardwick', about: 'Granitwerk' }),
    pair({ kind: 'yes or no', asked: 'whether shoes can be rented', about: 'Granitwerk', short: 'yes' }),
    pair({ kind: 'yes or no', asked: 'ob Hunde erlaubt sind' }),
    pair({ kind: 'yes or no', asked: 'whether this is true of it: “free”', demand: 'free', about: 'Granitwerk' }),
    pair({ kind: 'number', asked: 'price of a day pass' }),
  ), [
    { pair: 1, question: 'Is "9 euros" this: price of a day pass (Granitwerk)?' },
    { pair: 3, question: 'Does the quote tell that "Granitwerk" is this: climbing hall in Ardwick?' },
    { pair: 4, question: 'Does this hold for "Granitwerk": shoes can be rented?' },
    { pair: 5, question: 'Does this hold: Hunde erlaubt sind?' },
    { pair: 6, question: 'Does this hold for "Granitwerk": free?' },
  ]);
  const plain = checkPrompt([pair({ kind: 'explanation', asked: 'why it costs more' })], { today: '2026-12-28' });
  assert.deepEqual([Object.keys(plain.schema.properties), /answers/.test(plain.user)], [['pairs'], false]);
});

test('thing, point and what was left out stand below the pair', () => {
  const { user } = checkPrompt([pair({ kind: 'number', asked: 'price of a day pass', about: 'Granitwerk',
    leftOut: ['Plan B is new.'] })], {});
  assert.match(user, /Looked for: price of a day pass\nThing: Granitwerk\nLeft out of the quote: Plan B is new\./);
  assert.equal(pairsIn(user).length, 1);
});

test('a limit makes the short answer wrong alone, also when only the words show it', () => {
  const price = slot('S1.1', 'price of a day pass', { kind: 'number' });
  const nine = (text) => claim(text, { value: '9', unit: 'euros' });
  assert.deepEqual(settled(nine('A day pass costs 9 euros.'), answer('yes'), price), ['9', true, 'now']);
  assert.equal(settled(nine('Pupils pay 9 euros for a day pass.'), answer('yes', 'Pupils'), price)[1], false);
  assert.equal(settled(nine('A day pass costs 9 euros for pupils.'), answer('yes'), price)[1], false);
  assert.equal(settled(nine('A day pass costs from 9 euros.'), answer('yes'), price)[1], false);
  assert.equal(settled(nine('A day pass costs less than 9 euros.'), answer('yes'), price)[1], false);
  assert.equal(settled(nine('A day pass cost 9 euros.'), answer('yes', '', 'past'), price)[1], false);
  assert.equal(settled(nine('A day pass costs 9 euros.'), answer('not said'), price)[1], false);
  const other = claim('Boston (Lincolnshire) has 9 halls.', { value: '9', unit: 'halls',
    signs: ['"Boston, Lincolnshire": is it the one that is looked for, or another one of the same name?'] });
  assert.equal(settled(other, answer('yes'), slot('S1.1', 'number of halls', { kind: 'number' }))[1], false);
});

test('the whole of something limits nothing', () => {
  const dogs = slot('S1.1', 'whether dogs are allowed in the park', { kind: 'yes or no' });
  assert.deepEqual(settled(claim('Dogs are prohibited in the whole park.', { value: 'no' }), answer('no',
    'in the whole park'), dogs,
    'Are dogs allowed in the park?'), ['no', true, 'now']);
});

test('yes or no comes from the quotation and replaces that of the first model', () => {
  const ads = slot('S1.2', 'whether the app is free of ads', { kind: 'yes or no' });
  assert.deepEqual(settled(claim('Quarry shows ads above the list.', { value: 'yes' }), answer('no'), ads), ['no',
    true, 'now']);
  assert.deepEqual(settled(claim('The maps of Quarry are new.', { value: 'yes' }), answer('not said'), ads),
    [undefined, false, 'now']);
  assert.deepEqual(settled(claim('Quarry will be free of ads next year.', { value: 'yes' }), answer('yes', '',
    'planned'), ads), ['yes', false, 'planned']);
});

test('a yes to what the statement forbids decides nothing', () => {
  const bathing = slot('S1.1', 'whether bathing is allowed in the lake', { kind: 'yes or no' });
  const text = 'Bathing is prohibited in the lake.';
  assert.deepEqual(settled(claim(text, { value: 'no' }), answer('yes'), bathing), [undefined, false, 'now']);
  assert.deepEqual(settled(claim(text), answer('no'), bathing), ['no', true, 'now']);
});

test('a list: whether the thing is one of them, and when; the day of an event is always past', () => {
  const halls = slot('S1.1', 'name of a hall', { kind: 'list' });
  assert.deepEqual(settled(claim('Granitwerk had a hall until 2023.'), answer('yes', 'until 2023', 'past'), halls),
    [undefined, true, 'past']);
  assert.deepEqual(settled(claim('Plan B sells shoes.'), answer('not said'), halls), [undefined, false, 'now']);
  const day = slot('S1.1', 'day of the opening', { kind: 'date' });
  assert.deepEqual(settled(claim('It was opened on 3 May 1987.', { value: '3 May 1987' }), answer('yes', '', 'past'),
    day), ['3 May 1987', true, undefined]);
});

test('a yes of the call does not put on a list what the statement plainly denies', () => {
  const cafes = slot('S1.1', 'name of a hall with a café', { kind: 'list' });
  const isOne = (/** @type {string} */ text) => settled(claim(text), answer('yes'), cafes, 'Which halls have a café?')[1];
  assert.deepEqual(['Plan B lacks a café.', 'Plan B is a hall without a café.', 'Plan B hat kein Café.'].map(isOne),
    [false, false, false]);
  assert.deepEqual(['Plan B has a café.', 'No other hall has a larger café than Plan B.'].map(isOne), [true, true]);
});

test('without an answer nobody looked, and the fields stay empty', () => {
  const before = claim('A day pass costs 9 euros.', { value: '9', isShortRight: true, when: 'past' });
  assert.deepEqual(settled(before, null, slot('S1.1', 'price', { kind: 'number' })), ['9', undefined, undefined]);
});

test('another thing on a list is an answer, everywhere else a reason to leave the claim out', () => {
  const given = { covered: true, notCovered: [], trap: 'other thing' };
  const said = { answer: 'yes', limit: '', when: 'now' };
  const about = claim('The description of dock on npm is "Print the queue of your printer".');
  const list = verdictFrom(given, said, about, { isTakenBack: false, slot: slot('S1.1', 'job queue',
    { kind: 'list' }) });
  assert.deepEqual([list?.verdict, list?.trap, list?.answer?.said], ['all', '', 'no']);
  const other = verdictFrom(given, said, about, { isTakenBack: false, slot: slot('S1.2', 'licence') });
  assert.deepEqual([other?.verdict, other?.trap], ['no', 'it is about another thing than the one asked for']);
});

test('a contradiction decides nothing about the claim, and keeps what was read for the short answer', () => {
  const of = (given) => verdictFrom({ trap: 'none', ...given }, { answer: 'no', limit: '', when: 'now' },
    claim('Bathing in the lake is prohibited.'), { isTakenBack: false });
  assert.deepEqual([of({ covered: false, notCovered: [] })?.verdict, of({ covered: false,
    notCovered: [] })?.answer?.said], [null, 'no']);
  assert.equal(of({ covered: true, notCovered: ['Bathing'] })?.verdict, null);
  // What was looked for is no part of the claim, although "bathing" and "lake" are.
  assert.equal(of({ covered: false, notCovered: ['bathing allowed in every lake here'] })?.verdict, null);
  assert.equal(verdictFrom(undefined, undefined, claim('x'), { isTakenBack: false }), null);
});
