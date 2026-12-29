import assert from 'node:assert/strict';
import test from 'node:test';
import {
  factsIn, hasCode, hasName, isNegative, isPartOfName, namesIn, readableDate, sameDate, wordsIn,
} from '../../../../src/research/deep/facts.js';
import { tidy } from '../../../../src/research/deep/markup.js';
import { sameQuantity, unitsIn } from '../../../../src/research/deep/quantities.js';

/** @param {string} text */
const numbers = (text) => factsIn(text).quantities.map((q) => (q.unit ? [q.value, q.unit.measure] : [q.value]));
/** @param {string} text */
const dates = (text) => factsIn(text).dates.map(({ year, month, day }) => [year, month, day]);
/** @param {string} said @param {string} known */
const same = (said, known) => sameQuantity(factsIn(said).quantities[0], factsIn(known).quantities[0]);

test('numbers are read in the ways people write them', () => {
  assert.deepEqual(numbers('1,200,000 people'), [[1_200_000]]);
  assert.deepEqual(numbers('1.2 million people'), [[1_200_000]]);
  assert.deepEqual(numbers('1.200.000 Menschen'), [[1_200_000]]);
  assert.deepEqual(numbers('1\u202f200\u202f000 and 5 000 000'), [[1_200_000], [5_000_000]]);
  assert.deepEqual(numbers('3,5 Mrd. Euro'), [[3_500_000_000, 'eur']]);
  assert.deepEqual(numbers('twelve percent, twenty-five days, three hundred thousand'), [
    [12, 'percent'], [25 * 86_400, 'time'], [300_000],
  ]);
  assert.deepEqual(numbers('between 5 and 10, or 5-10'), [[5], [10], [5], [10]]);
  assert.deepEqual(numbers('it fell to -5 °C, not QX-99'), [[-5, 'celsius']]);
  assert.deepEqual(numbers('$5.2bn and 40 €'), [[5_200_000_000, 'usd'], [40, 'eur']]);
});

test('a unit is read only when it is one', () => {
  assert.deepEqual(numbers('5 km'), [[5000, 'length']]);
  assert.deepEqual(numbers('5km/h'), [[5, 'speed']]);
  assert.deepEqual(numbers('5 kmart shops'), [[5]]);
  assert.deepEqual(numbers('the 1990s'), [[1990]]);
  assert.deepEqual(numbers('16 KiB (16384 bytes)'), [[16_384, 'data'], [16_384, 'data']]);
  assert.deepEqual(numbers('2 percentage points'), [[2, 'percentage points']]);
});

test('a version keeps all its parts', () => {
  const [version] = factsIn('Node.js v22.0.0 came later').quantities;
  assert.equal(version.written, '22.0.0');
  assert.equal(same('22', 'version 22.0.0'), true);
  assert.equal(same('22.0', 'version 22.0.0'), true);
  assert.equal(same('22.1', 'version 22.0.0'), false);
  assert.equal(same('2', 'version 22.0.0'), false);
  assert.equal(same('Python 3.1', 'Python 3.10'), false);
  assert.equal(same('Python 3.1', 'Python 3.14'), false);
});

for (const [said, known, expected] of /** @type {Array<[string, string, boolean]>} */ ([
  ['1.2 million', '1,200,000', true],
  ['1.2 million', '1,203,456', true],
  ['1.2 million', '1,260,000', false],
  ['14 percent', '14.3 percent', true],
  ['5 percent', '5.4 percent', false],
  ['5.3', '5.28', false],
  ['about 1,000', '1,045', true],
  ['about 1,000', '1,400', false],
  ['1,000', '1,045', false],
  ['1.2 km', '1,200 m', true],
  ['5 km', '5 miles', false],
  ['14 percent', '14 days', false],
  ['14 percent', '14 nurses', true],
  ['16 KB', '16 KiB', true],
  ['5 °C', '-5 °C', false],
  ['1,200 people', '1.200 Menschen', true],
  ['1.200 km', '1,200 km', true],
  ['1.234', '1,235', false],
  ['1.2', '1,200', false],
])) {
  test(`"${said}" ${expected ? 'agrees with' : 'differs from'} "${known}"`, () =>
    assert.equal(same(said, known), expected));
}

