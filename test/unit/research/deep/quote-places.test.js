/** Which sentences make a quotation: what stands between them, and under which heading, belongs to what they say. */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  leftOutIn, piecesOf, thatAnswer, withDescription, withHeadings,
} from '../../../../src/research/deep/quote-places.js';
import { splitSentences } from '../../../../src/research/deep/sentences.js';
import { bindClaims } from '../../../../src/research/deep/claims.js';
import { briefFor, documentOf, slot } from './desk.js';

const TEXT = '# Granitwerk\n\nThe hall has a sauna. It lies at the canal.\n\n'
  + '# Plan B\n\nIt is new. A day pass costs 14 euros.';
const UNITS = splitSentences(TEXT);
const at = (/** @type {string} */ said) => UNITS.find(({ text }) => text.includes(said))?.n ?? 0;

test('sentences under two headings make one quotation only together with the heading', () => {
  const numbers = withHeadings(UNITS, [at('sauna'), at('14 euros')]);
  assert.ok(numbers.includes(at('Plan B')), 'whoever reads it sees that the price is that of Plan B');
  const alone = [at('sauna'), at('canal')];
  assert.deepEqual(withHeadings(UNITS, alone), alone);
});

test('the quotation of a claim shows the heading in between', () => {
  const document = documentOf('P1', TEXT, { title: 'Halls' });
  const { claims } = bindClaims({
    items: [{ slot: 'S1.1', sentences: [at('sauna'), at('14 euros')],
      claim: 'The hall has a sauna and a day pass costs 14 euros.' }],
    page: document.page, text: TEXT, sentences: UNITS, nextId: 1, brief: briefFor('What does a day pass cost?',
      [slot('S1.1', 'price of a day pass')]),
  });
  for (const { quote } of claims) assert.match(quote, /sauna[^]*Plan B[^]*14 euros/);
});

test('what was left out between two pieces is known', () => {
  assert.deepEqual(piecesOf([2, 3, 7]), [[2, 3], [7]]);
  assert.deepEqual(leftOutIn(UNITS, [at('sauna'), at('14 euros')]), ['It is new.']);
  assert.deepEqual(leftOutIn(UNITS, [at('sauna'), at('canal')]), []);
  // The sentence that tells whom "it" means can stand further up.
  const far = splitSentences('Rill is small. Brook was written in C. It has tabs. It costs 5 euros.');
  assert.deepEqual(leftOutIn(far, [1, 4]), ['Brook was written in C. It has tabs.']);
});

test('an entry of a register is put on a list with what it says about itself', () => {
  const entry = splitSentences(
    'The newest version of quarry on npm is 2.0.1.\n\nThe description of quarry on npm is "Runs jobs".');
  assert.deepEqual(withDescription(entry, [1]).toSorted(), [1, 2]);
  assert.deepEqual(withDescription(entry, [2]), [2]);
  assert.deepEqual(withDescription(UNITS, [2]), [2], 'a page without such a sentence');
});

test('keywords answer a question for keywords', () => {
  const entry = splitSentences(
    'The makers of quarry gave it the topics "jobs, mongodb".\n\nThe licence of quarry is MIT.');
  assert.deepEqual(thatAnswer(entry, [1, 2], slot('S1.1', 'whether it needs MongoDB', { kind: 'yes or no' })), [2]);
  assert.deepEqual(thatAnswer(entry, [1, 2], slot('S1.1', 'topics of the project')), [1, 2]);
  assert.deepEqual(thatAnswer(entry, [1, 2], slot('S1.1', 'name of a job queue', { kind: 'list' })), [1, 2]);
});
