// @ts-check
import assert from 'node:assert/strict';
import test from 'node:test';
import { checkByCode, isEvidenceReal } from '../../../../src/research/measure/code-checks.js';
import { HARBOUR, TOWER, goodRun, makeSet } from './made-up.js';

const { question } = makeSet().questions[0];
const check = (/** @type {any} */ changes) => checkByCode(goodRun(changes), question);

test('a report with real evidence passes every check', () => {
  const checks = check({});
  assert.deepEqual(checks, {
    citationsExist: { good: 2, of: 2 }, quotesReal: { good: 2, of: 2 }, numbersProven: { good: 2, of: 2 },
    unprovenNumbers: [], independentSources: 2, foundTheTest: false, problems: [],
  });
  assert.equal(isEvidenceReal(checks), true);
});

test('a false quotation is found', () => {
  const checks = check({
    citations: [{ n: 1, url: TOWER, quote: 'is 41 metres high. It was built in 1873 by the king of the country' },
      { n: 2, url: HARBOUR, quote: 'which measures 41 metres from the rock to the roof' }],
  });
  assert.deepEqual(checks.quotesReal, { good: 1, of: 2 });
  assert.deepEqual(checks.problems, ['[1] the quotation is not on the page']);
  assert.equal(isEvidenceReal(checks), false);
});

test('a page that was never opened is found, although its quotation could be true', () => {
  const { pages } = goodRun();
  delete (/** @type {any} */ (pages))[HARBOUR];
  const checks = check({ pages });
  assert.deepEqual(checks.citationsExist, { good: 1, of: 2 });
  assert.deepEqual(checks.problems, ['[2] the page was never opened']);
  assert.equal(isEvidenceReal(checks), false);
});

test('a mark in the report without a source in the list is a missing source', () => {
  const checks = check({ report: 'The lighthouse is 41 metres high [1][7].' });
  assert.deepEqual(checks.citationsExist, { good: 2, of: 3 });
  assert.equal(isEvidenceReal(checks), false);
});

test('a number without a proof is named', () => {
  const checks = check({ report: 'The lighthouse is 41 metres high [1] and has 212 steps.' });
  assert.deepEqual(checks.unprovenNumbers, ['212']);
  assert.deepEqual(checks.numbersProven, { good: 1, of: 2 });
});

test('a number has to stand in a quotation of its own line, and in a real one', () => {
  assert.deepEqual(check({ report: 'It was built in 1873 [2].' }).unprovenNumbers, ['1873']);
  const citations = [{ n: 1, url: TOWER, quote: 'is 90 metres high' }];
  assert.deepEqual(check({ report: 'It is 90 metres high [1].', citations }).unprovenNumbers, ['90']);
});

test('numbers in what the program says about its search need no proof', () => {
  const report = 'The lighthouse is 41 metres high [1].\n\n## How sure is this?\n\n17 pages were read.';
  assert.deepEqual(check({ report }).unprovenNumbers, ['17']);
  assert.deepEqual(check({ report, statements: 'The lighthouse is 41 metres high [1].' }).unprovenNumbers, []);
});

test('the same text under two addresses is one source', () => {
  const text = 'The tower was closed for eleven days in March because the stairs had to be repaired by divers.';
  const urls = ['https://north.example/a', 'https://south.example/b'];
  const citations = urls.map((url, i) => ({ n: i + 1, url, quote: text }));
  const report = 'It was closed for some days [1][2].';
  const checks = check({ report, citations, pages: Object.fromEntries(urls.map((url) => [url, text])) });
  assert.deepEqual(checks.quotesReal, { good: 2, of: 2 });
  assert.equal(checks.independentSources, 1);
});

test('a page that holds the question itself is reported', () => {
  const { pages } = goodRun();
  const checks = check({ pages: { ...pages, 'https://quiz.example/': `Question 7: ${question} Answer: 41.` } });
  assert.equal(checks.foundTheTest, true);
});

test('a page may have several texts, and a quotation stands in one of them', () => {
  const { pages } = goodRun();
  const texts = { ...pages, [TOWER]: ['Only the summary of the page.', /** @type {string} */ (pages[TOWER])] };
  assert.deepEqual(check({ pages: texts }).quotesReal, { good: 2, of: 2 });
  assert.deepEqual(check({ pages: { ...texts, [TOWER]: ['Only the summary.', 'Another text.'] } }).problems,
    ['[1] the quotation is not on the page']);
});

test('marks with several numbers are marks and no numbers', () => {
  for (const mark of ['[1, 2]', '[1-2]', '[1\u20132]', '[1][2]']) {
    const checks = check({ report: `The lighthouse is 41 metres high and was built in 1873 ${mark}.` });
    assert.deepEqual([checks.unprovenNumbers, checks.problems], [[], []], mark);
  }
  assert.deepEqual(check({ report: 'It is 41 metres high [1, 7].' }).problems,
    ['[7] stands in the report, but there is no such source']);
});

test('a number in a heading needs a proof too, the number of a chapter or a list does not', () => {
  assert.deepEqual(check({ report: '## The tower is 900 metres high\n\nIt is old [1].' }).unprovenNumbers, ['900']);
  assert.deepEqual(check({ report: '## 3. Height\n\n2. It is 41 metres high [1].' }).unprovenNumbers, []);
  assert.deepEqual(check({ report: '1901. It was built then [1].' }).unprovenNumbers, ['1901']);
});