test('dates are read in the usual forms, and their days are no numbers', () => {
  const day = [2024, 4, 24];
  for (const text of [
    '2024-04-24', '24 April 2024', '24th of April 2024', 'April 24, 2024', 'Apr. 24, 2024', '24.04.2024',
    '24. April 2024', 'le 24 avril 2024', '2024-04-24T10:00:00Z']) {
    assert.deepEqual(dates(`Published ${text}, finally`)[0], day, text);
  }
  assert.deepEqual(dates('in April 2024 and on May 5'), [[2024, 4, 0], [0, 5, 5]]);
  assert.deepEqual(dates('04/05/2024'), [[2024, 5, 4], [2024, 4, 5]], 'both readings');
  assert.deepEqual(numbers('24 April 2024'), [[2024]]);
});

test('what only looks like a date is none', () => {
  assert.deepEqual(dates('Type 2 may cause it, 13/13/2024, version 1.2.3, 24 patients'), []);
  assert.deepEqual(numbers('Type 2 may cause it'), [[2]]);
});

test('ranges, years alone and dates with two readings', () => {
  assert.deepEqual(dates('from 3 to 5 May 2020'), [[2020, 5, 3], [2020, 5, 5]]);
  assert.deepEqual(dates('1995-1999'), [[1995, 0, 0], [1999, 0, 0]]);
  assert.deepEqual(dates('04/05/2024'), [[2024, 5, 4], [2024, 4, 5]], 'both readings');
  assert.deepEqual(dates('31/12/2024'), [[2024, 12, 31]], 'only one can be meant');
  assert.deepEqual(dates('seit 2013, am 3. Mai und since May'), [[2013, 0, 0], [0, 5, 3], [0, 5, 0]]);
  const [early, late] = ['May 2020', '3 May 2020'].map((text) => factsIn(text).dates[0]);
  assert.equal(sameDate(early, late), true, 'less exact');
  assert.equal(sameDate(late, early), false, 'more exact');
});

test('a year is among the numbers, and a day is not', () => {
  const { quantities } = factsIn('On 3 May 1931 it had 1,280 seats.');
  assert.deepEqual(quantities.map(({ text, year }) => [text, year]), [['1931', true], ['1,280', false]]);
});

test('names with digits are no numbers', () => {
  const { codes, quantities } = factsIn('GPT-4 and QX-12 at 14:30, x86-64, 10^10, v2.1 and 7 cars');
  assert.deepEqual(codes.map(({ text }) => text), ['GPT-4', 'QX-12', '14:30', 'x86-64', '10^10']);
  assert.deepEqual(quantities.map(({ text }) => text), ['2.1', '7']);
  assert.equal(hasCode('GPT-4', 'the model GPT 4'), true);
  assert.equal(hasCode('QX-1', 'the sample QX-12'), false);
  const isName = (/** @type {string} */ said, /** @type {string} */ known) =>
    isPartOfName(factsIn(said).quantities[0], factsIn(said), known);
  assert.equal(isName('the model GPT 4', 'They used GPT-4.'), true);
  assert.equal(isName('the model has 4 parts', 'They used GPT-4.'), false);
});

test('a range of powers is one thing, however the page writes it', () => {
  for (const text of ['10⁶⁻⁸', '10 ⁶⁻⁸', '10^6-8', '10^{6-8}', '10^{6–8}', '10<sup>6-8</sup>', '10<sup>6–8</sup>']) {
    const { codes, quantities } = factsIn(tidy(`About ${text} cells in 5 g of soil`), { lang: 'en' });
    const read = [codes.map((code) => code.text), quantities.map(({ value }) => value)];
    assert.deepEqual(read, [['10^6-8'], [0.005]], text);
  }
  assert.deepEqual(factsIn('In 10 ² samples', { lang: 'en' }).codes.map(({ text }) => text), ['10^2']);
});

