// @ts-check
import assert from 'node:assert/strict';
import test from 'node:test';
import { isSameNumber, numbersIn } from '../../../../src/research/measure/numbers.js';
import { siteOf } from '../../../../src/research/measure/sites.js';

/** @param {string} said @param {string} quoted */
const isProven = (said, quoted) => numbersIn(said).every((number) => (
  numbersIn(quoted, { hasWords: true }).some((other) => isSameNumber(number, other))));

test('each number is shown once and in one form', () => {
  const names = (/** @type {string} */ text) => numbersIn(text).map(({ name }) => name);
  assert.deepEqual(names('10,708 and 0,97 and 07 and 1.2.3 and 10708'), ['10708', '0.97', '7', '1.2.3']);
  assert.deepEqual(names('CO2 on 41 m\u00b2 in the 1990s'), ['41', '1990'], 'a digit of a name is no number');
});

test('a number is the same in another form', () => {
  for (const [said, quoted] of [
    ['10.708 seats', '10,708 seats'], ['10,708 seats', '10.708 Pl\u00e4tze'], ['10,708 seats', '10 708 seats'],
    ['10,708 seats', '10\u202f708 seats'], ['10,708 seats', "10'708 seats"], ['10,708 seats', '10708 seats'],
    ['1,234.5 metres', '1.234,5 Meter'], ['1,234.5 metres', '1234.5 metres'], ['3.5 metres', '3,5 Meter'],
    ['about 1,235', '1,234.5'], ['about 41', '41.4'], ['about 42', '41.6'], ['3.4', '3.41'],
    ['4 million', '4,000,000'], ['4.2 million', '4,200,000'], ['4.2 million', '4,231,000'],
    ['12 floors', 'twelve floors'], ['42 floors', 'forty-two floors'], ['4.7 x 10^18', '4.7 × 10\u00b9\u2078'],
    ['17%', 'a share of 0.17'], ['0.17', '17 percent or 17%'], ['22', '22.0.0'], ['4 March 1999', '04.03.1999'],
    ['100 km', '62.14 miles'], ['8 KiB', '8192 bytes'], ['90 minutes', '1.5 hours'],
  ]) assert.equal(isProven(said, quoted), true, `${said} for ${quoted}`);
});

test('a number that only looks near is another one', () => {
  for (const [said, quoted] of [
    ['3 metres', '3.9 metres'], ['version 1', 'version 1.99'], ['3.5', '3.41'], ['41', '14'], ['2', '1.2'],
    ['41 kilometres', '41 metres'], ['20 floors', '12.4 percent'], ['1,024 floors', '1 floor'], ['4 million', '4,000'],
    ['10^6', '106'], ['41 metres', '41 kilograms'],
  ]) assert.equal(isProven(said, quoted), false, `${said} for ${quoted}`);
});

/* ───────────── who stands behind an address ───────────── */

test('one paper is one source, whichever of its addresses was opened', () => {
  for (const [one, other] of [
    ['https://arxiv.org/abs/3101.00001', 'https://arxiv.org/pdf/3101.00001'],
    ['https://arxiv.org/abs/3101.00001', 'https://export.arxiv.org/pdf/3101.00001v2.pdf'],
    ['https://arxiv.org/abs/3101.00001', 'https://doi.org/10.48550/arXiv.3101.00001'],
    ['https://doi.org/10.1000/XYZ', 'https://dx.doi.org/10.1000/xyz'],
    ['https://doi.org/10.1000/xyz', 'https://journal.example/doi/full/10.1000/xyz'],
    ['https://doi.org/10.1000/xyz', 'https://journal.example/10.1000/xyz.pdf'],
    ['https://pubmed.ncbi.nlm.nih.gov/123/', 'https://europepmc.org/article/MED/123'],
  ]) assert.equal(siteOf(one), siteOf(other), `${one} ${other}`);
  assert.notEqual(siteOf('https://arxiv.org/abs/3101.00001'), siteOf('https://arxiv.org/abs/3101.00002'));
  assert.notEqual(siteOf('https://doi.org/10.1000/xyz'), siteOf('https://doi.org/10.1000/xyz2'));
});

test('one site is one source, but not everybody with the same ending or on the same host', () => {
  for (const [one, other] of [
    ['https://www.harbour.example/a', 'https://news.harbour.example/b'],
    ['https://github.com/One/App', 'https://github.com/one/app'],
    ['https://github.com/one/app', 'https://raw.githubusercontent.com/one/app/main/x.md'],
    ['https://api.github.com/repos/one/app/releases', 'https://github.com/one/app'],
    ['https://registry.npmjs.org/app', 'https://www.npmjs.com/package/app'],
  ]) assert.equal(siteOf(one), siteOf(other), `${one} ${other}`);
  for (const [one, other] of [
    ['https://github.com/one/app', 'https://github.com/two/app'],
    ['https://www.one.com.au/a', 'https://www.two.com.au/b'],
    ['https://www.one.edu.au/a', 'https://www.two.edu.au/b'], ['https://www.one.co.uk/a', 'https://www.two.co.uk/b'],
    ['https://one.github.io/a', 'https://two.github.io/b'],
  ]) assert.notEqual(siteOf(one), siteOf(other), `${one} ${other}`);
});