test('the language decides what "14,700" and "14.700" are', () => {
  const value = (/** @type {string} */ text, /** @type {string | null} */ lang) =>
    factsIn(text, { lang }).quantities[0].value;
  assert.deepEqual([value('14,700 km', 'en'), value('14.700 km', 'de')], [14_700_000, 14_700_000]);
  assert.deepEqual([value('14.700 km', 'en'), value('14,700 km', 'de')], [14_700, 14_700]);
  const known = factsIn('14.700 km', { lang: 'de' }).quantities[0];
  assert.equal(sameQuantity(factsIn('14,700 km', { lang: 'en' }).quantities[0], known), true);
  assert.equal(sameQuantity(factsIn('14.7 km', { lang: 'en' }).quantities[0], known), false);
});

test('Chinese and Japanese text has numbers and no names in every word', () => {
  assert.deepEqual(numbers('北桥全长1280米，每天有24700辆汽车'), [[1280], [24_700]]);
});

test('"not" is found in its forms, and not in other words', () => {
  for (const text of [
    'It is not sold', "It isn't sold", 'It isn’t sold', 'None was sold', 'It cannot fail', 'Es gibt keine']) {
    assert.equal(isNegative(text), true, text);
  }
  for (const text of ['It is notable', 'A noble nod', 'The note', 'Not only bees but also wasps came']) {
    assert.equal(isNegative(text), false, text);
  }
});

test('names are the capitals inside a sentence', () => {
  const found = (/** @type {string} */ text) => namesIn(text).map(({ word }) => word);
  assert.deepEqual(found('The engineer Anton Berger worked in Harlow.'), ['Anton', 'Berger', 'Harlow']);
  assert.deepEqual(found('It ran on Node.js and iOS. After that: The end of vitamin D.'), ['Node.js', 'iOS']);
  assert.deepEqual(namesIn('It took 5 MB of Sweden’s disk').map((n) => n.word), ['Sweden']);
});

test('a name is known when a text has it, also as an adjective or shortened', () => {
  /** @param {string} name @param {string} text */
  const known = (name, text) => namesIn(`it is ${name}`).every((n) => hasName(n, wordsIn(text)));
  assert.equal(known('Germany', 'a German office'), true);
  assert.equal(known('Italian', 'in Italy'), true);
  assert.equal(known('Norwegian', 'in Norway'), true);
  assert.equal(known('Sweden', 'the Swedish market'), true);
  assert.equal(known('Swedish', 'they sweep the floor'), false);
  assert.equal(known('WHO', 'the World Health Organization said'), true);
  assert.equal(known('FDA', 'the Food and Drug Administration said'), true);
  assert.equal(known('World Health Organization', 'the WHO said'), true);
  assert.equal(known('NodeJS', 'since Node.js 22'), true);
  assert.equal(known('Sweden', 'nurses in Norway'), false);
  assert.equal(known('Iraq', 'in Iran'), false);
  assert.equal(known('Austria', 'in Australia'), false);
});

test('units are found in a phrase', () => {
  assert.deepEqual(unitsIn('cars a day').map((u) => u.measure), ['time']);
  assert.deepEqual(unitsIn('km/h or metres').map((u) => u.factor), [1000, 3600, 1]);
  assert.deepEqual(unitsIn('cars'), []);
});

test('a date is written out for a reader, as far as it is known', () => {
  assert.deepEqual(['2024-04-04', '2024-04', '2024', '2024-04-24T10:00:00Z', 'spring'].map(readableDate), [
    '4 April 2024', 'April 2024', '2024', '24 April 2024', 'spring',
  ]);
});
